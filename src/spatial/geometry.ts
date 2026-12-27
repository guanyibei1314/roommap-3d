import { hasUnknownBounds } from '../engine/roomSize';
import type { CameraPose, FittedObject3D, RoomScanResult, RoomStructure, Surface } from '../types';
import { createDefaultRoomStructure, unprojectPoint } from '../engine/roomFitter';

type XYZ = [number, number, number];
export type HullResult = { p: Float32Array; rgb: Uint8Array; ix: Uint32Array };

// Object vertices stay in the local unit box. The instance owns scale, yaw & placement.
export function normalizeHull({ p, rgb, ix }: HullResult, views: number) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  p.forEach((v, i) => {
    const k = i % 3;
    min[k] = Math.min(v, min[k]);
    max[k] = Math.max(v, max[k]);
  });
  const extent = max.map((v, i) => v - min[i]);
  if (!ix.length || extent.some((v) => !(v > 0))) throw Error('轮廓没有形成实体，请检查拍摄方向');
  const positions = p.map((v, i) => (v - min[i % 3]) / extent[i % 3] - (i % 3 === 1 ? 0 : 0.5));
  const surface: Surface = {
    positions,
    colors: Float32Array.from(rgb, (v) => v / 255),
    indices: ix,
    source: 'silhouette',
    views,
  };
  return { surface, extent };
}

export function hullScan(
  hull: HullResult,
  views: number,
  height: number,
  title: string,
  demo = false,
): RoomScanResult {
  const { surface, extent } = normalizeHull(hull, views);
  const size = extent.map((n) => +((n * height) / extent[1]).toFixed(4)) as XYZ;
  const [width, h, depth] = size;
  const structure: RoomStructure = {
    width,
    height: h,
    depth,
    center: [0, 0],
    floorY: 0,
    rotationY: 0,
    walls: [],
    kind: 'object',
    sizeSource: 'silhouette',
    depthObserved: true,
  };
  const obj: FittedObject3D = {
    id: 'hull',
    name: title,
    rawLabel: 'silhouette',
    category: 'object',
    supportSurface: 'floor',
    confidence: 1,
    position: [0, 0, 0],
    size,
    rotationY: 0,
    frameFirstSeen: 0,
    surface,
    note: '多角度外轮廓，凹陷和遮挡区域可能失真',
  };
  const positions = surface.positions.map((v, i) => v * size[i % 3]),
    count = positions.length / 3;
  return {
    id: 'hull-' + Date.now(),
    title,
    createdAt: Date.now(),
    isDemo: demo,
    roomType: '物体建模',
    pipelineMode: 'SpatialLab · 多角度轮廓交集',
    structure,
    objects: [obj],
    trajectory: [],
    keyframes: [],
    pointCloud: { positions, colors: surface.colors, frameIndices: new Uint16Array(count), count },
    summary:
      (demo ? '合成示例 · ' : '') +
      views +
      ' 张轮廓，' +
      hull.ix.length / 3 +
      ' 个三角面。按输入高度推算宽深，可用实测值校准。',
  };
}

export function attachHull(scan: RoomScanResult, id: string, surface: Surface, size?: XYZ): RoomScanResult {
  if (!scan.objects.some((o) => o.id === id)) throw Error('未找到目标');
  if (scan.objects.find((o) => o.id === id)?.part) throw Error('参数零件请使用编辑特征');
  // Preserve the original observations & scan. Replace only the selected model.
  return {
    ...scan,
    id: 'detail-' + Date.now(),
    createdAt: Date.now(),
    isDemo: false,
    title: scan.title + ' · 精修',
    objects: scan.objects.map((o) =>
      o.id === id
        ? {
            ...o,
            surface,
            size: size ?? o.size,
            manualPoint: false,
            note: size ? '底部中心位于手动标记点，按输入高度估算' : '已按原位置和尺寸替换为多角度外形',
          }
        : o,
    ),
  };
}

export interface DepthView {
  depthMap: Float32Array;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  pose: CameraPose;
  aspect: number;
  image?: string;
  tracked?: boolean;
}

// Triangulate only neighbours in the same depth image. Never bridge disjoint depth layers.
// Keep at most 12 balanced views. Reject near-duplicate triangles in world coordinates.
export function buildSurfaces(
  frames: DepthView[],
  structure: RoomStructure,
  rotation = 0,
  cx = 0,
  cz = 0,
): Surface[] {
  const result: Surface[] = [];
  const cos = Math.cos(rotation),
    sin = Math.sin(rotation),
    occupied = new Set<number>();
  const n = Math.min(12, frames.length);
  for (let j = 0; j < n; j++) {
    const frame = frames[Math.round((j * (frames.length - 1)) / Math.max(n - 1, 1))];
    const { width: w, height: h, pose, aspect, depthMap, rgba } = frame;
    const step = Math.max(1, Math.ceil(Math.sqrt((w * h * n) / 145000)));
    const p: number[] = [],
      colors: number[] = [],
      uv: number[] = [],
      ix: number[] = [];
    const ids = new Int32Array(w * h).fill(-1);
    const z = new Float32Array(w * h);
    for (let y = 0; y < h; y += step)
      for (let x = 0; x < w; x += step) {
        const k = y * w + x,
          d = depthMap[k];
        if (!(d > 0.16 && d < 12)) continue;
        const u = (x + 0.5) / w,
          v = (y + 0.5) / h;
        const [a, Y, b] = unprojectPoint(u, v, d, pose, aspect);
        const X = a * cos - b * sin - cx,
          Z = a * sin + b * cos - cz;
        if (
          Math.abs(X) > structure.width / 2 + 0.25 ||
          Math.abs(Z) > structure.depth / 2 + 0.25 ||
          Y < -0.05 ||
          Y > structure.height - 0.04
        )
          continue;
        ids[k] = p.length / 3;
        z[k] = d;
        p.push(X, Math.max(0, Y), Z);
        uv.push(u, 1 - v);
        colors.push(rgba[k * 4] / 255, rgba[k * 4 + 1] / 255, rgba[k * 4 + 2] / 255);
      }
    const fresh = new Set<number>();
    function face(a: number, b: number, c: number) {
      if (ids[a] < 0 || ids[b] < 0 || ids[c] < 0) return;
      const near = Math.min(z[a], z[b], z[c]);
      if (Math.max(z[a], z[b], z[c]) - near > Math.max(0.045, 0.052 * near)) return;
      const A = ids[a] * 3,
        B = ids[b] * 3,
        C = ids[c] * 3;
      const mid = (i: number) => Math.round((p[A + i] + p[B + i] + p[C + i]) / 0.054);
      const key = mid(0) + 16384 * mid(1) + 268435456 * mid(2);
      if (occupied.has(key)) return;
      fresh.add(key);
      ix.push(ids[a], ids[b], ids[c]);
    }
    for (let y = step; y < h; y += step)
      for (let x = step; x < w; x += step) {
        const d = y * w + x,
          c = d - step,
          b = d - step * w,
          a = b - step;
        if (Math.abs(z[a] - z[d]) < Math.abs(z[b] - z[c])) {
          face(a, c, d);
          face(a, d, b);
        } else {
          face(a, c, b);
          face(b, c, d);
        }
      }
    if (ix.length < 30) continue;
    fresh.forEach((k) => occupied.add(k));
    const patch: Surface = {
      positions: new Float32Array(p),
      colors: new Float32Array(colors),
      indices: new Uint32Array(ix),
      source: frame.tracked ? 'multiview' : 'depth',
      views: 1,
    };
    if (frame.image?.startsWith('data:image/jpeg;base64,')) {
      patch.texture = frame.image;
      patch.uv = new Float32Array(uv);
    }
    result.push(patch);
  }
  return result;
}

// Walk scans observe a volume, not wall positions. Size the viewport from robust depth
// percentiles and include every camera. The very same transform is used for objects and GLB.
export function walkBounds(frames: Pick<DepthView, 'pose' | 'depthMap' | 'width' | 'height' | 'aspect'>[]) {
  const x: number[] = [],
    z: number[] = [],
    y: number[] = [];
  let left = 0,
    right = 0,
    front = 0,
    back = 0;
  for (const { pose, depthMap, width, height, aspect } of frames) {
    left = Math.min(left, pose.position[0]);
    right = Math.max(right, pose.position[0]);
    front = Math.min(front, pose.position[2]);
    back = Math.max(back, pose.position[2]);
    const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 850)));
    for (let j = 0; j < height; j += step)
      for (let i = 0; i < width; i += step) {
        const d = depthMap[j * width + i];
        if (!(d > 0.16 && d < 12)) continue;
        const pt = unprojectPoint((i + 0.5) / width, (j + 0.5) / height, d, pose, aspect);
        if (pt[1] < -0.05 || pt[1] > 8) continue;
        x.push(pt[0]);
        z.push(pt[2]);
        y.push(pt[1]);
      }
  }
  for (const values of [x, y, z]) values.sort((a, b) => a - b);
  const near = Math.floor(x.length * 0.015),
    far = x.length - near - 1;
  const box = {
    minX: Math.min(left - 0.5, (x[near] ?? 0) - 0.15),
    maxX: Math.max(right + 0.5, (x[far] ?? 0) + 0.15),
    minZ: Math.min(front - 0.5, (z[near] ?? 0) - 0.15),
    maxZ: Math.max(back + 0.5, (z[far] ?? 0) + 0.15),
    height: Math.max(2, (y[far] ?? 2.5) + 0.2),
    rotation: 0,
  };
  const structure = createDefaultRoomStructure(box.maxX - box.minX, box.maxZ - box.minZ, box.height);
  structure.sizeSource = 'tracking';
  structure.walls = [];
  return { structure, box };
}

/** Uniform two-point scale does not snap observations to an assumed floor plan. */
export function calibrateReference(scan: RoomScanResult, observed: number, actual: number): RoomScanResult {
  if (scan.objects.some((o) => o.part)) throw Error('参数零件请通过编辑特征修改尺寸');
  const k = actual / observed;
  if (!Number.isFinite(k) || k <= 0 || observed < 0.001 || actual <= 0) throw Error('参考间距无效');
  const scale = (v: XYZ) => v.map((n) => n * k) as XYZ;
  const s = scan.structure;
  const structure: RoomStructure = {
    ...s,
    center: [s.center[0] * k, s.center[1] * k],
    floorY: s.floorY * k,
    boundsUnknown: hasUnknownBounds(scan) || undefined,
    walls: hasUnknownBounds(scan) ? [] : s.walls.map((w) => ({
      ...w,
      start: [w.start[0] * k, w.start[1] * k],
      end: [w.end[0] * k, w.end[1] * k],
      height: w.height * k,
      thickness: w.thickness * k,
    })),
    width: s.width * k,
    depth: s.depth * k,
    height: s.height * k,
    sizeErrorPct: undefined,
    sizeSource: 'reference',
  };
  return {
    ...scan,
    id: 'scaled-' + Date.now(),
    title: scan.title + ' · 标定',
    createdAt: Date.now(),
    structure,
    trajectory: scan.trajectory.map((p) => ({ ...p, position: scale(p.position) })),
    pointCloud: { ...scan.pointCloud, positions: scan.pointCloud.positions.map((v) => v * k) },
    objects: scan.objects.map((o) => ({
      ...o,
      // A new global scale invalidates the original absolute length check.
      boxReading: Math.abs(k-1)<1e-8 ? o.boxReading : undefined,
      size: scale(o.size),
      position: scale(o.position),
      distanceM: o.distanceM === undefined ? undefined : o.distanceM * k,
    })),
    surfaces: scan.surfaces?.map((s) => ({ ...s, positions: s.positions.map((v) => v * k) })),
    pipelineMode: scan.pipelineMode.split(' · 等比标定')[0] + ' · 等比标定',
    scaleReport: {
      factor: k,
      samples: [
        { name: '两点间距', observed: observed * 1000, known: actual * 1000, verify: false, error: 0 },
      ],
    },
  };
}

// Minimise squared length residuals. Check dimensions never participate in the fit.
export type KnownLength = { name: string; observed: number; known: number; verify: boolean };
export function solveScale(samples: KnownLength[]) {
  if (samples.some((s) => ![s.known, s.observed].every((n) => Number.isFinite(n) && n >= 1 && n <= 200000)))
    throw Error('参考距离应在 1–200000 mm 之间');
  const fit = samples.filter((s) => !s.verify);
  if (!fit.length) throw Error('请至少指定一个标定尺寸');
  const factor =
    fit.reduce((a, s) => a + s.observed * s.known, 0) / fit.reduce((a, s) => a + s.observed ** 2, 0);
  if (factor < 0.01 || factor > 100) throw Error('比例偏差过大，请检查毫米单位');
  return { factor, samples: samples.map((s) => ({ ...s, error: s.observed * factor - s.known })) };
}
export function applyScale(scan: RoomScanResult, samples: KnownLength[]) {
  const report = solveScale(samples);
  if (report.samples.some((s) => Math.abs(s.error) > s.known * 0.05 + 1e-7))
    throw Error('参考尺寸相互冲突，偏差超过 5%，暂不应用');
  const result = calibrateReference(scan, 1, report.factor);
  result.scaleReport = report;
  return result;
}
