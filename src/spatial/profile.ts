import { validMask } from './hull.js';
import { hullScan } from './geometry';
import type { RoomScanResult } from '../types';

type Mask = { w: number; h: number; mask: Uint8Array; rgba: Uint8ClampedArray };
type Row = { y: number; left: number; right: number; rgb: number[] };
export type ProfileMode = 'revolve' | 'extrude';

// Only one continuous foreground outline is modelled. Reject cropped subjects
// and split sections, which would otherwise bridge handles and gaps.
export function extractProfile(input: Mask) {
  if (!validMask(input)) return null;
  const { mask, rgba, w, h } = input;
  const rows: Row[] = [];
  let gaps = 0,
    left = w,
    right = 0;
  for (let y = 0; y < h; y++) {
    let l = w,
      r = -1,
      n = 0;
    const rgb = [0, 0, 0];
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      l = Math.min(l, x);
      r = x;
      n++;
      for (let k = 0; k < 3; k++) rgb[k] += rgba[4 * i + k];
    }
    if (!n) continue;
    if (l < 2 || r >= w - 2 || y < 2 || y >= h - 2) return null;
    if (n < 0.8 * (r - l + 1)) gaps++;
    left = Math.min(left, l);
    right = Math.max(right, r + 1);
    rows.push({ y, left: l, right: r + 1, rgb: rgb.map((v) => Math.round(v / n)) });
  }
  if (
    rows.length < Math.max(15, h * 0.13) ||
    gaps > rows.length * 0.1 ||
    rows.at(-1)!.y - rows[0].y + 1 !== rows.length
  )
    return null;
  const smooth = rows.map((r, i) => {
    const a = rows[i - 1] ?? r,
      b = rows[i + 1] ?? r;
    return { ...r, left: (a.left + 2 * r.left + b.left) / 4, right: (a.right + 2 * r.right + b.right) / 4 };
  });
  const box = { x: left / w, y: rows[0].y / h, w: (right - left) / w, h: rows.length / h };
  return { rows: smooth.reverse(), box };
}
export type Profile = NonNullable<ReturnType<typeof extractProfile>>;

// One ring per image row, ordered bottom to top. The two end discs share the
// boundary vertices with the side walls so the exported mesh is watertight.
export function profileScan(
  input: Profile,
  mode: ProfileMode,
  heightMM: number,
  depthMM: number,
  demo = false,
): RoomScanResult {
  if (
    !Number.isFinite(heightMM) ||
    heightMM < 1 ||
    heightMM > 10000 ||
    (mode === 'extrude' && (!Number.isFinite(depthMM) || depthMM < 1 || depthMM > 10000))
  )
    throw Error('尺寸范围为 1–10000 mm');
  const { rows } = input;
  const spin = mode === 'revolve',
    count = spin ? 48 : 4;
  const p: number[] = [],
    rgb: number[] = [],
    ix: number[] = [];
  const thickness = (rows.length * depthMM) / heightMM;
  for (let j = 0; j < rows.length; j++) {
    const row = rows[j],
      radius = (row.right - row.left) / 2;
    for (let i = 0; i < count; i++) {
      const angle = (i * 2 * Math.PI) / count;
      const x = spin ? radius * Math.cos(angle) : i === 0 || i === 3 ? row.right : row.left;
      const z = spin ? radius * Math.sin(angle) : (i < 2 ? 0.5 : -0.5) * thickness;
      p.push(x, (j * rows.length) / (rows.length - 1), z);
      rgb.push(...row.rgb);
      if (j === 0) continue;
      const a = (j - 1) * count + i,
        b = (j - 1) * count + ((i + 1) % count);
      ix.push(a, a + count, b, b, a + count, b + count);
    }
  }
  const last = (rows.length - 1) * count;
  for (let i = 1; i < count - 1; i++) ix.push(0, i, i + 1, last, last + i + 1, last + i);
  const title = spin ? '旋转体' : '拉伸体';
  const scan = hullScan(
    { p: new Float32Array(p), rgb: new Uint8Array(rgb), ix: new Uint32Array(ix) },
    1,
    heightMM / 1000,
    title,
    demo,
  );
  scan.structure.depthObserved = false;
  if (scan.objects[0].size.some((v) => v <= 0)) throw Error('轮廓尺寸过小');
  scan.objects[0].rawLabel = mode;
  scan.objects[0].confidence = 0;
  scan.objects[0].id = 'profile';
  scan.objects[0].note = spin ? '按正面宽度旋转，假设各截面为圆形' : '按正面轮廓拉伸，厚度取输入值';
  scan.roomType = '单面取形';
  scan.pipelineMode = '本机轮廓拟合';
  scan.id = 'profile-preview';
  scan.summary = scan.objects[0].note + '。高度取输入值，未测量背面。';
  return scan;
}
