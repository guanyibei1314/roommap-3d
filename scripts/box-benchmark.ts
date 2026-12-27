// Seeded pinhole scenes with exact lens height. This measures the solver and
// corner perturbation, not phone optics, visual recognition or field accuracy.
import { snapBoxEdges } from '../src/engine/boxEdges';
import { fitBox, measureBox, type Pixel } from '../src/engine/boxMeasure';
let seed = 145;
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const fi = { width: 1080, height: 1440 };
// Scan-convert two flat shaded faces at native resolution. No geometry
// information except the perturbed taps is given to the edge finder.
const data = new Uint8ClampedArray(fi.width * fi.height * 4);
function render(p: Pixel[]) {
  data.fill(212);
  for (const [indices, level] of [
    [[0, 1, 4, 3], 130],
    [[1, 2, 5, 4], 67],
  ] as const) {
    const v = indices.map((i) => p[i]);
    for (let y = 0; y < fi.height; y++) {
      const xs: number[] = [];
      for (let i = 0; i < 4; i++) {
        const a = v[i],
          b = v[(i + 1) % 4];
        if (a[1] > y + 0.5 !== b[1] > y + 0.5)
          xs.push(Math.round(a[0] + ((y + 0.5 - a[1]) * (b[0] - a[0])) / (b[1] - a[1])));
      }
      if (xs.length === 2)
        data.fill(level, 4 * (y * fi.width + Math.min(...xs)), 4 * (y * fi.width + Math.max(...xs)));
    }
  }
  return { ...fi, data };
}
function percentile(a: number[], q: number) {
  return +a.sort((a, b) => a - b)[Math.floor(a.length * q)]?.toFixed(2);
}
for (const noise of [0, 2, 4, 8]) {
  seed = 145;
  const pairedBefore: number[] = [],
    pairedAfter: number[] = [],
    snapped: number[] = [];
  const err: number[] = [],
    dist: number[] = [],
    sensitivity: number[] = [];
  let fails: Record<string, number> = {};
  let count = 0,
    passes = 0;
  for (let i = 0; i < 250; i++) {
    const H = 0.91 + rand() * 0.67,
      h = 0.62 + rand() * 1.1,
      w = 0.48 + rand() * 0.84,
      d = 0.4 + rand() * 0.46,
      theta = 0.42 + rand() * 0.74,
      x = 0.3 * (rand() - 0.5),
      z = 1.58 + rand() * 1.42,
      a = rand() * 0.24 - 0.12;
    const f = 1440 * (0.6 + rand() * 0.32),
      pitch = Math.atan((h / 2 - H) / z) + rand() * 0.08 - 0.04;
    const corners: Pixel[] = [],
      exact: Pixel[] = [];
    for (const y of [-H, h - H])
      for (const [u, b] of [
        [x - w * Math.cos(theta), z + w * Math.sin(theta)],
        [x, z],
        [x + d * Math.sin(theta), z + d * Math.cos(theta)],
      ]) {
        const c = Math.cos(pitch),
          s = Math.sin(pitch);
        const px = (f * u) / (b * c + y * s),
          py = (f * (s * b - c * y)) / (b * c + y * s);
        const u0 = 540 + px * Math.cos(a) - py * Math.sin(a),
          v0 = 720 + px * Math.sin(a) + py * Math.cos(a);
        exact.push([u0, v0]);
        corners.push([u0 + noise * (rand() * 2 - 1), v0 + noise * (rand() * 2 - 1)]);
      }
    if (exact.some(([x, y]) => x < 2 || x > 1078 || y < 2 || y > 1438)) continue;
    count++;
    let raw: number[] | undefined;
    try {
      const fit = fitBox(corners, fi);
      const result = measureBox(fit, 'left', { axis: 'camera', mm: H * 1000 });
      passes++;
      const es = [w, h, d].map((v, k) => 100 * Math.abs(result.size[k] / v - 1));
      raw = es;
      err.push(...es);
      dist.push(100 * Math.abs((fit.p[1] * H) / z - 1));
      sensitivity.push(result.reading.sensitivityPct);
    } catch (e) {
      const message = String((e as Error).message);
      fails[message] = (fails[message] || 0) + 1;
    }
    if (noise > 0) {
      try {
        const adjusted = snapBoxEdges(corners, render(exact));
        const result = measureBox(fitBox(adjusted, fi), 'left', { axis: 'camera', mm: H * 1000 });
        const es = [w, h, d].map((v, k) => 100 * Math.abs(result.size[k] / v - 1));
        snapped.push(...es);
        if (raw) {
          pairedBefore.push(...raw);
          pairedAfter.push(...es);
        }
      } catch (e) {
        if (!(e instanceof Error)) throw e;
      }
    }
  }
  if (noise > 0)
    console.log({
      noise,
      snapAccepted: snapped.length / 3,
      snapP95: percentile(snapped, 0.95),
      pairedCases: pairedAfter.length / 3,
      beforeP95: percentile(pairedBefore, 0.95),
      afterP95: percentile(pairedAfter, 0.95),
    });
  console.log({
    noise,
    count,
    passes,
    fails,
    median: percentile(err, 0.5),
    p95: percentile(err, 0.95),
    rangeP95: percentile(dist, 0.95),
    sensitivity: percentile(sensitivity, 0.5),
  });
}
