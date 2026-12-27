import type { BoundingBox2D, CameraPose } from '../types';
import { pickEvenIndices } from './panGeometry';

/**
 * Joint room-box solver.
 *
 * The depth network estimates metres, but its sense of scale is off by a factor that is stable
 * within a room and varies a little between pictures. The solver looks for the one box that
 * explains the depth of all pictures at once, using the known height of the camera above the
 * floor, and finds that factor and the camera's real angle of view along the way.
 */
export interface DepthFrame {
  pose: CameraPose;
  aspect: number;
  /** One over the network's depth in metres (higher = closer), row-major `width * height`. */
  inverseDepth: Float32Array;
  width: number;
  height: number;
  /** Picture areas known to show furniture, which is not part of the walls. */
  furniture?: BoundingBox2D[];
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
  /** Factor on the assumed tangent of the camera's half angle of view, which differs per phone. */
  viewScale: number;
  /** Factor from the network's inverse depth to real inverse depth. */
  depthScale: number;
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

/**
 * How much too far the network sees indoors through a camera with a 66 deg long side: 1.45 on 42
 * NYU Depth V2 photos (converted to this camera), 1.51 on rendered rooms.
 */
const INDOOR_DEPTH_SCALE = 1.5;
const DEPTH_SCALE_SPREAD = 0.06;
/** How much the factor varies between pictures of the same room. */
const FRAME_SCALE_SPREAD = 0.12;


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
  viewScale: 1,
  depthScale: INDOOR_DEPTH_SCALE,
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
const MAX_LOG_VIEW_SCALE = 0.35;
/** Typical error of the depth of a wall, as a fraction. */
const COST_SIGMA = 0.08;
/** Being in front of a wall is what furniture does; being behind one is always wrong. */
const IN_FRONT_WEIGHT = 0.35;
const BEHIND_WALL_PENALTY = 1.3;
const TYPICAL_AREA_M2 = 14;
/** Furniture boxes also contain some wall and floor, so they are not ignored entirely. */
const FURNITURE_WEIGHT = 0.3;
const SEED_SIZES = [2.4, 3.6, 5.2, 7.4];
const SEED_CAMERA_FRACTIONS = [0.3, 0.5, 0.7];
const MAX_SEEDS = 12;
const MIN_FRAMES = 5;
const MAX_FRAMES = 16;
/** All four walls must have been seen. */
export const MAX_YAW_GAP = (100 * Math.PI) / 180;

/** What is known about the camera's angle of view before looking at the room. */
export interface ViewScaleHint {
  /** Expected `RoomSolution.viewScale`. */
  scale: number;
  /** Its uncertainty, as a fraction. */
  spread: number;
}

/** Typical spread of the angle of view between phones and video modes. */
export const UNKNOWN_CAMERA: ViewScaleHint = { scale: 1, spread: 0.12 };

// Parameter vector: [minX, maxX, minZ, maxZ, height, rotation, pitchOffset, log viewScale,
// log depthScale], walls as distances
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
  inverseDepth: Float32Array;
  /** How much each sample says about walls, floor and ceiling. */
  weight: Float32Array;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function prepareFrame(f: DepthFrame): PreparedFrame | null {
  const n = GRID_X * GRID_Y;
  const rx = new Float32Array(n);
  const ry = new Float32Array(n);
  const inverseDepth = new Float32Array(n);
  const weight = new Float32Array(n).fill(1);
  const tanY = Math.tan((f.pose.fovDeg * Math.PI) / 360);
  const tanX = tanY * f.aspect;
  let k = 0;
  for (let gy = 0; gy < GRID_Y; gy++) {
    const v = 0.03 + (0.94 * gy) / (GRID_Y - 1);
    const y = clamp(Math.floor(v * f.height), 0, f.height - 1);
    for (let gx = 0; gx < GRID_X; gx++) {
      const u = 0.04 + (0.92 * gx) / (GRID_X - 1);
      const x = clamp(Math.floor(u * f.width), 0, f.width - 1);
      const value = f.inverseDepth[y * f.width + x];
      if (!(value > 0 && value < Infinity)) return null;
      rx[k] = ((x + 0.5) / f.width - 0.5) * 2 * tanX;
      ry[k] = (0.5 - (y + 0.5) / f.height) * 2 * tanY;
      inverseDepth[k] = value;
      if (f.furniture?.some((b) => u > b.x && u < b.x + b.w && v > b.y && v < b.y + b.h)) {
        weight[k] = FURNITURE_WEIGHT;
      }
      k++;
    }
  }
  return {
    n,
    rx,
    ry,
    inverseDepth,
    weight,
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
  const view = Math.exp(p[7]);

  for (let i = 0; i < f.n; i++) {
    const rx = f.rx[i] * view;
    const ry = f.ry[i] * view;
    const wy = ry * cosP + sinP;
    const pz = ry * sinP - cosP;
    const wx = rx * cosY + pz * sinY;
    const wz = -rx * sinY + pz * cosY;
    const a = wx > 0 ? wx * iMaxX : -wx * iMinX;
    const b = wz > 0 ? wz * iMaxZ : -wz * iMinZ;
    const c = wy > 0 ? wy * iCeil : -wy * iFloor;
    out[i] = Math.max(a, b, c);
  }
}

const logRatio = new Float32Array(GRID_X * GRID_Y);

/**
 * Compares a picture with the empty box. Its own small scale error `shift` is fitted robustly;
 * the returned cost is the mean saturating residual.
 */
function fitFrameScale(
  f: PreparedFrame,
  shell: Float32Array,
  logScale: number
): { shift: number; cost: number; weight: number } {
  const { n, inverseDepth, weight } = f;
  // Positive where something stands in front of the box
  for (let i = 0; i < n; i++) logRatio[i] = Math.log(inverseDepth[i] / shell[i]) + logScale;
  const priorWeight = (4 * COST_SIGMA * COST_SIGMA) / (FRAME_SCALE_SPREAD * FRAME_SCALE_SPREAD);
  let shift = 0;
  let sigma = 0.35;
  for (let iter = 0; iter < 6; iter++) {
    let sw = priorWeight;
    let sx = 0;
    for (let i = 0; i < n; i++) {
      const e = logRatio[i] - shift;
      const q = 1 + (e * e) / (sigma * sigma);
      const w = (weight[i] * (e < 0 ? 1 : IN_FRONT_WEIGHT)) / (q * q);
      sw += w;
      sx += w * logRatio[i];
    }
    shift = sx / sw;
    sigma = Math.max(COST_SIGMA, sigma * 0.6);
  }
  let sum = 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const e = logRatio[i] - shift;
    const e2 = ((e * e) / (COST_SIGMA * COST_SIGMA)) * (e < 0 ? BEHIND_WALL_PENALTY : 1);
    sum += (weight[i] * e2) / (e2 + 1);
    total += weight[i];
  }
  const off = shift / FRAME_SCALE_SPREAD;
  return { shift, cost: sum / total + 0.02 * off * off, weight: total };
}

function withinBounds(p: Params): boolean {
  for (let i = 0; i < 4; i++) {
    if (p[i] < MIN_WALL_DIST || p[i] > MAX_WALL_DIST) return false;
  }
  return (
    p[4] >= MIN_HEIGHT &&
    p[4] <= MAX_HEIGHT &&
    Math.abs(p[6]) <= MAX_PITCH_OFFSET &&
    Math.abs(p[7]) <= MAX_LOG_VIEW_SCALE
  );
}

/** The wider the view, the smaller things look and the farther away the network believes they are. */
function expectedLogDepthScale(camera: ViewScaleHint): number {
  return Math.log(INDOOR_DEPTH_SCALE * camera.scale);
}

function makeObjective(frames: PreparedFrame[], camera: ViewScaleHint): (p: Params) => number {
  const expectedView = Math.log(camera.scale);
  const expectedScale = expectedLogDepthScale(camera);
  const shell = new Float32Array(GRID_X * GRID_Y);
  return (p) => {
    if (!withinBounds(p)) return 10;
    let sum = 0;
    let total = 0;
    for (const f of frames) {
      shellInverseDepth(f, p, shell);
      const fit = fitFrameScale(f, shell, p[8]);
      // A picture full of furniture says little about the room
      sum += fit.cost * fit.weight;
      total += fit.weight;
    }
    // Weak priors only break ties where the images carry no information
    const h = (p[4] - ASSUMED_ROOM_HEIGHT) / 1;
    const tilt = p[6] / 0.1;
    const size = Math.log(((p[0] + p[1]) * (p[2] + p[3])) / TYPICAL_AREA_M2);
    const view = (p[7] - expectedView) / camera.spread;
    const scale = (p[8] - expectedScale) / DEPTH_SCALE_SPREAD;
    return (
      sum / total +
      0.002 * h * h +
      0.1 * tilt * tilt +
      0.008 * size * size +
      0.05 * view * view +
      0.004 * scale * scale
    );
  };
}

/** Nelder–Mead simplex minimiser. */
export function minimise(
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
  return [
    -box.minX,
    box.maxX,
    -box.minZ,
    box.maxZ,
    box.height,
    box.rotation,
    s.pitchOffset,
    Math.log(s.viewScale),
    Math.log(s.depthScale),
  ];
}

export function largestYawGap(yaws: number[]): number {
  const turn = Math.PI * 2;
  const sorted = yaws.map((y) => ((y % turn) + turn) % turn).sort((a, b) => a - b);
  return Math.max(...sorted.map((y, i) => (sorted[i + 1] ?? sorted[0] + turn) - y));
}

/**
 * Solves for the room box. Returns `null` when the frames do not look all the way around the room.
 * Takes a few hundred milliseconds, so it is meant for the end of a scan.
 */
export function solveRoomBox(
  frames: DepthFrame[],
  camera: ViewScaleHint = UNKNOWN_CAMERA
): RoomSolution | null {
  const usable = frames.map(prepareFrame).filter((f): f is PreparedFrame => f !== null);
  if (usable.length < MIN_FRAMES || largestYawGap(usable.map((f) => f.yaw)) > MAX_YAW_GAP) {
    return null;
  }
  const byYaw = usable.sort((a, b) => a.yaw - b.yaw);
  const prepared = pickEvenIndices(byYaw.length, MAX_FRAMES).map((i) => byYaw[i]);
  const objective = makeObjective(prepared, camera);
  const startScale = expectedLogDepthScale(camera);
  const startView = clamp(Math.log(camera.scale), -MAX_LOG_VIEW_SCALE, MAX_LOG_VIEW_SCALE);
  const steps: Params = [0.4, 0.4, 0.4, 0.4, 0.25, 0.12, 0.04, 0.08, 0.08];

  // The camera is often well off-centre, so rooms are seeded with several camera positions
  const starts: { p: Params; value: number }[] = [];
  for (const w of SEED_SIZES) {
    for (const d of SEED_SIZES) {
      for (const fx of SEED_CAMERA_FRACTIONS) {
        for (const fz of SEED_CAMERA_FRACTIONS) {
          for (const rot of [-0.52, 0, 0.52]) {
            const p = [w * fx, w * (1 - fx), d * fz, d * (1 - fz), ASSUMED_ROOM_HEIGHT, rot, 0, startView, startScale];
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
    .map((p) => minimise(objective, p, steps, 240))
    .sort((a, b) => a.value - b.value);
  let best = minima[0];
  for (const candidate of minima.slice(0, 3)) {
    const refined = minimise(objective, candidate.p, steps.map((s) => s * -0.5), 320);
    if (refined.value < best.value) best = refined;
  }
  best = minimise(objective, best.p, steps.map((s) => s * 0.25), 280);

  // Keep the rotation within a quarter turn, relabelling the walls accordingly
  let [l, r, n, s, height, rotation, pitchOffset, logView, logScale] = best.p;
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
    viewScale: Math.exp(logView),
    depthScale: Math.exp(logScale),
    cost: best.value,
    scaleUncertainty: estimateScaleUncertainty(objective, best.p, best.value),
    heightObserved,
  };
}

/** The camera pose with the pitch and angle of view that were found along with the room. */
export function correctedPose(pose: CameraPose, solution: RoomSolution): CameraPose {
  const tanHalf = Math.tan((pose.fovDeg * Math.PI) / 360) * solution.viewScale;
  return {
    ...pose,
    pitch: pose.pitch + solution.pitchOffset,
    fovDeg: (Math.atan(tanHalf) * 360) / Math.PI,
  };
}

function frameRays(frame: DepthFrame): FrameRays {
  const { width, height, pose } = frame;
  const n = width * height;
  const tanY = Math.tan((pose.fovDeg * Math.PI) / 360);
  const tanX = tanY * frame.aspect;
  const rx = new Float32Array(n);
  const ry = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    rx[i] = (((i % width) + 0.5) / width - 0.5) * 2 * tanX;
    ry[i] = (0.5 - (Math.floor(i / width) + 0.5) / height) * 2 * tanY;
  }
  const [camX, camY, camZ] = pose.position;
  return { n, rx, ry, yaw: pose.yaw, pitch: pose.pitch, camX, camY, camZ };
}

/**
 * For an incomplete sweep estimate a multiplicative correction only from rays
 * consistent with the floor across several distinct rows and columns. A wall
 * or an appliance can cover part or all of the lower frame. Never clip valid
 * returns against the synthetic room box, even with no usable floor.
 */
export function partialDepth(frame:DepthFrame, viewScale=1){
  const {width:w,height:h,inverseDepth}=frame;
  if(w<1||h<1||inverseDepth.length!==w*h)return null;
  const pose=correctedPose(frame.pose,{...ASSUMED_ROOM,viewScale});
  const prior=INDOOR_DEPTH_SCALE*viewScale;
  const tanY=Math.tan(pose.fovDeg*Math.PI/360);
  const samples:{scale:number;x:number;y:number}[]=[];
  for(let j=0;j<9;j++){
    const row=Math.floor(h*(.53+.054*j));
    const v=(row+.5)/h;
    const down=2*(v-.5)*tanY*Math.cos(pose.pitch)-Math.sin(pose.pitch);
    if(down<.18)continue;
    for(let i=0;i<15;i++){
      const col=Math.floor(w*(.04+.065*i)),u=(col+.5)/w;
      if(frame.furniture?.some(b=>u>=b.x&&u<=b.x+b.w&&v>=b.y&&v<=b.y+b.h))continue;
      const scale=down/(pose.position[1]*inverseDepth[row*w+col]);
      if(scale>prior*.62&&scale<prior*1.62)samples.push({scale,x:col,y:row});
    }
  }
  samples.sort((a,b)=>a.scale-b.scale);
  let best=0,scale=prior;
  for(let i=0;i<samples.length;i++){
    const group=samples.filter(s=>Math.abs(s.scale/samples[i].scale-1)<.055);
    if(group.length<Math.max(20,samples.length*.32)||group.length<=best)continue;
    if(new Set(group.map(s=>s.x)).size<7||new Set(group.map(s=>s.y)).size<4)continue;
    if(!group.some(s=>s.y>=Math.floor(h*.908)))continue;
    scale=group[Math.floor(group.length/2)].scale;
    best=group.length;
  }
  const depth=new Float32Array(w*h);
  let valid=0;
  for(let i=0;i<depth.length;i++){
    const d=1/(inverseDepth[i]*scale);
    if(Number.isFinite(d)&&d>=.25&&d<=12){depth[i]=d;valid++}
  }
  return valid ? {pose, depth, floorSupport:best}:null;
}

/** Converts a frame's depth to real metres with the solved room as reference. */
export function metricDepthFromRoom(
  frame: DepthFrame,
  solution: RoomSolution
): { depth: Float32Array; pose: CameraPose } | null {
  if (solution === ASSUMED_ROOM) return partialDepth(frame);
  const prepared = prepareFrame(frame);
  if (!prepared) return null;
  const params = toParams(solution);
  const shell = new Float32Array(prepared.n);
  shellInverseDepth(prepared, params, shell);
  const { shift } = fitFrameScale(prepared, shell, params[8]);
  const scale = Math.exp(params[8] - shift);

  // Nothing in the room can lie behind its walls, floor or ceiling
  const rays = frameRays(frame);
  const limit = new Float32Array(rays.n);
  shellInverseDepth(rays, params, limit);
  const depth = new Float32Array(rays.n);
  for (let i = 0; i < rays.n; i++) {
    depth[i] = clamp(1 / Math.max(0.08, frame.inverseDepth[i] * scale, limit[i]), 0.4, 12);
  }
  return { depth, pose: correctedPose(frame.pose, solution) };
}
