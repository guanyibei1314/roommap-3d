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

/**
 * Projects a world 3D point back into normalized camera screen coordinates `(u, v, depthZ)`.
 * Returns `null` if behind the camera (`depthZ <= 0.25m`).
 */
export function projectWorldPointToScreen(
  wx: number,
  wy: number,
  wz: number,
  pose: CameraPose,
  aspect: number
): { u: number; v: number; depthZ: number } | null {
  const dx = wx - pose.position[0];
  const dy = wy - pose.position[1];
  const dz = wz - pose.position[2];

  const cosY = Math.cos(pose.yaw);
  const sinY = Math.sin(pose.yaw);
  const cx = dx * cosY - dz * sinY;
  const pz = dx * sinY + dz * cosY;

  const cosP = Math.cos(pose.pitch);
  const sinP = Math.sin(pose.pitch);
  const cy = dy * cosP + pz * sinP;
  const cz = -dy * sinP + pz * cosP;

  const depthZ = -cz;
  if (depthZ <= 0.25) return null;

  const fovRad = (pose.fovDeg * Math.PI) / 180;
  const tanHalfY = Math.tan(fovRad / 2);
  const tanHalfX = tanHalfY * aspect;

  const u = 0.5 + cx / (2 * tanHalfX * depthZ);
  const v = 0.5 - cy / (2 * tanHalfY * depthZ);
  return { u, v, depthZ };
}

function rgbToHex(r: number, g: number, b: number): string {
  const to2 = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

export interface ForegroundObjectSample {
  depthM: number;
  primaryColor?: string;
  accentColor?: string;
  measuredWidthM?: number;
  measuredHeightM?: number;
  measuredDepthM?: number;
  voxelPoints: [number, number, number, number, number, number][];
}

/**
 * Extracts foreground depth cluster (filtering out background wall bleed),
 * real dominant & accent RGB colors, measured 3D extent, and local 3D voxel geometry
 * for a detected 2D bounding box.
 */
export function sampleObjectForegroundStats(
  depth: Float32Array,
  dw: number,
  dh: number,
  rgba: Uint8ClampedArray | null,
  rgbW: number,
  rgbH: number,
  box: { x: number; y: number; w: number; h: number },
  pose: CameraPose,
  aspect: number
): ForegroundObjectSample {
  const x0 = Math.max(1, Math.floor((box.x + box.w * 0.12) * dw));
  const x1 = Math.min(dw - 2, Math.ceil((box.x + box.w * 0.88) * dw));
  const y0 = Math.max(1, Math.floor((box.y + box.h * 0.12) * dh));
  const y1 = Math.min(dh - 2, Math.ceil((box.y + box.h * 0.88) * dh));

  const samples: { x: number; y: number; d: number }[] = [];
  const stepX = Math.max(1, Math.floor((x1 - x0) / 22));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 22));

  for (let y = y0; y <= y1; y += stepY) {
    for (let x = x0; x <= x1; x += stepX) {
      const d = depth[y * dw + x];
      if (Number.isFinite(d) && d >= 0.42 && d <= 5.8) {
        samples.push({ x, y, d });
      }
    }
  }

  if (samples.length < 4) {
    return {
      depthM: getMedianDepthInBox(depth, dw, dh, box),
      voxelPoints: [],
    };
  }

  // Find dominant foreground depth mode using 18cm bins (avoids background wall bias)
  const binSize = 0.18;
  const bins = new Map<number, number>();
  const sortedD = samples.map((s) => s.d).sort((a, b) => a - b);
  const p20 = sortedD[Math.floor(sortedD.length * 0.2)];
  const p75 = sortedD[Math.floor(sortedD.length * 0.75)];

  for (const s of samples) {
    if (s.d <= p75 + 0.12) {
      const b = Math.floor(s.d / binSize);
      bins.set(b, (bins.get(b) || 0) + 1);
    }
  }

  let bestBin = Math.floor(p20 / binSize);
  let bestWeight = -1;
  for (const [b, cnt] of bins.entries()) {
    // Slightly prefer nearer cluster when counts tie (foreground object over rear wall)
    const fgBonus = b * binSize <= p20 + 0.45 ? 1.28 : 1.0;
    const score = cnt * fgBonus;
    if (score > bestWeight) {
      bestWeight = score;
      bestBin = b;
    }
  }

  const modeD = (bestBin + 0.5) * binSize;
  const fgTol = Math.max(0.32, modeD * 0.2);

  // Collect foreground 3D points & real RGB samples
  const fgPoints: { wx: number; wy: number; wz: number; r: number; g: number; b: number }[] = [];
  let sumX = 0;
  let sumZ = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  // Color quantization histogram (4x4x4 = 64 buckets) for dominant & accent color extraction
  const colorBuckets = new Map<number, { cnt: number; r: number; g: number; b: number }>();

  for (const s of samples) {
    if (Math.abs(s.d - modeD) > fgTol) continue;
    const u = (s.x + 0.5) / dw;
    const v = (s.y + 0.5) / dh;
    const [wx, wy, wz] = unprojectPoint(u, v, s.d, pose, aspect);
    if (wy < -0.08 || wy > 2.68) continue;

    let r = 210;
    let g = 212;
    let b = 216;
    if (rgba && rgbW > 0 && rgbH > 0) {
      const rx = Math.max(0, Math.min(rgbW - 1, Math.floor(u * rgbW)));
      const ry = Math.max(0, Math.min(rgbH - 1, Math.floor(v * rgbH)));
      const p4 = (ry * rgbW + rx) * 4;
      r = rgba[p4];
      g = rgba[p4 + 1];
      b = rgba[p4 + 2];

      const bk = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      const entry = colorBuckets.get(bk);
      if (entry) {
        entry.cnt++;
        entry.r += r;
        entry.g += g;
        entry.b += b;
      } else {
        colorBuckets.set(bk, { cnt: 1, r, g, b });
      }
    }

    fgPoints.push({ wx, wy: Math.max(0, wy), wz, r: r / 255, g: g / 255, b: b / 255 });
    sumX += wx;
    sumZ += wz;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
    if (wz < minZ) minZ = wz;
    if (wz > maxZ) maxZ = wz;
  }

  let primaryColor: string | undefined;
  let accentColor: string | undefined;
  if (colorBuckets.size > 0) {
    const ranked = [...colorBuckets.values()].sort((a, b) => b.cnt - a.cnt);
    const c1 = ranked[0];
    primaryColor = rgbToHex(c1.r / c1.cnt, c1.g / c1.cnt, c1.b / c1.cnt);
    if (ranked.length > 1) {
      // Pick second color that differs noticeably from primaryColor
      const r1 = c1.r / c1.cnt;
      const g1 = c1.g / c1.cnt;
      const b1 = c1.b / c1.cnt;
      const distinct = ranked.slice(1).find((c) => {
        const dr = c.r / c.cnt - r1;
        const dg = c.g / c.cnt - g1;
        const db = c.b / c.cnt - b1;
        return Math.hypot(dr, dg, db) > 36;
      });
      if (distinct) {
        accentColor = rgbToHex(distinct.r / distinct.cnt, distinct.g / distinct.cnt, distinct.b / distinct.cnt);
      }
    }
  }

  const voxelPoints: [number, number, number, number, number, number][] = [];
  if (fgPoints.length >= 4) {
    const cx = sumX / fgPoints.length;
    const cz = sumZ / fgPoints.length;
    const baseY = Math.max(0, minY);
    const cosR = Math.cos(-pose.yaw);
    const sinR = Math.sin(-pose.yaw);
    const seen = new Set<string>();
    const cell = 0.065;

    for (const pt of fgPoints) {
      if (voxelPoints.length >= 140) break;
      const dxW = pt.wx - cx;
      const dzW = pt.wz - cz;
      // Store in object-facing local frame
      const lx = dxW * cosR - dzW * sinR;
      const lz = dxW * sinR + dzW * cosR;
      const ly = Math.max(0, pt.wy - baseY);
      const qx = Math.round(lx / cell);
      const qy = Math.round(ly / cell);
      const qz = Math.round(lz / cell);
      const key = `${qx},${qy},${qz}`;
      if (seen.has(key)) continue;
      seen.add(key);
      voxelPoints.push([
        Number((qx * cell).toFixed(3)),
        Number((qy * cell).toFixed(3)),
        Number((qz * cell).toFixed(3)),
        Number(pt.r.toFixed(2)),
        Number(pt.g.toFixed(2)),
        Number(pt.b.toFixed(2)),
      ]);
    }
  }

  const measuredWidthM = fgPoints.length >= 6 ? clamp(maxX - minX, 0.14, 2.8) : undefined;
  const measuredHeightM = fgPoints.length >= 6 ? clamp(maxY - minY, 0.14, 2.4) : undefined;
  const measuredDepthM = fgPoints.length >= 6 ? clamp(maxZ - minZ, 0.14, 2.4) : undefined;

  return {
    depthM: Number(clamp(modeD, 0.45, 5.8).toFixed(2)),
    primaryColor,
    accentColor,
    measuredWidthM,
    measuredHeightM,
    measuredDepthM,
    voxelPoints,
  };
}

export const DEFAULT_DIMS: Record<ObjectCategory, [number, number, number]> = {
  bed: [1.65, 0.56, 2.02],
  desk: [1.35, 0.75, 0.68],
  table: [0.95, 0.52, 0.62],
  nightstand: [0.48, 0.52, 0.44],
  chair: [0.58, 0.96, 0.58],
  sofa: [1.82, 0.82, 0.86],
  wardrobe: [1.36, 2.04, 0.56],
  cabinet: [1.18, 0.68, 0.42],
  shelf: [0.94, 1.66, 0.36],
  tv: [1.12, 0.66, 0.12],
  monitor: [0.62, 0.44, 0.16],
  laptop: [0.35, 0.23, 0.24],
  lamp: [0.22, 0.42, 0.22],
  plant: [0.42, 0.88, 0.42],
  ac: [0.92, 0.3, 0.22],
  fridge: [0.68, 1.76, 0.64],
  washer: [0.6, 0.85, 0.58],
  appliance: [0.34, 0.52, 0.32],
  trash_bin: [0.26, 0.36, 0.26],
  luggage: [0.44, 0.66, 0.28],
  fan: [0.38, 1.15, 0.38],
  door: [0.9, 2.08, 0.09],
  window: [1.45, 1.28, 0.1],
  small_item: [0.26, 0.24, 0.24],
};

const WALL_BACKED_CATS = new Set<ObjectCategory>([
  'bed',
  'desk',
  'nightstand',
  'wardrobe',
  'cabinet',
  'shelf',
  'sofa',
  'tv',
  'fridge',
  'washer',
]);

export const WALL_MOUNTED_CATS = new Set<ObjectCategory>(['window', 'door', 'ac']);

// Hard filter blocking flat room surfaces / art / curtains / rugs (windows & doors are allowed as wall openings!)
const ARCH_IGNORE_RE =
  /窗帘|百叶窗|纱窗|墙面|墙壁|白墙|天花板|吊顶|顶棚|地板|木地板|地砖|装饰画|挂画|壁画|油画|画框|相框|海报|地毯|踢脚线|阴影|反光|curtain|blinds|wall|floor|ceiling|painting|poster|artwork|picture frame|rug|carpet|shadow/i;
const ARCH_SHORT_RE = /^(?:白墙|墙|地|顶|frame|wall)$/i;

export function isIgnoredArchitecturalFeature(name: string, rawLabel?: string): boolean {
  const n = (name || '').trim();
  const r = (rawLabel || '').trim();
  if (!n && !r) return true;
  if (/窗户|飘窗|落地窗|玻璃窗|房门|木门|卧室门|入户门|推拉门|^窗$|^门$|window|door/i.test(n)) {
    return false;
  }
  const isCabinet = /衣柜|书柜|床头柜|橱柜|立柜|鞋柜|电视柜|斗柜|柜|冰箱/.test(n);
  if (!isCabinet && (ARCH_IGNORE_RE.test(n) || ARCH_SHORT_RE.test(n))) return true;
  if (!isCabinet && r && !/^(window|door|ac)$/i.test(r) && (ARCH_IGNORE_RE.test(r) || ARCH_SHORT_RE.test(r))) {
    return true;
  }
  return false;
}

export function isValidObjectCategory(val: unknown): val is ObjectCategory {
  return typeof val === 'string' && Object.prototype.hasOwnProperty.call(DEFAULT_DIMS, val);
}

export function isValidPlacement(val: unknown): val is ObjectPlacement {
  return (
    val === 'against_wall' ||
    val === 'corner' ||
    val === 'center' ||
    val === 'on_surface' ||
    val === 'on_wall'
  );
}

export function isTabletopCategory(cat: ObjectCategory): boolean {
  return cat === 'monitor' || cat === 'laptop' || cat === 'lamp' || cat === 'small_item';
}

export function isWallMountedObject(category: ObjectCategory, name = ''): boolean {
  if (category === 'window' || category === 'door') return true;
  if (category === 'ac') return !/立式|柜机/.test(name);
  return false;
}

/**
 * Enforces category & realistic physical dimensions for named furniture/appliances/openings.
 */
export function normalizeObjectCategoryAndSize(obj: FittedObject3D): FittedObject3D {
  const name = obj.name || '';
  if (/床头柜/.test(name)) {
    obj.category = 'nightstand';
    obj.supportSurface = 'floor';
    obj.placement = obj.placement || 'against_wall';
    obj.size = [
      Number(clamp(obj.size[0], 0.38, 0.62).toFixed(2)),
      Number(clamp(obj.size[1], 0.44, 0.62).toFixed(2)),
      Number(clamp(obj.size[2], 0.34, 0.52).toFixed(2)),
    ];
    return obj;
  }
  if (/落地灯/.test(name)) {
    obj.category = 'lamp';
    obj.supportSurface = 'floor';
    obj.placement = 'corner';
    obj.position[1] = 0;
    obj.size = [
      Number(clamp(obj.size[0], 0.28, 0.44).toFixed(2)),
      Number(clamp(obj.size[1], 1.45, 1.78).toFixed(2)),
      Number(clamp(obj.size[2], 0.28, 0.44).toFixed(2)),
    ];
    return obj;
  }
  if (/台灯|床头灯/.test(name)) {
    obj.category = 'lamp';
    obj.supportSurface = 'tabletop';
    obj.placement = 'on_surface';
    obj.size = [
      Number(clamp(obj.size[0], 0.16, 0.3).toFixed(2)),
      Number(clamp(obj.size[1], 0.3, 0.5).toFixed(2)),
      Number(clamp(obj.size[2], 0.16, 0.3).toFixed(2)),
    ];
    return obj;
  }
  if (obj.category === 'ac' && /立式|柜机/.test(name)) {
    obj.supportSurface = 'floor';
    obj.placement = 'corner';
    obj.position[1] = 0;
    obj.size = [
      Number(clamp(obj.size[0], 0.38, 0.56).toFixed(2)),
      Number(clamp(obj.size[1], 1.65, 1.9).toFixed(2)),
      Number(clamp(obj.size[2], 0.34, 0.48).toFixed(2)),
    ];
    return obj;
  }
  if (isWallMountedObject(obj.category, name)) {
    obj.supportSurface = 'wall';
    obj.placement = 'on_wall';
  }

  const def = DEFAULT_DIMS[obj.category];
  obj.size = [
    Number(clamp(obj.size[0], def[0] * 0.62, def[0] * 1.42).toFixed(2)),
    Number(clamp(obj.size[1], def[1] * 0.62, def[1] * 1.35).toFixed(2)),
    Number(clamp(obj.size[2], def[2] * 0.62, def[2] * 1.4).toFixed(2)),
  ];
  return obj;
}

export interface VlmSpatialHints {
  distanceM?: number;
  placement?: ObjectPlacement;
  estWidthM?: number;
  estDepthM?: number;
  estHeightM?: number;
  color?: string;
  confidence?: number;
}

export function parseVlmSpatialHints(item: Record<string, unknown>): VlmSpatialHints {
  const hints: VlmSpatialHints = {};
  const d = Number(item.distanceM);
  if (Number.isFinite(d) && d >= 0.45 && d <= 6.8) hints.distanceM = Number(d.toFixed(2));
  if (isValidPlacement(item.placement)) hints.placement = item.placement;
  const w = Number(item.estWidthM);
  if (Number.isFinite(w) && w >= 0.12 && w <= 3.2) hints.estWidthM = Number(w.toFixed(2));
  const dp = Number(item.estDepthM);
  if (Number.isFinite(dp) && dp >= 0.08 && dp <= 3.2) hints.estDepthM = Number(dp.toFixed(2));
  const h = Number(item.estHeightM);
  if (Number.isFinite(h) && h >= 0.12 && h <= 3.2) hints.estHeightM = Number(h.toFixed(2));
  if (typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color.trim())) {
    hints.color = item.color.trim().toLowerCase();
  }
  const conf = Number(item.confidence);
  if (Number.isFinite(conf) && conf >= 0 && conf <= 1) {
    hints.confidence = Number(conf.toFixed(2));
  }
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
  };
}

/**
 * Builds a smoothed 1D spatial density histogram on upper-wall points and detects
 * the OUTERMOST significant wall peaks on `-` and `+` sides (ignoring inner furniture fronts).
 */
function findWallPeaks1D(
  values: number[],
  fallbackHalf: number
): { minWall: number; maxWall: number; hasNeg: boolean; hasPos: boolean } {
  if (values.length < 24) {
    return { minWall: -fallbackHalf, maxWall: fallbackHalf, hasNeg: false, hasPos: false };
  }

  const binSize = 0.1;
  const minRange = -4.6;
  const numBins = 92; // -4.6m .. +4.6m
  const hist = new Float32Array(numBins);

  for (let i = 0; i < values.length; i++) {
    const b = Math.floor((values[i] - minRange) / binSize);
    if (b >= 0 && b < numBins) hist[b] += 1;
  }

  const smooth = new Float32Array(numBins);
  for (let i = 0; i < numBins; i++) {
    const l = i > 0 ? hist[i - 1] : hist[i];
    const r = i < numBins - 1 ? hist[i + 1] : hist[i];
    smooth[i] = 0.25 * l + 0.5 * hist[i] + 0.25 * r;
  }

  const negLimitBin = Math.floor((-0.8 - minRange) / binSize); // 38
  const posStartBin = Math.floor((0.8 - minRange) / binSize); // 54

  let negMax = 0;
  let posMax = 0;
  for (let i = 3; i <= negLimitBin; i++) {
    if (smooth[i] > negMax) negMax = smooth[i];
  }
  for (let i = posStartBin; i < numBins - 3; i++) {
    if (smooth[i] > posMax) posMax = smooth[i];
  }

  const minCount = Math.max(3, values.length * 0.01);
  let negBin = -1;
  if (negMax >= minCount) {
    const thresh = Math.max(minCount, negMax * 0.26);
    for (let i = 3; i <= negLimitBin; i++) {
      if (smooth[i] >= thresh && smooth[i] >= smooth[i - 1] && smooth[i] >= smooth[i + 1]) {
        negBin = i;
        break;
      }
    }
    if (negBin < 0) {
      let best = negLimitBin;
      for (let i = 3; i <= negLimitBin; i++) {
        if (smooth[i] > smooth[best]) best = i;
      }
      negBin = best;
    }
  }

  let posBin = -1;
  if (posMax >= minCount) {
    const thresh = Math.max(minCount, posMax * 0.26);
    for (let i = numBins - 4; i >= posStartBin; i--) {
      if (smooth[i] >= thresh && smooth[i] >= smooth[i - 1] && smooth[i] >= smooth[i + 1]) {
        posBin = i;
        break;
      }
    }
    if (posBin < 0) {
      let best = posStartBin;
      for (let i = posStartBin; i < numBins - 3; i++) {
        if (smooth[i] > smooth[best]) best = i;
      }
      posBin = best;
    }
  }

  const q08 = clamp(quantile(values, 0.08), -3.25, -1.25);
  const q92 = clamp(quantile(values, 0.92), 1.25, 3.25);

  const hasNeg = negBin >= 0;
  const hasPos = posBin >= 0;
  const minWall = hasNeg ? clamp(minRange + (negBin + 0.5) * binSize, -3.35, -1.25) : q08;
  const maxWall = hasPos ? clamp(minRange + (posBin + 0.5) * binSize, 1.25, 3.35) : q92;

  return { minWall, maxWall, hasNeg, hasPos };
}

export function estimateManhattanOrientation(xs: number[], zs: number[]): number {
  if (xs.length < 50) return 0;
  let bestAngle = 0;
  let bestScore = -Infinity;

  const step = Math.max(1, Math.floor(xs.length / 450));
  const numBins = 64;
  const hx = new Uint16Array(numBins);
  const hz = new Uint16Array(numBins);

  for (let deg = -45; deg <= 45; deg += 3) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    hx.fill(0);
    hz.fill(0);
    const rx: number[] = [];
    const rz: number[] = [];

    for (let i = 0; i < xs.length; i += step) {
      const tx = xs[i] * cos - zs[i] * sin;
      const tz = xs[i] * sin + zs[i] * cos;
      rx.push(tx);
      rz.push(tz);
      const bx = Math.floor((tx + 4.5) / 0.14);
      const bz = Math.floor((tz + 4.5) / 0.14);
      if (bx >= 0 && bx < numBins) hx[bx]++;
      if (bz >= 0 && bz < numBins) hz[bz]++;
    }

    let sharpness = 0;
    for (let b = 0; b < numBins; b++) {
      sharpness += hx[b] * hx[b] + hz[b] * hz[b];
    }
    const w = Math.max(1.8, quantile(rx, 0.9) - quantile(rx, 0.1));
    const d = Math.max(1.8, quantile(rz, 0.9) - quantile(rz, 0.1));
    const score = sharpness / Math.sqrt(w * d);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = rad;
    }
  }
  return bestAngle;
}

export interface RoomFitResult {
  structure: RoomStructure;
  rawFloorY: number;
  alignRot: number;
  centerX: number;
  centerZ: number;
}

/**
 * Fits floor level, Manhattan orientation, center offset, and 4 enclosing walls from a point buffer.
 * Uses the upper wall band (`1.45m < y < 2.45m`) for X/Z peak histograms so inner furniture never shrinks room bounds.
 */
export function fitRoomStructureFromPoints(
  positions: ArrayLike<number>,
  pointCount: number,
  options?: {
    estimateRotation?: boolean;
    symmetricOrigin?: boolean;
    prevStructure?: RoomStructure;
    vlmRoomHint?: { width?: number; depth?: number };
  }
): RoomFitResult {
  const estimateRotation = options?.estimateRotation ?? true;
  const symmetricOrigin = options?.symmetricOrigin ?? false;
  const prev = options?.prevStructure;
  const vlmHint = options?.vlmRoomHint;

  const stride = Math.max(1, Math.floor(pointCount / 3600));
  const sampledY: number[] = [];
  for (let i = 0; i < pointCount; i += stride) {
    const y = positions[i * 3 + 1];
    if (Number.isFinite(y)) sampledY.push(y);
  }

  let rawFloorY = 0;
  if (sampledY.length > 40) {
    const yBins = new Uint16Array(30);
    for (let i = 0; i < sampledY.length; i++) {
      const b = Math.floor((sampledY[i] + 0.6) / 0.05);
      if (b >= 0 && b < 30) yBins[b]++;
    }
    let bestBin = -1;
    let bestCnt = 0;
    for (let b = 0; b < 22; b++) {
      if (yBins[b] > bestCnt) {
        bestCnt = yBins[b];
        bestBin = b;
      }
    }
    rawFloorY =
      bestBin >= 0 && bestCnt >= sampledY.length * 0.04
        ? -0.6 + (bestBin + 0.5) * 0.05
        : quantile(sampledY, 0.07);
    if (symmetricOrigin) {
      rawFloorY = clamp(rawFloorY, -0.22, 0.22);
    }
  }

  const rawCeilY = sampledY.length > 40 ? quantile(sampledY, 0.95) : 2.7;
  let roomHeight = clamp(rawCeilY - rawFloorY, 2.55, 3.2);

  // Prefer upper wall band (1.45m..2.45m) which is mostly clear of beds/desks/chairs
  const upperXs: number[] = [];
  const upperZs: number[] = [];
  const fullXs: number[] = [];
  const fullZs: number[] = [];
  const upperMaxY = Math.min(2.45, roomHeight - 0.1);

  for (let i = 0; i < pointCount; i += stride) {
    const ny = positions[i * 3 + 1] - rawFloorY;
    if (ny > 1.45 && ny < upperMaxY) {
      upperXs.push(positions[i * 3]);
      upperZs.push(positions[i * 3 + 2]);
    }
    if (ny > 0.45 && ny < roomHeight - 0.15) {
      fullXs.push(positions[i * 3]);
      fullZs.push(positions[i * 3 + 2]);
    }
  }

  const wallXs = upperXs.length >= 80 ? upperXs : fullXs;
  const wallZs = upperZs.length >= 80 ? upperZs : fullZs;

  const alignRot = estimateRotation ? estimateManhattanOrientation(wallXs, wallZs) : 0;
  const cosA = Math.cos(alignRot);
  const sinA = Math.sin(alignRot);

  const rotXs: number[] = [];
  const rotZs: number[] = [];
  if (alignRot === 0) {
    for (let i = 0; i < wallXs.length; i++) {
      rotXs.push(wallXs[i]);
      rotZs.push(wallZs[i]);
    }
  } else {
    for (let i = 0; i < wallXs.length; i++) {
      rotXs.push(wallXs[i] * cosA - wallZs[i] * sinA);
      rotZs.push(wallXs[i] * sinA + wallZs[i] * cosA);
    }
  }

  const peakX = findWallPeaks1D(rotXs, (prev?.width ?? 4.2) / 2);
  const peakZ = findWallPeaks1D(rotZs, (prev?.depth ?? 3.6) / 2);

  let centerX = 0;
  let centerZ = 0;
  let roomWidth: number;
  let roomDepth: number;

  if (symmetricOrigin) {
    const rawW =
      peakX.hasNeg && peakX.hasPos
        ? peakX.maxWall - peakX.minWall
        : 2 * Math.max(Math.abs(peakX.minWall), Math.abs(peakX.maxWall));
    const rawD =
      peakZ.hasNeg && peakZ.hasPos
        ? peakZ.maxWall - peakZ.minWall
        : 2 * Math.max(Math.abs(peakZ.minWall), Math.abs(peakZ.maxWall));
    roomWidth = clamp(rawW, 2.8, 6.5);
    roomDepth = clamp(rawD, 2.8, 6.5);

    if (vlmHint?.width && Number.isFinite(vlmHint.width)) {
      roomWidth = clamp(roomWidth * 0.68 + clamp(vlmHint.width, 2.8, 6.5) * 0.32, 2.8, 6.5);
    }
    if (vlmHint?.depth && Number.isFinite(vlmHint.depth)) {
      roomDepth = clamp(roomDepth * 0.68 + clamp(vlmHint.depth, 2.8, 6.5) * 0.32, 2.8, 6.5);
    }

    if (prev) {
      roomWidth = prev.width * 0.68 + roomWidth * 0.32;
      roomDepth = prev.depth * 0.68 + roomDepth * 0.32;
      roomHeight = prev.height * 0.75 + roomHeight * 0.25;
    }
  } else {
    centerX = (peakX.minWall + peakX.maxWall) / 2;
    centerZ = (peakZ.minWall + peakZ.maxWall) / 2;
    roomWidth = clamp(peakX.maxWall - peakX.minWall, 2.8, 6.5);
    roomDepth = clamp(peakZ.maxWall - peakZ.minWall, 2.8, 6.5);

    if (vlmHint?.width && Number.isFinite(vlmHint.width)) {
      roomWidth = clamp(roomWidth * 0.72 + clamp(vlmHint.width, 2.8, 6.5) * 0.28, 2.8, 6.5);
    }
    if (vlmHint?.depth && Number.isFinite(vlmHint.depth)) {
      roomDepth = clamp(roomDepth * 0.72 + clamp(vlmHint.depth, 2.8, 6.5) * 0.28, 2.8, 6.5);
    }
  }

  const w = Number(roomWidth.toFixed(2));
  const d = Number(roomDepth.toFixed(2));
  const h = Number(roomHeight.toFixed(2));

  return {
    structure: {
      width: w,
      depth: d,
      height: h,
      floorY: 0,
      center: [0, 0],
      rotationY: 0,
      walls: buildRoomWalls(w, d, h),
    },
    rawFloorY,
    alignRot,
    centerX,
    centerZ,
  };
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
  const surfaces = objects.filter(
    (o) =>
      o.category === 'desk' ||
      o.category === 'table' ||
      o.category === 'nightstand' ||
      o.category === 'cabinet'
  );
  if (surfaces.length === 0) return;

  const grouped = new Map<FittedObject3D, FittedObject3D[]>();

  for (const obj of objects) {
    if (obj.supportSurface === 'wall') continue;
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
  if (cat === 'bed') return 3.2;
  if (cat === 'desk') return 2.25;
  if (cat === 'monitor' || cat === 'tv') return 1.8;
  if (cat === 'wardrobe' || cat === 'sofa' || cat === 'shelf' || cat === 'cabinet') return 1.6;
  if (cat === 'fridge' || cat === 'washer' || cat === 'ac') return 1.5;
  if (cat === 'window' || cat === 'door') return 1.75;
  if (cat === 'table' || cat === 'nightstand') return 1.2;
  if (cat === 'chair' || cat === 'plant' || cat === 'lamp' || cat === 'fan') return 1.05;
  return 0.85;
}

/**
 * Intelligent spatial layout solver with strict inner-wall clamping (`WALL_INSET = 0.11m`),
 * architectural wall-mounted openings (windows, doors, wall ACs), inward-facing wall snapping,
 * 10-pass 2D AABB collision separation, chair tucking, and tabletop spreading.
 */
export function refineRoomLayout(
  objects: FittedObject3D[],
  structure: RoomStructure
): FittedObject3D[] {
  const halfW = structure.width / 2;
  const halfD = structure.depth / 2;
  const snappedWall = new Map<FittedObject3D, WallSide>();

  // Pass 1: Normalize dims + mount wall openings & snap wall-backed floor furniture
  for (const obj of objects) {
    normalizeObjectCategoryAndSize(obj);
    if (obj.supportSurface === 'tabletop') continue;

    const candidates: { side: WallSide; dist: number; rot: number }[] = [
      { side: 'north', dist: obj.position[2] + halfD, rot: 0 },
      { side: 'south', dist: halfD - obj.position[2], rot: Math.PI },
      { side: 'east', dist: halfW - obj.position[0], rot: -Math.PI / 2 },
      { side: 'west', dist: obj.position[0] + halfW, rot: Math.PI / 2 },
    ];
    candidates.sort((a, b) => a.dist - b.dist);
    const best = candidates[0];

    // Architectural wall-mounted objects (windows, doors, split ACs) mount flush onto inner wall face
    if (obj.supportSurface === 'wall' || isWallMountedObject(obj.category, obj.name)) {
      obj.supportSurface = 'wall';
      obj.placement = 'on_wall';
      obj.rotationY = best.rot;
      const wallFaceInset = 0.085; // flush with inner wall face
      const depthHalf = obj.size[2] * 0.5;
      if (best.side === 'north') {
        obj.position[2] = Number((-halfD + wallFaceInset + depthHalf * 0.4).toFixed(2));
        obj.position[0] = Number(clamp(obj.position[0], -halfW + obj.size[0] * 0.5 + 0.18, halfW - obj.size[0] * 0.5 - 0.18).toFixed(2));
      } else if (best.side === 'south') {
        obj.position[2] = Number((halfD - wallFaceInset - depthHalf * 0.4).toFixed(2));
        obj.position[0] = Number(clamp(obj.position[0], -halfW + obj.size[0] * 0.5 + 0.18, halfW - obj.size[0] * 0.5 - 0.18).toFixed(2));
      } else if (best.side === 'east') {
        obj.position[0] = Number((halfW - wallFaceInset - depthHalf * 0.4).toFixed(2));
        obj.position[2] = Number(clamp(obj.position[2], -halfD + obj.size[0] * 0.5 + 0.18, halfD - obj.size[0] * 0.5 - 0.18).toFixed(2));
      } else {
        obj.position[0] = Number((-halfW + wallFaceInset + depthHalf * 0.4).toFixed(2));
        obj.position[2] = Number(clamp(obj.position[2], -halfD + obj.size[0] * 0.5 + 0.18, halfD - obj.size[0] * 0.5 - 0.18).toFixed(2));
      }
      if (obj.category === 'door') {
        obj.position[1] = 0;
      } else if (obj.category === 'window') {
        obj.position[1] = Number(clamp(structure.height * 0.34, 0.78, 1.02).toFixed(2));
      } else if (obj.category === 'ac') {
        obj.position[1] = Number(clamp(structure.height - obj.size[1] - 0.28, 1.85, 2.35).toFixed(2));
      }
      snappedWall.set(obj, best.side);
      continue;
    }

    const isNightstand = obj.category === 'nightstand' || (obj.category === 'table' && obj.size[0] < 0.72 && obj.size[2] < 0.72);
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

  // Pass 2: 10-pass 2D AABB collision separation across ALL floor objects (excluding tabletop & wall-mounted)
  const floorObjs = objects.filter((o) => o.supportSurface === 'floor');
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

  for (const obj of floorObjs) {
    clampObjectToRoom(obj, structure);
  }

  // Pass 4: Snap & spread tabletop items onto desk/table/nightstand/cabinet surfaces
  snapTabletopObjects(objects);
  return objects;
}

export function clusterAndFitObjects(
  candidates: Raw3DCandidate[],
  structure: RoomStructure,
  maxObjects = 24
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
    const wallMounted = isWallMountedObject(cl.category, best.zhName || cl.zhName);
    const tabletop = !wallMounted && !isFloorLamp && (isTabletopCategory(cl.category) || best.placement === 'on_surface');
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
      supportSurface: wallMounted ? 'wall' : tabletop ? 'tabletop' : 'floor',
      placement: best.placement,
      distanceM: best.distanceM,
      observations: cl.members.length,
      confirmed: cl.members.length >= 2 || best.score >= 0.76,
    };
    return clampObjectToRoom(normalizeObjectCategoryAndSize(obj), structure);
  });

  return refineRoomLayout(fittedObjects, structure);
}

export function mergeFittedObjectIncremental(
  existing: FittedObject3D[],
  incoming: FittedObject3D,
  structure: RoomStructure,
  maxObjects = 26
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
    observations: incoming.observations ?? 1,
    confirmed: incoming.confirmed ?? incoming.confidence >= 0.78,
  });

  const radius = getMergeRadius(normalizedIncoming.category);
  let matchIdx = -1;
  let bestDist = Infinity;

  for (let i = 0; i < next.length; i++) {
    const cur = next[i];
    const sameCat = cur.category === normalizedIncoming.category;
    const sameName = cur.name.trim() === normalizedIncoming.name.trim();
    const dist = Math.hypot(
      cur.position[0] - normalizedIncoming.position[0],
      cur.position[2] - normalizedIncoming.position[2]
    );
    // Also merge very close conflicting labels (within 0.48m on same supportSurface) to prevent ghost duplicates!
    const closeSpatialDup =
      dist < 0.48 &&
      cur.supportSurface === normalizedIncoming.supportSurface &&
      cur.supportSurface !== 'wall';
    if (!sameCat && !sameName && !closeSpatialDup) continue;

    if (sameCat && cur.category === 'bed') {
      matchIdx = i;
      break;
    }
    const limit = sameName ? radius * 1.25 : sameCat ? radius : 0.48;
    if (dist < limit && dist < bestDist) {
      bestDist = dist;
      matchIdx = i;
    }
  }

  if (matchIdx >= 0) {
    const cur = next[matchIdx];
    const curObs = cur.observations ?? 1;
    const incObs = normalizedIncoming.observations ?? 1;
    const totalObs = curObs + incObs;
    const curScore = cur.confidence * (1 + Math.min(3, curObs) * 0.08);
    const incScore = normalizedIncoming.confidence * (1 + Math.min(3, incObs) * 0.08);
    const incomingBetter = incScore >= curScore || cur.rawLabel === 'dfm_fallback';

    const wNew = incomingBetter ? 0.42 : 0.22;
    const wOld = 1 - wNew;
    cur.position[0] = Number((cur.position[0] * wOld + normalizedIncoming.position[0] * wNew).toFixed(2));
    cur.position[2] = Number((cur.position[2] * wOld + normalizedIncoming.position[2] * wNew).toFixed(2));
    cur.size = [
      Number((cur.size[0] * 0.65 + normalizedIncoming.size[0] * 0.35).toFixed(2)),
      Number((cur.size[1] * 0.65 + normalizedIncoming.size[1] * 0.35).toFixed(2)),
      Number((cur.size[2] * 0.65 + normalizedIncoming.size[2] * 0.35).toFixed(2)),
    ];
    cur.observations = totalObs;
    cur.confirmed = Boolean(cur.confirmed || normalizedIncoming.confirmed || totalObs >= 2);
    cur.confidence = Number(
      Math.min(0.99, Math.max(cur.confidence, normalizedIncoming.confidence) + (totalObs >= 2 ? 0.03 : 0)).toFixed(2)
    );

    if (incomingBetter) {
      cur.name = normalizedIncoming.name;
      cur.category = normalizedIncoming.category;
      cur.rawLabel = normalizedIncoming.rawLabel;
      if (normalizedIncoming.note) cur.note = normalizedIncoming.note;
      if (normalizedIncoming.thumbnailUrl) cur.thumbnailUrl = normalizedIncoming.thumbnailUrl;
      if (normalizedIncoming.placement) cur.placement = normalizedIncoming.placement;
      if (typeof normalizedIncoming.distanceM === 'number') cur.distanceM = normalizedIncoming.distanceM;
      if (normalizedIncoming.primaryColor) cur.primaryColor = normalizedIncoming.primaryColor;
      if (normalizedIncoming.accentColor) cur.accentColor = normalizedIncoming.accentColor;
      cur.supportSurface = normalizedIncoming.supportSurface;
    } else {
      if (!cur.thumbnailUrl && normalizedIncoming.thumbnailUrl) cur.thumbnailUrl = normalizedIncoming.thumbnailUrl;
      if (!cur.primaryColor && normalizedIncoming.primaryColor) cur.primaryColor = normalizedIncoming.primaryColor;
      if (!cur.accentColor && normalizedIncoming.accentColor) cur.accentColor = normalizedIncoming.accentColor;
    }

    // Keep the richer scanned 3D local voxel cloud for real-geometry reconstruction
    if (
      normalizedIncoming.voxelPoints &&
      normalizedIncoming.voxelPoints.length > (cur.voxelPoints?.length ?? 0)
    ) {
      cur.voxelPoints = normalizedIncoming.voxelPoints;
    }

    normalizeObjectCategoryAndSize(cur);
    if (cur.supportSurface !== 'wall') {
      clampObjectToRoom(cur, structure);
    }
  } else if (next.length < maxObjects) {
    if (normalizedIncoming.supportSurface !== 'wall') {
      clampObjectToRoom(normalizedIncoming, structure);
    }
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
  frames: FrameVisionResult[],
  pipelineMode: string,
  settings: ScanSettings,
  title: string
): Promise<RoomScanResult> {
  const voxelCloud = new VoxelPointCloud(0.045, 52000);
  const rawObjects: Raw3DCandidate[] = [];

  for (const fr of frames) {
    const { depthMap, depthWidth: dw, depthHeight: dh, pose, keyframe } = fr;
    const aspect = keyframe.width / Math.max(1, keyframe.height);
    const rgba = await sampleRgbaGrid(keyframe.dataUrl, dw, dh);
    const edgeMask = computeDepthEdgeMask(depthMap, dw, dh, 0.14);

    const targetPerFrame = Math.max(1100, Math.floor(32000 / Math.max(1, frames.length)));
    const stride = Math.max(2, Math.round(Math.sqrt((dw * dh) / targetPerFrame)));
    const yMin = Math.max(2, Math.floor(dh * 0.08)); // skip ceiling glare top strip

    for (let y = yMin; y < dh - 2; y += stride) {
      for (let x = 2; x < dw - 2; x += stride) {
        const idx = y * dw + x;
        if (edgeMask[idx] === 1) continue;
        const d = depthMap[idx];
        if (d < 0.65 || d > 5.0) continue;
        const [wx, wy, wz] = unprojectPoint((x + 0.5) / dw, (y + 0.5) / dh, d, pose, aspect);
        if (wy < -0.05 || wy > 2.65) continue;
        const p = idx * 4;
        voxelCloud.addPoint(
          wx,
          clamp(wy, 0, 2.65),
          wz,
          rgba[p] / 255,
          rgba[p + 1] / 255,
          rgba[p + 2] / 255,
          fr.keyframe.index
        );
      }
    }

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

  const rawView = voxelCloud.getRawPositionsView();
  let { structure, rawFloorY, alignRot, centerX: cx, centerZ: cz } = fitRoomStructureFromPoints(
    rawView.positions,
    rawView.count,
    { estimateRotation: true, symmetricOrigin: false }
  );
  let cosA = Math.cos(alignRot);
  let sinA = Math.sin(alignRot);
  let halfW = structure.width / 2;
  let halfD = structure.depth / 2;

  const trajectory: CameraPose[] = frames.map((fr) => {
    const [px, py, pz] = fr.pose.position;
    const rx = px * cosA - pz * sinA - cx;
    const rz = px * sinA + pz * cosA - cz;
    return {
      ...fr.pose,
      position: [
        clamp(rx, -halfW + 0.35, halfW - 0.35),
        clamp(py - rawFloorY, 0.95, 1.75),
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
      y: Math.max(0, c.y - rawFloorY),
      z: clamp(rz, -halfD + 0.25, halfD - 0.25),
      yaw: c.yaw - alignRot,
    };
  });

  let fittedObjects = clusterAndFitObjects(transformedCands, structure, 22);
  let roomType = '室内房间';
  let summary = '';

  const canCallVlm =
    settings.vlm.enabled &&
    (settings.vlm.provider === 'builtin' || Boolean(settings.vlm.apiKey.trim()));

  if (canCallVlm && frames.length > 0) {
    try {
      const contactSheetBase64 = await buildContactSheetBase64(frames.map((f) => f.keyframe));
      const resp = await fetch('/api/vlm-identify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'batch',
          provider: settings.vlm.provider,
          apiKey: settings.vlm.apiKey.trim(),
          baseUrl: settings.vlm.baseUrl,
          model: settings.vlm.model,
          contactSheetBase64,
          existingObjects: fittedObjects.map((o) => ({
            id: o.id,
            rawLabel: o.rawLabel,
            name: o.name,
            category: o.category,
          })),
        }),
      });

      if (resp.ok) {
        const vlmData = await resp.json();
        if (vlmData.roomType) roomType = String(vlmData.roomType);
        if (vlmData.summary) summary = String(vlmData.summary);

        const vlmRoomW = Number(vlmData.estRoomWidthM);
        const vlmRoomD = Number(vlmData.estRoomDepthM);
        if (
          (Number.isFinite(vlmRoomW) && vlmRoomW >= 2.0 && vlmRoomW <= 9.0) ||
          (Number.isFinite(vlmRoomD) && vlmRoomD >= 2.0 && vlmRoomD <= 9.0)
        ) {
          const refit = fitRoomStructureFromPoints(rawView.positions, rawView.count, {
            estimateRotation: true,
            symmetricOrigin: false,
            vlmRoomHint: {
              width: Number.isFinite(vlmRoomW) ? vlmRoomW : undefined,
              depth: Number.isFinite(vlmRoomD) ? vlmRoomD : undefined,
            },
          });
          structure = refit.structure;
          rawFloorY = refit.rawFloorY;
          alignRot = refit.alignRot;
          cx = refit.centerX;
          cz = refit.centerZ;
          cosA = Math.cos(alignRot);
          sinA = Math.sin(alignRot);
          halfW = structure.width / 2;
          halfD = structure.depth / 2;
        }

        const unmatchedRefined: Record<string, unknown>[] = [];
        if (Array.isArray(vlmData.refinedObjects)) {
          for (const ref of vlmData.refinedObjects) {
            const target = fittedObjects.find((o) => o.id === ref.id);
            if (!target) {
              unmatchedRefined.push(ref as Record<string, unknown>);
              continue;
            }
            if (ref.name) target.name = String(ref.name);
            if (isValidObjectCategory(ref.category)) {
              const cat: ObjectCategory = ref.category;
              target.category = cat;
              target.supportSurface = isWallMountedObject(cat, target.name)
                ? 'wall'
                : isTabletopCategory(cat)
                  ? 'tabletop'
                  : 'floor';
              const def = DEFAULT_DIMS[cat];
              target.size = [def[0], def[1], def[2]];
            }
            if (ref.note) target.note = String(ref.note);
            const sp = parseVlmSpatialHints(ref as Record<string, unknown>);
            if (sp.placement) {
              target.placement = sp.placement;
              if (sp.placement === 'on_surface') target.supportSurface = 'tabletop';
              if (sp.placement === 'on_wall') target.supportSurface = 'wall';
            }
            if (typeof sp.distanceM === 'number') target.distanceM = sp.distanceM;
            if (sp.color) target.primaryColor = sp.color;
            if (typeof sp.confidence === 'number') target.confidence = Math.max(target.confidence, sp.confidence);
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

        const extraItemsToPlace: Record<string, unknown>[] = [
          ...(Array.isArray(vlmData.extraItems) ? vlmData.extraItems : []),
          ...unmatchedRefined,
        ];

        if (extraItemsToPlace.length > 0) {
          for (let ei = 0; ei < extraItemsToPlace.length && ei < 14; ei++) {
            const extra = extraItemsToPlace[ei];
            const extraName = String(extra.name || '').trim();
            if (!extraName || isIgnoredArchitecturalFeature(extraName, String(extra.category || ''))) {
              continue;
            }
            const cat: ObjectCategory = isValidObjectCategory(extra.category)
              ? extra.category
              : 'small_item';
            const sp = parseVlmSpatialHints(extra);
            const rawFIdx = Number(extra.frameIndex);
            const fallbackFIdx = Math.floor((ei * frames.length) / Math.max(1, extraItemsToPlace.length));
            const fIdx = Math.max(
              0,
              Math.min(frames.length - 1, Number.isFinite(rawFIdx) ? rawFIdx : fallbackFIdx)
            );
            const fr = frames[fIdx];
            const rx = clamp(Number(extra.relativeX) || 0.5, 0.08, 0.92);
            const ry = clamp(Number(extra.relativeY) || 0.55, 0.1, 0.92);
            const rw = clamp(Number(extra.relativeW) || 0.22, 0.06, 0.85);
            const rh = clamp(Number(extra.relativeH) || 0.22, 0.06, 0.85);
            const box = {
              x: clamp(rx - rw * 0.5, 0.01, 0.96),
              y: clamp(ry - rh * 0.5, 0.01, 0.96),
              w: rw,
              h: rh,
            };
            const aspect = fr.keyframe.width / Math.max(1, fr.keyframe.height);
            let frameRgba: Uint8ClampedArray | null = null;
            try {
              frameRgba = await sampleRgbaGrid(fr.keyframe.dataUrl, fr.depthWidth, fr.depthHeight);
            } catch {
              frameRgba = null;
            }
            const fgSample = sampleObjectForegroundStats(
              fr.depthMap,
              fr.depthWidth,
              fr.depthHeight,
              frameRgba,
              fr.depthWidth,
              fr.depthHeight,
              box,
              fr.pose,
              aspect
            );
            const fusedD =
              typeof sp.distanceM === 'number'
                ? 0.55 * fgSample.depthM + 0.45 * sp.distanceM
                : fgSample.depthM;
            const [ox, , oz] = unprojectPoint(rx, ry, fusedD, fr.pose, aspect);
            const wx = clamp(ox * cosA - oz * sinA - cx, -halfW + 0.2, halfW - 0.2);
            const wz = clamp(ox * sinA + oz * cosA - cz, -halfD + 0.2, halfD - 0.2);
            const def = DEFAULT_DIMS[cat];
            const isFloorLamp = /落地灯/.test(extraName);
            const wallMounted = isWallMountedObject(cat, extraName) || sp.placement === 'on_wall';
            const tabletop = !wallMounted && !isFloorLamp && (isTabletopCategory(cat) || sp.placement === 'on_surface');

            fittedObjects.push(
              normalizeObjectCategoryAndSize({
                id: `vlm-${fittedObjects.length + 1}`,
                name: extraName,
                rawLabel: 'vlm_extra',
                category: cat,
                confidence: sp.confidence ?? 0.86,
                position: [Number(wx.toFixed(2)), tabletop ? 0.75 : 0, Number(wz.toFixed(2))],
                size: [
                  sp.estWidthM ?? (fgSample.measuredWidthM ? 0.6 * def[0] + 0.4 * fgSample.measuredWidthM : def[0]),
                  sp.estHeightM ?? (fgSample.measuredHeightM ? 0.65 * def[1] + 0.35 * fgSample.measuredHeightM : def[1]),
                  sp.estDepthM ?? def[2],
                ],
                rotationY: 0,
                frameFirstSeen: fIdx,
                note: typeof extra.note === 'string' && extra.note.trim() ? extra.note.trim() : '云端空间语义识别',
                supportSurface: wallMounted ? 'wall' : tabletop ? 'tabletop' : 'floor',
                placement: sp.placement,
                distanceM: Number(fusedD.toFixed(2)),
                primaryColor: fgSample.primaryColor || sp.color,
                accentColor: fgSample.accentColor || (fgSample.primaryColor && sp.color && sp.color !== fgSample.primaryColor ? sp.color : undefined),
                observations: 1,
                confirmed: (sp.confidence ?? 0.86) >= 0.74,
                voxelPoints: fgSample.voxelPoints.length >= 6 ? fgSample.voxelPoints : undefined,
              })
            );
          }
        }

        fittedObjects = deduplicateFittedObjects(fittedObjects, structure, 26);
        pipelineMode +=
          settings.vlm.provider === 'builtin' ? ' + 内置云端视觉模型' : ' + 云端 VLM 语义增强';
      }
    } catch (err) {
      console.warn('VLM refinement failed:', err);
    }
  }

  const pointCloud = voxelCloud.exportTransformed(cosA, sinA, cx, cz, rawFloorY, 1, {
    maxHalfW: halfW + 0.25,
    maxHalfD: halfD + 0.25,
    maxY: 2.65,
  });

  if (!summary) {
    summary = `估算空间约 ${structure.width}m × ${structure.depth}m × ${structure.height}m，共融合 ${pointCloud.count.toLocaleString()} 个体素 3D 点云，拟合出 ${fittedObjects.length} 个语义物体。`;
  }

  return {
    id: `scan-${Date.now()}`,
    title,
    createdAt: Date.now(),
    roomType,
    summary,
    pipelineMode,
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
}
