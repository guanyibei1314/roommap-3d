import type {
  BoundingBox2D,
  CameraPose,
  Detection2D,
  ObjectCategory,
  PipelineProgress,
  RawKeyframe,
  ScanSettings,
} from '../types';

export interface FrameVisionResult {
  keyframe: RawKeyframe;
  pose: CameraPose;
  depthMap: Float32Array; // calibrated metric depth in meters [0.65, 5.5]
  depthWidth: number;
  depthHeight: number;
  depthPreviewUrl: string;
  detections: Detection2D[];
}

export interface PlanarRoomPrior {
  halfW: number;
  halfD: number;
  height: number;
}

const DEFAULT_POSE: CameraPose = {
  frameIndex: 0,
  timestamp: 0,
  position: [0, 1.32, 0],
  yaw: 0,
  pitch: -0.06,
  fovDeg: 66,
};

const LABEL_MAP: Record<string, { zh: string; category: ObjectCategory }> = {
  bed: { zh: '床', category: 'bed' },
  chair: { zh: '椅子', category: 'chair' },
  couch: { zh: '沙发', category: 'sofa' },
  sofa: { zh: '沙发', category: 'sofa' },
  'dining table': { zh: '书桌/餐桌', category: 'desk' },
  table: { zh: '桌子', category: 'table' },
  desk: { zh: '书桌', category: 'desk' },
  tv: { zh: '显示器/电视', category: 'monitor' },
  monitor: { zh: '显示器', category: 'monitor' },
  laptop: { zh: '笔记本电脑', category: 'laptop' },
  keyboard: { zh: '键盘', category: 'small_item' },
  mouse: { zh: '鼠标', category: 'small_item' },
  'potted plant': { zh: '盆栽绿植', category: 'plant' },
  book: { zh: '书籍', category: 'small_item' },
  bottle: { zh: '水瓶/饮料', category: 'small_item' },
  cup: { zh: '水杯', category: 'small_item' },
  clock: { zh: '时钟', category: 'small_item' },
  vase: { zh: '花瓶摆件', category: 'small_item' },
  backpack: { zh: '双肩包', category: 'small_item' },
  handbag: { zh: '手提包', category: 'small_item' },
  suitcase: { zh: '行李箱', category: 'luggage' },
  refrigerator: { zh: '冰箱', category: 'fridge' },
  microwave: { zh: '微波炉', category: 'appliance' },
  oven: { zh: '烤箱', category: 'appliance' },
  lamp: { zh: '台灯', category: 'lamp' },
  wardrobe: { zh: '衣柜', category: 'wardrobe' },
  cabinet: { zh: '矮柜', category: 'cabinet' },
  nightstand: { zh: '床头柜', category: 'nightstand' },
  shelf: { zh: '书架/置物架', category: 'shelf' },
  fan: { zh: '电风扇', category: 'fan' },
  'trash bin': { zh: '垃圾桶', category: 'trash_bin' },
  'air conditioner': { zh: '壁挂空调', category: 'ac' },
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function mapLabel(rawLabel: string): { zh: string; category: ObjectCategory } {
  const key = rawLabel.toLowerCase().trim();
  if (LABEL_MAP[key]) return LABEL_MAP[key];
  return { zh: rawLabel, category: 'small_item' };
}

async function loadImageToCanvas(
  dataUrl: string,
  targetW: number,
  targetH: number
): Promise<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; data: Uint8ClampedArray }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('图片加载失败'));
    el.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, targetW, targetH);
  return { canvas, ctx, data: ctx.getImageData(0, 0, targetW, targetH).data };
}

export function toGrayscale(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  return gray;
}

/**
 * Fast subsampled Laplacian variance sharpness metric.
 * Higher values indicate crisper, less motion-blurred frames for Cloud VLM recognition.
 */
export function computeFrameSharpness(gray: Float32Array, w: number, h: number): number {
  if (w < 8 || h < 8) return 0;
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 2; y < h - 2; y += 3) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += 3) {
      const idx = row + x;
      const lap =
        gray[idx - 1] + gray[idx + 1] + gray[idx - w] + gray[idx + w] - 4 * gray[idx];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

/**
 * Computes a binary discontinuity mask (`1` = flying-pixel depth jump, `0` = valid surface).
 * Unprojection MUST skip masked pixels to prevent streaking artifacts between foreground objects and walls.
 */
export function computeDepthEdgeMask(
  depth: Float32Array,
  w: number,
  h: number,
  relThreshold = 0.14
): Uint8Array {
  const mask = new Uint8Array(w * h);
  const stepThresh = relThreshold * 0.85;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (x === 0 || x === w - 1 || y === 0 || y === h - 1) {
        mask[idx] = 1;
        continue;
      }
      const d = depth[idx];
      if (!Number.isFinite(d) || d <= 0.05) {
        mask[idx] = 1;
        continue;
      }
      const dL = depth[idx - 1];
      const dR = depth[idx + 1];
      const dU = depth[idx - w];
      const dD = depth[idx + w];

      const invD = 1 / d;
      if (
        Math.abs(dR - dL) * invD > relThreshold ||
        Math.abs(dD - dU) * invD > relThreshold ||
        Math.abs(dR - d) * invD > stepThresh ||
        Math.abs(d - dL) * invD > stepThresh ||
        Math.abs(dD - d) * invD > stepThresh ||
        Math.abs(d - dU) * invD > stepThresh
      ) {
        mask[idx] = 1;
      }
    }
  }
  return mask;
}

/**
 * Edge-preserving 3x3 smoothing that reduces micro-noise on walls/floor
 * WITHOUT blurring across foreground-to-background depth jumps.
 */
function edgePreservingSmooth(depth: Float32Array, w: number, h: number, relDiffLimit = 0.11): Float32Array {
  const out = new Float32Array(depth);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const c = depth[idx];
      const tol = c * relDiffLimit;
      let sum = c * 2;
      let wSum = 2;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const v = depth[(y + dy) * w + (x + dx)];
          if (Math.abs(v - c) <= tol) {
            sum += v;
            wSum += 1;
          }
        }
      }
      out[idx] = sum / wSum;
    }
  }
  return out;
}

// Persistent fallback calibration parameters when a frame looks up or straight at a close wall with no visible floor
let hasCalibHistory = false;
let lastCalibP = 0.46;
let lastCalibQ = 0.48;

/**
 * Calibrates a relative disparity map (higher = closer, e.g. Depth Anything V2) into metric depth [m]
 * by anchoring lower-band floor pixels (`vNorm ∈ [0.66, 0.99]`) against the pinhole floor plane `y = 0`.
 * Uses exact inverse-depth affine regression (`1 / Z = p * dispNorm + q`) with tight indoor wall bounds
 * so 1.8m–2.2m room walls reconstruct accurately without collapsing or overshooting.
 */
export function calibrateRelativeDepthToMetric(
  relDisp: Float32Array,
  w: number,
  h: number,
  pose: CameraPose,
  aspect?: number
): Float32Array {
  const n = w * h;
  const out = new Float32Array(n);
  if (n === 0) return out;

  // 1. Robust p02..p98 disparity normalization (0 far .. 1 near)
  const sampleStep = Math.max(1, Math.floor(n / 600));
  const samples: number[] = [];
  for (let i = 0; i < n; i += sampleStep) {
    const v = relDisp[i];
    if (Number.isFinite(v)) samples.push(v);
  }
  samples.sort((a, b) => a - b);
  const p02 = samples.length > 10 ? samples[Math.floor(samples.length * 0.02)] : 0;
  const p98 = samples.length > 10 ? samples[Math.floor(samples.length * 0.98)] : 1;
  const span = Math.max(1e-4, p98 - p02);

  const dispNorm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    dispNorm[i] = clamp((relDisp[i] - p02) / span, 0, 1);
  }

  // 2. Collect pinhole floor-plane anchors across lower image rows (vNorm in [0.66, 0.99])
  const camH = clamp(pose.position[1] || 1.35, 0.75, 2.05);
  const fovRad = ((pose.fovDeg || 66) * Math.PI) / 180;
  const tanHalfY = Math.tan(fovRad / 2);
  const cosP = Math.cos(pose.pitch);
  const sinP = Math.sin(pose.pitch);
  void aspect;

  const yStart = Math.max(1, Math.floor(h * 0.66));
  const yEnd = h - 1;
  const xStart = Math.floor(w * 0.12);
  const xEnd = Math.ceil(w * 0.88);

  const rawRows: { disp: number; invD: number }[] = [];
  for (let y = yStart; y <= yEnd; y++) {
    const vNorm = (y + 0.5) / h;
    // Exact camera-Z depth to flat floor y=0 matching unprojectPoint()
    const downSlope = (vNorm - 0.5) * 2 * tanHalfY * cosP - sinP;
    if (downSlope < 0.08) continue;
    const dFloor = clamp(camH / downSlope, 0.85, 5.2);

    // 20th percentile of dispNorm picks exposed floor strip even when bed/desk covers most of row
    const rowVals: number[] = [];
    for (let x = xStart; x < xEnd; x += 2) {
      rowVals.push(dispNorm[y * w + x]);
    }
    if (rowVals.length < 4) continue;
    rowVals.sort((a, b) => a - b);
    rawRows.push({ disp: rowVals[Math.floor(rowVals.length * 0.2)], invD: 1 / dFloor });
  }

  // Filter out vertical-wall rows above the baseboard knee (`d(disp)/dv > 0` on floor)
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const prev = i > 0 ? rawRows[i - 1].disp : rawRows[i].disp;
    const next = i < rawRows.length - 1 ? rawRows[i + 1].disp : rawRows[i].disp;
    const slope = (next - prev) * 0.5;
    if (slope > 0.0022 || (xs.length > 0 && rawRows[i].disp > rawRows[0].disp + 0.015)) {
      xs.push(rawRows[i].disp);
      ys.push(rawRows[i].invD);
    }
  }
  if (xs.length < 3 && rawRows.length >= 4) {
    const totalRise = rawRows[rawRows.length - 1].disp - rawRows[0].disp;
    if (totalRise > 0.03) {
      for (const r of rawRows) {
        xs.push(r.disp);
        ys.push(r.invD);
      }
    }
  }

  let p = lastCalibP;
  let q = lastCalibQ;

  if (xs.length >= 3) {
    const weights = new Float32Array(xs.length).fill(1);
    for (let iter = 0; iter < 3; iter++) {
      let sw = 0;
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let sxy = 0;
      for (let i = 0; i < xs.length; i++) {
        const wt = weights[i];
        sw += wt;
        sx += wt * xs[i];
        sy += wt * ys[i];
        sxx += wt * xs[i] * xs[i];
        sxy += wt * xs[i] * ys[i];
      }
      const denom = sw * sxx - sx * sx;
      if (denom > 1e-6) {
        const candP = (sw * sxy - sx * sy) / denom;
        const candQ = (sy - candP * sx) / sw;
        if (candP > 0.015 && candP < 1.8) {
          // Allow small positive slopes (0.02+) for front-facing wall frames with narrow floor strips!
          p = clamp(candP, 0.02, 1.35);
          q = clamp(candQ, 0.25, 0.62);
        } else {
          p = 0.22;
          const shifts = xs.map((xv, i) => ys[i] - p * xv).sort((u, v) => u - v);
          q = clamp(shifts[Math.floor(shifts.length / 2)], 0.28, 0.58);
        }
      }
      for (let i = 0; i < xs.length; i++) {
        const err = Math.abs(p * xs[i] + q - ys[i]);
        weights[i] = 1 / (1 + err / 0.05);
      }
    }

    // Keep far-wall inverse depth in realistic indoor range [1.68m .. 3.4m]
    const farInv = p * 0.06 + q;
    if (farInv > 0.6) {
      const scale = 0.56 / farInv;
      p *= scale;
      q *= scale;
    } else if (farInv < 0.3) {
      const scale = 0.33 / Math.max(0.1, farInv);
      p *= scale;
      q *= scale;
    }

    if (hasCalibHistory) {
      lastCalibP = lastCalibP * 0.35 + p * 0.65;
      lastCalibQ = lastCalibQ * 0.35 + q * 0.65;
    } else {
      lastCalibP = p;
      lastCalibQ = q;
      hasCalibHistory = true;
    }
    p = lastCalibP;
    q = lastCalibQ;
  }

  for (let i = 0; i < n; i++) {
    const invD = Math.max(0.24, p * dispNorm[i] + q);
    out[i] = clamp(1 / invD, 0.68, 4.6);
  }

  return edgePreservingSmooth(out, w, h, 0.11);
}

/**
 * Estimates relative horizontal/vertical optical flow (dx, dy) and scale divergence
 * between two consecutive keyframes using block matching on textured grid patches.
 */
export function estimateOpticalFlowBetweenFrames(
  prevGray: Float32Array,
  currGray: Float32Array,
  w: number,
  h: number
): { medianDx: number; medianDy: number; flowMagMap: Float32Array } {
  const patchR = 4;
  const searchX = 12;
  const searchY = 6;
  const step = 12;

  const dxs: number[] = [];
  const dys: number[] = [];
  const flowMagMap = new Float32Array(w * h);

  for (let y = patchR + searchY; y < h - patchR - searchY; y += step) {
    for (let x = patchR + searchX; x < w - patchR - searchX; x += step) {
      const c = prevGray[y * w + x];
      const gx = Math.abs(prevGray[y * w + x + 2] - prevGray[y * w + x - 2]);
      const gy = Math.abs(prevGray[(y + 2) * w + x] - prevGray[(y - 2) * w + x]);
      if (gx + gy < 11 && Math.abs(c - 128) < 120) continue;

      let bestSad = 900;
      let bestDx = 0;
      let bestDy = 0;

      for (let dy = -searchY; dy <= searchY; dy += 2) {
        for (let dx = -searchX; dx <= searchX; dx += 2) {
          let sad = 0;
          for (let py = -patchR; py <= patchR; py += 2) {
            const row1 = (y + py) * w + x;
            const row2 = (y + py + dy) * w + (x + dx);
            for (let px = -patchR; px <= patchR; px += 2) {
              sad += Math.abs(prevGray[row1 + px] - currGray[row2 + px]);
            }
            if (sad >= bestSad) break;
          }
          if (sad < bestSad) {
            bestSad = sad;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }

      if (bestSad < 900) {
        dxs.push(bestDx);
        dys.push(bestDy);
        const mag = Math.hypot(bestDx, bestDy);
        const halfStep = step >> 1;
        for (let oy = -halfStep; oy < halfStep; oy++) {
          const yy = Math.max(0, Math.min(h - 1, y + oy));
          const rowOut = yy * w;
          for (let ox = -halfStep; ox < halfStep; ox++) {
            const xx = Math.max(0, Math.min(w - 1, x + ox));
            flowMagMap[rowOut + xx] = mag;
          }
        }
      }
    }
  }

  if (dxs.length === 0) {
    return { medianDx: 0, medianDy: 0, flowMagMap };
  }
  dxs.sort((a, b) => a - b);
  dys.sort((a, b) => a - b);
  return {
    medianDx: dxs[Math.floor(dxs.length / 2)],
    medianDy: dys[Math.floor(dys.length / 2)],
    flowMagMap,
  };
}

/**
 * Planar-room fast DfM depth estimator (used before AI depth loads or in offline mode).
 * Computes true pinhole ray intersections with flat floor (`y = 0`), flat ceiling, and
 * vertical Manhattan room walls (`d_wall / cos(angle)` foreshortening) so walls project as
 * crisp FLAT planes with 90° corners (never a curved cylinder/donut), modulated by optical-flow
 * parallax and local image structure for foreground furniture relief.
 */
export function buildPlanarDfmMetricDepth(
  currGray: Float32Array,
  flowMagMap: Float32Array,
  medianFlow: number,
  w: number,
  h: number,
  pose: CameraPose = DEFAULT_POSE,
  aspect?: number,
  roomPrior?: PlanarRoomPrior
): Float32Array {
  const depth = new Float32Array(w * h);
  const asp = aspect && aspect > 0.2 ? aspect : w / Math.max(1, h);
  const fovRad = ((pose.fovDeg || 66) * Math.PI) / 180;
  const tanHalfY = Math.tan(fovRad / 2);
  const tanHalfX = tanHalfY * asp;
  const cosP = Math.cos(pose.pitch);
  const sinP = Math.sin(pose.pitch);
  const cosY = Math.cos(pose.yaw);
  const sinY = Math.sin(pose.yaw);

  const halfW = clamp(roomPrior?.halfW ?? 2.15, 1.35, 3.4);
  const halfD = clamp(roomPrior?.halfD ?? 1.85, 1.35, 3.4);
  const ceilH = clamp(roomPrior?.height ?? 2.72, 2.35, 3.35);

  const camX = clamp(pose.position[0], -halfW + 0.28, halfW - 0.28);
  const camY = clamp(pose.position[1] || 1.32, 0.7, ceilH - 0.45);
  const camZ = clamp(pose.position[2], -halfD + 0.28, halfD - 0.28);

  const normBase = Math.max(2.2, Math.abs(medianFlow));
  const hasParallax = Math.abs(medianFlow) > 1.2;

  for (let y = 0; y < h; y++) {
    const vNorm = (y + 0.5) / h;
    const ry = (0.5 - vNorm) * 2 * tanHalfY;
    const py = ry * cosP + sinP;
    const pz = ry * sinP - cosP;

    for (let x = 0; x < w; x++) {
      const uNorm = (x + 0.5) / w;
      const rx = (uNorm - 0.5) * 2 * tanHalfX;

      const wx = rx * cosY + pz * sinY;
      const wy = py;
      const wz = -rx * sinY + pz * cosY;

      // Exact ray-plane intersections against planar room box
      const tFloor = wy < -0.02 ? camY / -wy : Infinity;
      const tCeil = wy > 0.02 ? (ceilH - camY) / wy : Infinity;
      const tWallX = wx > 0.01 ? (halfW - camX) / wx : wx < -0.01 ? (-halfW - camX) / wx : Infinity;
      const tWallZ = wz > 0.01 ? (halfD - camZ) / wz : wz < -0.01 ? (-halfD - camZ) / wz : Infinity;

      const tWall = Math.min(tWallX, tWallZ);
      const tRoom = Math.min(tFloor, tCeil, tWall);
      const isFloor = tFloor <= tWall && tFloor <= tCeil;
      const isCeil = tCeil < tWall && tCeil < tFloor;

      let d = tRoom;
      const idx = y * w + x;

      // Modulate foreground furniture protruding from walls using optical-flow parallax & structure
      if (!isFloor && !isCeil) {
        const hitY = camY + tRoom * wy;
        if (hitY > 0.08 && hitY < 2.05) {
          const flow = flowMagMap[idx];
          if (hasParallax && flow > normBase * 1.15) {
            const ratio = clamp(flow / normBase, 1.15, 2.4);
            const fgScale = clamp(1 / (0.68 + 0.32 * ratio), 0.62, 0.98);
            d = tRoom * (0.42 + 0.58 * fgScale);
          }
          // Subtle relief on textured foreground edges without breaking flat walls
          if (x > 1 && x < w - 2 && y > 1 && y < h - 2) {
            const gx = Math.abs(currGray[idx + 1] - currGray[idx - 1]);
            const gy = Math.abs(currGray[idx + w] - currGray[idx - w]);
            if (gx + gy > 46) {
              d *= 0.94;
            }
          }
        }
      }

      depth[idx] = clamp(d, 0.65, 5.4);
    }
  }

  return edgePreservingSmooth(depth, w, h, 0.12);
}

/**
 * Backwards-compatible wrapper around `buildPlanarDfmMetricDepth`.
 */
export function buildDfmMetricDepth(
  currGray: Float32Array,
  flowMagMap: Float32Array,
  medianFlow: number,
  w: number,
  h: number
): Float32Array {
  return buildPlanarDfmMetricDepth(currGray, flowMagMap, medianFlow, w, h, DEFAULT_POSE, w / Math.max(1, h));
}

export interface OpticalFlowDfmResult {
  medianDx: number;
  medianDy: number;
  flowMagMap: Float32Array;
  depthMap: Float32Array;
}

/**
 * Combined fast pure-JS optical flow + planar DfM metric depth estimator for real-time scanning.
 */
export function estimateOpticalFlowDfM(
  prevGray: Float32Array | null,
  currGray: Float32Array,
  w: number,
  h: number,
  pose: CameraPose = DEFAULT_POSE,
  aspect?: number,
  roomPrior?: PlanarRoomPrior
): OpticalFlowDfmResult {
  if (!prevGray || prevGray.length !== currGray.length) {
    const flowMagMap = new Float32Array(w * h);
    const depthMap = buildPlanarDfmMetricDepth(currGray, flowMagMap, 0, w, h, pose, aspect, roomPrior);
    return { medianDx: 0, medianDy: 0, flowMagMap, depthMap };
  }
  const { medianDx, medianDy, flowMagMap } = estimateOpticalFlowBetweenFrames(prevGray, currGray, w, h);
  const medianFlow = Math.hypot(medianDx, medianDy);
  const depthMap = buildPlanarDfmMetricDepth(currGray, flowMagMap, medianFlow, w, h, pose, aspect, roomPrior);
  return { medianDx, medianDy, flowMagMap, depthMap };
}

/**
 * Colorizes a metric depth map into a vivid Turbo/Plasma-style preview image.
 */
export function renderDepthPreview(depth: Float32Array, w: number, h: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);

  let minD = Infinity;
  let maxD = -Infinity;
  for (let i = 0; i < depth.length; i++) {
    if (depth[i] < minD) minD = depth[i];
    if (depth[i] > maxD) maxD = depth[i];
  }
  const span = Math.max(0.001, maxD - minD);

  for (let i = 0; i < depth.length; i++) {
    const t = 1 - (depth[i] - minD) / span;
    const r = Math.round(Math.min(255, Math.max(0, 255 * (1.25 * t - 0.1))));
    const g = Math.round(Math.min(255, Math.max(0, 255 * Math.sin(t * Math.PI * 0.95))));
    const b = Math.round(Math.min(255, Math.max(0, 255 * (1 - t * 0.95))));
    const p = i * 4;
    img.data[p] = r;
    img.data[p + 1] = g;
    img.data[p + 2] = b;
    img.data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export function cropBoxFromCanvas(sourceCanvas: HTMLCanvasElement, box: BoundingBox2D): string {
  const sw = Math.max(16, Math.round(box.w * sourceCanvas.width));
  const sh = Math.max(16, Math.round(box.h * sourceCanvas.height));
  const sx = Math.max(0, Math.min(sourceCanvas.width - sw, Math.round(box.x * sourceCanvas.width)));
  const sy = Math.max(0, Math.min(sourceCanvas.height - sh, Math.round(box.y * sourceCanvas.height)));

  const out = document.createElement('canvas');
  out.width = 128;
  out.height = 128;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, 128, 128);
  return out.toDataURL('image/jpeg', 0.8);
}

/**
 * Fallback foreground saliency region detector when AI object detector is offline.
 */
export function detectForegroundClustersFromDepth(
  sourceCanvas: HTMLCanvasElement,
  depth: Float32Array,
  w: number,
  h: number,
  frameIdx: number
): Detection2D[] {
  let meanD = 0;
  for (let i = 0; i < depth.length; i++) meanD += depth[i];
  meanD /= Math.max(1, depth.length);

  const results: Detection2D[] = [];
  for (let col = 0; col < 3; col++) {
    const x0 = Math.floor((col * w) / 3);
    const x1 = Math.floor(((col + 1) * w) / 3);
    const y0 = Math.floor(h * 0.3);
    const y1 = Math.floor(h * 0.88);
    let nearCount = 0;
    let total = 0;
    let minX = x1;
    let maxX = x0;
    let minY = y1;
    let maxY = y0;

    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        total++;
        if (depth[y * w + x] < meanD * 0.86) {
          nearCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (nearCount / Math.max(1, total) > 0.18 && maxX > minX + 8 && maxY > minY + 8) {
      const box: BoundingBox2D = {
        x: minX / w,
        y: minY / h,
        w: (maxX - minX) / w,
        h: (maxY - minY) / h,
      };
      const isTall = box.h > 0.42;
      const isWide = box.w > 0.24;
      const category: ObjectCategory = isTall ? 'shelf' : isWide ? 'desk' : 'chair';
      const zhName = isTall ? '立式家具/柜体' : isWide ? '桌面/床体区域' : '座椅/前景物体';
      results.push({
        id: `dfm-${frameIdx}-${col}`,
        label: category,
        zhName,
        category,
        score: 0.62,
        box,
        cropDataUrl: cropBoxFromCanvas(sourceCanvas, box),
      });
    }
  }
  return results;
}

// Cached HuggingFace Transformers pipelines
let cachedDepthPipe: any = null;
let cachedDetectPipe: any = null;
let cachedHostUsed = '';
let liveDepthLoadingPromise: Promise<boolean> | null = null;
let liveDepthFailed = false;
let liveDetectLoadingPromise: Promise<boolean> | null = null;
let liveDetectFailed = false;

async function pickRemoteHost(mirror: ScanSettings['mirror']): Promise<string> {
  if (mirror === 'hf-mirror') return 'https://hf-mirror.com/';
  if (mirror === 'huggingface') return 'https://huggingface.co/';
  // Default 'auto': route through same-origin Cloudflare Edge /api/hf/ proxy (CORS-free, cached, hf-mirror fallback)
  if (typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol)) {
    return `${window.location.origin}/api/hf/`;
  }
  return 'https://huggingface.co/';
}

async function createDepthPipelineFast(transformers: any): Promise<any> {
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
  if (hasWebGpu) {
    try {
      const adapter = await (navigator as any).gpu?.requestAdapter?.();
      if (adapter) {
        return await transformers.pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small', {
          device: 'webgpu',
          dtype: 'fp16',
        });
      }
    } catch {
      // fall through to fast q8 WASM
    }
  }
  try {
    return await transformers.pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small', {
      dtype: 'q8',
    });
  } catch {
    return await transformers.pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small');
  }
}

export function isLiveDepthModelReady(): boolean {
  return Boolean(cachedDepthPipe);
}

export function isLiveDetectModelReady(): boolean {
  return Boolean(cachedDetectPipe);
}

/**
 * Non-blocking singleton loader for `onnx-community/depth-anything-v2-small` (WebGPU fp16 / WASM q8)
 * via same-origin `/api/hf/` Cloudflare edge-cached proxy.
 */
export function ensureLiveDepthModel(settings: ScanSettings): Promise<boolean> {
  if (settings.mode !== 'ai_hybrid') return Promise.resolve(false);
  if (cachedDepthPipe) return Promise.resolve(true);
  if (liveDepthFailed) return Promise.resolve(false);
  if (liveDepthLoadingPromise) return liveDepthLoadingPromise;

  liveDepthLoadingPromise = (async () => {
    try {
      const transformers = await import('@huggingface/transformers');
      const host = await pickRemoteHost(settings.mirror);
      transformers.env.allowLocalModels = false;
      transformers.env.useBrowserCache = true;
      transformers.env.remoteHost = host;
      cachedHostUsed = host;

      cachedDepthPipe = await createDepthPipelineFast(transformers);
      return Boolean(cachedDepthPipe);
    } catch (err) {
      console.warn('Background Depth Anything V2 load skipped:', err);
      liveDepthFailed = true;
      return false;
    } finally {
      liveDepthLoadingPromise = null;
    }
  })();

  return liveDepthLoadingPromise;
}

/**
 * Non-blocking singleton loader for on-device `Xenova/yolos-tiny` object detector.
 * Invoked lazily when Cloud VLM is disabled, offline, or hits its daily free allocation.
 */
export function ensureLiveDetectModel(settings: ScanSettings): Promise<boolean> {
  if (cachedDetectPipe) return Promise.resolve(true);
  if (liveDetectFailed) return Promise.resolve(false);
  if (liveDetectLoadingPromise) return liveDetectLoadingPromise;

  liveDetectLoadingPromise = (async () => {
    try {
      const transformers = await import('@huggingface/transformers');
      const host = await pickRemoteHost(settings.mirror);
      transformers.env.allowLocalModels = false;
      transformers.env.useBrowserCache = true;
      transformers.env.remoteHost = host;
      cachedHostUsed = host;

      cachedDetectPipe = await transformers.pipeline('object-detection', 'Xenova/yolos-tiny');
      return Boolean(cachedDetectPipe);
    } catch (err) {
      console.warn('Background YOLOS-Tiny load skipped:', err);
      liveDetectFailed = true;
      return false;
    } finally {
      liveDetectLoadingPromise = null;
    }
  })();

  return liveDetectLoadingPromise;
}

/**
 * Runs on-device YOLOS-Tiny detection on a live camera canvas when Cloud VLM is unavailable.
 */
export async function detectLocalAiObjects(
  canvas: HTMLCanvasElement,
  frameIdx: number
): Promise<Detection2D[]> {
  if (!cachedDetectPipe) return [];
  try {
    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
    const rawDets = await cachedDetectPipe(dataUrl, { threshold: 0.36, percentage: true });
    if (!Array.isArray(rawDets)) return [];

    return rawDets
      .filter((d: any) => d?.label && d.label !== 'person' && d?.box)
      .slice(0, 8)
      .map((d: any, idx: number) => {
        const { xmin, ymin, xmax, ymax } = d.box;
        const norm = xmax > 1.5 || ymax > 1.5;
        const bx = norm ? xmin / Math.max(1, canvas.width) : xmin;
        const by = norm ? ymin / Math.max(1, canvas.height) : ymin;
        const bw = norm ? (xmax - xmin) / Math.max(1, canvas.width) : xmax - xmin;
        const bh = norm ? (ymax - ymin) / Math.max(1, canvas.height) : ymax - ymin;
        const box: BoundingBox2D = {
          x: clamp(bx, 0, 0.94),
          y: clamp(by, 0, 0.94),
          w: clamp(bw, 0.04, 1 - clamp(bx, 0, 0.94)),
          h: clamp(bh, 0.04, 1 - clamp(by, 0, 0.94)),
        };
        const mapped = mapLabel(String(d.label));
        return {
          id: `yolos-${frameIdx}-${idx}`,
          label: String(d.label),
          zhName: mapped.zh,
          category: mapped.category,
          score: Number(d.score || 0.55),
          box,
          cropDataUrl: cropBoxFromCanvas(canvas, box),
        };
      });
  } catch (err) {
    console.warn('Local YOLOS live inference failed:', err);
    return [];
  }
}

/**
 * Extracts and bilinearly resamples raw disparity tensor from Depth Anything V2,
 * then calibrates it to metric depth via ground-plane anchor regression.
 */
function parseAndCalibrateDepthOutput(
  result: any,
  pose: CameraPose,
  aspect: number,
  targetW: number,
  targetH: number
): { depthMap: Float32Array; width: number; height: number } | null {
  const rawTensor = result?.predicted_depth;
  const rawImg = result?.depth;
  const rawArr: Float32Array | Uint8Array | Uint8ClampedArray | undefined =
    rawTensor?.data || rawImg?.data;
  const dims: number[] | undefined = rawTensor?.dims;
  const th = dims && dims.length >= 2 ? dims[dims.length - 2] : rawImg?.height || 0;
  const tw = dims && dims.length >= 2 ? dims[dims.length - 1] : rawImg?.width || 0;

  if (!rawArr || tw < 8 || th < 8) return null;

  const stride = rawArr.length > tw * th ? Math.max(1, Math.round(rawArr.length / (tw * th))) : 1;
  const relDisp = new Float32Array(targetW * targetH);

  // Bilinear resampling for smooth gradients without grid stepping
  for (let y = 0; y < targetH; y++) {
    const fy = ((y + 0.5) / targetH) * th - 0.5;
    const y0 = clamp(Math.floor(fy), 0, th - 1);
    const y1 = Math.min(th - 1, y0 + 1);
    const wy = clamp(fy - y0, 0, 1);

    for (let x = 0; x < targetW; x++) {
      const fx = ((x + 0.5) / targetW) * tw - 0.5;
      const x0 = clamp(Math.floor(fx), 0, tw - 1);
      const x1 = Math.min(tw - 1, x0 + 1);
      const wx = clamp(fx - x0, 0, 1);

      const v00 = Number(rawArr[(y0 * tw + x0) * stride]);
      const v10 = Number(rawArr[(y0 * tw + x1) * stride]);
      const v01 = Number(rawArr[(y1 * tw + x0) * stride]);
      const v11 = Number(rawArr[(y1 * tw + x1) * stride]);
      const top = v00 + (v10 - v00) * wx;
      const bot = v01 + (v11 - v01) * wx;
      relDisp[y * targetW + x] = top + (bot - top) * wy;
    }
  }

  const depthMap = calibrateRelativeDepthToMetric(relDisp, targetW, targetH, pose, aspect);
  return { depthMap, width: targetW, height: targetH };
}

/**
 * Runs Depth Anything V2 on a single frame (data URL or HTMLCanvasElement) and returns
 * a ground-plane-calibrated metric depth map, or `null` if the model is not yet loaded.
 */
export async function estimateAiDepthMap(
  dataUrlOrCanvas: string | HTMLCanvasElement,
  pose: CameraPose,
  aspect: number,
  targetW = 144,
  targetH?: number
): Promise<{ depthMap: Float32Array; width: number; height: number } | null> {
  if (!cachedDepthPipe) return null;
  try {
    const input =
      typeof dataUrlOrCanvas === 'string'
        ? dataUrlOrCanvas
        : dataUrlOrCanvas.toDataURL('image/jpeg', 0.82);
    const result = await cachedDepthPipe(input);
    const outW = Math.max(64, targetW);
    const outH = targetH ?? Math.max(72, Math.round(outW / Math.max(0.45, aspect)));
    return parseAndCalibrateDepthOutput(result, pose, aspect, outW, outH);
  } catch (err) {
    console.warn('Live AI depth inference failed:', err);
    return null;
  }
}

function hasCloudVlmConfigured(settings: ScanSettings): boolean {
  return (
    settings.vlm.enabled &&
    (settings.vlm.provider === 'builtin' || Boolean(settings.vlm.apiKey.trim()))
  );
}

async function loadAiPipelines(
  settings: ScanSettings,
  onProgress?: (p: PipelineProgress) => void
): Promise<{ depthPipe: any | null; detectPipe: any | null; modeLabel: string }> {
  if (settings.mode === 'dfm_fast') {
    return {
      depthPipe: null,
      detectPipe: null,
      modeLabel: '纯本地平面几何 DfM（光流三角化 · 零下载模式）',
    };
  }

  const cloudVlmActive = hasCloudVlmConfigured(settings);

  try {
    onProgress?.({
      stage: 'loading_models',
      percent: 16,
      message: cloudVlmActive
        ? '正在连接端侧深度引擎（Depth Anything V2，语义识别由云端 VLM 接管）...'
        : '正在连接端侧 AI 模型引擎（Depth Anything V2 + 目标检测）...',
    });

    const transformers = await import('@huggingface/transformers');
    const host = await pickRemoteHost(settings.mirror);
    transformers.env.allowLocalModels = false;
    transformers.env.useBrowserCache = true;
    transformers.env.remoteHost = host;

    if (cachedHostUsed !== host) {
      cachedDepthPipe = null;
      cachedDetectPipe = null;
      cachedHostUsed = host;
    }

    if (!cachedDepthPipe) {
      onProgress?.({
        stage: 'loading_models',
        percent: 22,
        message: '正在通过边缘加速加载 Depth Anything V2 深度模型（首次约 25MB，之后本地缓存）...',
      });
      cachedDepthPipe = await createDepthPipelineFast(transformers);
    }

    // Skip slow local YOLOS-Tiny when Cloud VLM is enabled — cuts batch latency by >60s!
    if (!cloudVlmActive && !cachedDetectPipe) {
      onProgress?.({
        stage: 'loading_models',
        percent: 32,
        message: '正在加载端侧室内家具检测模型（YOLOS-Tiny）...',
      });
      cachedDetectPipe = await transformers.pipeline('object-detection', 'Xenova/yolos-tiny');
    }

    return {
      depthPipe: cachedDepthPipe,
      detectPipe: cloudVlmActive ? null : cachedDetectPipe,
      modeLabel: cloudVlmActive
        ? '端侧 Depth Anything V2（地平面标定）+ 3D 体素融合'
        : '端侧 Depth Anything V2（地平面标定）+ YOLOS + 3D 体素融合',
    };
  } catch (err) {
    console.warn('AI models unavailable, falling back to planar DfM:', err);
    onProgress?.({
      stage: 'loading_models',
      percent: 34,
      message: '端侧大模型下载超时，已自动切换为平面几何 DfM + 体素融合重建...',
    });
    return {
      depthPipe: null,
      detectPipe: null,
      modeLabel: '本地平面几何 DfM + 3D 体素融合（离线回退）',
    };
  }
}

/**
 * Runs the full per-frame visual odometry (DfM), ground-plane calibrated depth estimation,
 * and 2D object detection across extracted room keyframes.
 */
export async function processKeyframesVision(
  keyframes: RawKeyframe[],
  settings: ScanSettings,
  onProgress?: (p: PipelineProgress) => void
): Promise<{ frames: FrameVisionResult[]; pipelineMode: string }> {
  const { depthPipe, detectPipe, modeLabel } = await loadAiPipelines(settings, onProgress);
  const cloudVlmActive = hasCloudVlmConfigured(settings);

  const flowW = 160;
  const flowH = 120;
  let prevGray: Float32Array | null = null;

  let yaw = 0;
  let pitch = -0.09;
  let posX = 0;
  let posZ = 0;
  const camHeight = 1.35;
  const totalFrames = keyframes.length;

  const frames: FrameVisionResult[] = [];

  for (let i = 0; i < totalFrames; i++) {
    const kf = keyframes[i];
    const pct = 35 + Math.round(((i + 1) / totalFrames) * 45);
    onProgress?.({
      stage: 'depth_and_detect',
      percent: pct,
      message: `正在推理第 ${i + 1}/${totalFrames} 帧：地平面深度标定 + 轨迹追踪...`,
      currentFrameUrl: kf.dataUrl,
    });

    const { canvas: fullCanvas } = await loadImageToCanvas(kf.dataUrl, kf.width, kf.height);
    const { data: smallRgba } = await loadImageToCanvas(kf.dataUrl, flowW, flowH);
    const currGray = toGrayscale(smallRgba, flowW, flowH);
    const aspect = kf.width / Math.max(1, kf.height);

    let flowMagMap: Float32Array = new Float32Array(flowW * flowH);
    let medianFlow = 0;

    if (prevGray) {
      const flow = estimateOpticalFlowBetweenFrames(prevGray, currGray, flowW, flowH);
      flowMagMap = flow.flowMagMap;
      medianFlow = Math.hypot(flow.medianDx, flow.medianDy);

      if (typeof kf.gyroYaw === 'number') {
        yaw = (kf.gyroYaw * Math.PI) / 180;
        pitch =
          typeof kf.gyroPitch === 'number'
            ? clamp((kf.gyroPitch * Math.PI) / 180, -0.6, 0.5)
            : pitch;
      } else if (settings.scanMotion === 'pan360') {
        // Uniform 360° angular distribution for multi-photo / panorama sweeps
        // (optical flow block search saturates on >15° jumps between discrete photos)
        const uniformYaw = (i / Math.max(1, totalFrames)) * Math.PI * 2;
        const fovRad = (66 * Math.PI) / 180;
        const measuredDyaw = (-flow.medianDx / flowW) * fovRad;
        const tinyRefine = totalFrames > 14 ? clamp(measuredDyaw * 0.25, -0.05, 0.05) : 0;
        yaw = uniformYaw + tinyRefine;
        const dpitch = (flow.medianDy / flowH) * fovRad * 0.2;
        pitch = clamp(pitch * 0.8 + (-0.09 + dpitch) * 0.2, -0.35, 0.2);
      } else {
        const fovRad = (66 * Math.PI) / 180;
        const measuredDyaw = (-flow.medianDx / flowW) * fovRad * 1.18;
        const baseStep = (Math.PI * 2) / Math.max(4, totalFrames);
        const dyaw = Math.abs(measuredDyaw) > baseStep * 0.45 ? measuredDyaw : baseStep;
        yaw += dyaw;
        const dpitch = (flow.medianDy / flowH) * fovRad * 0.4;
        pitch = clamp(pitch * 0.75 + dpitch, -0.45, 0.3);
      }

      if (settings.scanMotion === 'walk') {
        const stepMeters = 0.28;
        const moveHeading = yaw + Math.PI / 2;
        posX = (posX + Math.sin(moveHeading) * stepMeters) * 0.96;
        posZ = (posZ - Math.cos(moveHeading) * stepMeters) * 0.96;
      } else {
        posX = Math.sin(yaw * 0.6) * 0.18;
        posZ = Math.cos(yaw * 0.6) * 0.16;
      }
    } else if (typeof kf.gyroYaw === 'number') {
      yaw = (kf.gyroYaw * Math.PI) / 180;
    }

    prevGray = currGray;

    const pose: CameraPose = {
      frameIndex: i,
      timestamp: kf.timestamp,
      position: [posX, camHeight, posZ],
      yaw,
      pitch,
      fovDeg: 66,
    };

    // 2. Metric Depth Estimation (Depth Anything V2 + Ground-Plane Calibration, or Planar DfM)
    let depthMap: Float32Array;
    let depthWidth = flowW;
    let depthHeight = flowH;

    if (depthPipe) {
      try {
        const result = await depthPipe(kf.dataUrl);
        const targetW = 144;
        const targetH = Math.max(80, Math.round((144 * kf.height) / Math.max(1, kf.width)));
        const parsed = parseAndCalibrateDepthOutput(result, pose, aspect, targetW, targetH);
        if (parsed) {
          depthMap = parsed.depthMap;
          depthWidth = parsed.width;
          depthHeight = parsed.height;
        } else {
          depthMap = buildPlanarDfmMetricDepth(currGray, flowMagMap, medianFlow, flowW, flowH, pose, aspect);
        }
      } catch (e) {
        console.warn('Depth inference failed on frame', i, e);
        depthMap = buildPlanarDfmMetricDepth(currGray, flowMagMap, medianFlow, flowW, flowH, pose, aspect);
      }
    } else {
      depthMap = buildPlanarDfmMetricDepth(currGray, flowMagMap, medianFlow, flowW, flowH, pose, aspect);
    }

    const depthPreviewUrl = renderDepthPreview(depthMap, depthWidth, depthHeight);

    // 3. Object Detection (skip noisy dfm_fallback boxes when Cloud VLM handles semantic recognition)
    let detections: Detection2D[] = [];
    if (detectPipe) {
      try {
        const rawDets = await detectPipe(kf.dataUrl, { threshold: 0.32, percentage: true });
        if (Array.isArray(rawDets)) {
          detections = rawDets
            .filter((d: any) => d?.label !== 'person' && d?.box)
            .slice(0, 12)
            .map((d: any, idx: number) => {
              const { xmin, ymin, xmax, ymax } = d.box;
              const norm = xmax > 1.5 || ymax > 1.5;
              const bx = norm ? xmin / kf.width : xmin;
              const by = norm ? ymin / kf.height : ymin;
              const bw = norm ? (xmax - xmin) / kf.width : xmax - xmin;
              const bh = norm ? (ymax - ymin) / kf.height : ymax - ymin;
              const box: BoundingBox2D = {
                x: Math.max(0, Math.min(0.95, bx)),
                y: Math.max(0, Math.min(0.95, by)),
                w: Math.max(0.03, Math.min(1 - bx, bw)),
                h: Math.max(0.03, Math.min(1 - by, bh)),
              };
              const mapped = mapLabel(String(d.label || 'object'));
              return {
                id: `det-${i}-${idx}`,
                label: String(d.label || 'object'),
                zhName: mapped.zh,
                category: mapped.category,
                score: Number(d.score || 0.5),
                box,
                cropDataUrl: cropBoxFromCanvas(fullCanvas, box),
              };
            });
        }
      } catch (e) {
        console.warn('Object detection failed on frame', i, e);
      }
    }

    if (detections.length === 0 && !cloudVlmActive) {
      detections = detectForegroundClustersFromDepth(fullCanvas, depthMap, depthWidth, depthHeight, i);
    }

    onProgress?.({
      stage: 'depth_and_detect',
      percent: pct,
      message: `已完成第 ${i + 1}/${totalFrames} 帧（地平面深度标定完成）`,
      currentFrameUrl: kf.dataUrl,
      currentDepthUrl: depthPreviewUrl,
      currentDetections: detections,
    });

    frames.push({
      keyframe: kf,
      pose,
      depthMap,
      depthWidth,
      depthHeight,
      depthPreviewUrl,
      detections,
    });
  }

  return { frames, pipelineMode: modeLabel };
}

/**
 * Builds a tiled contact sheet from up to 6 representative keyframes
 * and sends it to /api/vlm-identify for Cloud VLM semantic refinement.
 */
export async function buildContactSheetBase64(keyframes: RawKeyframe[]): Promise<string> {
  const step = Math.max(1, Math.floor(keyframes.length / 6));
  const picks: RawKeyframe[] = [];
  for (let i = 0; i < keyframes.length && picks.length < 6; i += step) {
    picks.push(keyframes[i]);
  }
  const cols = Math.min(3, picks.length);
  const rows = Math.ceil(picks.length / cols);
  const tileW = 360;
  const tileH = 270;

  const canvas = document.createElement('canvas');
  canvas.width = cols * tileW;
  canvas.height = rows * tileH;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b0f17';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let idx = 0; idx < picks.length; idx++) {
    const kf = picks[idx];
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const { canvas: imgC } = await loadImageToCanvas(kf.dataUrl, tileW, tileH);
    ctx.drawImage(imgC, col * tileW, row * tileH);
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(col * tileW + 8, row * tileH + 8, 86, 24);
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 14px monospace';
    ctx.fillText(`Frame #${kf.index}`, col * tileW + 14, row * tileH + 25);
  }

  return canvas.toDataURL('image/jpeg', 0.8);
}
