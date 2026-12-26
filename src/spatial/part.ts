import { ShapeUtils, Vector2 } from 'three';
import { normalizeHull } from './geometry';
import type { RoomScanResult, Surface } from '../types';

// All editable dimensions are in mm in a local, right-handed Z-up workplane.
export type Plate = {
  kind: 'plate';
  width: number;
  length: number;
  thickness: number;
  radius: number;
  diameter: number;
  nx: number;
  ny: number;
  px: number;
  py: number;
  cx: number;
  cy: number;
};
export type Shaft = {
  kind: 'shaft';
  diameter: number;
  length: number;
  bore: number;
  step: number;
  end: number;
};
export type Part = Plate | Shaft;
export type XY = [number, number];
export type Segment = { a: XY; b: XY; center?: XY };
export type Loop = Segment[];
export const plate: Plate = {
  kind: 'plate',
  width: 120,
  length: 80,
  thickness: 6,
  radius: 6,
  diameter: 8,
  nx: 2,
  ny: 2,
  px: 94,
  py: 56,
  cx: 0,
  cy: 0,
};
export const shaft: Shaft = { kind: 'shaft', diameter: 48, length: 80, bore: 16, step: 30, end: 28 };
export const partTitle = (p: Part) =>
  p.kind === 'plate' ? '安装板' : p.step ? '阶梯轴' : p.bore ? '轴套' : '圆柱';
export function partDims(p: Part): [number, number, number] {
  return p.kind === 'plate' ? [p.width, p.thickness, p.length] : [p.diameter, p.length, p.diameter];
}
export function holes(p: Plate) {
  const out: XY[] = [];
  if (p.diameter > 0)
    for (let j = 0; j < p.ny; j++)
      for (let i = 0; i < p.nx; i++) {
        out.push([p.cx + (i - (p.nx - 1) / 2) * p.px, p.cy + (j - (p.ny - 1) / 2) * p.py]);
      }
  return out;
}
export function checkPart(p: Part) {
  const keys = Object.keys(p.kind === 'plate' ? plate : shaft);
  for (const k of keys)
    if (k !== 'kind') {
      const v = (p as unknown as Record<string, number>)[k];
      if (!Number.isFinite(v) || Math.abs(v) > 200000 || (!['cx', 'cy'].includes(k) && v < 0))
        throw Error('请输入有效尺寸，最大 200000 mm');
      if (!['cx', 'cy'].includes(k) && v > 0 && v < 0.01) throw Error('非零特征至少 0.01 mm');
    }
  if (partDims(p).some((n) => n < 0.1)) throw Error('外形尺寸至少 0.1 mm');
  if (p.kind === 'shaft') {
    if (p.step && (p.step >= p.length - 0.009 || p.end <= 0 || p.end >= p.diameter - 0.009))
      throw Error('台阶长度须小于总长，小径须小于外径且大于零');
    if (p.bore >= (p.step ? p.end : p.diameter) - 0.009) throw Error('内孔必须小于最细处的外径');
    return;
  }
  if (p.radius * 2 >= Math.min(p.width, p.length) - 0.009) throw Error('圆角须小于短边的一半');
  if (!Number.isInteger(p.nx) || !Number.isInteger(p.ny) || p.nx < 1 || p.ny < 1 || p.nx > 10 || p.ny > 10)
    throw Error('行列数须为 1–10 的整数');
  if (!p.diameter) return;
  if ((p.nx > 1 && p.px <= p.diameter) || (p.ny > 1 && p.py <= p.diameter)) throw Error('孔距须大于孔径');
  for (const [x, y] of holes(p)) {
    const dx = Math.abs(x) - p.width / 2 + p.radius,
      dy = Math.abs(y) - p.length / 2 + p.radius;
    const distance = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(0, Math.max(dx, dy)) - p.radius;
    if (distance + p.diameter / 2 >= -0.01) throw Error('孔超出边界或触及圆角，请减小孔径、孔距或偏移');
  }
}
export function partVolume(p: Part) {
  checkPart(p);
  if (p.kind === 'plate')
    return (
      (p.width * p.length -
        (4 - Math.PI) * p.radius ** 2 -
        (holes(p).length * Math.PI * p.diameter ** 2) / 4) *
      p.thickness
    );
  return (
    (Math.PI / 4) * ((p.length - p.step) * p.diameter ** 2 + p.step * p.end ** 2 - p.length * p.bore ** 2)
  );
}
export function circle(r: number, [x, y]: XY = [0, 0]): Loop {
  const a: XY = [x + r, y],
    b: XY = [x - r, y];
  return [
    { a, b, center: [x, y] },
    { a: b, b: a, center: [x, y] },
  ];
}
export function outer(p: Plate): Loop {
  const w = p.width / 2,
    h = p.length / 2,
    r = p.radius;
  const ends: XY[] = [
    [-w + r, -h],
    [w - r, -h],
    [w, -h + r],
    [w, h - r],
    [w - r, h],
    [-w + r, h],
    [-w, h - r],
    [-w, -h + r],
  ];
  const centers: XY[] = [
    [w - r, -h + r],
    [w - r, h - r],
    [-w + r, h - r],
    [-w + r, -h + r],
  ];
  return ends.flatMap((a, i) =>
    i % 2 ? (r ? [{ a, b: ends[(i + 1) % 8], center: centers[(i - 1) / 2] }] : []) : [{ a, b: ends[i + 1] }],
  );
}
export function sections(p: Part) {
  checkPart(p);
  if (p.kind === 'plate')
    return {
      levels: [{ path: outer(p), z: 0, top: p.thickness }],
      cuts: holes(p).map((q) => circle(p.diameter / 2, q)),
    };
  const levels = [{ path: circle(p.diameter / 2), z: 0, top: p.length - p.step }];
  if (p.step) levels.push({ path: circle(p.end / 2), z: p.length - p.step, top: p.length });
  return { levels, cuts: p.bore ? [circle(p.bore / 2)] : [] };
}
// Closed loops are CCW, arcs run CCW from the first vertex to the next.
function sample(l: Loop) {
  const points: Vector2[] = [];
  for (const { a, b, center: c } of l) {
    points.push(new Vector2(...a));
    if (!c) continue;
    const start = Math.atan2(a[1] - c[1], a[0] - c[0]);
    const span = (Math.atan2(b[1] - c[1], b[0] - c[0]) - start + Math.PI * 2) % (Math.PI * 2);
    const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const n = Math.round((96 * span) / (2 * Math.PI));
    for (let i = 1; i < n; i++)
      points.push(
        new Vector2(c[0] + r * Math.cos(start + (span * i) / n), c[1] + r * Math.sin(start + (span * i) / n)),
      );
  }
  return points;
}
export function partSurface(p: Part): Surface {
  const { levels, cuts } = sections(p);
  const v: number[] = [],
    ix: number[] = [],
    rgb: number[] = [];
  function layer(loop: Loop, z: number, end: number, inside = false) {
    const points = sample(loop),
      n = points.length,
      base = v.length / 3;
    for (const h of [z, end])
      for (const a of points) {
        v.push(a.x, h, -a.y);
        rgb.push(109, 159, 211);
      }
    for (let i = 0; i < n; i++) {
      const a = base + i,
        b = base + ((i + 1) % n);
      if (inside) ix.push(a, b + n, b, a, a + n, b + n);
      else ix.push(a, b, b + n, a, b + n, a + n);
    }
    return { bottom: { points, base }, top: { points, base: base + n } };
  }
  type Ring = ReturnType<typeof layer>['top'];
  function face(out: Ring, holes: Ring[], flip = false) {
    const table = [out, ...holes].flatMap((o) => o.points.map((_, i) => i + o.base));
    const tris = ShapeUtils.triangulateShape(
      out.points,
      holes.map((o) => o.points),
    );
    for (const [a, b, c] of tris) ix.push(table[a], table[flip ? c : b], table[flip ? b : c]);
  }
  const rings = levels.map((l) => layer(l.path, l.z, l.top));
  const inner = cuts.map((c) => layer(c, 0, levels.at(-1)!.top, true));
  face(
    rings[0].bottom,
    inner.map((r) => r.bottom),
    true,
  );
  for (let i = 1; i < rings.length; i++) face(rings[i - 1].top, [rings[i].bottom]);
  face(
    rings.at(-1)!.top,
    inner.map((r) => r.top),
  );
  const { surface } = normalizeHull(
    { p: new Float32Array(v), rgb: new Uint8Array(rgb), ix: new Uint32Array(ix) },
    0,
  );
  surface.source = 'feature';
  return surface;
}
export function partScan(p: Part): RoomScanResult {
  const surface = partSurface(p),
    title = partTitle(p);
  const size = partDims(p).map((a) => a / 1000) as [number, number, number];
  const [width, height, depth] = size;
  const count = surface.positions.length / 3;
  const note =
    p.kind === 'plate'
      ? '矩形草图 → 拉伸 → 圆角 R' +
        p.radius +
        (p.diameter ? ' → 通孔 Ø' + p.diameter + ' × ' + holes(p).length : '')
      : '圆柱 → 旋转' + (p.step ? ' → 台阶' : '') + (p.bore ? ' → 贯通孔 Ø' + p.bore : '');
  return {
    id: 'part-preview',
    title,
    createdAt: Date.now(),
    roomType: '参数零件',
    pipelineMode: '特征建模 · mm',
    summary: note,
    structure: {
      kind: 'object',
      width,
      height,
      depth,
      walls: [],
      floorY: 0,
      center: [0, 0],
      rotationY: 0,
      sizeSource: 'design',
    },
    objects: [
      {
        id: 'part',
        name: title,
        part: { ...p },
        size,
        position: [0, 0, 0],
        rawLabel: 'feature',
        surface,
        rotationY: 0,
        category: 'object',
        confidence: 0,
        supportSurface: 'floor',
        frameFirstSeen: 0,
        note,
      },
    ],
    keyframes: [],
    trajectory: [],
    pointCloud: {
      positions: surface.positions.map((n, i) => n * size[i % 3]),
      colors: surface.colors,
      frameIndices: new Uint16Array(count),
      count,
    },
  };
}
