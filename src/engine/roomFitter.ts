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

  if (pose.rotation) {
    // Convert OpenCV camera axes (+Y down, +Z forward) to RoomMap world axes.
    const R=pose.rotation;
    return [
      pose.position[0]+R[0]*cx-R[3]*cy-R[6]*cz,
      pose.position[1]-R[1]*cx+R[4]*cy+R[7]*cz,
      pose.position[2]-R[2]*cx+R[5]*cy+R[8]*cz,
    ];
  }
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
  if (samples.length === 0) return NaN;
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

  if (/电视柜/.test(name)) {
    obj.category = 'cabinet';
    obj.size[1] = Math.min(obj.size[1], 0.7);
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
  // The finer the map, the smaller the step between neighbours at the same edge
  const edgeMask = computeDepthEdgeMask(depthMap, width, height, (0.14 * 144) / Math.max(144, width));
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
function rescaleDistance(o:FittedObject3D, trajectory:CameraPose[], sx:number,sz:number) {
  if(o.distanceM===undefined)return undefined;
  const origin=trajectory.find(p=>p.frameIndex===o.frameFirstSeen)?.position;
  const x=o.position[0]-(origin?.[0]??0),z=o.position[2]-(origin?.[2]??0);
  if(!x&&!z)return sx===sz?o.distanceM*sx:undefined;
  return Number((o.distanceM*Math.hypot(x*sx,z*sz)/Math.hypot(x,z)).toFixed(2));
}
export function resizeScan<T extends ResizableScan>(
  scan: T,
  size: { width?: number; depth?: number; height?: number },
  sizeSource: NonNullable<RoomStructure['sizeSource']>
): T {
  const old = scan.structure;
  if(scan.objects.some(o=>o.part))throw Error('请在参数零件中编辑尺寸');
  const structure = createDefaultRoomStructure(
    size.width ?? old.width,
    size.depth ?? old.depth,
    size.height ?? old.height
  );
  const isObject = old.kind === 'object';
  if (isObject) Object.assign(structure, {
    kind:'object',walls:[],depthObserved:old.depthObserved,
    width:size.width??old.width,depth:size.depth??old.depth,height:size.height??old.height
  });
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
    position: [o.position[0] * sx, o.manualPoint ? o.position[1]*sy : o.position[1], o.position[2] * sz] as [number, number, number],
    // The size of a room says nothing about its furniture, but here it is the thing itself
    size: (isObject
      ? [o.size[0] * sx, o.size[1] * sy, o.size[2] * sz].map((v) => Number(v.toFixed(6)))
      : [...o.size]) as [number, number, number],
    // A scalar range alone has no bearing. Never apply a geometric mean of unrelated axes.
    distanceM: rescaleDistance(o,scan.trajectory,sx,sz),
  }));
  return {
    ...scan,
    scaleReport:undefined,
    structure,
    pointCloud: { ...scan.pointCloud, positions },
    surfaces: scan.surfaces?.map(s=>({...s,positions:s.positions.map((v,i)=>v*[sx,sy,sz][i%3])})),
    trajectory: scan.trajectory.map((p) => ({
      ...p,
      position: [p.position[0] * sx, p.position[1], p.position[2] * sz] as [number, number, number],
    })),
    objects: isObject ? moved : [...refineRoomLayout(moved.filter(o=>!o.manualPoint), structure),...moved.filter(o=>o.manualPoint)],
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

/** The desk, table or low cabinet that a small thing stands on, if one is near. */
function surfaceUnder(obj: FittedObject3D, objects: FittedObject3D[]): FittedObject3D | undefined {
  // Floor lamps ("落地灯") stay on the floor!
  if (isPinned(obj) || obj.supportSurface === 'wall' || (obj.category === 'lamp' && obj.supportSurface === 'floor')) return undefined;
  if (obj.supportSurface !== 'tabletop' && obj.placement !== 'on_surface' && !isTabletopCategory(obj.category)) {
    return undefined;
  }
  let nearest: FittedObject3D | undefined;
  let minDist = obj.placement === 'on_surface' ? 2.4 : 1.55;
  for (const s of objects) {
    const isSurface =
      s.category === 'desk' ||
      s.category === 'table' ||
      s.category === 'nightstand' ||
      (s.category === 'cabinet' && s.size[1] < 1.3);
    const d = Math.hypot(s.position[0] - obj.position[0], s.position[2] - obj.position[2]);
    if (isSurface && d < minDist) [nearest, minDist] = [s, d];
  }
  return nearest;
}

export function snapTabletopObjects(objects: FittedObject3D[]): void {
  const grouped = new Map<FittedObject3D, FittedObject3D[]>();

  for (const obj of objects) {
    const surface = surfaceUnder(obj, objects);
    if (!surface) continue;
    obj.supportSurface = 'tabletop';
    grouped.set(surface, [...(grouped.get(surface) ?? []), obj]);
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

/** Smallest gap left between two pieces of furniture [m]. */
const FURNITURE_GAP = 0.04;
/** How far a chair may stand under the table it belongs to, and in a room without space for that [m]. */
const CHAIR_TUCK = 0.22;
const CHAIR_TUCK_MAX = 0.42;
/** Sizes are partly typical values, so in a full room a piece may turn out a little smaller. */
const SHRINK_STEPS = [1, 0.88, 0.76, 0.66];
/** Leaving the wall a piece was seen at is this much worse than sliding along it. */
const OFF_WALL_COST = 2.5;
/** Moves [m] that turning a piece or making it one step smaller has to save to be worth it. */
const TURN_COST = 0.7;
const SHRINK_COST = 0.45;

interface Footprint {
  x: number;
  z: number;
  hx: number;
  hz: number;
}

/**
 * Free spot closest to where `at` is, or the least crowded one if there is none. The closest free
 * spot always lies on the wanted coordinate or at the edge of an obstacle, on each axis, so
 * trying those finds it.
 */
function closestFreeSpot(
  at: Footprint,
  obstacles: Footprint[],
  { width, depth }: RoomStructure,
  weight: [number, number]
): { x: number; z: number; cost: number; overlap: number } {
  const maxX = Math.max(0, width / 2 - at.hx - WALL_INSET);
  const maxZ = Math.max(0, depth / 2 - at.hz - WALL_INSET);
  // Without known walls there is no edge of the room to stand at
  const coordinates = (wanted: number, limit: number, edges: number[]) => [
    ...new Set([wanted, -limit, limit, ...edges].map((v) => clamp(v, -limit, limit)).filter(Number.isFinite)),
  ];
  const xs = coordinates(at.x, maxX, obstacles.flatMap((o) => [o.x - o.hx - at.hx, o.x + o.hx + at.hx]));
  const zs = coordinates(at.z, maxZ, obstacles.flatMap((o) => [o.z - o.hz - at.hz, o.z + o.hz + at.hz]));
  let best = { x: at.x, z: at.z, cost: Infinity, overlap: Infinity };
  for (const x of xs) {
    for (const z of zs) {
      const cost = Math.hypot((x - at.x) * weight[0], (z - at.z) * weight[1]);
      if (best.overlap === 0 && cost >= best.cost) continue;
      let overlap = 0;
      for (const o of obstacles) {
        const ox = o.hx + at.hx - Math.abs(o.x - x);
        const oz = o.hz + at.hz - Math.abs(o.z - z);
        if (ox > 1e-6 && oz > 1e-6) overlap += ox * oz;
      }
      if (overlap < best.overlap || (overlap === best.overlap && cost < best.cost)) best = { x, z, cost, overlap };
    }
  }
  return best;
}

/** A box measured by hand keeps its size and place; everything else makes room for it. */
const isPinned = (o: FittedObject3D) => Boolean(o.boxReading);

function footprint(obj: FittedObject3D): Footprint {
  const [hx, hz] = getWorldHalfExtents(obj);
  return { x: obj.position[0], z: obj.position[2], hx, hz };
}

/**
 * How many pairs of furniture share floor space. A chair may stand partly under its table, and a
 * TV above a low cabinet.
 */
export function countFloorOverlaps(objects: FittedObject3D[]): number {
  const floor = objects.filter((o) => o.supportSurface === 'floor' && !o.manualPoint);
  let count = 0;
  floor.forEach((a, i) => {
    for (const b of floor.slice(i + 1)) {
      if (standsBelow(a, b) || standsBelow(b, a)) continue;
      const [p, q] = [footprint(a), footprint(b)];
      const depth = Math.min(p.hx + q.hx - Math.abs(p.x - q.x), p.hz + q.hz - Math.abs(p.z - q.z));
      const isTable = (o: FittedObject3D) => o.category === 'desk' || o.category === 'table';
      const tucked = (a.category === 'chair' && isTable(b)) || (b.category === 'chair' && isTable(a));
      if (depth > (tucked ? CHAIR_TUCK_MAX : 0) + 0.02) count++;
    }
  });
  return count;
}

/**
 * Gives every piece on the floor a place of its own, as close as possible to where it was seen.
 * Large and certain pieces choose first; chairs come last, each at the desk or table it is near.
 * While the walls are unknown (`provisional`) pieces only move apart: they keep their size and
 * direction, and nothing holds them inside the assumed room.
 */
function arrangeOnFloor(
  pieces: FittedObject3D[],
  room: RoomStructure,
  wallOf: (o: FittedObject3D) => WallSide | undefined,
  provisional: boolean
): void {
  const structure = provisional ? { ...room, width: Infinity, depth: Infinity } : room;
  const shrinkSteps = provisional ? [1] : SHRINK_STEPS;
  const turns = provisional ? [0] : [0, 1];
  const placed: { obj: FittedObject3D; print: Footprint }[] = pieces
    .filter(isPinned)
    .map((obj) => ({ obj, print: footprint(obj) }));
  const chairsAt = new Map<FittedObject3D, number>();
  for (const o of pieces) {
    const table = o.category === 'chair' && nearestTable(o, pieces);
    if (table) chairsAt.set(table, (chairsAt.get(table) ?? 0) + 1);
  }
  const rank = (o: FittedObject3D) => (o.category === 'chair' ? -20 : o.category === 'tv' ? -10 : 0) + o.size[0] * o.size[2] * (0.5 + o.confidence);

  for (const obj of pieces.filter((o) => !isPinned(o)).sort((a, b) => rank(b) - rank(a))) {
    let table: FittedObject3D | undefined;
    if (obj.category === 'chair') {
      table = nearestTable(obj, placed.map((p) => p.obj));
      if (table && !provisional) faceTable(obj, table, chairsAt.get(table) ?? 1);
    }
    const obstaclesWith = (tuck: number) =>
      placed.filter((p) => !standsBelow(p.obj, obj) && !standsBelow(obj, p.obj)).map(({ obj: other, print }) => {
        const gap = other === table ? -tuck : FURNITURE_GAP;
        // A stool-sized table still is in the way
        return { ...print, hx: Math.max(0.05, print.hx + gap), hz: Math.max(0.05, print.hz + gap) };
      });
    const obstacles = obstaclesWith(CHAIR_TUCK);
    const side = wallOf(obj);
    const alongX = side === 'north' || side === 'south';
    const weight: [number, number] = side ? (alongX ? [1, OFF_WALL_COST] : [OFF_WALL_COST, 1]) : [1, 1];
    const [fullW, , fullD] = obj.size;
    const { rotationY } = obj;

    let best: { x: number; z: number; cost: number; overlap: number; shrink: number; turn: number } | null = null;
    shrinkSteps.forEach((shrink, step) => {
      for (const turn of turns) {
        const cost = step * SHRINK_COST + turn * TURN_COST;
        if (best && best.overlap === 0 && best.cost <= cost) continue;
        obj.size = [fullW * shrink, obj.size[1], fullD * shrink];
        obj.rotationY = rotationY + (turn * Math.PI) / 2;
        const [hx, hz] = getWorldHalfExtents(obj);
        const at = { x: obj.position[0], z: obj.position[2], hx, hz };
        // A smaller piece still stands with its back to the wall
        if (side) {
          const reach = (alongX ? structure.depth / 2 - hz : structure.width / 2 - hx) - WALL_INSET;
          at[alongX ? 'z' : 'x'] = side === 'north' || side === 'west' ? -reach : reach;
        }
        let spot = closestFreeSpot(at, obstacles, structure, weight);
        if (spot.overlap > 0 && table) spot = closestFreeSpot(at, obstaclesWith(CHAIR_TUCK_MAX), structure, weight);
        spot.cost += cost;
        if (!best || spot.overlap < best.overlap - 1e-6 || (spot.overlap <= best.overlap + 1e-6 && spot.cost < best.cost)) {
          best = { ...spot, shrink, turn };
        }
      }
    });
    const { x, z, shrink, turn } = best!;
    // Rounded down, so that rounding cannot bring back an overlap
    obj.size = [fullW, 0, fullD].map((v, k) =>
      k === 1 ? obj.size[1] : Math.floor(v * shrink * 100 + 1e-6) / 100
    ) as [number, number, number];
    obj.rotationY = rotationY;
    if (turn) obj.rotationY = turnedIntoRoom(rotationY, x, z);
    obj.position = [Number(x.toFixed(2)), 0, Number(z.toFixed(2))];
    clampObjectToRoom(obj, structure);
    placed.push({ obj, print: footprint(obj) });
  }
}

/** A TV hangs on the wall or stands on a low cabinet, so it shares its place with what is below. */
function standsBelow(low: FittedObject3D, tv: FittedObject3D): boolean {
  return tv.category === 'tv' && low.category !== 'tv' && low.size[1] < 1.1;
}

/** Of the two ways to turn a piece by a quarter, the one that faces the middle of the room. */
function turnedIntoRoom(rotationY: number, x: number, z: number): number {
  const [left, right] = [rotationY - Math.PI / 2, rotationY + Math.PI / 2];
  const towardsMiddle = (r: number) => -(Math.sin(r) * x + Math.cos(r) * z);
  return towardsMiddle(left) > towardsMiddle(right) ? left : right;
}

function nearestTable(chair: FittedObject3D, others: FittedObject3D[]): FittedObject3D | undefined {
  let best: FittedObject3D | undefined;
  let bestDist = 1.25;
  for (const o of others) {
    if (o.category !== 'desk' && o.category !== 'table') continue;
    const dist = Math.hypot(o.position[0] - chair.position[0], o.position[2] - chair.position[2]);
    if (dist < bestDist) [best, bestDist] = [o, dist];
  }
  return best;
}

/** Turns a chair towards its table; the only chair of a desk also moves in front of it. */
function faceTable(chair: FittedObject3D, table: FittedObject3D, chairCount: number): void {
  const dx = table.position[0] - chair.position[0];
  const dz = table.position[2] - chair.position[2];
  if (chairCount > 1 || table.category === 'table') {
    chair.rotationY = Math.round(Math.atan2(dx, dz) / (Math.PI / 2)) * (Math.PI / 2);
    return;
  }
  const [sin, cos] = [Math.sin(table.rotationY), Math.cos(table.rotationY)];
  const lateral = clamp(-dx * cos + dz * sin, -table.size[0] * 0.22, table.size[0] * 0.22);
  const front = table.size[2] * 0.5 + chair.size[2] * 0.48 + 0.1;
  chair.position[0] = table.position[0] + sin * front + cos * lateral;
  chair.position[2] = table.position[2] + cos * front - sin * lateral;
  chair.rotationY = table.rotationY + Math.PI;
}

/**
 * Turns the measured places of furniture into a tidy room: wall-backed pieces stand with their
 * back to the wall, nothing shares its place with anything else, chairs face their table, and
 * small things stand on a surface.
 */
export function refineRoomLayout(
  objects: FittedObject3D[],
  structure: RoomStructure,
  provisional=false
): FittedObject3D[] {
  const halfW = structure.width / 2;
  const halfD = structure.depth / 2;
  const snappedWall = new Map<FittedObject3D, WallSide>();

  // Normalize dims + snap wall-backed floor furniture inside inner wall face
  for (const obj of objects) {
    if (isPinned(obj)) continue;
    // The size of a traced outline belongs to its shape
    if (!(obj.surface && obj.rawLabel === 'geometry')) normalizeObjectCategoryAndSize(obj);
    if (obj.supportSurface === 'tabletop') continue;
    // In a partial sweep neither the back wall nor the room extents are known.
    // Preserve the observed bearing and range instead of pushing furniture to a template.
    if(provisional) {
      if(obj.supportSurface==='floor')obj.position[1]=0;
      else obj.position[1]=clamp(obj.position[1],0,Math.max(0,structure.height-obj.size[1]));
      continue;
    }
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

  for (const obj of objects) {
    // Nothing to stand on nearby, e.g. a suitcase
    if (!isPinned(obj) && obj.category === 'small_item' && obj.placement !== 'on_surface' && !surfaceUnder(obj, objects)) {
      obj.supportSurface = 'floor';
    }
  }
  const floorObjs = objects.filter((o) => o.supportSurface === 'floor');
  arrangeOnFloor(floorObjs, structure, (o) => snappedWall.get(o), provisional);

  for (const tv of objects.filter((o) => o.category === 'tv' && !isPinned(o))) {
    const [hx, hz] = getWorldHalfExtents(tv);
    const below = floorObjs.find((o) => {
      const [ohx, ohz] = getWorldHalfExtents(o);
      return (
        standsBelow(o, tv) &&
        o.category !== 'chair' &&
        Math.abs(o.position[0] - tv.position[0]) < (ohx + hx) * 0.8 &&
        Math.abs(o.position[2] - tv.position[2]) < ohz + hz + 0.15
      );
    });
    tv.position[1] = below ? below.size[1] : 0.7;
  }

  // Snap & spread tabletop items onto desk/table surfaces
  snapTabletopObjects(objects);
  return objects;
}
