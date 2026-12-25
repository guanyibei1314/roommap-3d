import type { BoundingBox2D, ObjectCategory } from '../types';

export interface ObjectColors {
  primaryColor?: string;
  accentColor?: string;
}

const CROP_SIZE = 48;
/** How far around the box the surroundings are looked at, relative to its size. */
const SURROUNDINGS = 0.25;
/** Colours closer than this in RGB count as one. */
const SAME_COLOR = 42;
const MIN_ACCENT_SHARE = 0.07;
/** What these show is not their own colour. */
const SHOWS_SOMETHING_ELSE = new Set<ObjectCategory>(['window', 'tv', 'monitor', 'laptop']);

interface Bucket {
  rgb: [number, number, number];
  inside: number;
  outside: number;
}

const distance = (a: Bucket, b: Bucket) =>
  Math.hypot(a.rgb[0] - b.rgb[0], a.rgb[1] - b.rgb[1], a.rgb[2] - b.rgb[2]);

const toHex = (rgb: number[]) =>
  `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

/**
 * The main and second colour of what fills `box` (fractions of the picture). A box also shows
 * wall and floor beside the object; colours that are common around the box count less.
 */
export function dominantColors(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  box: BoundingBox2D
): ObjectColors {
  const buckets = new Map<number, { sum: number[]; inside: number; outside: number }>();
  let insideTotal = 0;
  let outsideTotal = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      // -1 to 1 across the box
      const u = (((x + 0.5) / width - box.x) / box.w) * 2 - 1;
      const v = (((y + 0.5) / height - box.y) / box.h) * 2 - 1;
      const reach = Math.max(Math.abs(u), Math.abs(v));
      const inside = reach < 1 ? 1.2 - reach : 0;
      const outside = reach > 1.05 ? 1 : 0;
      if (!inside && !outside) continue;
      const key = ((rgba[p] >> 4) << 8) | ((rgba[p + 1] >> 4) << 4) | (rgba[p + 2] >> 4);
      const b = buckets.get(key) ?? { sum: [0, 0, 0], inside: 0, outside: 0 };
      const weight = inside + outside;
      for (let k = 0; k < 3; k++) b.sum[k] += rgba[p + k] * weight;
      b.inside += inside;
      b.outside += outside;
      buckets.set(key, b);
      insideTotal += inside;
      outsideTotal += outside;
    }
  }
  if (insideTotal === 0) return {};

  let left: Bucket[] = [...buckets.values()].map((b) => ({
    rgb: b.sum.map((s) => s / (b.inside + b.outside)) as Bucket['rgb'],
    inside: b.inside / insideTotal,
    outside: b.outside / Math.max(1, outsideTotal),
  }));
  const colors: string[] = [];
  for (let i = 0; i < 2; i++) {
    let best: { group: Bucket[]; share: number; score: number } | null = null;
    for (const seed of left) {
      const group = left.filter((b) => distance(seed, b) < SAME_COLOR);
      const share = group.reduce((sum, b) => sum + b.inside, 0);
      const score = share - 0.7 * group.reduce((sum, b) => sum + b.outside, 0) + share * 0.05;
      if (!best || score > best.score) best = { group, share, score };
    }
    if (!best || best.share === 0 || (i > 0 && (best.share < MIN_ACCENT_SHARE || best.score <= 0))) break;
    const { group, share } = best;
    colors.push(toHex([0, 1, 2].map((k) => group.reduce((sum, b) => sum + b.rgb[k] * b.inside, 0) / share)));
    left = left.filter((b) => !group.includes(b));
  }
  return { primaryColor: colors[0], accentColor: colors[1] };
}

/** Reads the colours of a recognised object from the picture it was recognised in. */
export function sampleObjectColors(
  picture: HTMLCanvasElement,
  box: BoundingBox2D,
  category: ObjectCategory
): ObjectColors {
  if (SHOWS_SOMETHING_ELSE.has(category) || box.w <= 0 || box.h <= 0) return {};
  const x0 = Math.max(0, box.x - box.w * SURROUNDINGS);
  const y0 = Math.max(0, box.y - box.h * SURROUNDINGS);
  const w = Math.min(1, box.x + box.w * (1 + SURROUNDINGS)) - x0;
  const h = Math.min(1, box.y + box.h * (1 + SURROUNDINGS)) - y0;
  const crop = document.createElement('canvas');
  crop.width = CROP_SIZE;
  crop.height = CROP_SIZE;
  const ctx = crop.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(
    picture,
    x0 * picture.width, y0 * picture.height, w * picture.width, h * picture.height,
    0, 0, CROP_SIZE, CROP_SIZE
  );
  const { data } = ctx.getImageData(0, 0, CROP_SIZE, CROP_SIZE);
  const inCrop = { x: (box.x - x0) / w, y: (box.y - y0) / h, w: box.w / w, h: box.h / h };
  return dominantColors(data, CROP_SIZE, CROP_SIZE, inCrop);
}
