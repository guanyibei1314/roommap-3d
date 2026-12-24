import type { CameraPose } from '../types';
import { pickEvenIndices } from './panGeometry';

/**
 * Joint room-box solver.
 *
 * Monocular depth networks return disparity that is only known up to a per-frame scale and shift,
 * so no single frame has a metric scale. A box-shaped room does fix it: the camera height above
 * the floor is known, and the lines where floor, walls and ceiling meet do not move under any
 * scale/shift. The solver looks for the one box that explains the disparity of all frames at once
 * and yields each frame's scale/shift as a by-product.
 */
export interface DisparityFrame {
  pose: CameraPose;
  aspect: number;
  /** Relative disparity (higher = closer), row-major `width * height`. */
  disparity: Float32Array;
  width: number;
  height: number;
}

export interface RoomBox {
  /** Wall coordinates in room axes (world rotated by `rotation`). */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
  /** Angle that rotates world XZ onto the wall directions, as used by `exportTransformed`. */
  rotation: number;
}

export interface RoomSolution {
  box: RoomBox;
  /** Correction to the assumed camera pitch, shared by all frames [rad]. */
  pitchOffset: number;
  /** Mean robust residual, 0 (perfect) .. 1 (the box explains nothing). */
  cost: number;
  /**
   * Half-width of the range of overall scales that explain the images almost equally well,
   * e.g. 0.15 for +/-15 %. Excludes errors in the assumed camera height and field of view.
   */
  scaleUncertainty: number;
  /** False when the ceiling was not visible enough to determine `height`. */
  heightObserved: boolean;
}

export const ASSUMED_ROOM_HEIGHT = 2.7;

/** Stand-in used until (or in case) the real room cannot be solved. */
export const ASSUMED_ROOM: RoomSolution = {
  box: {
    minX: -2.1,
    maxX: 2.1,
    minZ: -1.8,
    maxZ: 1.8,
    height: ASSUMED_ROOM_HEIGHT,
    rotation: 0,
  },
  pitchOffset: 0,
  cost: 1,
  scaleUncertainty: 1,
  heightObserved: false,
};

const GRID_X = 12;
const GRID_Y = 16;
const MIN_WALL_DIST = 0.45;
const MAX_WALL_DIST = 7;
const MIN_HEIGHT = 2;
const MAX_HEIGHT = 4.5;
const MAX_PITCH_OFFSET = 0.2;
const COST_SIGMA = 0.045;
const SEED_SIZES = [2.4, 3.6, 5.2, 7.4];
const SEED_CAMERA_FRACTIONS = [0.3, 0.5, 0.7];
const MAX_SEEDS = 12;
const MIN_FRAMES = 5;
const MAX_FRAMES = 16;
/** All four walls must have been seen. */
const MAX_YAW_GAP = (100 * Math.PI) / 180;

// Parameter vector: [minX, maxX, minZ, maxZ, height, rotation, pitchOffset], walls as distances
type Params = number[];

interface FrameRays {
  n: number;
  /** Camera-space ray slopes (image right / image up) for a ray with unit forward component. */
  rx: Float32Array;
  ry: Float32Array;
  yaw: number;
  pitch: number;
  camX: number;
  camY: number;
  camZ: number;
}

interface PreparedFrame extends FrameRays {
  /** Disparity normalised as `(raw - offset) / range`. */
  d: Float32Array;
  offset: number;
  range: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function prepareFrame(f: DisparityFrame): PreparedFrame | null {
  const n = GRID_X * GRID_Y;
  const rx = new Float32Array(n);
  const ry = new Float32Array(n);
  const d = new Float32Array(n);
  const tanY = Math.tan((f.pose.fovDeg * Math.PI) / 360);
  const tanX = tanY * f.aspect;
  let k = 0;
  for (let gy = 0; gy < GRID_Y; gy++) {
    const v = 0.03 + (0.94 * gy) / (GRID_Y - 1);
    const y = clamp(Math.floor(v * f.height), 0, f.height - 1);
    for (let gx = 0; gx < GRID_X; gx++) {
      const u = 0.04 + (0.92 * gx) / (GRID_X - 1);
      const x = clamp(Math.floor(u * f.width), 0, f.width - 1);
      const value = f.disparity[y * f.width + x];
      if (!Number.isFinite(value)) return null;
      rx[k] = ((x + 0.5) / f.width - 0.5) * 2 * tanX;
      ry[k] = (0.5 - (y + 0.5) / f.height) * 2 * tanY;
      d[k] = value;
      k++;
    }
  }
  const sorted = Float32Array.from(d).sort();
  const lo = sorted[Math.floor(n * 0.03)];
  const range = sorted[Math.floor(n * 0.97)] - lo;
  if (!(range > 1e-4)) return null;
  for (let i = 0; i < n; i++) d[i] = (d[i] - lo) / range;
  return {
    n,
    rx,
    ry,
    d,
    offset: lo,
    range,
    yaw: f.pose.yaw,
    pitch: f.pose.pitch,
    camX: f.pose.position[0],
    camY: f.pose.position[1],
    camZ: f.pose.position[2],
  };
}

/** Inverse depth of the empty box along each ray: the nearest plane is the largest inverse depth. */
function shellInverseDepth(f: FrameRays, p: Params, out: Float32Array): void {
  const cosR = Math.cos(p[5]);
  const sinR = Math.sin(p[5]);
  const camX = f.camX * cosR - f.camZ * sinR;
  const camZ = f.camX * sinR + f.camZ * cosR;
  const iMinX = 1 / Math.max(0.2, camX + p[0]);
  const iMaxX = 1 / Math.max(0.2, p[1] - camX);
  const iMinZ = 1 / Math.max(0.2, camZ + p[2]);
  const iMaxZ = 1 / Math.max(0.2, p[3] - camZ);
  const iFloor = 1 / f.camY;
  const iCeil = 1 / Math.max(0.2, p[4] - f.camY);

  // Rotating world XZ by `rotation` is the same as reducing the yaw by it
  const yaw = f.yaw - p[5];
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(f.pitch + p[6]);
  const sinP = Math.sin(f.pitch + p[6]);

  for (let i = 0; i < f.n; i++) {
    const wy = f.ry[i] * cosP + sinP;
    const pz = f.ry[i] * sinP - cosP;
    const wx = f.rx[i] * cosY + pz * sinY;
    const wz = -f.rx[i] * sinY + pz * cosY;
    const a = wx > 0 ? wx * iMaxX : -wx * iMinX;
    const b = wz > 0 ? wz * iMaxZ : -wz * iMinZ;
    const c = wy > 0 ? wy * iCeil : -wy * iFloor;
    out[i] = Math.max(a, b, c);
  }
}

/** Robust fit of `disparity = alpha * shell + beta`; returns the mean saturating residual. */
function fitFrameAffine(
  f: PreparedFrame,
  shell: Float32Array
): { alpha: number; beta: number; cost: number } {
  const { n, d } = f;
  let alpha = 0;
  let beta = 0;
  let cost = 1;
  let sigma = 0.3;
  for (let iter = 0; iter < 7; iter++) {
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      let w = 1;
      if (iter > 0) {
        const r = d[i] - alpha * shell[i] - beta;
        const q = 1 + (r * r) / (sigma * sigma);
        w = 1 / (q * q);
        // Furniture stands in front of the shell; nothing real lies behind it
        if (r < 0) w *= 1.6;
      }
      sw += w;
      sx += w * shell[i];
      sy += w * d[i];
      sxx += w * shell[i] * shell[i];
      sxy += w * shell[i] * d[i];
    }
    const den = sw * sxx - sx * sx;
    if (den > 1e-9 * sw * sw) {
      alpha = Math.max(0.02, (sw * sxy - sx * sy) / den);
    }
    beta = (sy - alpha * sx) / sw;
    sigma = Math.max(COST_SIGMA, sigma * 0.55);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const r = d[i] - alpha * shell[i] - beta;
    const r2 = (r * r) / (COST_SIGMA * COST_SIGMA);
    sum += r < 0 ? (1.6 * r2) / (1.6 * r2 + 1) : r2 / (r2 + 1);
  }
  cost = sum / n;
  return { alpha, beta, cost };
}

function withinBounds(p: Params): boolean {
  for (let i = 0; i < 4; i++) {
    if (p[i] < MIN_WALL_DIST || p[i] > MAX_WALL_DIST) return false;
  }
  return p[4] >= MIN_HEIGHT && p[4] <= MAX_HEIGHT && Math.abs(p[6]) <= MAX_PITCH_OFFSET;
}

function makeObjective(frames: PreparedFrame[]): (p: Params) => number {
  const shell = new Float32Array(GRID_X * GRID_Y);
  return (p) => {
    if (!withinBounds(p)) return 10;
    let sum = 0;
    for (const f of frames) {
      shellInverseDepth(f, p, shell);
      sum += fitFrameAffine(f, shell).cost;
    }
    // Weak priors only break ties where the images carry no information
    const h = (p[4] - ASSUMED_ROOM_HEIGHT) / 1;
    const tilt = p[6] / 0.1;
    return sum / frames.length + 0.002 * h * h + 0.003 * tilt * tilt;
  };
}

/** Nelder–Mead simplex minimiser. */
function minimise(
  fn: (p: Params) => number,
  start: Params,
  steps: Params,
  maxEvals: number
): { p: Params; value: number } {
  const dim = start.length;
  const simplex = [{ p: start, value: fn(start) }];
  for (let i = 0; i < dim; i++) {
    const p = [...start];
    p[i] += steps[i];
    simplex.push({ p, value: fn(p) });
  }
  let evals = dim + 1;
  while (evals < maxEvals) {
    simplex.sort((a, b) => a.value - b.value);
    const best = simplex[0];
    const worst = simplex[dim];
    if (worst.value - best.value < 1e-5) break;
    const centroid = new Array(dim).fill(0);
    for (let i = 0; i < dim; i++) {
      for (let j = 0; j < dim; j++) centroid[j] += simplex[i].p[j] / dim;
    }
    const at = (t: number) => {
      const p = centroid.map((c, j) => c + t * (worst.p[j] - c));
      evals++;
      return { p, value: fn(p) };
    };
    const reflected = at(-1);
    if (reflected.value < best.value) {
      const expanded = at(-2);
      simplex[dim] = expanded.value < reflected.value ? expanded : reflected;
    } else if (reflected.value < simplex[dim - 1].value) {
      simplex[dim] = reflected;
    } else {
      const contracted = at(reflected.value < worst.value ? -0.5 : 0.5);
      if (contracted.value < Math.min(worst.value, reflected.value)) {
        simplex[dim] = contracted;
      } else {
        for (let i = 1; i <= dim; i++) {
          const p = simplex[i].p.map((v, j) => best.p[j] + 0.5 * (v - best.p[j]));
          simplex[i] = { p, value: fn(p) };
          evals++;
        }
      }
    }
  }
  simplex.sort((a, b) => a.value - b.value);
  return simplex[0];
}

const SCALE_COST_MARGIN = 0.012;

/** Widens/narrows the best box until the images clearly disagree, re-fitting only the pitch. */
function estimateScaleUncertainty(
  objective: (p: Params) => number,
  best: Params,
  bestValue: number
): number {
  let widest = 0;
  for (const dir of [1, -1]) {
    for (let step = 1; step <= 10; step++) {
      const scale = Math.pow(1.05, dir * step);
      let value = Infinity;
      for (let tilt = -4; tilt <= 4; tilt++) {
        const p = [...best];
        for (let i = 0; i < 4; i++) p[i] *= scale;
        p[6] = clamp(best[6] + tilt * 0.015, -MAX_PITCH_OFFSET, MAX_PITCH_OFFSET);
        value = Math.min(value, objective(p));
      }
      if (value > bestValue + SCALE_COST_MARGIN) break;
      widest = Math.max(widest, Math.abs(scale - 1));
    }
  }
  return widest;
}

function toParams(s: RoomSolution): Params {
  const { box } = s;
  return [-box.minX, box.maxX, -box.minZ, box.maxZ, box.height, box.rotation, s.pitchOffset];
}

function largestYawGap(yaws: number[]): number {
  const turn = Math.PI * 2;
  const sorted = yaws.map((y) => ((y % turn) + turn) % turn).sort((a, b) => a - b);
  return Math.max(...sorted.map((y, i) => (sorted[i + 1] ?? sorted[0] + turn) - y));
}

/**
 * Solves for the room box. Returns `null` when the frames do not look all the way around the room.
 * Takes a few hundred milliseconds, so it is meant for the end of a scan.
 */
export function solveRoomBox(frames: DisparityFrame[]): RoomSolution | null {
  const usable = frames.map(prepareFrame).filter((f): f is PreparedFrame => f !== null);
  if (usable.length < MIN_FRAMES || largestYawGap(usable.map((f) => f.yaw)) > MAX_YAW_GAP) {
    return null;
  }
  const byYaw = usable.sort((a, b) => a.yaw - b.yaw);
  const prepared = pickEvenIndices(byYaw.length, MAX_FRAMES).map((i) => byYaw[i]);
  const objective = makeObjective(prepared);
  const steps: Params = [0.4, 0.4, 0.4, 0.4, 0.25, 0.12, 0.04];

  // The camera is often well off-centre, so rooms are seeded with several camera positions
  const starts: { p: Params; value: number }[] = [];
  for (const w of SEED_SIZES) {
    for (const d of SEED_SIZES) {
      for (const fx of SEED_CAMERA_FRACTIONS) {
        for (const fz of SEED_CAMERA_FRACTIONS) {
          for (const rot of [-0.52, 0, 0.52]) {
            const p = [w * fx, w * (1 - fx), d * fz, d * (1 - fz), ASSUMED_ROOM_HEIGHT, rot, 0];
            starts.push({ p, value: objective(p) });
          }
        }
      }
    }
  }
  starts.sort((a, b) => a.value - b.value);
  const seeds: Params[] = [];
  for (const { p } of starts) {
    if (seeds.length >= MAX_SEEDS) break;
    const isNew = seeds.every(
      (q) => Math.max(...[0, 1, 2, 3].map((i) => Math.abs(Math.log(p[i] / q[i])))) > 0.3
    );
    if (isNew) seeds.push(p);
  }
  const minima = seeds
    .map((p) => minimise(objective, p, steps, 200))
    .sort((a, b) => a.value - b.value);
  let best = minima[0];
  for (const candidate of minima.slice(0, 3)) {
    const refined = minimise(objective, candidate.p, steps.map((s) => s * -0.5), 260);
    if (refined.value < best.value) best = refined;
  }
  best = minimise(objective, best.p, steps.map((s) => s * 0.25), 220);

  // Keep the rotation within a quarter turn, relabelling the walls accordingly
  let [l, r, n, s, height, rotation, pitchOffset] = best.p;
  while (rotation > Math.PI / 4) {
    [l, r, n, s] = [n, s, r, l];
    rotation -= Math.PI / 2;
  }
  while (rotation < -Math.PI / 4) {
    [l, r, n, s] = [s, n, l, r];
    rotation += Math.PI / 2;
  }

  const lower = [...best.p];
  const upper = [...best.p];
  lower[4] = Math.max(MIN_HEIGHT, height - 0.35);
  upper[4] = Math.min(MAX_HEIGHT, height + 0.35);
  const heightObserved =
    objective(lower) - best.value > 0.004 && objective(upper) - best.value > 0.004;

  return {
    box: { minX: -l, maxX: r, minZ: -n, maxZ: s, height, rotation },
    pitchOffset,
    cost: best.value,
    scaleUncertainty: estimateScaleUncertainty(objective, best.p, best.value),
    heightObserved,
  };
}

/** Converts a frame's relative disparity to metric depth using the solved room as reference. */
export function metricDepthFromRoom(
  frame: DisparityFrame,
  solution: RoomSolution
): { depth: Float32Array; pose: CameraPose } | null {
  const prepared = prepareFrame(frame);
  if (!prepared) return null;
  const shell = new Float32Array(prepared.n);
  shellInverseDepth(prepared, toParams(solution), shell);
  const fit = fitFrameAffine(prepared, shell);

  // Full-resolution shell: nothing in the room can lie behind its walls, floor or ceiling
  const { width, height } = frame;
  const n = width * height;
  const tanY = Math.tan((frame.pose.fovDeg * Math.PI) / 360);
  const tanX = tanY * frame.aspect;
  const rays: FrameRays = { ...prepared, n, rx: new Float32Array(n), ry: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    rays.rx[i] = (((i % width) + 0.5) / width - 0.5) * 2 * tanX;
    rays.ry[i] = (0.5 - (Math.floor(i / width) + 0.5) / height) * 2 * tanY;
  }
  const limit = new Float32Array(n);
  shellInverseDepth(rays, toParams(solution), limit);

  const depth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const d = (frame.disparity[i] - prepared.offset) / prepared.range;
    const inv = Math.max((d - fit.beta) / fit.alpha, limit[i]);
    depth[i] = clamp(1 / Math.max(0.08, inv), 0.4, 12);
  }
  return {
    depth,
    pose: { ...frame.pose, pitch: frame.pose.pitch + solution.pitchOffset },
  };
}

/** Horizontal distance from the scan origin to the walls along a world-space direction. */
function wallDistance(box: RoomBox, dirX: number, dirZ: number): number {
  const cos = Math.cos(box.rotation);
  const sin = Math.sin(box.rotation);
  const x = dirX * cos - dirZ * sin;
  const z = dirX * sin + dirZ * cos;
  const tx = x > 0 ? box.maxX / x : x < 0 ? box.minX / x : Infinity;
  const tz = z > 0 ? box.maxZ / z : z < 0 ? box.minZ / z : Infinity;
  return Math.min(tx, tz);
}

/**
 * Moves a point placed while one room box was assumed to the matching spot of another box:
 * same bearing from the scan origin, same fraction of the way to the wall.
 */
export function remapBetweenRooms(
  x: number,
  z: number,
  from: RoomBox,
  to: RoomBox
): [number, number] {
  const r = Math.hypot(x, z);
  if (r < 1e-3) return [x, z];
  const scale = wallDistance(to, x / r, z / r) / wallDistance(from, x / r, z / r);
  return [x * scale, z * scale];
}
