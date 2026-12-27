import { fitBox, type Pixel } from './boxMeasure';

export const boxEdges = [
  [0, 1],
  [1, 2],
  [3, 4],
  [4, 5],
  [0, 3],
  [1, 4],
  [2, 5],
];
type ImagePixels = Pick<ImageData, 'width' | 'height' | 'data'>;
type Line = { nx: number; ny: number; k: number };

// Search a strip normal to each user-specified edge, away from the corners.
// Keep gradients with consistent polarity over the length of that edge.
// Pixel centres are at (i+0.5,j+0.5) in the full-frame UI.
function findLine(frame: ImagePixels, a: Pixel, b: Pixel, radius: number): Line | undefined {
  const { width, height, data } = frame;
  const light = (x: number, y: number) => {
    const k = 4 * (Math.floor(y) * width + Math.floor(x));
    return data[k] * 0.299 + data[k + 1] * 0.587 + data[k + 2] * 0.114;
  };
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 32) return;
  const dx = (b[0] - a[0]) / len,
    dy = (b[1] - a[1]) / len;
  const samples: { t: number; u: number; sign: number }[] = [];
  const count = Math.min(64, Math.max(22, Math.floor(len / 5)));
  for (let i = 0; i < count; i++) {
    const t = (0.1 + (0.8 * i) / (count - 1)) * len;
    const x = a[0] + t * dx,
      y = a[1] + t * dy;
    const line: number[] = [];
    for (let j = -radius - 2; j <= radius + 2; j++) {
      const px = x - dy * j,
        py = y + dx * j;
      line.push(px >= 0 && px < width && py >= 0 && py < height ? light(px, py) : NaN);
    }
    let peak = 13,
      index = -1;
    const grad = (i: number) => line[i + 1] - line[i - 1];
    for (let j = 2; j < line.length - 2; j++) {
      const strength = Math.abs(grad(j));
      if (strength > peak) {
        peak = strength;
        index = j;
      }
    }
    if (index === -1) continue;
    const left = Math.abs(grad(index - 1)),
      right = Math.abs(grad(index + 1));
    const denom = 2 * peak - left - right;
    const sub = denom > 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (right - left)) / denom)) : 0;
    samples.push({ t, u: index - radius - 2 + sub, sign: Math.sign(grad(index)) });
  }
  // A few sharp details (handles, patterned flooring) should not set a whole line.
  let best: typeof samples = [];
  for (const p of samples)
    for (const q of samples) {
      if (q.t - p.t < 0.38 * len || q.sign !== p.sign) continue;
      const slope = (q.u - p.u) / (q.t - p.t);
      if (Math.abs(slope) > 0.25) continue;
      const inliers = samples.filter(
        (s) => s.sign === p.sign && Math.abs(s.u - p.u - (s.t - p.t) * slope) < 1.8,
      );
      if (inliers.length > best.length) best = inliers;
    }
  if (best.length < count * 0.63 || best[0].t > len * 0.3 || best[best.length - 1].t < len * 0.7) return;
  const t = best.reduce((v, p) => v + p.t, 0) / best.length;
  const u = best.reduce((v, p) => v + p.u, 0) / best.length;
  const m =
    best.reduce((v, p) => v + (p.t - t) * (p.u - u), 0) / best.reduce((v, p) => v + (p.t - t) ** 2, 0);
  const nx = -dy - dx * m,
    ny = dx - dy * m;
  return { nx, ny, k: nx * a[0] + ny * a[1] + u - m * t };
}

export function snapBoxEdges(points: Pixel[], frame: ImagePixels) {
  if (points.length !== 6 || frame.data.length !== frame.width * frame.height * 4)
    throw Error('请先标好六个角点');
  const radius = Math.max(6, Math.min(24, Math.round(Math.max(frame.width, frame.height) * 0.012)));
  const lines = boxEdges.map(([i, j]) => findLine(frame, points[i], points[j], radius));
  const next = points.map(([x, y], i): Pixel => {
    const near = lines.filter((l, j): l is Line => !!l && boxEdges[j].includes(i));
    if (near.length < 2) throw Error('边缘不够清晰，已保留原点。请放大微调。');
    // Least squares intersection, including all three edges at a shared corner.
    let aa = 0,
      ab = 0,
      bb = 0,
      ac = 0,
      bc = 0;
    for (const { nx, ny, k } of near) {
      aa += nx * nx;
      ab += nx * ny;
      bb += ny * ny;
      ac += nx * k;
      bc += ny * k;
    }
    const det = aa * bb - ab * ab;
    if (det < 0.16) throw Error('两条边太接近平行，请换个角度');
    const u = (ac * bb - bc * ab) / det,
      v = (bc * aa - ac * ab) / det;
    if (
      Math.hypot(x - u, y - v) > radius * 1.35 ||
      near.some((l) => Math.abs(u * l.nx + v * l.ny - l.k) > 2.5)
    )
      throw Error('附近有多条边，请手动对准角点');
    return [u, v];
  });
  // Never replace the original annotations when the detected edges disagree.
  const fitted = fitBox(next, frame);
  if (fitted.residualPx > Math.max(1.8, radius * 0.18)) throw Error('贴边结果不一致，请手动微调');
  return next;
}
