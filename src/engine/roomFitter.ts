import type {
  CameraPose,
  FittedObject3D,
  ObjectCategory,
  ObjectPlacement,
  RoomStructure,
  RoomWall,
  ScanSettings,
} from '../types';
import { VoxelPointCloud } from './voxelCloud';
import {
  ASSUMED_ROOM,
  solveRoomBox,
  type DepthFrame,
  type RoomSolution,
} from './roomSolver';
import type { ResizableScan } from './roomSize';
import { computeDepthEdgeMask } from './visionAI';

/** Distance of the middle of a door or window from the wall's centre line. */
const OPENING_INSET = 0.085;
const WALL_INSET = 0.11; // 0.07m wall half-thickness + 0.04m interior gap

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function unprojectPoint(
  uNorm: number,
  vNorm: number,
  depthM: number,
  pose: CameraPose,
  aspect: number
): [number, number, number] {
  const fovRad = (pose.fovDeg * Math.PI) / 180;
  const tanHalfY = Math.tan(fovRad / 2);
  const tanHalfX = tanHalfY * aspect;

  const cx = (uNorm - 0.5) * 2 * tanHalfX * depthM;
  const cy = (0.5 - vNorm) * 2 * tanHalfY * depthM;
  const cz = -depthM;

  const cosP = Math.cos(pose.pitch);
  const sinP = Math.sin(pose.pitch);
  const py = cy * cosP - cz * sinP;
  const pz = cy * sinP + cz * cosP;

  const cosY = Math.cos(pose.yaw);
  const sinY = Math.sin(pose.yaw);
  const wx = cx * cosY + pz * sinY + pose.position[0];
  const wy = py + pose.position[1];
  const wz = -cx * sinY + pz * cosY + pose.position[2];

  return [wx, wy, wz];
}

export function getMedianDepthInBox(
  depth: Float32Array,
  dw: number,
  dh: number,
  box: { x: number; y: number; w: number; h: number }
): number {
  const x0 = Math.max(0, Math.floor((box.x + box.w * 0.22) * dw));
  const x1 = Math.min(dw - 1, Math.ceil((box.x + box.w * 0.78) * dw));
  const y0 = Math.max(0, Math.floor((box.y + box.h * 0.22) * dh));
  const y1 = Math.min(dh - 1, Math.ceil((box.y + box.h * 0.78) * dh));

  const samples: number[] = [];
  for (let y = y0; y <= y1; y += 2) {
    for (let x = x0; x <= x1; x += 2) {
      const v = depth[y * dw + x];
      if (Number.isFinite(v) && v >= 0.45 && v <= 6.0) {
        samples.push(v);
      }
    }
  }
  if (samples.length === 0) return 2.2;
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length * 0.45)];
}

export const DEFAULT_DIMS: Record<ObjectCategory, [number, number, number]> = {
  bed: [1.65, 0.56, 2.0],
  desk: [1.35, 0.75, 0.68],
  table: [0.68, 0.56, 0.56],
  chair: [0.58, 0.94, 0.58],
  sofa: [1.8, 0.82, 0.85],
  wardrobe: [1.32, 2.02, 0.56],
  shelf: [0.95, 1.65, 0.38],
  cabinet: [1.2, 0.75, 0.42],
  fridge: [0.7, 1.75, 0.68],
  washer: [0.6, 0.86, 0.58],
  ac: [0.88, 0.3, 0.22],
  tv: [0.95, 0.58, 0.14],
  monitor: [0.6, 0.42, 0.15],
  laptop: [0.34, 0.22, 0.24],
  lamp: [0.22, 0.42, 0.22],
  plant: [0.42, 0.85, 0.42],
  small_item: [0.26, 0.24, 0.24],
  nightstand: [0.48, 0.52, 0.44],
  appliance: [0.34, 0.52, 0.32],
  trash_bin: [0.26, 0.36, 0.26],
  luggage: [0.44, 0.66, 0.28],
  fan: [0.38, 1.15, 0.38],
  door: [0.9, 2.08, 0.09],
  window: [1.45, 1.28, 0.1],
  building: [10, 6, 8],
  vehicle: [4.5, 1.5, 1.8],
  object: [1, 1, 1],
};

/** Largest plausible width and height relative to the default, where things of one kind vary a lot. */
const SIZE_VARIETY: Partial<Record<ObjectCategory, { width: number; height: number }>> = {
  table: { width: 2.4, height: 1.3 },
  cabinet: { width: 2, height: 1.9 },
  plant: { width: 2, height: 2 },
  // From a rice cooker to a water dispenser
  appliance: { width: 2, height: 3 },
  trash_bin: { width: 1.6, height: 1.9 },
  door: { width: 2.8, height: 1.15 },
  window: { width: 3, height: 2 },
  // Anything from a mug to a stroller
  small_item: { width: 2.4, height: 4 },
};

export function maxWidth(category: ObjectCategory): number {
  return DEFAULT_DIMS[category][0] * (SIZE_VARIETY[category]?.width ?? 1.4);
}

export function maxHeight(category: ObjectCategory): number {
  return DEFAULT_DIMS[category][1] * (SIZE_VARIETY[category]?.height ?? 1.3);
}

/** How much the measured size counts against the typical one. */
export function trustInMeasuredSize(category: ObjectCategory): { width: number; height: number } {
  return SIZE_VARIETY[category] && category !== 'table'
    ? { width: 0.75, height: 0.75 }
    : { width: 0.6, height: 0.35 };
}

export function isStandingAirConditioner(name: string): boolean {
  return /立式|柜机|柜式/.test(name);
}

const WALL_BACKED_CATS = new Set<ObjectCategory>([
  'bed',
  'desk',
  'nightstand',
  'wardrobe',
  'shelf',
  'cabinet',
  'fridge',
  'washer',
  'ac',
  'sofa',
  'tv',
]);

// Hard filter blocking architectural / wall-mounted / floor-covering items from spawning as 3D boxes
const ARCH_IGNORE_RE =
  /窗帘|百叶窗|纱窗|窗台|墙面|墙壁|白墙|天花板|吊顶|顶棚|地板|木地板|地砖|装饰画|挂画|壁画|油画|画框|相框|海报|地毯|踢脚线|curtain|blinds|wall|floor|ceiling|painting|poster|artwork|picture frame|rug|carpet/i;
const ARCH_SHORT_RE = /^(?:柜门|墙|frame)$/i;

export function isIgnoredArchitecturalFeature(name: string, rawLabel?: string): boolean {
  const n = (name || '').trim();
  const r = (rawLabel || '').trim();
  if (!n && !r) return true;
  // Never block cabinets/wardrobes like "双门衣柜"
  const isCabinet = /柜/.test(n);
  if (!isCabinet && (ARCH_IGNORE_RE.test(n) || ARCH_SHORT_RE.test(n))) return true;
  if (!isCabinet && r && (ARCH_IGNORE_RE.test(r) || ARCH_SHORT_RE.test(r))) return true;
  return false;
}

export function isValidObjectCategory(val: unknown): val is ObjectCategory {
  return typeof val === 'string' && Object.prototype.hasOwnProperty.call(DEFAULT_DIMS, val);
}

export function isValidPlacement(val: unknown): val is ObjectPlacement {
  return val === 'against_wall' || val === 'corner' || val === 'center' || val === 'on_surface' || val === 'on_wall';
}

/** Doors and windows are part of a wall; nothing stands in the room there. */
export function isWallOpening(category: ObjectCategory): boolean {
  return category === 'door' || category === 'window';
}

export function isTabletopCategory(cat: ObjectCategory): boolean {
  return cat === 'monitor' || cat === 'laptop' || cat === 'lamp' || cat === 'small_item';
}

/**
 * Enforces category & realistic physical dimensions for named furniture items
 * (e.g. "床头柜" stays compact table height 0.42–0.62m, "落地灯" stands on floor at 1.45–1.78m).
 */
export function normalizeObjectCategoryAndSize(obj: FittedObject3D): FittedObject3D {
  const name = obj.name || '';
  if (/床头柜/.test(name)) {
    obj.category = 'nightstand';
    obj.supportSurface = 'floor';
    obj.placement = obj.placement || 'against_wall';
    obj.size = [
      Number(clamp(obj.size[0], 0.38, 0.56).toFixed(2)),
      Number(clamp(obj.size[1], 0.44, 0.62).toFixed(2)),
      Number(clamp(obj.size[2], 0.36, 0.5).toFixed(2)),
    ];
    return obj;
  }
  if (/落地灯/.test(name)) {
    obj.category = 'lamp';
    obj.supportSurface = 'floor';
    obj.placement = 'corner';
    obj.position[1] = 0;
    obj.size = [
      Number(clamp(obj.size[0], 0.28, 0.42).toFixed(2)),
      Number(clamp(obj.size[1], 1.45, 1.78).toFixed(2)),
      Number(clamp(obj.size[2], 0.28, 0.42).toFixed(2)),
    ];
    return obj;
  }
  if (/台灯/.test(name)) {
    obj.category = 'lamp';
    obj.supportSurface = 'tabletop';
    obj.placement = 'on_surface';
    obj.size = [
      Number(clamp(obj.size[0], 0.18, 0.3).toFixed(2)),
      Number(clamp(obj.size[1], 0.32, 0.5).toFixed(2)),
      Number(clamp(obj.size[2], 0.18, 0.3).toFixed(2)),
    ];
    return obj;
  }

  if (isWallOpening(obj.category)) {
    const isDoor = obj.category === 'door';
    obj.supportSurface = 'wall';
    obj.placement = 'on_wall';
    obj.size = [
      Number(clamp(obj.size[0], isDoor ? 0.7 : 0.4, isDoor ? 2.5 : 4.4).toFixed(2)),
      Number(clamp(obj.size[1], isDoor ? 1.9 : 0.4, isDoor ? 2.4 : 2.6).toFixed(2)),
      DEFAULT_DIMS[obj.category][2],
    ];
    return obj;
  }

  if (obj.category === 'ac') {
    const standing = isStandingAirConditioner(name);
    obj.supportSurface = standing ? 'floor' : 'wall';
    obj.placement = standing ? obj.placement : 'against_wall';
    obj.size = standing ? [0.42, 1.78, 0.4] : [Number(clamp(obj.size[0], 0.75, 1.15).toFixed(2)), 0.3, 0.22];
    return obj;
  }

  const def = DEFAULT_DIMS[obj.category];
  obj.size = [
    Number(clamp(obj.size[0], def[0] * 0.65, maxWidth(obj.category)).toFixed(2)),
    Number(clamp(obj.size[1], def[1] * 0.5, maxHeight(obj.category)).toFixed(2)),
    Number(clamp(obj.size[2], def[2] * 0.65, def[2] * 1.35).toFixed(2)),
  ];
  return obj;
}

export interface VlmSpatialHints {
  distanceM?: number;
  placement?: ObjectPlacement;
  estWidthM?: number;
  estDepthM?: number;
  estHeightM?: number;
}

export function parseVlmSpatialHints(item: Record<string, unknown>): VlmSpatialHints {
  const hints: VlmSpatialHints = {};
  const d = Number(item.distanceM);
  if (Number.isFinite(d) && d >= 0.5 && d <= 6.8) hints.distanceM = Number(d.toFixed(2));
  if (isValidPlacement(item.placement)) hints.placement = item.placement;
  const w = Number(item.estWidthM);
  if (Number.isFinite(w) && w >= 0.12 && w <= 3.2) hints.estWidthM = Number(w.toFixed(2));
  const dp = Number(item.estDepthM);
  if (Number.isFinite(dp) && dp >= 0.12 && dp <= 3.2) hints.estDepthM = Number(dp.toFixed(2));
  const h = Number(item.estHeightM);
  if (Number.isFinite(h) && h >= 0.12 && h <= 3.2) hints.estHeightM = Number(h.toFixed(2));
  return hints;
}

export function quantile(arr: number[], q: number): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1))));
  return sorted[idx];
}

export function buildRoomWalls(width: number, depth: number, height: number): RoomWall[] {
  const halfW = width / 2;
  const halfD = depth / 2;
  return [
    { id: 'w-north', start: [-halfW, -halfD], end: [halfW, -halfD], height, thickness: 0.14 },
    { id: 'w-east', start: [halfW, -halfD], end: [halfW, halfD], height, thickness: 0.14 },
    { id: 'w-south', start: [halfW, halfD], end: [-halfW, halfD], height, thickness: 0.14 },
    { id: 'w-west', start: [-halfW, halfD], end: [-halfW, -halfD], height, thickness: 0.14 },
  ];
}

export function createDefaultRoomStructure(width = 4.2, depth = 3.6, height = 2.7): RoomStructure {
  const w = Number(width.toFixed(2));
  const d = Number(depth.toFixed(2));
  const h = Number(height.toFixed(2));
  return {
    width: w,
    depth: d,
    height: h,
    floorY: 0,
    center: [0, 0],
    rotationY: 0,
    walls: buildRoomWalls(w, d, h),
    sizeSource: 'assumed',
  };
}

/** Above this the box model does not describe the images (wrong poses, not a box-shaped room...). */
const MAX_SOLVER_COST = 0.5;
const MIN_ERROR_PCT = 15;

export interface MeasuredRoom {
  solution: RoomSolution;
  structure: RoomStructure;
}

/** Measures the room from raw depth-network output, or returns `null` if that is not possible. */
export function measureRoom(
  frames: DepthFrame[],
  scanMotion: ScanSettings['scanMotion']
): MeasuredRoom | null {
  // Walking scans have no real position tracking, so their poses cannot be trusted for this
  if (scanMotion !== 'pan360') return null;
  return acceptRoomSolution(solveRoomBox(frames));
}

/** Turns a solver result into a room, or `null` if it is not trustworthy. */
export function acceptRoomSolution(solution: RoomSolution | null): MeasuredRoom | null {
  if (!solution || solution.cost > MAX_SOLVER_COST) return null;
  const { box } = solution;
  const structure = createDefaultRoomStructure(
    box.maxX - box.minX,
    box.maxZ - box.minZ,
    solution.heightObserved ? box.height : ASSUMED_ROOM.box.height
  );
  structure.sizeSource = 'depth';
  structure.heightMeasured = solution.heightObserved;
  structure.sizeErrorPct = Math.round(
    Math.max(MIN_ERROR_PCT, solution.scaleUncertainty * 100, 15 + (solution.cost - 0.35) * 100)
  );
  return { solution, structure };
}

/** Ceiling points are left out so the room can be viewed from above. */
export function visibleTopY(ceilingY: number): number {
  return ceilingY - 0.06;
}

/** Unprojects a depth map into the voxel grid, skipping depth edges. */
export function fuseDepthFrame(
  cloud: VoxelPointCloud,
  frame: {
    depthMap: Float32Array;
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    pose: CameraPose;
    aspect: number;
    frameIdx: number;
  },
  options: { stride: number; weight: number; topY: number }
): void {
  const { depthMap, rgba, width, height, pose, aspect } = frame;
  const { stride, weight, topY } = options;
  const edgeMask = computeDepthEdgeMask(depthMap, width, height, 0.14);
  const frameIdx = Math.min(65535, frame.frameIdx);
  for (let y = Math.max(2, Math.floor(height * 0.08)); y < height - 2; y += stride) {
    for (let x = 2; x < width - 2; x += stride) {
      const idx = y * width + x;
      if (edgeMask[idx] === 1) continue;
      const d = depthMap[idx];
      if (d < 0.5 || d > 11) continue;
      const [wx, wy, wz] = unprojectPoint((x + 0.5) / width, (y + 0.5) / height, d, pose, aspect);
      if (wy < -0.05 || wy > topY) continue;
      const c = idx * 4;
      cloud.addPoint(
        wx,
        Math.max(0, wy),
        wz,
        rgba[c] / 255,
        rgba[c + 1] / 255,
        rgba[c + 2] / 255,
        frameIdx,
        weight
      );
    }
  }
}

/**
 * Stretches a finished scan to the given room size. Furniture keeps its own size (it comes from
 * typical dimensions, not from the room scale) and is re-snapped to the walls.
 */
export function resizeScan<T extends ResizableScan>(
  scan: T,
  size: { width?: number; depth?: number; height?: number },
  sizeSource: NonNullable<RoomStructure['sizeSource']>
): T {
  const old = scan.structure;
  const structure = createDefaultRoomStructure(
    size.width ?? old.width,
    size.depth ?? old.depth,
    size.height ?? old.height
  );
  const isObject = old.kind === 'object';
  if (isObject) Object.assign(structure, { kind: 'object', walls: [], depthObserved: true });
  structure.sizeSource = sizeSource;
  structure.heightMeasured = size.height !== undefined || old.heightMeasured;
  const sx = structure.width / old.width;
  const sy = structure.height / old.height;
  const sz = structure.depth / old.depth;

  const positions = new Float32Array(scan.pointCloud.positions);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] *= sx;
    positions[i + 1] *= sy;
    positions[i + 2] *= sz;
  }
  const moved = scan.objects.map((o) => ({
    ...o,
    position: [o.position[0] * sx, o.position[1], o.position[2] * sz] as [number, number, number],
    // The size of a room says nothing about its furniture, but here it is the thing itself
    size: (isObject
      ? [o.size[0] * sx, o.size[1] * sy, o.size[2] * sz].map((v) => Number(v.toFixed(2)))
      : [...o.size]) as [number, number, number],
    distanceM:
      typeof o.distanceM === 'number'
        ? Number((o.distanceM * Math.sqrt(sx * sz)).toFixed(2))
        : undefined,
  }));
  return {
    ...scan,
    structure,
    pointCloud: { ...scan.pointCloud, positions },
    trajectory: scan.trajectory.map((p) => ({
      ...p,
      position: [p.position[0] * sx, p.position[1], p.position[2] * sz] as [number, number, number],
    })),
    objects: isObject ? moved : refineRoomLayout(moved, structure),
  };
}

/** Applies a vision model's guess of the floor size, if it made one. */
export function applyVlmRoomHint<T extends ResizableScan>(
  scan: T,
  hint: { width?: number; depth?: number }
): T {
  if (scan.structure.sizeSource !== 'assumed' || (!hint.width && !hint.depth)) return scan;
  return resizeScan(scan, hint, 'vlm');
}

export function parseVlmRoomHint(data: any): { width?: number; depth?: number } {
  const valid = (v: unknown) => {
    const n = Number(v);
    return n >= 2 && n <= 9 ? n : undefined;
  };
  return { width: valid(data?.estRoomWidthM), depth: valid(data?.estRoomDepthM) };
}

function getWorldHalfExtents(obj: FittedObject3D): [number, number] {
  const c = Math.abs(Math.cos(obj.rotationY));
  const s = Math.abs(Math.sin(obj.rotationY));
  const hx = (obj.size[0] * c + obj.size[2] * s) * 0.5;
  const hz = (obj.size[0] * s + obj.size[2] * c) * 0.5;
  return [hx, hz];
}

/**
 * Strictly clamps an object's true rotated footprint inside the inner wall faces (`WALL_INSET = 0.11m`).
 */
export function clampObjectToRoom(obj: FittedObject3D, structure: RoomStructure): FittedObject3D {
  const halfW = structure.width / 2;
  const halfD = structure.depth / 2;
  const [hx, hz] = getWorldHalfExtents(obj);
  const maxX = Math.max(0, halfW - hx - WALL_INSET);
  const maxZ = Math.max(0, halfD - hz - WALL_INSET);
  obj.position[0] = Number(clamp(obj.position[0], -maxX, maxX).toFixed(2));
  obj.position[2] = Number(clamp(obj.position[2], -maxZ, maxZ).toFixed(2));
  return obj;
}

type WallSide = 'north' | 'south' | 'east' | 'west';

/** Moves sorted intervals apart so that they fit side by side on a surface, as little as possible. */
function spreadAlong(centres: number[], widths: number[], total: number): number[] {
  const used = widths.reduce((sum, w) => sum + w, 0);
  // Too full: shrink the slots so that everything still gets its own place
  const slots = widths.map((w) => (used > total ? (w * total) / used : w));
  const out: number[] = [];
  let edge = -total / 2;
  centres.forEach((c, i) => {
    out.push(Math.max(c, edge + slots[i] / 2));
    edge = out[i] + slots[i] / 2;
  });
  edge = total / 2;
  for (let i = out.length - 1; i >= 0; i--) {
    out[i] = Math.min(out[i], edge - slots[i] / 2);
    edge = out[i] - slots[i] / 2;
  }
  return out;
}

export function snapTabletopObjects(objects: FittedObject3D[]): void {
  const surfaces = objects.filter(
    (o) =>
      o.category === 'desk' ||
      o.category === 'table' ||
      o.category === 'nightstand' ||
      (o.category === 'cabinet' && o.size[1] < 1.3)
  );
  if (surfaces.length === 0) return;

  const grouped = new Map<FittedObject3D, FittedObject3D[]>();

  for (const obj of objects) {
    // Floor lamps ("落地灯") stay on the floor!
    if (obj.category === 'lamp' && obj.supportSurface === 'floor') continue;
    const isTop =
      obj.supportSurface === 'tabletop' ||
      obj.placement === 'on_surface' ||
      isTabletopCategory(obj.category);
    if (!isTop || obj.supportSurface === 'wall') continue;

    let nearest: FittedObject3D | null = null;
    let minDist = Infinity;
    for (const s of surfaces) {
      const d = Math.hypot(s.position[0] - obj.position[0], s.position[2] - obj.position[2]);
      if (d < minDist) {
        minDist = d;
        nearest = s;
      }
    }

    const maxReach = obj.placement === 'on_surface' ? 2.4 : 1.55;
    if (nearest && minDist < maxReach) {
      obj.supportSurface = 'tabletop';
      const list = grouped.get(nearest) || [];
      list.push(obj);
      grouped.set(nearest, list);
    } else if (obj.category === 'small_item' && obj.placement !== 'on_surface') {
      // Nothing to stand on nearby, e.g. a suitcase
      obj.supportSurface = 'floor';
      obj.position[1] = 0;
    }
  }

  for (const [surface, items] of grouped.entries()) {
    const cos = Math.cos(surface.rotationY);
    const sin = Math.sin(surface.rotationY);
    const sw = surface.size[0];
    const sd = surface.size[2];
    const topY = Number(surface.size[1].toFixed(2));

    // Keep the order and rough place in which things were seen along the surface
    const along = (o: FittedObject3D) =>
      (o.position[0] - surface.position[0]) * cos - (o.position[2] - surface.position[2]) * sin;
    const lateral = new Map(items.map((o) => [o, along(o)]));
    items.sort((a, b) => lateral.get(a)! - lateral.get(b)!);
    const offsets = spreadAlong(
      items.map((o) => lateral.get(o)!),
      items.map((o) => o.size[0]),
      sw
    );

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const lx = offsets[i];
      const lz =
        item.category === 'monitor'
          ? -sd * 0.24
          : item.category === 'lamp'
            ? -sd * 0.22
            : item.category === 'laptop'
              ? sd * 0.08
              : 0;

      const wx = surface.position[0] + lx * cos + lz * sin;
      const wz = surface.position[2] - lx * sin + lz * cos;
      item.position[0] = Number(wx.toFixed(2));
      item.position[1] = topY;
      item.position[2] = Number(wz.toFixed(2));
      item.rotationY = surface.rotationY;
    }
  }
}

/** Sets a door or window into the wall it faces away from. */
function mountOpening(obj: FittedObject3D, { width, depth, height }: RoomStructure): void {
  const [nx, nz] = [Math.sin(obj.rotationY), Math.cos(obj.rotationY)];
  const onNorthSouth = Math.abs(nz) >= Math.abs(nx);
  const [length, reach] = onNorthSouth ? [width, depth / 2] : [depth, width / 2];
  const [along, across] = onNorthSouth ? [0, 2] : [2, 0];
  obj.size[0] = Number(Math.min(obj.size[0], length - 0.3).toFixed(2));
  obj.size[1] = Number(Math.min(obj.size[1], height - 0.1).toFixed(2));
  const limit = (length - obj.size[0]) / 2 - 0.1;
  obj.position[along] = Number(clamp(obj.position[along], -limit, limit).toFixed(2));
  obj.position[across] = Number((-Math.sign(onNorthSouth ? nz : nx) * (reach - OPENING_INSET)).toFixed(3));
  obj.position[1] =
    obj.category === 'door' ? 0 : Number(clamp(obj.position[1], 0, height - obj.size[1] - 0.05).toFixed(2));
}

/**
 * Intelligent spatial layout solver with strict inner-wall clamping (`WALL_INSET = 0.11m`),
 * inward-facing wall snapping, 10-pass 2D AABB collision separation, chair tucking, and tabletop spreading.
 */
export function refineRoomLayout(
  objects: FittedObject3D[],
  structure: RoomStructure
): FittedObject3D[] {
  const halfW = structure.width / 2;
  const halfD = structure.depth / 2;
  const snappedWall = new Map<FittedObject3D, WallSide>();

  // Pass 1: Normalize dims + snap wall-backed floor furniture inside inner wall face
  for (const obj of objects) {
    normalizeObjectCategoryAndSize(obj);
    if (obj.supportSurface === 'tabletop') continue;
    if (isWallOpening(obj.category)) {
      mountOpening(obj, structure);
      continue;
    }

    const prefersWall =
      WALL_BACKED_CATS.has(obj.category) ||
      obj.placement === 'against_wall' ||
      obj.placement === 'corner';

    if (!prefersWall) {
      obj.position[1] = 0;
      clampObjectToRoom(obj, structure);
      continue;
    }

    const candidates: { side: WallSide; dist: number; rot: number }[] = [
      { side: 'north', dist: obj.position[2] + halfD, rot: 0 },
      { side: 'south', dist: halfD - obj.position[2], rot: Math.PI },
      { side: 'east', dist: halfW - obj.position[0], rot: -Math.PI / 2 },
      { side: 'west', dist: obj.position[0] + halfW, rot: Math.PI / 2 },
    ];
    candidates.sort((a, b) => a.dist - b.dist);
    const best = candidates[0];

    const shouldSnap =
      best.dist <= 1.2 || obj.placement === 'against_wall' || obj.placement === 'corner';

    if (shouldSnap) {
      obj.rotationY = best.rot;
      const depthHalf = obj.size[2] * 0.5;
      if (best.side === 'north') {
        obj.position[2] = Number((-halfD + depthHalf + WALL_INSET).toFixed(2));
      } else if (best.side === 'south') {
        obj.position[2] = Number((halfD - depthHalf - WALL_INSET).toFixed(2));
      } else if (best.side === 'east') {
        obj.position[0] = Number((halfW - depthHalf - WALL_INSET).toFixed(2));
      } else {
        obj.position[0] = Number((-halfW + depthHalf + WALL_INSET).toFixed(2));
      }
      snappedWall.set(obj, best.side);

      if (obj.placement === 'corner') {
        const second = candidates.find(
          (c) =>
            (best.side === 'north' || best.side === 'south') !==
            (c.side === 'north' || c.side === 'south')
        );
        if (second && second.dist <= 1.35) {
          const widthHalf = obj.size[0] * 0.5;
          if (second.side === 'east') {
            obj.position[0] = Number((halfW - widthHalf - WALL_INSET).toFixed(2));
          } else if (second.side === 'west') {
            obj.position[0] = Number((-halfW + widthHalf + WALL_INSET).toFixed(2));
          } else if (second.side === 'north') {
            obj.position[2] = Number((-halfD + widthHalf + WALL_INSET).toFixed(2));
          } else if (second.side === 'south') {
            obj.position[2] = Number((halfD - widthHalf - WALL_INSET).toFixed(2));
          }
        }
      }
    }

    if (obj.supportSurface === 'wall') {
      obj.position[1] = Number(clamp(obj.position[1], 1.7, structure.height - obj.size[1] - 0.05).toFixed(2));
    } else {
      obj.position[1] = 0;
    }
    clampObjectToRoom(obj, structure);
  }

  // Pass 2: 10-pass 2D AABB collision separation across ALL floor objects (zero overlaps!)
  // A TV hangs on the wall or stands on a low cabinet, so it shares its place with what is below
  const floorObjs = objects.filter((o) => o.supportSurface === 'floor' && o.category !== 'tv');
  const gap = 0.08;

  for (let iter = 0; iter < 10; iter++) {
    for (let i = 0; i < floorObjs.length; i++) {
      const a = floorObjs[i];
      for (let j = i + 1; j < floorObjs.length; j++) {
        const b = floorObjs[j];
        if (
          (a.category === 'chair' && (b.category === 'desk' || b.category === 'table')) ||
          (b.category === 'chair' && (a.category === 'desk' || a.category === 'table'))
        ) {
          continue;
        }

        const [ahx, ahz] = getWorldHalfExtents(a);
        const [bhx, bhz] = getWorldHalfExtents(b);
        const dx = b.position[0] - a.position[0];
        const dz = b.position[2] - a.position[2];
        const ox = ahx + bhx + gap - Math.abs(dx);
        const oz = ahz + bhz + gap - Math.abs(dz);
        if (ox <= 0.008 || oz <= 0.008) continue;

        const areaA = a.size[0] * a.size[2];
        const areaB = b.size[0] * b.size[2];
        const wA = areaB / Math.max(0.08, areaA + areaB);
        const wB = 1 - wA;

        const wallA = snappedWall.get(a);
        const wallB = snappedWall.get(b);
        const bothNS = (wallA === 'north' || wallA === 'south') && wallA === wallB;
        const bothEW = (wallA === 'east' || wallA === 'west') && wallA === wallB;

        const pushAlongX = bothNS ? true : bothEW ? false : ox <= oz;
        if (pushAlongX) {
          const dir = dx >= 0 ? 1 : -1;
          a.position[0] -= dir * ox * wA;
          b.position[0] += dir * ox * wB;
        } else {
          const dir = dz >= 0 ? 1 : -1;
          a.position[2] -= dir * oz * wA;
          b.position[2] += dir * oz * wB;
        }

        clampObjectToRoom(a, structure);
        clampObjectToRoom(b, structure);
      }
    }
  }

  // Pass 3: Tuck chairs neatly in front of nearby desks/tables facing the desk
  const desks = objects.filter((o) => o.category === 'desk' || o.category === 'table');
  const chairsAt = new Map<FittedObject3D, FittedObject3D[]>();
  for (const obj of objects) {
    if (obj.category !== 'chair') continue;
    let bestDesk: FittedObject3D | null = null;
    let bestDist = 1.25;
    for (const d of desks) {
      const dist = Math.hypot(d.position[0] - obj.position[0], d.position[2] - obj.position[2]);
      if (dist < bestDist) {
        bestDist = dist;
        bestDesk = d;
      }
    }
    if (bestDesk) chairsAt.set(bestDesk, (chairsAt.get(bestDesk) ?? []).concat(obj));
  }
  for (const [bestDesk, chairs] of chairsAt) {
    for (const obj of chairs) {
      if (chairs.length > 1 || bestDesk.category === 'table') {
        // Several chairs stand around a table; each faces it from where it was seen
        const dx = bestDesk.position[0] - obj.position[0];
        const dz = bestDesk.position[2] - obj.position[2];
        obj.rotationY = Math.round(Math.atan2(dx, dz) / (Math.PI / 2)) * (Math.PI / 2);
        continue;
      }
      const fwdX = Math.sin(bestDesk.rotationY);
      const fwdZ = Math.cos(bestDesk.rotationY);
      const rightX = Math.cos(bestDesk.rotationY);
      const rightZ = -Math.sin(bestDesk.rotationY);

      const relX = obj.position[0] - bestDesk.position[0];
      const relZ = obj.position[2] - bestDesk.position[2];
      const lateral = clamp(relX * rightX + relZ * rightZ, -bestDesk.size[0] * 0.22, bestDesk.size[0] * 0.22);
      const frontOffset = bestDesk.size[2] * 0.5 + obj.size[2] * 0.48 + 0.1;

      obj.position[0] = Number((bestDesk.position[0] + fwdX * frontOffset + rightX * lateral).toFixed(2));
      obj.position[1] = 0;
      obj.position[2] = Number((bestDesk.position[2] + fwdZ * frontOffset + rightZ * lateral).toFixed(2));
      obj.rotationY = bestDesk.rotationY + Math.PI;
      clampObjectToRoom(obj, structure);
    }
  }

  for (const tv of objects.filter((o) => o.category === 'tv')) {
    const [hx, hz] = getWorldHalfExtents(tv);
    const below = floorObjs.find((o) => {
      const [ohx, ohz] = getWorldHalfExtents(o);
      return (
        o.size[1] < 1.1 &&
        o.category !== 'chair' &&
        Math.abs(o.position[0] - tv.position[0]) < (ohx + hx) * 0.8 &&
        Math.abs(o.position[2] - tv.position[2]) < ohz + hz + 0.15
      );
    });
    tv.position[1] = below ? below.size[1] : 0.7;
  }

  // Final wall-safety clamp on all floor objects
  for (const obj of floorObjs) {
    clampObjectToRoom(obj, structure);
  }

  // Pass 4: Snap & spread tabletop items onto desk/table surfaces
  snapTabletopObjects(objects);
  return objects;
}
