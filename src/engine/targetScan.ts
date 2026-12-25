import type { CameraPose, FittedObject3D, PointCloudData, RoomStructure } from '../types';
import type { Sighting } from './recognition';
import type { DepthFrame, ViewScaleHint } from './roomSolver';
import { orbitSpan, rayAngles, solveTarget, type TargetSolution, type TargetView } from './targetSolver';
import { VoxelPointCloud } from './voxelCloud';

/** A picture in which the target was found. */
export interface TargetPicture {
  frameIdx: number;
  pose: CameraPose;
  aspect: number;
  sighting: Sighting;
  depth: (DepthFrame & { rgba: Uint8ClampedArray }) | null;
}

export interface TargetScan {
  structure: RoomStructure;
  object: FittedObject3D;
  pointCloud: PointCloudData;
  trajectory: CameraPose[];
  /** How far around the target the pictures were taken [rad]. */
  orbit: number;
}

const MAX_VOXELS = 52000;
/** How far around the target the ground is shown, relative to its size. */
const GROUND_MARGIN = 0.35;

const round = (v: number) => Number(v.toFixed(2));

/** Structure shown until the target has been measured. */
export function createTargetStructure(width = 1, depth = 1, height = 1): RoomStructure {
  return {
    width: round(width),
    depth: round(depth),
    height: round(height),
    floorY: 0,
    center: [0, 0],
    rotationY: 0,
    walls: [],
    kind: 'object',
    sizeSource: 'assumed',
  };
}

/** Median distance [m] of the middle of the target, where no background shows through. */
function distanceInside(frame: DepthFrame, box: Sighting['box']): number {
  const values: number[] = [];
  const at = (from: number, size: number, share: number, n: number) =>
    Math.min(n - 1, Math.max(0, Math.round((from + size * share) * n)));
  for (let y = at(box.y, box.h, 0.35, frame.height); y <= at(box.y, box.h, 0.8, frame.height); y++) {
    for (let x = at(box.x, box.w, 0.3, frame.width); x <= at(box.x, box.w, 0.7, frame.width); x++) {
      values.push(frame.inverseDepth[y * frame.width + x]);
    }
  }
  return 1 / values.sort((a, b) => a - b)[values.length >> 1];
}

function toTargetView({ pose, aspect, sighting, depth }: TargetPicture): TargetView {
  return {
    pose,
    aspect,
    box: sighting.box,
    depthM: depth ? distanceInside(depth, sighting.box) : undefined,
    typical: sighting.typical,
  };
}

function mostFrequent<T>(values: T[]): T {
  const count = (v: T) => values.filter((o) => o === v).length;
  return values.reduce((a, b) => (count(b) > count(a) ? b : a));
}

/** Horizontal distances at which a line of sight enters and leaves the measured box. */
function crossBox(
  from: [number, number, number],
  ray: { azimuth: number; elevation: number },
  halfW: number,
  halfD: number,
  height: number
): { entry: number; exit: number } | null {
  const step = [-Math.sin(ray.azimuth), Math.tan(ray.elevation), -Math.cos(ray.azimuth)];
  const low = [-halfW, 0, -halfD];
  const high = [halfW, height, halfD];
  let entry = 0;
  let exit = Infinity;
  for (let i = 0; i < 3; i++) {
    const [a, b] = [(low[i] - from[i]) / step[i], (high[i] - from[i]) / step[i]];
    entry = Math.max(entry, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
  }
  return entry < exit ? { entry, exit } : null;
}

interface TargetFrameView {
  frame: DepthFrame;
  box: Sighting['box'];
  pose: { yaw: number; pitch: number; fovDeg: number };
  camY: number;
  aspect: number;
  viewScale: number;
}

interface Ray {
  k: number;
  azimuth: number;
  elevation: number;
  /** Horizontal distance by the network, in its own scale. */
  seen: number;
  /** Horizontal distance at which the ray meets the ground, Infinity above the horizon. */
  toGround: number;
  inBox: boolean;
}

function castRays({ frame, box, pose, camY, aspect, viewScale }: TargetFrameView): Ray[] {
  const rays: Ray[] = [];
  for (let row = 0; row < frame.height; row++) {
    for (let col = 0; col < frame.width; col++) {
      const k = row * frame.width + col;
      const [u, v] = [(col + 0.5) / frame.width, (row + 0.5) / frame.height];
      const { azimuth, elevation } = rayAngles(u, v, pose, aspect, viewScale);
      rays.push({
        k,
        azimuth,
        elevation,
        seen: 1 / frame.inverseDepth[k] / Math.max(0.3, Math.cos(azimuth - pose.yaw)),
        toGround: elevation < -0.02 ? camY / Math.tan(-elevation) : Infinity,
        inBox: u > box.x && u < box.x + box.w && v > box.y && v < box.y + box.h,
      });
    }
  }
  return rays;
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];

/** Fewer ground pixels than this say nothing reliable about the scale. */
const MIN_GROUND_PIXELS = 80;
/** Network distances of the same surface differ by about this share. */
const DEPTH_TOLERANCE = 0.1;

interface GroundFit {
  /** Factor that puts the ground at this place of the picture at its real distance. */
  scaleAt: (u: number, v: number) => number;
  /** Things nearer than the ground behind them by this share stand on it. */
  tolerance: number;
}

/** Solves the normal equations a·x = b of a small least-squares fit. */
function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let best = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;
    if (Math.abs(m[best][c]) < 1e-9) return null;
    [m[c], m[best]] = [m[best], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/**
 * Learns how the network sees the ground. One scale does not fit all of it: the error changes with
 * the distance, and across the picture when the phone is held at a slant. Whatever stands on the
 * ground is nearer than it, so the fit starts with the farthest part of every row.
 */
function fitGround(rays: Ray[], { width, height }: DepthFrame): GroundFit | null {
  const ratio = (r: Ray) => Math.log(r.toGround / r.seen);
  const terms = (r: Ray) => {
    const [u, v] = [(r.k % width) / width - 0.5, Math.floor(r.k / width) / height - 0.7];
    return [1, v, v * v, u];
  };
  const rows = new Map<number, Ray[]>();
  for (const r of rays) {
    const row = Math.floor(r.k / width);
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row)!.push(r);
  }
  let ground: Ray[] = [];
  for (const row of rows.values()) {
    if (row.length < width * 0.08) continue;
    const limit = quantile(row.map(ratio).sort((a, b) => a - b), 0.35);
    ground.push(...row.filter((r) => ratio(r) <= limit));
  }
  let fit: number[] | null = null;
  let band = 0.12;
  for (let pass = 0; pass < 5; pass++) {
    if (ground.length < MIN_GROUND_PIXELS) return null;
    const a = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
    const b = [0, 0, 0, 0];
    for (const r of ground) {
      const t = terms(r);
      const y = ratio(r);
      for (let i = 0; i < 4; i++) {
        b[i] += t[i] * y;
        for (let k = 0; k < 4; k++) a[i][k] += t[i] * t[k];
      }
    }
    for (let i = 1; i < 4; i++) a[i][i] += ground.length * 1e-3;
    fit = solveLinear(a, b);
    if (!fit) return null;
    const f = fit;
    ground = rays.filter((r) => Math.abs(ratio(r) - terms(r).reduce((sum, t, i) => sum + t * f[i], 0)) < band);
    band = Math.max(0.05, band * 0.75);
  }
  if (ground.length < Math.max(MIN_GROUND_PIXELS, rays.length * 0.25)) return null;
  const f = fit!;
  const errors = ground.map((r) => Math.abs(ratio(r) - terms(r).reduce((sum, t, i) => sum + t * f[i], 0)));
  const typical = quantile(errors.sort((x, y) => x - y), 0.5);
  return {
    scaleAt: (u, v) => Math.exp(f[0] + f[1] * (v - 0.7) + f[2] * (v - 0.7) ** 2 + f[3] * (u - 0.5)),
    tolerance: Math.min(0.1, Math.max(0.045, typical * 3.5)),
  };
}

function isGround(ray: Ray, fit: GroundFit, { width, height }: DepthFrame): boolean {
  const [u, v] = [(ray.k % width) / width, Math.floor(ray.k / width) / height];
  return ray.seen * fit.scaleAt(u, v) > ray.toGround * (1 - fit.tolerance);
}

/**
 * Splits a picture into the target and the ground, and drops what is seen behind and through it:
 * the box around a bicycle or a bench is mostly background.
 */
function separateTarget(
  view: TargetFrameView,
  front: number,
  crossTarget: (ray: Ray) => { entry: number; exit: number } | null
): (Ray & { reach: number; ground: boolean })[] {
  const rays = castRays(view);
  const { frame, box } = view;
  const fit = fitGround(rays.filter((r) => !r.inBox && r.toGround < front * 3), frame);
  const target: (Ray & { reach: number; ground: boolean })[] = [];
  const ground: typeof target = [];
  const standing: { ray: Ray; entry: number; exit: number }[] = [];
  for (const ray of rays) {
    const onGround = Number.isFinite(ray.toGround) && (!ray.inBox || (fit && isGround(ray, fit, frame)));
    if (onGround) ground.push({ ...ray, reach: ray.toGround, ground: true });
    else if (ray.inBox) {
      const span = crossTarget(ray);
      if (span) standing.push({ ray, ...span });
    }
  }
  if (standing.length === 0) return ground;

  // The target is as far away as the ground it stands on, but where it is was measured better than
  // that: its nearer half has to lie between its front and its middle
  let scale = fit?.scaleAt(box.x + box.w / 2, Math.min(1, box.y + box.h)) ?? front / distanceInside(frame, box);
  const share = (r: { ray: Ray; entry: number; exit: number }, depth: number) =>
    (r.entry + (r.exit - r.entry) * depth) / r.ray.seen;
  const closest = standing.slice().sort((a, b) => a.ray.seen - b.ray.seen).slice(0, Math.ceil(standing.length * 0.6));
  const typical = (depth: number) => quantile(closest.map((r) => share(r, depth)).sort((a, b) => a - b), 0.5);
  scale = Math.min(typical(0.5), Math.max(typical(0), scale));

  for (const { ray, entry, exit } of standing) {
    const reach = ray.seen * scale;
    // What lies clearly behind the target is seen through or past it
    if (reach > exit * (1 + DEPTH_TOLERANCE)) continue;
    // The network bends large flat faces, so its points are kept inside the measured size
    target.push({ ...ray, reach: Math.min(exit, Math.max(entry, reach)), ground: false });
  }
  return [...target, ...ground];
}

/**
 * Finds what stands on the ground in the middle of the picture from the depth alone, for as long as
 * the vision model has not answered or does not recognise it.
 */
export function findTargetByDepth(
  frame: DepthFrame,
  pose: CameraPose,
  aspect: number,
  viewScale: number
): Sighting | null {
  const { width: w, height: h } = frame;
  const box = { x: 0, y: 0, w: 1, h: 1 };
  const rays = castRays({ frame, box, pose, camY: pose.position[1], aspect, viewScale });
  const fit = fitGround(rays.filter((r) => r.toGround < 15), frame);
  if (!fit) return null;
  const rises = (r: Ray) => !Number.isFinite(r.toGround) || !isGround(r, fit, frame);

  const middle = rays.filter((r) => {
    const [u, v] = [(r.k % w) / w, Math.floor(r.k / w) / h];
    return u > 0.35 && u < 0.65 && v > 0.3 && v < 0.75 && rises(r);
  });
  if (middle.length < w * h * 0.004) return null;
  const distance = quantile(middle.map((r) => r.seen).sort((a, b) => a - b), 0.3);
  const belongs = (k: number) => rises(rays[k]) && Math.abs(Math.log(rays[k].seen / distance)) < 0.35;

  const seen = new Uint8Array(w * h);
  const queue = middle.map((r) => r.k).filter(belongs);
  for (const k of queue) seen[k] = 1;
  let [x0, x1, y0, y1] = [w, 0, h, 0];
  for (let i = 0; i < queue.length; i++) {
    const k = queue[i];
    const [x, y] = [k % w, Math.floor(k / w)];
    [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    for (const n of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, k - w, k + w]) {
      if (n < 0 || n >= w * h || seen[n] || !belongs(n)) continue;
      seen[n] = 1;
      queue.push(n);
    }
  }
  // From edge to edge it is a wall or a slope, or the target runs into what is behind it
  if (x1 - x0 < w * 0.06 || y1 - y0 < h * 0.05 || x1 - x0 > w * 0.95) return null;
  return {
    name: '未识别的目标',
    category: 'object',
    rawLabel: 'depth',
    confidence: 0.3,
    box: { x: x0 / w, y: y0 / h, w: (x1 + 1 - x0) / w, h: (y1 + 1 - y0) / h },
  };
}

/** Places everything seen of the target in its own axes: centre at the origin, front along +Z. */
export function buildTargetScan(pictures: TargetPicture[], solution: TargetSolution): TargetScan {
  const { width, depth, height, rotation } = solution;
  const structure = createTargetStructure(width, depth, height);
  structure.sizeSource = 'depth';
  structure.heightMeasured = true;
  structure.sizeErrorPct = solution.errorPct;
  structure.depthObserved = solution.depthObserved;

  const [halfW, halfD] = [width / 2, depth / 2];
  const margin = Math.max(0.4, Math.max(width, depth) * GROUND_MARGIN);
  const largest = Math.max(width, depth, height);
  // Finer cells than the pixels are apart would leave holes, and lone points are removed as noise
  const pixel = Math.max(
    0,
    ...pictures.map(({ depth: frame, pose }, i) =>
      frame ? (solution.cameras[i].distance * 2 * Math.tan((pose.fovDeg * Math.PI) / 360)) / Math.max(frame.width, frame.height) : 0
    )
  );
  const cloud = new VoxelPointCloud(Math.max(0.02, pixel * 1.4, Math.min(0.8, largest / 130)), MAX_VOXELS, {
    side: largest + margin,
    height: height * 1.05,
  });
  const [cosR, sinR] = [Math.cos(rotation), Math.sin(rotation)];

  const trajectory = pictures.map((picture, i): CameraPose => {
    const { pose, aspect, sighting, depth: frame, frameIdx } = picture;
    const camera = solution.cameras[i];
    const camY = pose.position[1];
    const x = camera.x * cosR - camera.z * sinR;
    const z = camera.x * sinR + camera.z * cosR;
    const yaw = pose.yaw - rotation;
    const corrected = { yaw, pitch: pose.pitch + solution.pitchOffset, fovDeg: pose.fovDeg };
    if (frame) {
      const view = { frame, box: sighting.box, pose: corrected, camY, aspect, viewScale: solution.viewScale };
      // From the centre of the target to the face that the camera sees
      const toFace = Math.min((halfW * camera.distance) / Math.abs(x), (halfD * camera.distance) / Math.abs(z));
      const front = Math.max(0.1, camera.distance - toFace);
      const points = separateTarget(view, front, (ray) => crossBox([x, camY, z], ray, halfW, halfD, height));
      for (const { k, azimuth, elevation, reach, ground } of points) {
        const px = x - Math.sin(azimuth) * reach;
        const pz = z - Math.cos(azimuth) * reach;
        const py = ground ? 0 : camY + Math.tan(elevation) * reach;
        if (ground && (Math.abs(px) > halfW + margin || Math.abs(pz) > halfD + margin)) continue;
        const c = k * 4;
        cloud.addPoint(px, Math.max(0, py), pz, frame.rgba[c] / 255, frame.rgba[c + 1] / 255, frame.rgba[c + 2] / 255, Math.min(65535, frameIdx), 1);
      }
    }
    return { ...pose, position: [x, camY, z], yaw, pitch: corrected.pitch };
  });

  const orbit = orbitSpan(solution.cameras.map((c) => Math.atan2(c.x, c.z)));
  const best = pictures.reduce((a, b) =>
    b.sighting.confidence * b.sighting.box.w * b.sighting.box.h > a.sighting.confidence * a.sighting.box.w * a.sighting.box.h ? b : a
  );
  const object: FittedObject3D = {
    id: 'target',
    name: mostFrequent(pictures.map((p) => p.sighting.name)),
    rawLabel: best.sighting.rawLabel,
    category: mostFrequent(pictures.map((p) => p.sighting.category)),
    confidence: round(Math.max(...pictures.map((p) => p.sighting.confidence))),
    position: [0, 0, 0],
    size: [structure.width, structure.height, structure.depth],
    rotationY: 0,
    frameFirstSeen: Math.min(...pictures.map((p) => p.frameIdx)),
    thumbnailUrl: best.sighting.thumbnailUrl,
    primaryColor: best.sighting.primaryColor,
    accentColor: best.sighting.accentColor,
    supportSurface: 'floor',
    placement: 'center',
  };
  return { structure, object, pointCloud: cloud.toPointCloudData(), trajectory, orbit };
}

/** Measures the target and collects its points. Too slow for the thread that draws the page. */
export function scanTarget(pictures: TargetPicture[], camera: ViewScaleHint): TargetScan | null {
  const solution = solveTarget(pictures.map(toTargetView), camera);
  return solution && buildTargetScan(pictures, solution);
}
