import { describe, test, expect } from 'bun:test';
import { createDemoRoomScan } from '../src/engine/demoRoom';
import { applyScale, solveScale } from '../src/spatial/geometry';
import { findPaper, sheetMapping, checkLength, measurePaper } from '../src/spatial/paper';
import { plate, shaft, checkPart, partVolume, partScan, type XY } from '../src/spatial/part';
import { freeCadMacro } from '../src/spatial/freecad';
import { stepFile, scadFile } from '../src/spatial/interchange';
import { serializeRoom, toSolidSTL } from '../src/engine/exporters';
import { setDimensions, solidLitres } from '../src/spatial/solid';

const corners: XY[] = [
  [89, 105],
  [645, 37],
  [722, 885],
  [46, 922],
];
// Use a second projection (3x3 inverse via triangle cross-products) to
// synthesize off-centre, rotated subjects under a mild lighting gradient.
function photo(k: number, theta: number, ring = false) {
  const width = Math.round(760 * k),
    height = Math.round(970 * k);
  const data = new Uint8ClampedArray(width * height * 4);
  const q = corners.map(([x, y]): XY => [x * k, y * k]);
  const line = ([x, y]: XY, [u, v]: XY) => [y - v, u - x, x * v - y * u];
  const [a, b, c, d] = q;
  const L = line(a, d),
    R = line(b, c),
    T = line(a, b),
    B = line(d, c);
  const value = ([l, m, n]: number[], [x, y]: XY) => l * x + m * y + n;
  const vanishing = (p: number[], q: number[]) => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ];
  const dot = (p: number[], q: number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const X = vanishing(T, B),
    Y = vanishing(L, R);
  const scaleX = -dot(R, X) / dot(L, X),
    scaleY = -dot(B, Y) / dot(T, Y);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const pos: XY = [i + 0.5, j + 0.5];
      const l = value(L, pos) * scaleX,
        r = value(R, pos),
        t = value(T, pos) * scaleY,
        s = value(B, pos);
      const x = 210 * (l / (l + r) - 0.5),
        y = 297 * (t / (t + s) - 0.5);
      const X = Math.abs(x * Math.cos(theta) + y * Math.sin(theta)),
        Y = Math.abs(y * Math.cos(theta) - x * Math.sin(theta));
      const dark = ring
        ? Math.hypot(x, y) < 43 && Math.hypot(x, y) > 15
        : X < 70 && Y < 45 && Math.hypot(X - 54, Y - 30) > 5;
      const brightness =
        (Math.abs(x) > 105 || Math.abs(y) > 148.5 ? 30 : dark ? 75 : 217) +
        (j / height) * 22 +
        4 * Math.sin(i * 1.1 + j * 1.4);
      const idx = 4 * (j * width + i);
      data[idx] = data[idx + 1] = data[idx + 2] = brightness;
      data[idx + 3] = 255;
    }
  return { width, height, data };
}
describe('metric paper workplane', () => {
  test('inverse mapping, check ruler and crossed or singular corners', () => {
    const map = sheetMapping(corners);
    expect(checkLength(corners, [210, 297], [map.at(0.2, 0.4), map.at(0.7, 0.4)])).toBeCloseTo(105, 5);
    expect(() => sheetMapping([corners[0], corners[2], corners[1], corners[3]])).toThrow();
    expect(() => sheetMapping(corners.map(() => [42, 42]))).toThrow();
    expect(() => checkLength(corners, [210, 297], [[0, 0], corners[2]])).toThrow();
  });
  for (const [k, t] of [
    [0.5, 0],
    [0.7, 0.31],
    [1, -0.12],
  ])
    test('A4 four-hole plate at ' + k + 'x, rotation ' + t, () => {
      const image = photo(k, t);
      const q = findPaper(image)!;
      expect(q).toHaveLength(4);
      const { part, holes } = measurePaper(image, q, [210, 297]);
      expect(holes.length).toBe(4);
      if (part.kind !== 'plate') throw Error('plate expected');
      expect(part.nx * part.ny).toBe(4);
      for (const [actual, expected] of [
        [part.width, 140],
        [part.length, 90],
        [part.diameter, 10],
        [part.px, 108],
        [part.py, 60],
      ]) {
        expect(Math.abs(actual - expected)).toBeLessThan(0.65);
      }
    });
  test('concentric ring and missing contrast', () => {
    const image = photo(0.65, 0.22, true),
      q = findPaper(image)!;
    const { part } = measurePaper(image, q, [210, 297]);
    if (part.kind !== 'shaft') throw Error('ring expected');
    expect(part.diameter).toBeCloseTo(86, 0);
    expect(part.bore).toBeCloseTo(30, 0);
    image.data.fill(240);
    expect(findPaper(image)).toBeNull();
    expect(() => measurePaper(image, q, [210, 297])).toThrow();
  });
});
describe('uniform calibration', () => {
  test('check sample is held out, all world-space geometry rescales, unmodified source', () => {
    const s = createDemoRoomScan();
    s.structure.center = [1, 2];
    s.structure.floorY = 0.03;
    const refs = [
      { name: 'width', observed: 4600, known: 2300, verify: false },
      { name: 'depth', observed: 3800, known: 1910, verify: true },
    ];
    const out = applyScale(s, refs);
    expect(out.scaleReport!.samples[1].error).toBe(-10);
    expect(out.structure.center).toEqual([0.5, 1]);
    expect(out.structure.floorY).toBe(0.015);
    expect(out.structure.walls[0].start[0]).toBe(s.structure.walls[0].start[0] / 2);
    expect(out.structure.walls[0].thickness).toBe(s.structure.walls[0].thickness / 2);
    expect(out.objects[0].size[1]).toBe(s.objects[0].size[1] / 2);
    expect(out.pointCloud.positions[0]).toBe(s.pointCloud.positions[0] / 2);
    expect(s.structure.width).toBe(4.6);
    refs[1].known = 2550;
    expect(() => applyScale(s, refs)).toThrow();
    expect(() => solveScale([refs[1]])).toThrow();
    refs[1].known = NaN;
    expect(() => solveScale(refs)).toThrow();
  });
  test('multiple fit inputs share a least-squares factor', () => {
    const fit = solveScale([
      { name: 'a', observed: 100, known: 151, verify: false },
      { name: 'b', observed: 200, known: 299.5, verify: false },
    ]);
    expect(fit.factor).toBeCloseTo(1.5, 8);
  });
});
describe('parametric solids', () => {
  for (const [i, p] of [
    plate,
    shaft,
    { ...plate, diameter: 0, radius: 0 },
    { ...shaft, step: 0, bore: 0 },
    { ...plate, nx: 3, ny: 3, px: 34, py: 24 },
  ].entries()) {
    test('watertight mesh and consistent analytic data ' + i, async () => {
      const scan = partScan(p),
        o = scan.objects[0],
        s = o.surface!;
      const ix = s.indices,
        edges = new Set<string>();
      let signed = 0;
      for (let j = 0; j < ix.length; j += 3) {
        const a = ix[j],
          b = ix[j + 1],
          c = ix[j + 2],
          P = s.positions;
        const x = a * 3,
          y = b * 3,
          z = c * 3;
        signed +=
          (P[x] * (P[y + 1] * P[z + 2] - P[z + 1] * P[y + 2]) -
            P[x + 1] * (P[y] * P[z + 2] - P[z] * P[y + 2]) +
            P[x + 2] * (P[y] * P[z + 1] - P[z] * P[y + 1])) /
          6;
        for (const [u, v] of [
          [a, b],
          [b, c],
          [c, a],
        ])
          if (!edges.delete(v + '/' + u)) edges.add(u + '/' + v);
      }
      expect(edges.size).toEqual(0);
      expect(Math.abs((signed * o.size[0] * o.size[1] * o.size[2] * 1e9) / partVolume(p) - 1)).toBeLessThan(
        0.002,
      );
      expect(solidLitres(o)).toBe(partVolume(p) / 1e6);
      expect(JSON.parse(serializeRoom(scan)).objects[0].part).toEqual(p);
      expect((await toSolidSTL(o)).byteLength).toBe(84 + (50 * ix.length) / 3);
      expect(stepFile(p)).toContain('MANIFOLD_SOLID_BREP');
      expect(scadFile(p)).toContain('difference()');
      expect(freeCadMacro(p)).toContain('setExpression');
      expect(() => setDimensions(scan, o.id, [1, 1, 1])).toThrow();
    });
  }
  test('reject self-intersection, invalid counts, oversized holes, zero walls', () => {
    for (const p of [
      { ...plate, nx: 1.5 },
      { ...plate, radius: 40 },
      { ...plate, px: 7 },
      { ...plate, cx: 30 },
      { ...shaft, bore: 30 },
      { ...shaft, step: 88 },
    ])
      expect(() => checkPart(p)).toThrow();
  });
});
