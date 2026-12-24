import type {
  CameraPose,
  FittedObject3D,
  ObjectCategory,
  ObjectPlacement,
  RoomScanResult,
  RoomStructure,
  RoomWall,
  ScanSettings,
} from '../types';
import { VoxelPointCloud } from './voxelCloud';
import { isCloudVlmConfigured, requestVlm } from './vlmRequest';
import {
  ASSUMED_ROOM,
  metricDepthFromRoom,
  solveRoomBox,
  type DisparityFrame,
  type RoomSolution,
} from './roomSolver';
import type { ResizableScan } from './roomSize';
import {
  buildContactSheetBase64,
  computeDepthEdgeMask,
  type FrameVisionResult,
} from './visionAI';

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

async function sampleRgbaGrid(dataUrl: string, w: number, h: number): Promise<Uint8ClampedArray> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Image decode failed'));
    el.src = dataUrl;
  });
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

export const DEFAULT_DIMS: Record<ObjectCategory, [number, number, number]> = {
  bed: [1.65, 0.56, 2.0],
  desk: [1.35, 0.75, 0.68],
  table: [0.68, 0.56, 0.56],
  chair: [0.58, 0.94, 0.58],
  sofa: [1.8, 0.82, 0.85],
  wardrobe: [1.32, 2.02, 0.56],
  shelf: [0.95, 1.65, 0.38],
  tv: [0.95, 0.58, 0.14],
  monitor: [0.6, 0.42, 0.15],
  laptop: [0.34, 0.22, 0.24],
  lamp: [0.22, 0.42, 0.22],
  plant: [0.42, 0.85, 0.42],
  small_item: [0.26, 0.24, 0.24],
};

const WALL_BACKED_CATS = new Set<ObjectCategory>([
  'bed',
  'desk',
  'wardrobe',
  'shelf',
  'sofa',
  'tv',
]);

// Hard filter blocking architectural / wall-mounted / floor-covering items from spawning as 3D boxes
const ARCH_IGNORE_RE =
  /窗户|窗帘|百叶窗|纱窗|玻璃窗|窗台|墙面|墙壁|白墙|天花板|吊顶|顶棚|地板|木地板|地砖|装饰画|挂画|壁画|油画|画框|相框|海报|地毯|踢脚线|window|curtain|blinds|wall|floor|ceiling|painting|poster|artwork|picture frame|rug|carpet/i;
const ARCH_DOOR_OR_SHORT_RE = /^(?:木门|房门|入户门|推拉门|玻璃门|卧室门|门|窗|墙|door|frame)$/i;

export function isIgnoredArchitecturalFeature(name: string, rawLabel?: string): boolean {
  const n = (name || '').trim();
  const r = (rawLabel || '').trim();
  if (!n && !r) return true;
  // Never block cabinets/wardrobes like "双门衣柜"
  const isCabinet = /衣柜|书柜|床头柜|橱柜|立柜|鞋柜|柜/.test(n);
  if (!isCabinet && (ARCH_IGNORE_RE.test(n) || ARCH_DOOR_OR_SHORT_RE.test(n))) return true;
  if (!isCabinet && r && (ARCH_IGNORE_RE.test(r) || ARCH_DOOR_OR_SHORT_RE.test(r))) return true;
  return false;
}

export function isValidObjectCategory(val: unknown): val is ObjectCategory {
  return typeof val === 'string' && Object.prototype.hasOwnProperty.call(DEFAULT_DIMS, val);
}

export function isValidPlacement(val: unknown): val is ObjectPlacement {
  return val === 'against_wall' || val === 'corner' || val === 'center' || val === 'on_surface';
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
    obj.category = 'table';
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

  const def = DEFAULT_DIMS[obj.category];
  obj.size = [
    Number(clamp(obj.size[0], def[0] * 0.65, def[0] * 1.35).toFixed(2)),
    Number(clamp(obj.size[1], def[1] * 0.65, def[1] * 1.3).toFixed(2)),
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
  frames: DisparityFrame[],
  scanMotion: ScanSettings['scanMotion']
): MeasuredRoom | null {
  // Walking scans have no real position tracking, so their poses cannot be trusted for this
  if (scanMotion !== 'pan360') return null;
  const solution = solveRoomBox(frames);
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
    size: [...o.size] as [number, number, number],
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
    objects: refineRoomLayout(moved, structure),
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

export interface Raw3DCandidate {
  label: string;
  zhName: string;
  category: ObjectCategory;
  score: number;
  x: number;
  y: number;
  z: number;
  estW: number;
  estH: number;
  estD?: number;
  yaw: number;
  frameIdx: number;
  cropDataUrl?: string;
  note?: string;
  placement?: ObjectPlacement;
  distanceM?: number;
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

export function snapTabletopObjects(objects: FittedObject3D[]): void {
  const surfaces = objects.filter((o) => o.category === 'desk' || o.category === 'table');
  if (surfaces.length === 0) return;

  const grouped = new Map<FittedObject3D, FittedObject3D[]>();

  for (const obj of objects) {
    // Floor lamps ("落地灯") stay on the floor!
    if (obj.category === 'lamp' && obj.supportSurface === 'floor') continue;
    const isTop =
      obj.supportSurface === 'tabletop' ||
      obj.placement === 'on_surface' ||
      isTabletopCategory(obj.category);
    if (!isTop) continue;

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
    }
  }

  for (const [surface, items] of grouped.entries()) {
    const cos = Math.cos(surface.rotationY);
    const sin = Math.sin(surface.rotationY);
    const sw = surface.size[0];
    const sd = surface.size[2];
    const topY = Number(surface.size[1].toFixed(2));

    items.sort((a, b) => {
      const rank = (c: ObjectCategory) => (c === 'laptop' ? 0 : c === 'monitor' ? 1 : c === 'lamp' ? 2 : 3);
      return rank(a.category) - rank(b.category);
    });

    const count = items.length;
    for (let i = 0; i < count; i++) {
      const item = items[i];
      let lx = 0;
      if (count > 1) {
        const frac = i / (count - 1) - 0.5;
        lx = frac * Math.min(sw * 0.7, (count - 1) * 0.42);
      }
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

function getMergeRadius(cat: ObjectCategory): number {
  if (cat === 'bed') return 3.2; // max 1 bed in a bedroom
  if (cat === 'desk') return 2.35; // merge desk sightings from opposite angles
  if (cat === 'monitor') return 1.85; // merge duplicate monitor detections
  if (cat === 'wardrobe' || cat === 'sofa' || cat === 'shelf') return 1.65;
  if (cat === 'table') return 1.25;
  if (cat === 'chair' || cat === 'plant' || cat === 'lamp') return 1.05;
  return 0.85;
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

    const isNightstand = obj.category === 'table' && obj.size[0] < 0.72 && obj.size[2] < 0.72;
    const prefersWall =
      WALL_BACKED_CATS.has(obj.category) ||
      obj.placement === 'against_wall' ||
      obj.placement === 'corner' ||
      isNightstand;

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

    obj.position[1] = 0;
    clampObjectToRoom(obj, structure);
  }

  // Pass 2: 10-pass 2D AABB collision separation across ALL floor objects (zero overlaps!)
  const floorObjs = objects.filter((o) => o.supportSurface !== 'tabletop');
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
  for (const obj of objects) {
    if (obj.category !== 'chair') continue;
    let bestDesk: FittedObject3D | null = null;
    let bestDist = Infinity;
    for (const d of desks) {
      const dist = Math.hypot(d.position[0] - obj.position[0], d.position[2] - obj.position[2]);
      if (dist < bestDist) {
        bestDist = dist;
        bestDesk = d;
      }
    }
    if (bestDesk && bestDist < 1.25) {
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

  // Final wall-safety clamp on all floor objects
  for (const obj of floorObjs) {
    clampObjectToRoom(obj, structure);
  }

  // Pass 4: Snap & spread tabletop items onto desk/table surfaces
  snapTabletopObjects(objects);
  return objects;
}

export function clusterAndFitObjects(
  candidates: Raw3DCandidate[],
  structure: RoomStructure,
  maxObjects = 22
): FittedObject3D[] {
  interface Cluster {
    members: Raw3DCandidate[];
    category: ObjectCategory;
    zhName: string;
    rawLabel: string;
  }

  const cleanCands = candidates.filter((c) => !isIgnoredArchitecturalFeature(c.zhName, c.label));
  const clusters: Cluster[] = [];
  for (const cand of cleanCands) {
    let matched: Cluster | null = null;
    const rad = getMergeRadius(cand.category);
    for (const cl of clusters) {
      if (cl.category !== cand.category) continue;
      if (cand.category === 'bed') {
        matched = cl;
        break;
      }
      const avgX = cl.members.reduce((s, m) => s + m.x, 0) / cl.members.length;
      const avgZ = cl.members.reduce((s, m) => s + m.z, 0) / cl.members.length;
      if (Math.hypot(avgX - cand.x, avgZ - cand.z) < rad) {
        matched = cl;
        break;
      }
    }
    if (matched) {
      matched.members.push(cand);
    } else {
      clusters.push({
        members: [cand],
        category: cand.category,
        zhName: cand.zhName,
        rawLabel: cand.label,
      });
    }
  }

  const fittedObjects: FittedObject3D[] = clusters.slice(0, maxObjects).map((cl, idx) => {
    const totalW = cl.members.reduce((s, m) => s + m.score, 0) || 1;
    const x = cl.members.reduce((s, m) => s + m.x * m.score, 0) / totalW;
    const z = cl.members.reduce((s, m) => s + m.z * m.score, 0) / totalW;
    const best = [...cl.members].sort((a, b) => b.score - a.score)[0];
    const firstFrame = Math.min(...cl.members.map((m) => m.frameIdx));

    const def = DEFAULT_DIMS[cl.category];
    const estW = 0.55 * def[0] + 0.45 * clamp(best.estW, def[0] * 0.65, def[0] * 1.35);
    const estH = 0.65 * def[1] + 0.35 * clamp(best.estH, def[1] * 0.65, def[1] * 1.3);
    const estD = best.estD ? 0.55 * def[2] + 0.45 * clamp(best.estD, def[2] * 0.65, def[2] * 1.35) : def[2];

    const snappedYaw = Math.round(best.yaw / (Math.PI / 2)) * (Math.PI / 2);
    const isFloorLamp = /落地灯/.test(best.zhName || cl.zhName);
    const tabletop = !isFloorLamp && (isTabletopCategory(cl.category) || best.placement === 'on_surface');
    const obj: FittedObject3D = {
      id: `obj-${idx + 1}`,
      name: best.zhName || cl.zhName,
      rawLabel: cl.rawLabel,
      category: cl.category,
      confidence: Number(best.score.toFixed(2)),
      position: [Number(x.toFixed(2)), tabletop ? 0.75 : 0, Number(z.toFixed(2))],
      size: [Number(estW.toFixed(2)), Number(estH.toFixed(2)), Number(estD.toFixed(2))],
      rotationY: snappedYaw,
      frameFirstSeen: firstFrame,
      thumbnailUrl: best.cropDataUrl,
      note: best.note,
      supportSurface: tabletop ? 'tabletop' : 'floor',
      placement: best.placement,
      distanceM: best.distanceM,
    };
    return clampObjectToRoom(normalizeObjectCategoryAndSize(obj), structure);
  });

  return refineRoomLayout(fittedObjects, structure);
}

export function mergeFittedObjectIncremental(
  existing: FittedObject3D[],
  incoming: FittedObject3D,
  structure: RoomStructure,
  maxObjects = 24
): FittedObject3D[] {
  if (isIgnoredArchitecturalFeature(incoming.name, incoming.rawLabel)) {
    return existing;
  }

  const next = existing.map((o) => ({
    ...o,
    position: [...o.position] as [number, number, number],
    size: [...o.size] as [number, number, number],
  }));

  const normalizedIncoming = normalizeObjectCategoryAndSize({
    ...incoming,
    position: [...incoming.position] as [number, number, number],
    size: [...incoming.size] as [number, number, number],
  });

  const radius = getMergeRadius(normalizedIncoming.category);
  let matchIdx = -1;
  let bestDist = Infinity;

  for (let i = 0; i < next.length; i++) {
    const cur = next[i];
    const sameCat = cur.category === normalizedIncoming.category;
    const sameName = cur.name.trim() === normalizedIncoming.name.trim();
    if (!sameCat && !sameName) continue;
    // Always merge duplicate beds in a bedroom regardless of distance!
    if (sameCat && cur.category === 'bed') {
      matchIdx = i;
      break;
    }
    const dist = Math.hypot(
      cur.position[0] - normalizedIncoming.position[0],
      cur.position[2] - normalizedIncoming.position[2]
    );
    const limit = sameName ? radius * 1.25 : radius;
    if (dist < limit && dist < bestDist) {
      bestDist = dist;
      matchIdx = i;
    }
  }

  if (matchIdx >= 0) {
    const cur = next[matchIdx];
    const incomingBetter =
      normalizedIncoming.confidence >= cur.confidence || cur.rawLabel === 'dfm_fallback';
    const wNew = incomingBetter ? 0.45 : 0.25;
    const wOld = 1 - wNew;
    cur.position[0] = Number((cur.position[0] * wOld + normalizedIncoming.position[0] * wNew).toFixed(2));
    cur.position[2] = Number((cur.position[2] * wOld + normalizedIncoming.position[2] * wNew).toFixed(2));
    cur.size = [
      Number((cur.size[0] * 0.65 + normalizedIncoming.size[0] * 0.35).toFixed(2)),
      Number((cur.size[1] * 0.65 + normalizedIncoming.size[1] * 0.35).toFixed(2)),
      Number((cur.size[2] * 0.65 + normalizedIncoming.size[2] * 0.35).toFixed(2)),
    ];
    if (incomingBetter) {
      cur.name = normalizedIncoming.name;
      cur.category = normalizedIncoming.category;
      cur.rawLabel = normalizedIncoming.rawLabel;
      cur.confidence = Number(Math.max(cur.confidence, normalizedIncoming.confidence).toFixed(2));
      if (normalizedIncoming.note) cur.note = normalizedIncoming.note;
      if (normalizedIncoming.thumbnailUrl) cur.thumbnailUrl = normalizedIncoming.thumbnailUrl;
      if (normalizedIncoming.placement) cur.placement = normalizedIncoming.placement;
      if (typeof normalizedIncoming.distanceM === 'number') cur.distanceM = normalizedIncoming.distanceM;
      cur.supportSurface = normalizedIncoming.supportSurface;
    } else if (!cur.thumbnailUrl && normalizedIncoming.thumbnailUrl) {
      cur.thumbnailUrl = normalizedIncoming.thumbnailUrl;
    }
    normalizeObjectCategoryAndSize(cur);
    clampObjectToRoom(cur, structure);
  } else if (next.length < maxObjects) {
    clampObjectToRoom(normalizedIncoming, structure);
    next.push(normalizedIncoming);
  }

  return refineRoomLayout(next, structure);
}

export function deduplicateFittedObjects(
  objects: FittedObject3D[],
  structure: RoomStructure,
  maxObjects = 24
): FittedObject3D[] {
  const sorted = [...objects]
    .filter((o) => !isIgnoredArchitecturalFeature(o.name, o.rawLabel))
    .sort((a, b) => b.confidence - a.confidence);

  let merged: FittedObject3D[] = [];
  for (const obj of sorted) {
    const snapped: FittedObject3D = {
      ...obj,
      position: [...obj.position] as [number, number, number],
      size: [...obj.size] as [number, number, number],
      rotationY: Math.round(obj.rotationY / (Math.PI / 2)) * (Math.PI / 2),
    };
    merged = mergeFittedObjectIncremental(merged, snapped, structure, maxObjects);
  }
  merged.forEach((o, idx) => {
    o.id = `obj-${idx + 1}`;
  });
  return refineRoomLayout(merged, structure);
}

export async function reconstructAndFitRoom(
  inputFrames: FrameVisionResult[],
  pipelineMode: string,
  settings: ScanSettings,
  title: string
): Promise<RoomScanResult> {
  const voxelCloud = new VoxelPointCloud(0.045, 52000);
  const rawObjects: Raw3DCandidate[] = [];

  const toDisparityFrame = (fr: FrameVisionResult): DisparityFrame | null =>
    fr.disparity
      ? {
          pose: fr.pose,
          aspect: fr.keyframe.width / Math.max(1, fr.keyframe.height),
          disparity: fr.disparity,
          width: fr.depthWidth,
          height: fr.depthHeight,
        }
      : null;
  const measured = measureRoom(
    inputFrames.map(toDisparityFrame).filter((f): f is DisparityFrame => f !== null),
    settings.scanMotion
  );
  // Once the room is known, depth is re-derived from it; frames without AI depth only know the
  // assumed room and would contradict it
  const frames = !measured
    ? inputFrames
    : inputFrames.flatMap((fr) => {
        const source = toDisparityFrame(fr);
        const metric = source && metricDepthFromRoom(source, measured.solution);
        return metric ? [{ ...fr, depthMap: metric.depth, pose: metric.pose }] : [];
      });

  const { box } = measured?.solution ?? ASSUMED_ROOM;
  const structure = measured?.structure ?? createDefaultRoomStructure();
  const topY = visibleTopY(Math.min(box.height, structure.height));
  const alignRot = box.rotation;
  const cx = (box.minX + box.maxX) / 2;
  const cz = (box.minZ + box.maxZ) / 2;
  const cosA = Math.cos(alignRot);
  const sinA = Math.sin(alignRot);
  const halfW = structure.width / 2;
  const halfD = structure.depth / 2;

  for (const fr of frames) {
    const { depthMap, depthWidth: dw, depthHeight: dh, pose, keyframe } = fr;
    const aspect = keyframe.width / Math.max(1, keyframe.height);
    const rgba = await sampleRgbaGrid(keyframe.dataUrl, dw, dh);
    const targetPerFrame = Math.max(1100, Math.floor(32000 / Math.max(1, frames.length)));
    const stride = Math.max(2, Math.round(Math.sqrt((dw * dh) / targetPerFrame)));
    fuseDepthFrame(
      voxelCloud,
      { depthMap, rgba, width: dw, height: dh, pose, aspect, frameIdx: keyframe.index },
      { stride, weight: 1, topY }
    );

    const fovRad = (pose.fovDeg * Math.PI) / 180;
    const tanHalfY = Math.tan(fovRad / 2);
    const tanHalfX = tanHalfY * aspect;

    for (const det of fr.detections) {
      if (isIgnoredArchitecturalFeature(det.zhName, det.label)) continue;
      const u = det.box.x + det.box.w * 0.5;
      const v = det.box.y + det.box.h * 0.55;
      const d = getMedianDepthInBox(depthMap, dw, dh, det.box);
      const [ox, oy, oz] = unprojectPoint(u, v, d, pose, aspect);
      const estW = clamp(det.box.w * 2 * tanHalfX * d, 0.2, 2.4);
      const estH = clamp(det.box.h * 2 * tanHalfY * d, 0.2, 2.2);

      rawObjects.push({
        label: det.label,
        zhName: det.zhName,
        category: det.category,
        score: det.score,
        x: ox,
        y: oy,
        z: oz,
        estW,
        estH,
        yaw: pose.yaw + Math.PI,
        frameIdx: fr.keyframe.index,
        cropDataUrl: det.cropDataUrl,
        distanceM: Number(d.toFixed(2)),
      });
    }
  }

  const trajectory: CameraPose[] = frames.map((fr) => {
    const [px, py, pz] = fr.pose.position;
    const rx = px * cosA - pz * sinA - cx;
    const rz = px * sinA + pz * cosA - cz;
    return {
      ...fr.pose,
      position: [
        clamp(rx, -halfW + 0.35, halfW - 0.35),
        clamp(py, 0.95, 1.75),
        clamp(rz, -halfD + 0.35, halfD - 0.35),
      ],
      yaw: fr.pose.yaw - alignRot,
    };
  });

  const transformedCands = rawObjects.map((c) => {
    const rx = c.x * cosA - c.z * sinA - cx;
    const rz = c.x * sinA + c.z * cosA - cz;
    return {
      ...c,
      x: clamp(rx, -halfW + 0.25, halfW - 0.25),
      y: Math.max(0, c.y),
      z: clamp(rz, -halfD + 0.25, halfD - 0.25),
      yaw: c.yaw - alignRot,
    };
  });

  let fittedObjects = clusterAndFitObjects(transformedCands, structure, 22);
  let roomType = '室内房间';
  let summary = '';

  let vlmError: string | undefined;
  let vlmRoomHint: { width?: number; depth?: number } = {};

  if (isCloudVlmConfigured(settings.vlm) && frames.length > 0) {
    try {
      const contactSheetBase64 = await buildContactSheetBase64(frames.map((f) => f.keyframe));
      const vlmData = await requestVlm(settings.vlm, {
        mode: 'batch',
        contactSheetBase64,
        existingObjects: fittedObjects.map((o) => ({
          id: o.id,
          rawLabel: o.rawLabel,
          name: o.name,
          category: o.category,
        })),
      });

      if (vlmData.roomType) roomType = String(vlmData.roomType);
      if (vlmData.summary) summary = String(vlmData.summary);

      vlmRoomHint = parseVlmRoomHint(vlmData);

      if (Array.isArray(vlmData.refinedObjects)) {
        for (const ref of vlmData.refinedObjects) {
          const target = fittedObjects.find((o) => o.id === ref.id);
          if (!target) continue;
          if (ref.name) target.name = String(ref.name);
          if (isValidObjectCategory(ref.category)) {
            const cat: ObjectCategory = ref.category;
            target.category = cat;
            target.supportSurface = isTabletopCategory(cat) ? 'tabletop' : 'floor';
            const def = DEFAULT_DIMS[cat];
            target.size = [def[0], def[1], def[2]];
          }
          if (ref.note) target.note = String(ref.note);
          const sp = parseVlmSpatialHints(ref as Record<string, unknown>);
          if (sp.placement) {
            target.placement = sp.placement;
            if (sp.placement === 'on_surface') target.supportSurface = 'tabletop';
          }
          if (typeof sp.distanceM === 'number') target.distanceM = sp.distanceM;
          if (sp.estWidthM || sp.estHeightM || sp.estDepthM) {
            target.size = [
              sp.estWidthM ?? target.size[0],
              sp.estHeightM ?? target.size[1],
              sp.estDepthM ?? target.size[2],
            ];
          }
          normalizeObjectCategoryAndSize(target);
        }
      }

      if (Array.isArray(vlmData.extraItems)) {
        for (const extra of vlmData.extraItems.slice(0, 8)) {
          const extraName = String(extra.name || '').trim();
          if (!extraName || isIgnoredArchitecturalFeature(extraName, String(extra.category || ''))) {
            continue;
          }
          const cat: ObjectCategory = isValidObjectCategory(extra.category)
            ? extra.category
            : 'small_item';
          const sp = parseVlmSpatialHints(extra as Record<string, unknown>);
          const fIdx = Math.max(0, Math.min(frames.length - 1, Number(extra.frameIndex) || 0));
          const fr = frames[fIdx];
          const rx = clamp(Number(extra.relativeX) || 0.5, 0.12, 0.88);
          const ry = clamp(Number(extra.relativeY) || 0.55, 0.18, 0.88);
          const mapD = getMedianDepthInBox(fr.depthMap, fr.depthWidth, fr.depthHeight, {
            x: rx - 0.1,
            y: ry - 0.1,
            w: 0.2,
            h: 0.2,
          });
          const fusedD =
            typeof sp.distanceM === 'number' ? 0.55 * mapD + 0.45 * sp.distanceM : mapD;
          const aspect = fr.keyframe.width / Math.max(1, fr.keyframe.height);
          const [ox, , oz] = unprojectPoint(rx, ry, fusedD, fr.pose, aspect);
          const wx = clamp(ox * cosA - oz * sinA - cx, -halfW + 0.25, halfW - 0.25);
          const wz = clamp(ox * sinA + oz * cosA - cz, -halfD + 0.25, halfD - 0.25);
          const def = DEFAULT_DIMS[cat];
          const isFloorLamp = /落地灯/.test(extraName);
          const tabletop = !isFloorLamp && (isTabletopCategory(cat) || sp.placement === 'on_surface');

          fittedObjects.push(
            normalizeObjectCategoryAndSize({
              id: `vlm-${fittedObjects.length + 1}`,
              name: extraName,
              rawLabel: 'vlm_extra',
              category: cat,
              confidence: 0.86,
              position: [Number(wx.toFixed(2)), tabletop ? 0.75 : 0, Number(wz.toFixed(2))],
              size: [
                sp.estWidthM ?? def[0],
                sp.estHeightM ?? def[1],
                sp.estDepthM ?? def[2],
              ],
              rotationY: 0,
              frameFirstSeen: fIdx,
              note: '由云端 VLM 识别',
              supportSurface: tabletop ? 'tabletop' : 'floor',
              placement: sp.placement,
              distanceM: Number(fusedD.toFixed(2)),
            })
          );
        }
      }

      fittedObjects = deduplicateFittedObjects(fittedObjects, structure, 24);
      pipelineMode +=
        settings.vlm.provider === 'builtin' ? ' + 内置云端视觉模型' : ' + 云端 VLM 语义增强';
    } catch (err) {
      console.warn('VLM refinement failed:', err);
      vlmError = err instanceof Error ? err.message : '云端识别请求失败';
    }
  }

  const pointCloud = voxelCloud.exportTransformed(cosA, sinA, cx, cz, 0, 1, {
    maxHalfW: halfW + 0.25,
    maxHalfD: halfD + 0.25,
    maxY: topY,
  });

  if (!summary) {
    summary = `共融合 ${pointCloud.count.toLocaleString()} 个体素 3D 点云，拟合出 ${fittedObjects.length} 个语义物体。`;
  }

  const result: RoomScanResult = {
    id: `scan-${Date.now()}`,
    title,
    createdAt: Date.now(),
    roomType,
    summary,
    pipelineMode,
    vlmError,
    pointCloud,
    trajectory,
    structure,
    objects: fittedObjects,
    keyframes: frames.map((f) => ({
      index: f.keyframe.index,
      dataUrl: f.keyframe.dataUrl,
      detections: f.detections,
      depthPreviewUrl: f.depthPreviewUrl,
    })),
  };
  return applyVlmRoomHint(result, vlmRoomHint);
}
