import {trackImages,trackedDepth,scaleNotice,withNeighbourSamples} from '../spatial/tracker';
import { sampleObjectColors } from './objectColor';
import type {
  BoundingBox2D,
  CameraPose,
  Detection2D,
  ObjectCategory,
  PipelineProgress,
  RawKeyframe,
  ScanSettings,
} from '../types';
import { loadModel, runDepth, runDetector } from './inference';
import type { DepthOutput } from './inferenceProtocol';
import { PAN_CLOCKWISE, verticalFovDeg, yawDeltaFromFlow, lensHeight } from './panGeometry';
import { ASSUMED_ROOM, metricDepthFromRoom } from './roomSolver';
import { errorText, logEvent } from './log';
import { isCloudVlmConfigured } from './vlmRequest';

export interface FrameVisionResult {
  keyframe: RawKeyframe;
  pose: CameraPose;
  depthMap: Float32Array; // depth in meters, provisional until the room size is solved
  inverseDepth?: Float32Array; // raw network output at depthWidth x depthHeight, absent without AI depth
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
  shelf: { zh: '书架/置物架', category: 'shelf' },
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export async function loadImageToCanvas(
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
/**
 * Horizontal shift of the whole picture between two frames, in pixels. Compares coarse versions
 * of both, so it also follows turns that move the scene further than the local flow search
 * reaches; that matters on phones without a gyroscope, where it is the only heading.
 */
export function estimateHorizontalShift(prev: Float32Array, curr: Float32Array, w: number, h: number): number {
  const f = 4;
  const cw = Math.floor(w / f);
  const ch = Math.floor(h / f);
  const shrink = (src: Float32Array) => {
    const out = new Float32Array(cw * ch);
    for (let y = 0; y < ch * f; y++) {
      for (let x = 0; x < cw * f; x++) {
        out[Math.floor(y / f) * cw + Math.floor(x / f)] += src[y * w + x] / (f * f);
      }
    }
    return out;
  };
  const a = shrink(prev);
  const b = shrink(curr);
  const maxDx = Math.floor(cw * 0.6);
  const maxDy = 4;
  const costs = new Float32Array(maxDx * 2 + 1).fill(Infinity);
  for (let dx = -maxDx; dx <= maxDx; dx++) {
    for (let dy = -maxDy; dy <= maxDy; dy++) {
      let sum = 0;
      let n = 0;
      for (let y = Math.max(0, -dy); y < Math.min(ch, ch - dy); y++) {
        for (let x = Math.max(0, -dx); x < Math.min(cw, cw - dx); x++) {
          sum += Math.min(60, Math.abs(a[y * cw + x] - b[(y + dy) * cw + x + dx]));
          n++;
        }
      }
      // Bare walls match everywhere, so a longer shift needs a visibly better match
      costs[dx + maxDx] = Math.min(costs[dx + maxDx], sum / n + 0.04 * Math.abs(dx));
    }
  }
  let best = maxDx;
  for (let i = 0; i < costs.length; i++) if (costs[i] < costs[best]) best = i;
  let offset = 0;
  if (best > 0 && best < costs.length - 1) {
    const [l, c, r] = [costs[best - 1], costs[best], costs[best + 1]];
    // Absolute differences form a V around the minimum
    offset = l === c && r === c ? 0 : (l - r) / (2 * (Math.max(l, r) - c));
  }
  return (best - maxDx + offset) * f;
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
  const searchX = 16;
  const searchY = 8;
  const step = 10;

  const dxs: number[] = [];
  const dys: number[] = [];
  const flowMagMap = new Float32Array(w * h);

  for (let y = patchR + searchY; y < h - patchR - searchY; y += step) {
    for (let x = patchR + searchX; x < w - patchR - searchX; x += step) {
      const c = prevGray[y * w + x];
      const gx = Math.abs(prevGray[y * w + x + 2] - prevGray[y * w + x - 2]);
      const gy = Math.abs(prevGray[(y + 2) * w + x] - prevGray[(y - 2) * w + x]);
      if (gx + gy < 10 && Math.abs(c - 128) < 120) continue;

      let bestSad = Infinity;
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
        for (let oy = -step / 2; oy < step / 2; oy++) {
          for (let ox = -step / 2; ox < step / 2; ox++) {
            const yy = Math.max(0, Math.min(h - 1, Math.round(y + oy)));
            const xx = Math.max(0, Math.min(w - 1, Math.round(x + ox)));
            flowMagMap[yy * w + xx] = mag;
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

  const halfW = clamp(roomPrior?.halfW ?? ASSUMED_ROOM.box.maxX, 1.35, 3.4);
  const halfD = clamp(roomPrior?.halfD ?? ASSUMED_ROOM.box.maxZ, 1.35, 3.4);
  const ceilH = clamp(roomPrior?.height ?? ASSUMED_ROOM.box.height, 2.35, 3.35);

  const camX = clamp(pose.position[0], -halfW + 0.28, halfW - 0.28);
  const camY = clamp(pose.position[1] || 1.32, 0.4, ceilH - 0.12);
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

const THUMBNAIL_SIZE = 192;

export function cropBoxFromCanvas(sourceCanvas: HTMLCanvasElement, box: BoundingBox2D): string {
  const { width, height } = sourceCanvas;
  // A square around the box, so that the object keeps its proportions
  const side = Math.min(width, height, Math.max(16, Math.round(1.06 * Math.max(box.w * width, box.h * height))));
  const sx = Math.max(0, Math.min(width - side, Math.round((box.x + box.w / 2) * width - side / 2)));
  const sy = Math.max(0, Math.min(height - side, Math.round((box.y + box.h / 2) * height - side / 2)));

  const out = document.createElement('canvas');
  out.width = THUMBNAIL_SIZE;
  out.height = THUMBNAIL_SIZE;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(sourceCanvas, sx, sy, side, side, 0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
  return out.toDataURL('image/jpeg', 0.82);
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
  let valid=0;
  for (const sample of depth) if(sample>0 && Number.isFinite(sample)){meanD+=sample;valid++;}
  if(valid<depth.length*.15)return [];
  meanD /= valid;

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
        if (depth[y * w + x] > 0 && depth[y * w + x] < meanD * 0.86) {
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

export interface AiDepthResult {
  /** Relative disparity straight from the network, the input for `solveRoomBox`. */
  inverseDepth: Float32Array;
  /** Metric depth under the assumption of a default-sized room. */
  depthMap: Float32Array;
  width: number;
  height: number;
}

/** Resamples raw network output and scales it to metres under the default-room assumption. */
export function toDepthResult(
  output: DepthOutput,
  pose: CameraPose,
  aspect: number,
  targetW = 144
): AiDepthResult | null {
  const { data: rawArr, width: tw, height: th } = output;
  const targetH = Math.max(72, Math.round(targetW / Math.max(0.45, aspect)));
  const inverseDepth = new Float32Array(targetW * targetH);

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

      const v00 = rawArr[y0 * tw + x0];
      const v10 = rawArr[y0 * tw + x1];
      const v01 = rawArr[y1 * tw + x0];
      const v11 = rawArr[y1 * tw + x1];
      const top = v00 + (v10 - v00) * wx;
      const bot = v01 + (v11 - v01) * wx;
      inverseDepth[y * targetW + x] = top + (bot - top) * wy;
    }
  }

  const provisional = metricDepthFromRoom(
    { pose, aspect, inverseDepth, width: targetW, height: targetH },
    ASSUMED_ROOM
  );
  if (!provisional) return null;
  return { inverseDepth, depthMap: provisional.depth, width: targetW, height: targetH };
}

async function loadModels(
  settings: ScanSettings,
  onProgress?: (p: PipelineProgress) => void
): Promise<{ hasDepth: boolean; hasDetector: boolean; modeLabel: string }> {
  if (settings.mode === 'dfm_fast') {
    return { hasDepth: false, hasDetector: false, modeLabel: '纯本地平面几何 DfM（光流三角化 · 零下载模式）' };
  }
  const report = (percent: number, message: string) =>
    onProgress?.({ stage: 'loading_models', percent, message });

  report(16, '正在加载深度模型 Depth Anything V2（首次约 27MB，之后本地缓存）...');
  const hasDepth = await loadModel('depth', settings, (pct) =>
    report(16 + Math.round(pct * 0.12), `正在下载深度模型 ${pct}%（首次约 27MB，之后本地缓存）...`)
  );
  // The cloud model recognises furniture far better, so the local detector only stands in for it
  let hasDetector = false;
  if (!isCloudVlmConfigured(settings.vlm)) {
    report(30, '正在加载端侧家具检测模型（YOLOS-Tiny）...');
    hasDetector = await loadModel('detector', settings);
  }
  if (!hasDepth) report(34, '深度模型未能加载，改用平面几何估算...');
  const modeLabel = hasDepth
    ? `端侧 Depth Anything V2${hasDetector ? ' + YOLOS' : ''} + 3D 体素融合`
    : '本地平面几何 DfM + 3D 体素融合（深度模型未加载）';
  return { hasDepth, hasDetector, modeLabel };
}

/** Finds furniture with the on-device detector. */
export async function detectFurniture(
  canvas: HTMLCanvasElement,
  frameIdx: number
): Promise<Detection2D[]> {
  const found = await runDetector(canvas, 0.32);
  return found
    .filter((d) => LABEL_MAP[d.label.toLowerCase().trim()])
    .slice(0, 12)
    .map((d, idx) => {
      const x = clamp(d.box.xmin, 0, 0.97);
      const y = clamp(d.box.ymin, 0, 0.97);
      const box: BoundingBox2D = {
        x,
        y,
        w: clamp(d.box.xmax, x + 0.03, 1) - x,
        h: clamp(d.box.ymax, y + 0.03, 1) - y,
      };
      const mapped = LABEL_MAP[d.label.toLowerCase().trim()];
      return {
        id: `det-${frameIdx}-${idx}`,
        label: d.label,
        zhName: mapped.zh,
        category: mapped.category,
        score: d.score,
        box,
        cropDataUrl: cropBoxFromCanvas(canvas, box),
        ...sampleObjectColors(canvas, box, mapped.category),
      };
    });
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
  const walk=settings.scanMotion==='walk';
  if(walk && keyframes.some(k=>!k.tracked))keyframes=await trackImages(keyframes);
  const { hasDepth, hasDetector, modeLabel } = await loadModels(settings, onProgress);
  const cloudVlmActive = isCloudVlmConfigured(settings.vlm);
  // Photos are taken clockwise, as the capture instructions ask; videos carry a measured direction
  const panDirection = keyframes[0]?.panDirection ?? PAN_CLOCKWISE;

  const flowW = 160;
  const flowH = 120;
  let prevGray: Float32Array | null = null;

  let yaw = 0;
  let pitch = -0.09;
  let posX = 0;
  let posZ = 0;
  const camHeight = walk ? 1.35 : lensHeight(settings.lensHeightMm);
  const totalFrames = keyframes.length;

  const frames: FrameVisionResult[] = [];

  for (let i = 0; i < totalFrames; i++) {
    const kf = keyframes[i];
    const pct = 35 + Math.round(((i + 1) / totalFrames) * 45);
    onProgress?.({
      stage: 'depth_and_detect',
      percent: pct,
      message: `正在推理第 ${i + 1}/${totalFrames} 帧：深度估计 + 轨迹追踪...`,
      currentFrameUrl: kf.dataUrl,
    });

    const { canvas: fullCanvas } = await loadImageToCanvas(kf.dataUrl, kf.width, kf.height);
    const { data: smallRgba } = await loadImageToCanvas(kf.dataUrl, flowW, flowH);
    const currGray = toGrayscale(smallRgba, flowW, flowH);
    const aspect = kf.width / Math.max(1, kf.height);
    const fovDeg = verticalFovDeg(aspect);
    const fovRad = (fovDeg * Math.PI) / 180;

    let flowMagMap: Float32Array = new Float32Array(flowW * flowH);
    let medianFlow = 0;

    if(kf.tracked){
      yaw=kf.tracked.yaw;pitch=kf.tracked.pitch;
    } else if (prevGray) {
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
        const uniformYaw = panDirection * (i / Math.max(1, totalFrames)) * Math.PI * 2;
        const measuredDyaw = yawDeltaFromFlow(flow.medianDx, flowW, fovDeg, aspect);
        const tinyRefine = totalFrames > 14 ? clamp(measuredDyaw * 0.25, -0.05, 0.05) : 0;
        yaw = uniformYaw + tinyRefine;
        const dpitch = (flow.medianDy / flowH) * fovRad * 0.2;
        pitch = clamp(pitch * 0.8 + (-0.09 + dpitch) * 0.2, -0.35, 0.2);
      }
        posX = Math.sin(yaw * 0.6) * 0.18;
        posZ = Math.cos(yaw * 0.6) * 0.16;
    } else if (typeof kf.gyroYaw === 'number') {
      yaw = (kf.gyroYaw * Math.PI) / 180;
    }

    prevGray = currGray;

    const pose: CameraPose = {
      frameIndex: i,
      timestamp: kf.timestamp,
      position: kf.tracked?.position ?? [posX, camHeight, posZ],
      rotation:kf.tracked?.rotation,
      yaw,
      pitch,
      fovDeg,
    };

    // 2. Metric Depth Estimation (Depth Anything V2 + Ground-Plane Calibration, or Planar DfM)
    let ai: AiDepthResult | null = null;
    if (hasDepth) {
      try {
        ai = toDepthResult(await runDepth(fullCanvas, aspect), pose, aspect, 192);
      } catch (e) {
        logEvent('warn', 'depth_failed', { frame: i, message: errorText(e) });
      }
    }
    const depthWidth = ai?.width ?? flowW;
    const depthHeight = ai?.height ?? flowH;
    const tracked = kf.tracked && withNeighbourSamples(
      kf.tracked,
      keyframes.slice(Math.max(0,i-2),i+3).flatMap(k=>k!==kf && k.tracked ? [k.tracked] : []),
      aspect, smallRgba, flowW, flowH
    );
    const depthMap = tracked ? trackedDepth(tracked,depthWidth,depthHeight,ai?.depthMap) :
      ai?.depthMap ??
      buildPlanarDfmMetricDepth(currGray, flowMagMap, medianFlow, flowW, flowH, pose, aspect);

    const depthPreviewUrl = renderDepthPreview(depthMap, depthWidth, depthHeight);

    // 3. Local object detection, only when no cloud model will look at the pictures
    let detections: Detection2D[] = [];
    if (hasDetector) {
      try {
        detections = await detectFurniture(fullCanvas, i);
      } catch (e) {
        logEvent('warn', 'recognition_failed', { by: 'phone', frame: i, message: errorText(e) });
      }
    } else if (!cloudVlmActive && !walk) {
      detections = detectForegroundClustersFromDepth(fullCanvas, depthMap, depthWidth, depthHeight, i);
    }

    onProgress?.({
      stage: 'depth_and_detect',
      percent: pct,
      message: `已完成第 ${i + 1}/${totalFrames} 帧（深度估计完成）`,
      currentFrameUrl: kf.dataUrl,
      currentDepthUrl: depthPreviewUrl,
      currentDetections: detections,
    });

    frames.push({
      keyframe: kf,
      pose,
      depthMap,
      inverseDepth: walk ? undefined : ai?.inverseDepth,
      depthWidth,
      depthHeight,
      depthPreviewUrl,
      detections,
    });
  }

  return { frames, pipelineMode: walk ? "SpatialLab · 移动跟踪 · "+scaleNotice : modeLabel };
}
