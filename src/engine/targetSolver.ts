/**
 * Measures one free-standing thing (a car, a statue, a shed, a building) from pictures taken
 * around it. There are no walls to hold on to outdoors, so distances come from where the thing
 * meets the ground, seen from a known height, backed up by the depth network and by the vision
 * model's idea of how large such a thing usually is.
 */
import type { BoundingBox2D, CameraPose } from '../types';
import { minimise, type ViewScaleHint } from './roomSolver';

export interface TargetView {
  pose: CameraPose;
  aspect: number;
  /** The target in the picture. */
  box: BoundingBox2D;
  /** Distance to the front of the target as the depth network sees it [m]. */
  depthM?: number;
  /** Usual size of such a thing according to the vision model [m]. */
  typical?: { width?: number; height?: number };
}

export interface TargetSolution {
  /** Size along the target's own axes [m]. */
  width: number;
  depth: number;
  height: number;
  /** Turns world directions into the target's axes, like `RoomBox.rotation`. */
  rotation: number;
  pitchOffset: number;
  viewScale: number;
  /** Factor from the network's distance to the real one. */
  depthScale: number;
  /** Camera position relative to the foot of the target's centre, one per view. */
  cameras: { x: number; z: number; distance: number }[];
  errorPct: number;
  /** False if it was only seen from one side, so that its depth is a guess. */
  depthObserved: boolean;
}

/**
 * How much too near the indoor-trained network sees outdoors through a camera with a 66 deg long
 * side: 20 DIODE pictures, spread 0.25 up to 12 m.
 */
const OUTDOOR_DEPTH_SCALE = 1.4;
const DEPTH_SCALE_SPREAD = 0.3;
/** Beyond this the network has no idea of distance any more. */
const MAX_NETWORK_DEPTH_M = 11;
const DEPTH_SPREAD = 0.15;
const TYPICAL_SIZE_SPREAD = 0.3;
const CAMERA_HEIGHT_SPREAD = 0.08;
const PITCH_SPREAD = 0.014;
const EDGE_SPREAD = 0.012;
const MIN_SIZE_M = 0.15;
const MAX_SIZE_M = 120;
const MAX_DISTANCE_M = 150;
/** Boxes that end this close to the picture edge may continue outside of it. */
const EDGE = 0.02;
const MIN_ORBIT_RAD = 0.6;

interface Prepared {
  camY: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  cut: { left: boolean; right: boolean; top: boolean; bottom: boolean };
  depthM?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrap(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** World heading and elevation of a picture point; a positive heading is to the left. */
export function rayAngles(
  u: number,
  v: number,
  pose: Pick<CameraPose, 'yaw' | 'pitch' | 'fovDeg'>,
  aspect: number,
  viewScale = 1
): { azimuth: number; elevation: number } {
  const tanY = Math.tan((pose.fovDeg * Math.PI) / 360) * viewScale;
  const right = (u - 0.5) * 2 * tanY * aspect;
  const up = (0.5 - v) * 2 * tanY;
  const ahead = Math.cos(pose.pitch) - up * Math.sin(pose.pitch);
  const y = up * Math.cos(pose.pitch) + Math.sin(pose.pitch);
  return { azimuth: pose.yaw + Math.atan2(-right, ahead), elevation: Math.atan2(y, Math.hypot(right, ahead)) };
}

function prepare(view: TargetView, viewScale: number): Prepared {
  const { pose, aspect, box } = view;
  const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
  const at = (u: number, v: number) => rayAngles(u, v, pose, aspect, viewScale);
  const { depthM } = view;
  return {
    camY: pose.position[1],
    left: at(box.x, cy).azimuth,
    right: at(box.x + box.w, cy).azimuth,
    top: at(cx, box.y).elevation,
    bottom: at(cx, box.y + box.h).elevation,
    cut: {
      left: box.x < EDGE,
      right: box.x + box.w > 1 - EDGE,
      top: box.y < EDGE,
      bottom: box.y + box.h > 1 - EDGE,
    },
    depthM: depthM !== undefined && depthM < MAX_NETWORK_DEPTH_M ? depthM : undefined,
  };
}

// [log width, log depth, log height, rotation, pitchOffset, log depthScale]
type Params = number[];

/** Bearing from the camera to the centre of the target, as good as the visible edges tell. */
function seenBearing(v: Prepared): number {
  return (v.left + v.right) / 2;
}

/** Squared misfit of one view if the camera stands `r` from the centre; also corrects `bearing`. */
function viewMisfit(v: Prepared, p: Params, r: number): { cost: number; bearing: number } {
  const [w, d, h] = [Math.exp(p[0]) / 2, Math.exp(p[1]) / 2, Math.exp(p[2])];
  let bearing = seenBearing(v);
  let left = 0;
  let right = 0;
  let nearest = Infinity;
  let top = -Infinity;
  // The heading decides which faces are seen, and the visible edges in turn fix the heading
  for (let pass = 0; pass < 2; pass++) {
    const local = bearing - p[3];
    const [sin, cos] = [Math.sin(local), Math.cos(local)];
    left = -Infinity;
    right = Infinity;
    nearest = Infinity;
    top = -Infinity;
    for (let i = 0; i < 4; i++) {
      const x = i & 1 ? w : -w;
      const z = i & 2 ? d : -d;
      // Along the line of sight (-sin, -cos) and to its right (cos, -sin)
      const ahead = r - x * sin - z * cos;
      const side = x * cos - z * sin;
      if (ahead < 0.15) return { cost: 1e4, bearing };
      const a = -Math.atan2(side, ahead);
      left = Math.max(left, a);
      right = Math.min(right, a);
      const reach = Math.hypot(ahead, side);
      nearest = Math.min(nearest, ahead);
      top = Math.max(top, Math.atan2(h - v.camY, reach));
    }
    if (v.cut.left && !v.cut.right) bearing = v.right - right;
    else if (v.cut.right && !v.cut.left) bearing = v.left - left;
    else bearing = (v.left + v.right - left - right) / 2;
  }

  const span = v.left - v.right;
  const sigma = Math.hypot(EDGE_SPREAD, span * 0.04);
  const tall = Math.hypot(EDGE_SPREAD, (v.top - v.bottom) * 0.04);
  const over = left - right - span;
  let cost = 0;
  // A thing cut off by the picture edge is at least as large as the part that shows
  if (!(v.cut.left || v.cut.right) || over < 0) cost += (over / sigma) ** 2 / 2;
  const topError = top - (v.top + p[4]);
  if (!v.cut.top || topError < 0) cost += (topError / tall) ** 2;
  const bottomError = -Math.atan2(v.camY, nearest) - (v.bottom + p[4]);
  if (!v.cut.bottom || bottomError > 0) cost += (bottomError / tall) ** 2;
  if (v.depthM) cost += (Math.log((v.depthM * Math.exp(p[5])) / nearest) / DEPTH_SPREAD) ** 2;
  return { cost: cost / (1 + cost / 40), bearing };
}

/** Best camera distance for one view, by a coarse search refined twice. */
function placeCamera(v: Prepared, p: Params): { cost: number; bearing: number; r: number } {
  let lo = Math.log(0.3);
  let hi = Math.log(MAX_DISTANCE_M);
  let best = { cost: Infinity, bearing: 0, r: 1 };
  for (const steps of [22, 8, 8]) {
    const step = (hi - lo) / steps;
    for (let i = 0; i <= steps; i++) {
      const r = Math.exp(lo + i * step);
      const m = viewMisfit(v, p, r);
      if (m.cost < best.cost) best = { ...m, r };
    }
    lo = Math.log(best.r) - step;
    hi = Math.log(best.r) + step;
  }
  return best;
}

/** Width of the directions the target was seen from [rad]. */
export function orbitSpan(bearings: number[]): number {
  if (bearings.length < 2) return 0;
  const turn = Math.PI * 2;
  const sorted = bearings.map((b) => ((b % turn) + turn) % turn).sort((a, b) => a - b);
  const gap = Math.max(...sorted.map((b, i) => (sorted[i + 1] ?? sorted[0] + turn) - b));
  return turn - gap;
}

export function solveTarget(views: TargetView[], camera: ViewScaleHint): TargetSolution | null {
  const prepared = views.map((v) => prepare(v, camera.scale));
  if (prepared.length === 0) return null;
  const typical = (key: 'width' | 'height') => {
    const known = views.flatMap((v) => v.typical?.[key] ?? []);
    return known.length ? median(known) : undefined;
  };
  const usual = { width: typical('width'), height: typical('height') };
  const orbit = orbitSpan(prepared.map(seenBearing));
  const depthObserved = orbit > MIN_ORBIT_RAD;
  // The wider the view, the farther away the network believes things are
  const expectedScale = Math.log(OUTDOOR_DEPTH_SCALE / camera.scale);

  const objective = (p: Params): number => {
    for (let i = 0; i < 3; i++) {
      if (p[i] < Math.log(MIN_SIZE_M) || p[i] > Math.log(MAX_SIZE_M)) return 1e6;
    }
    let cost = (p[4] / PITCH_SPREAD) ** 2 + ((p[5] - expectedScale) / DEPTH_SCALE_SPREAD) ** 2;
    if (usual.height) cost += ((p[2] - Math.log(usual.height)) / TYPICAL_SIZE_SPREAD) ** 2;
    if (usual.width) cost += ((Math.max(p[0], p[1]) - Math.log(usual.width)) / TYPICAL_SIZE_SPREAD) ** 2;
    // Seen from one side only, the invisible extent is taken to be similar to the width
    cost += ((p[1] - p[0] + 0.3) / (depthObserved ? 2 : 0.4)) ** 2;
    if (!depthObserved) cost += (wrap(p[3] - seenBearing(prepared[0])) / 0.1) ** 2;
    for (const v of prepared) cost += placeCamera(v, p).cost;
    return cost;
  };

  // First guess of the size from the picture that shows the most of it
  const widest = prepared.reduce((a, b) => (b.left - b.right > a.left - a.right ? b : a));
  const dip = -widest.bottom;
  const near = dip > 0.03 && !widest.cut.bottom ? widest.camY / Math.tan(dip) : (widest.depthM ?? 4) * 1.4;
  const across = Math.max(0.3, 2 * near * Math.tan(clamp((widest.left - widest.right) / 2, 0.02, 1.2)));
  const tall = clamp(widest.camY + near * Math.tan(clamp(widest.top, -1.2, 1.2)), 0.2, 60);
  const starts: Params[] = [];
  const turns = depthObserved ? [0, 0.4, 0.8, 1.2] : [0];
  for (const turn of turns) {
    for (const ratio of depthObserved ? [1, 0.45] : [0.7]) {
      const rotation = seenBearing(widest) + turn;
      starts.push([Math.log(across), Math.log(across * ratio), Math.log(tall), rotation, 0, expectedScale]);
    }
  }
  const steps = [0.3, 0.3, 0.3, depthObserved ? 0.3 : 0.03, 0.006, 0.15];
  const minima = starts
    .map((p) => minimise(objective, p, steps, 130))
    .sort((a, b) => a.value - b.value);
  let best = minima[0];
  for (const m of minima.slice(0, 2)) {
    const refined = minimise(objective, m.p, steps.map((s) => s * -0.4), 260);
    if (refined.value < best.value) best = refined;
  }

  const p = best.p;
  const placed = prepared.map((v) => placeCamera(v, p));
  const cameras = placed.map(({ bearing, r }) => ({
    x: Math.sin(bearing) * r,
    z: Math.cos(bearing) * r,
    distance: r,
  }));

  // What the scale rests on: the ground line (worse with distance), the network, the usual size
  const reach = median(placed.map((c) => c.r)) / prepared[0].camY;
  const grounded = prepared.some((v) => !v.cut.bottom);
  const evidence = [
    grounded ? Math.hypot(CAMERA_HEIGHT_SPREAD, PITCH_SPREAD * (reach + 1 / reach)) : Infinity,
    prepared.some((v) => v.depthM) ? DEPTH_SCALE_SPREAD : Infinity,
    usual.height || usual.width ? TYPICAL_SIZE_SPREAD : Infinity,
  ].reduce((sum, spread) => sum + 1 / spread ** 2, 0);
  const error = Math.hypot(1 / Math.sqrt(evidence + 1), camera.spread, 0.06);

  return {
    width: Math.exp(p[0]),
    depth: Math.exp(p[1]),
    height: Math.exp(p[2]),
    rotation: wrap(p[3]),
    pitchOffset: p[4],
    viewScale: camera.scale,
    depthScale: Math.exp(p[5]),
    cameras,
    errorPct: Math.round(error * 100),
    depthObserved,
  };
}
