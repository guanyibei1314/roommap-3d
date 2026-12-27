import type { BoundingBox2D, CameraPose, FittedObject3D, ObjectCategory, RoomStructure } from '../types';
import type { Sighting } from './recognition';
import {
  DEFAULT_DIMS,
  getMedianDepthInBox,
  isTabletopCategory,
  isStandingAirConditioner,
  isWallOpening,
  maxHeight,
  maxWidth,
  normalizeObjectCategoryAndSize,
  refineRoomLayout,
  trustInMeasuredSize,
  unprojectPoint,
} from './roomFitter';
import type { RoomBox } from './roomSolver';

/** One recognised picture: what was seen in it, from where, and how far things were. */
export interface RecognizedView {
  frameIdx: number;
  pose: CameraPose;
  aspect: number;
  sightings: Sighting[];
  /** True only for a stationary capture with an explicit floor-to-lens measurement. */
  knownLensHeight?: boolean;
  /** `isMeasured` = from the depth network; otherwise only a guess from the assumed room shape. */
  depth: { map: Float32Array; width: number; height: number; isMeasured: boolean } | null;
}

export interface FusionOptions {
  /** The room the view poses and depth maps refer to. */
  room: RoomBox;
  structure: RoomStructure;
  /** How far camera headings may be off between two views [rad]. */
  headingTolerance: number;
  /** When the camera walks around, headings do not identify an object but positions still do. */
  matchBy: 'bearing' | 'position';
  maxObjects?: number;
  /** Never snap sightings to placeholder walls before a room has been measured. */
  provisional?: boolean;
  /** Changes the list after sightings are merged, before every piece gets its own place. */
  beforeLayout?: (objects: FittedObject3D[]) => FittedObject3D[];
}

interface Interval {
  min: number;
  max: number;
}

interface Placed {
  sighting: Sighting;
  viewIdx: number;
  /** World bearing covered by the box [rad], unwrapped around its centre. */
  azimuth: Interval;
  elevation: Interval;
  cutLeft: boolean;
  cutRight: boolean;
  /** Horizontal distance from the camera to the front of the object [m]. */
  distance: number;
  distanceMeasured: boolean;
  x: number;
  z: number;
}

interface Cluster {
  members: Placed[];
}

/** Boxes that end this close to the picture edge may continue outside of it. */
const EDGE = 0.04;
const MIN_MATCH = 0.3;
const MATCH_RADIUS_M = 0.9;
/** Two pieces of one kind closer than this times their length are one, unless seen side by side. */
const JOIN_RADIUS = 0.6;
const JOIN_RADIUS_LARGE = 0.85;
const LARGE_CATEGORIES = new Set<ObjectCategory>(['bed', 'sofa', 'wardrobe']);
/** An object this close to the picture edge may be missing without that meaning anything. */
const MISS_MARGIN = 0.1;
/** A single sighting this certain is kept although one other picture does not confirm it. */
const SURE_CONFIDENCE = 0.9;
/** The cloud model is nearly always surer than this of things that are really there. */
const DOUBTFUL_CONFIDENCE = 0.7;

/** Categories the vision model tends to swap for the same physical object. */
const LOOKALIKES: ObjectCategory[][] = [
  ['desk', 'table'],
  ['tv', 'monitor', 'laptop'],
  ['wardrobe', 'shelf', 'cabinet'],
  ['wardrobe', 'fridge'],
  ['cabinet', 'washer', 'table'],
  ['table', 'nightstand', 'shelf'],
  ['chair', 'sofa'],
  ['sofa', 'bed'],
  ['plant', 'small_item'],
  ['lamp', 'small_item'],
  ['nightstand', 'table', 'cabinet'],
  ['lamp', 'fan'],
  ...(['appliance', 'trash_bin', 'luggage', 'fan'] as const).map((c): ObjectCategory[] => [c, 'small_item']),
  ['door', 'window'],
  ['door', 'wardrobe'],
];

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

const centre = (i: Interval) => (i.min + i.max) / 2;
const span = (i: Interval) => i.max - i.min;

function direction(u: number, v: number, pose: CameraPose, aspect: number) {
  const [x, y, z] = unprojectPoint(u, v, 1, { ...pose, position: [0, 0, 0] }, aspect);
  return { azimuth: Math.atan2(-x, -z), elevation: Math.atan2(y, Math.hypot(x, z)) };
}

function isTabletop(s: Sighting): boolean {
  return !/落地灯/.test(s.name) && (isTabletopCategory(s.category) || s.placement === 'on_surface');
}

/** Where a horizontal ray leaves the room, in the room's own axes with its corner at the origin. */
function hitWall([px, pz]: [number, number], bearing: number, room: RoomBox) {
  const [cos, sin] = [Math.cos(room.rotation), Math.sin(room.rotation)];
  const from = [px * cos - pz * sin, px * sin + pz * cos];
  const dir = [-Math.sin(bearing - room.rotation), -Math.cos(bearing - room.rotation)];
  const bounds = [[room.minX, room.maxX], [room.minZ, room.maxZ]];
  const [tx, tz] = [0, 1].map((k) =>
    Math.abs(dir[k]) < 1e-6 ? Infinity : Math.max(0, (bounds[k][dir[k] > 0 ? 1 : 0] - from[k]) / dir[k])
  );
  /** Axis the wall is perpendicular to. */
  const axis = tx < tz ? 0 : 1;
  const distance = Math.min(tx, tz);
  return { from, dir, axis, distance, at: [0, 1].map((k) => from[k] + dir[k] * distance), bounds };
}

/** Stretch of the wall that a bearing range covers: its middle, width and direction. */
function openingOnWall(position: [number, number], azimuth: Interval, room: RoomBox) {
  const hit = hitWall(position, centre(azimuth), room);
  const { axis, dir, bounds } = hit;
  const along = 1 - axis;
  const ends = [azimuth.min, azimuth.max].map((bearing) => {
    const edge = [-Math.sin(bearing - room.rotation), -Math.cos(bearing - room.rotation)];
    // A ray that misses this wall ends at the corner it passes
    const t = (hit.at[axis] - hit.from[axis]) / edge[axis];
    const v = t > 0 && Number.isFinite(t) ? hit.from[along] + edge[along] * t : Math.sign(edge[along]) * Infinity;
    return clamp(v, bounds[along][0], bounds[along][1]);
  });
  const middle = [...hit.at];
  middle[along] = (ends[0] + ends[1]) / 2;
  return {
    distance: hit.distance,
    width: Math.abs(ends[1] - ends[0]),
    x: middle[0] - (bounds[0][0] + bounds[0][1]) / 2,
    z: middle[1] - (bounds[1][0] + bounds[1][1]) / 2,
    // It faces back into the room
    rotationY: axis === 0 ? (dir[0] > 0 ? -Math.PI / 2 : Math.PI / 2) : dir[1] > 0 ? Math.PI : 0,
  };
}

function frontDistance(
  s: Sighting,
  view: RecognizedView,
  elevation: Interval
): { distance: number; measured: boolean } {
  const { pose, aspect, depth } = view;
  const { x, y, w, h } = s.box;

  let fromMap: number | null = null;
  if (depth) {
    const d = getMedianDepthInBox(depth.map, depth.width, depth.height, s.box);
    if (Number.isFinite(d)) {
      const [px, , pz] = unprojectPoint(x + w / 2, y + h * 0.55, d, pose, aspect);
      fromMap = Math.hypot(px - pose.position[0], pz - pose.position[2]);
    }
  }
  // Where the object meets the floor fixes its distance by camera height alone
  let fromFloor: number | null = null;
  const hangs = s.category === 'ac' && !isStandingAirConditioner(s.name);
  if (!hangs && s.placement !== 'on_wall' && s.category !== 'window' && !isTabletop(s) && y + h < 1 - EDGE && elevation.min < -0.16) {
    fromFloor = clamp(pose.position[1] / Math.tan(-elevation.min), 0.3, 8);
  }

  if (depth?.isMeasured && fromMap !== null) {
    if (fromFloor === null) return { distance: fromMap, measured: true };
    // Feet hidden behind something push the floor estimate out; background seen through the
    // object does the same to the depth estimate. Either way the nearer one is right.
    const ratio = fromFloor / fromMap;
    const distance =
      ratio > 1.3 || ratio < 1 / 1.3 ? Math.min(fromMap, fromFloor) : (fromMap + fromFloor) / 2;
    return { distance, measured: true };
  }
  // When the contact point is well below the horizon, a known camera height
  // gives a scale cue independent of category. A cabinet can be taller than
  // the template, so do not pull it closer just because it appears tall.
  if (view.knownLensHeight && fromFloor !== null && elevation.min < -.24) {
    return { distance: fromFloor, measured: true };
  }
  // Without depth, how tall the thing looks compared with others of its kind tells the distance
  const isWhole = y > EDGE && y + h < 1 - EDGE;
  const looksTall = Math.tan(elevation.max) - Math.tan(elevation.min);
  const guess =
    s.distanceM !== undefined
      ? s.distanceM * Math.cos(centre(elevation))
      : isWhole && looksTall > 0.02
        ? clamp(DEFAULT_DIMS[s.category][1] / looksTall, 0.5, 7)
        : null;
  if (fromFloor !== null) {
    return { distance: guess === null ? fromFloor : Math.min(fromFloor, guess * 1.3), measured: false };
  }
  return { distance: guess ?? fromMap ?? 2.2, measured: false };
}

function placeSighting(s: Sighting, view: RecognizedView, viewIdx: number, room: RoomBox, provisional = false): Placed {
  const { pose, aspect } = view;
  const { x, y, w, h } = s.box;
  const mid = direction(x + w / 2, y + h / 2, pose, aspect);
  const left = direction(x, y + h / 2, pose, aspect).azimuth;
  const right = direction(x + w, y + h / 2, pose, aspect).azimuth;
  const azimuth = {
    min: mid.azimuth + wrap(right - mid.azimuth),
    max: mid.azimuth + wrap(left - mid.azimuth),
  };
  const elevation = {
    min: direction(x + w / 2, y + h, pose, aspect).elevation,
    max: direction(x + w / 2, y, pose, aspect).elevation,
  };
  // Depth networks see through glass and open doors, but the wall around them is known
  const { distance, measured } = !provisional && isWallOpening(s.category)
    ? { distance: hitWall([pose.position[0], pose.position[2]], mid.azimuth, room).distance, measured: true }
    : frontDistance(s, view, elevation);
  return {
    sighting: s,
    viewIdx,
    azimuth,
    elevation,
    cutLeft: x < EDGE,
    cutRight: x + w > 1 - EDGE,
    distance,
    distanceMeasured: measured,
    x: pose.position[0] - Math.sin(centre(azimuth)) * distance,
    z: pose.position[2] - Math.cos(centre(azimuth)) * distance,
  };
}

function similarNames(a: string, b: string): boolean {
  if (a === b || a.includes(b) || b.includes(a)) return true;
  // Chinese nouns carry the kind of thing in their last characters: 陶瓷水杯 / 玻璃水杯
  return a.slice(-2) === b.slice(-2);
}

function overlap(a: Interval, b: Interval, slack: number): number {
  return Math.max(0, Math.min(a.max, b.max) - Math.max(a.min, b.min) + slack);
}

/**
 * Picture areas of one frame that show furniture recognised in any picture taken from about the
 * same spot. Lets the room solver tell a wardrobe from the wall behind it.
 */
export function furnitureInFrame(
  frame: { pose: CameraPose; aspect: number },
  views: Pick<RecognizedView, 'pose' | 'aspect' | 'sightings'>[]
): BoundingBox2D[] {
  const { yaw, pitch, fovDeg } = frame.pose;
  const tanY = Math.tan((fovDeg * Math.PI) / 360);
  const tanX = tanY * frame.aspect;
  const boxes: BoundingBox2D[] = [];
  for (const view of views) {
    if (Math.abs(wrap(view.pose.yaw - yaw)) > 1.2) continue;
    for (const { box, confidence, category } of view.sightings) {
      if (confidence < 0.5 || isWallOpening(category)) continue;
      const us: number[] = [];
      const vs: number[] = [];
      for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const [x, y, z] = unprojectPoint(
          box.x + u * box.w, box.y + v * box.h, 1, { ...view.pose, position: [0, 0, 0] }, view.aspect
        );
        const right = x * Math.cos(yaw) - z * Math.sin(yaw);
        const back = x * Math.sin(yaw) + z * Math.cos(yaw);
        const up = y * Math.cos(pitch) + back * Math.sin(pitch);
        const ahead = y * Math.sin(pitch) - back * Math.cos(pitch);
        if (ahead < 0.15) continue;
        us.push(0.5 + right / ahead / tanX / 2);
        vs.push(0.5 - up / ahead / tanY / 2);
      }
      if (us.length < 4) continue;
      const left = clamp(Math.min(...us), 0, 1);
      const top = clamp(Math.min(...vs), 0, 1);
      const w = clamp(Math.max(...us), 0, 1) - left;
      const h = clamp(Math.max(...vs), 0, 1) - top;
      if (w > 0 && h > 0) boxes.push({ x: left, y: top, w, h });
    }
  }
  return boxes;
}

/** How well two sightings from different pictures agree on being the same thing, 0 to 1. */
function matchScore(a: Placed, b: Placed, options: FusionOptions): number {
  const [sa, sb] = [a.sighting, b.sighting];
  const sameName = similarNames(sa.name, sb.name);
  let affinity: number;
  if (sa.category === sb.category) {
    // Unrelated small things share one category, so their names have to agree
    affinity = sameName || sa.category !== 'small_item' ? 1 : 0.45;
  } else if (sameName || LOOKALIKES.some((g) => g.includes(sa.category) && g.includes(sb.category))) {
    affinity = 0.7;
  } else {
    return 0;
  }

  if (options.matchBy === 'position') {
    const reach = MATCH_RADIUS_M + 0.4 * DEFAULT_DIMS[sa.category][0];
    return affinity * Math.max(0, 1 - Math.hypot(a.x - b.x, a.z - b.z) / reach / 1.4);
  }

  const shift = Math.PI * 2 * Math.round((centre(a.azimuth) - centre(b.azimuth)) / (Math.PI * 2));
  const bAz = { min: b.azimuth.min + shift, max: b.azimuth.max + shift };
  const slack = options.headingTolerance;
  const [wa, wb] = [span(a.azimuth) + slack, span(bAz) + slack];
  const inter = Math.min(overlap(a.azimuth, bAz, slack), wa, wb);
  // Half a wardrobe at the picture edge matches the whole one; two complete boxes must agree
  const isCut = a.cutLeft || a.cutRight || b.cutLeft || b.cutRight;
  const horizontal = inter / (isCut ? Math.min(wa, wb) : wa + wb - inter);
  const [ha, hb] = [span(a.elevation) + 0.05, span(b.elevation) + 0.05];
  const vertical = Math.min(1, overlap(a.elevation, b.elevation, 0.05) / Math.min(ha, hb));
  if (horizontal < 0.2 || vertical < 0.3) return 0;
  return affinity * Math.sqrt(horizontal * vertical);
}

function clusterScore(p: Placed, cluster: Cluster, options: FusionOptions): number {
  let best = 0;
  for (const m of cluster.members) {
    // Two boxes in one picture are two things
    if (m.viewIdx === p.viewIdx) return 0;
    best = Math.max(best, matchScore(p, m, options));
  }
  return best;
}

function boxIoU(a: Sighting['box'], b: Sighting['box']): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.w * a.h + b.w * b.h - w * h);
}

/** Drops boxes the model listed twice for one object. */
function dropRepeats(sightings: Sighting[]): Sighting[] {
  const kept: Sighting[] = [];
  for (const s of [...sightings].sort((a, b) => b.confidence - a.confidence)) {
    if (!kept.some((k) => k.category === s.category && boxIoU(k.box, s.box) > 0.6)) kept.push(s);
  }
  return kept;
}

function buildClusters(placed: Placed[][], options: FusionOptions): Cluster[] {
  const clusters: Cluster[] = [];
  for (const inView of placed) {
    const pairs = inView
      .flatMap((p) => clusters.map((cluster) => ({ p, cluster, score: clusterScore(p, cluster, options) })))
      .filter((c) => c.score >= MIN_MATCH)
      .sort((a, b) => b.score - a.score);
    const used = new Set<Placed | Cluster>();
    for (const { p, cluster } of pairs) {
      if (used.has(p) || used.has(cluster)) continue;
      used.add(p).add(cluster);
      cluster.members.push(p);
    }
    for (const p of inView) if (!used.has(p)) clusters.push({ members: [p] });
  }
  return clusters;
}

/** Number of other pictures that clearly show the spot where the object should be. */
function countMisses(cluster: Cluster, views: RecognizedView[]): number {
  const [only] = cluster.members;
  const az = centre(only.azimuth);
  const el = centre(only.elevation);
  let misses = 0;
  views.forEach((view, i) => {
    if (cluster.members.some((m) => m.viewIdx === i)) return;
    const { azimuth: right } = direction(1 - MISS_MARGIN, 0.5, view.pose, view.aspect);
    const { elevation: low } = direction(0.5, 1 - MISS_MARGIN, view.pose, view.aspect);
    const { elevation: high } = direction(0.5, MISS_MARGIN, view.pose, view.aspect);
    const halfWidth = Math.abs(wrap(right - view.pose.yaw));
    if (Math.abs(wrap(az - view.pose.yaw)) < halfWidth && el > low && el < high) misses++;
  });
  return misses;
}

/** True when a sighting claims the place of something else that several pictures agree on. */
function isContradicted(cluster: Cluster, others: Cluster[]): boolean {
  const [only] = cluster.members;
  return others.some(
    (other) =>
      other.members.length > 1 &&
      other.members.some((m) => m.viewIdx === only.viewIdx && boxIoU(m.sighting.box, only.sighting.box) > 0.45)
  );
}

function isCredible(cluster: Cluster, clusters: Cluster[], views: RecognizedView[]): boolean {
  if (cluster.members.length > 1) return true;
  const { rawLabel, confidence } = cluster.members[0].sighting;
  if (rawLabel === 'vlm' && confidence < DOUBTFUL_CONFIDENCE) return false;
  if (isContradicted(cluster, clusters)) return false;
  const misses = countMisses(cluster, views);
  return misses === 0 || (misses === 1 && confidence >= SURE_CONFIDENCE);
}

function clusterPosition({ members }: Cluster): [number, number] {
  return [median(members.map((m) => m.x)), median(members.map((m) => m.z))];
}

/**
 * Joins clusters that ended up in the same place. Pictures that each show one end of a bed do not
 * overlap in bearing, so they only meet here.
 */
function joinCoincident(clusters: Cluster[]): Cluster[] {
  const out: Cluster[] = [];
  for (const c of [...clusters].sort((a, b) => b.members.length - a.members.length)) {
    const { category } = c.members[0].sighting;
    const [x, z] = clusterPosition(c);
    const twin = out.find((o) => {
      const other = o.members[0].sighting.category;
      const compatible = other === category || LOOKALIKES.some((g) => g.includes(other) && g.includes(category));
      if (!compatible || category === 'small_item') return false;
      if (o.members.some((m) => c.members.some((n) => n.viewIdx === m.viewIdx))) return false;
      const [ox, oz] = clusterPosition(o);
      const length = Math.min(...[category, other].map((k) => Math.max(DEFAULT_DIMS[k][0], DEFAULT_DIMS[k][2])));
      const reach = other === category && LARGE_CATEGORIES.has(category) ? JOIN_RADIUS_LARGE : JOIN_RADIUS;
      return Math.hypot(ox - x, oz - z) < reach * length;
    });
    if (twin) twin.members.push(...c.members);
    else out.push({ members: [...c.members] });
  }
  return out;
}

function vote<T extends string>(members: Placed[], pick: (s: Sighting) => T): T {
  const tally = new Map<T, number>();
  for (const { sighting: s } of members) {
    // A larger, more certain view of the object knows better what it is
    const weight = s.confidence * (0.5 + Math.sqrt(s.box.w * s.box.h));
    tally.set(pick(s), (tally.get(pick(s)) ?? 0) + weight);
  }
  return [...tally].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0];
}

/** Bearing range of the whole object, pieced together where every picture cut it off. */
function mergeAzimuth(members: Placed[]): Interval {
  const ref = centre(members[0].azimuth);
  const ranges = members.map((m) => {
    const shift = ref + wrap(centre(m.azimuth) - ref) - centre(m.azimuth);
    return { min: m.azimuth.min + shift, max: m.azimuth.max + shift, m };
  });
  const rights = ranges.filter((r) => !r.m.cutRight).map((r) => r.min);
  const lefts = ranges.filter((r) => !r.m.cutLeft).map((r) => r.max);
  const min = rights.length ? median(rights) : Math.min(...ranges.map((r) => r.min));
  const max = lefts.length ? median(lefts) : Math.max(...ranges.map((r) => r.max));
  return max > min ? { min, max } : ranges[0];
}

function toObject(cluster: Cluster, views: RecognizedView[], options: FusionOptions): FittedObject3D {
  const { members } = cluster;
  const category = vote(members, (s) => s.category);
  const agreeing = members.filter((m) => m.sighting.category === category);
  const name = vote(agreeing, (s) => s.name);
  const placements = agreeing.filter((m) => m.sighting.placement);
  const placement = placements.length ? vote(placements, (s) => s.placement!) : undefined;
  // A close clipped view can be larger than a complete one. Do not use a
  // missing top or base to estimate the height of the whole object.
  const complete = agreeing.filter(({sighting:{box}}) => box.y>EDGE && box.y+box.h<1-EDGE);
  const best = (complete.length ? complete : agreeing).reduce((a,b) => {
    const quality = (m:Placed) => m.sighting.confidence*m.sighting.box.w*m.sighting.box.h;
    return quality(b)>quality(a)?b:a;
  });
  const tabletop =
    !/落地灯/.test(name) && (isTabletopCategory(category) || placement === 'on_surface');

  const topConfidence = Math.max(...agreeing.map((m) => m.sighting.confidence));
  const doubt = (1 - topConfidence) * Math.pow(0.6, members.length - 1);
  const { rawLabel, thumbnailUrl, note, primaryColor, accentColor } = best.sighting;
  const common = {
    observations: members.length,
    id: '',
    name,
    rawLabel,
    category,
    confidence: Number(clamp(1 - doubt, 0.3, 0.98).toFixed(2)),
    frameFirstSeen: Math.min(...members.map((m) => views[m.viewIdx].frameIdx)),
    thumbnailUrl,
    note,
    primaryColor,
    accentColor,
  };

  if (!options.provisional && isWallOpening(category)) {
    const { pose } = views[best.viewIdx];
    const range = options.matchBy === 'bearing' ? mergeAzimuth(agreeing) : best.azimuth;
    const spot = openingOnWall([pose.position[0], pose.position[2]], range, options.room);
    const heightAt = (elevation: number) =>
      clamp(pose.position[1] + spot.distance * Math.tan(clamp(elevation, -1.2, 1.2)), 0, options.structure.height);
    const [bottom, top] = [heightAt(best.elevation.min), heightAt(best.elevation.max)];
    return normalizeObjectCategoryAndSize({
      ...common,
      position: [Number(spot.x.toFixed(2)), Number(bottom.toFixed(2)), Number(spot.z.toFixed(2))],
      size: [spot.width, top - bottom, DEFAULT_DIMS[category][2]],
      rotationY: spot.rotationY,
      supportSurface: 'wall',
      placement: 'on_wall',
      distanceM: Number(clamp(spot.distance, 0.4, 9).toFixed(2)),
    });
  }

  const measured = members.filter((m) => m.distanceMeasured);
  const distance = median((measured.length ? measured : members).map((m) => m.distance));
  const def = DEFAULT_DIMS[category];
  let front: [number, number];
  let bearing: number;
  let angularWidth: number;
  if (options.matchBy === 'bearing') {
    const range = mergeAzimuth(members);
    const pos = [0, 2].map((k) => median(members.map((m) => views[m.viewIdx].pose.position[k])));
    bearing = centre(range);
    angularWidth = span(range);
    front = [pos[0] - Math.sin(bearing) * distance, pos[1] - Math.cos(bearing) * distance];
  } else {
    bearing = centre(best.azimuth);
    angularWidth = span(best.azimuth);
    front = [median(members.map((m) => m.x)), median(members.map((m) => m.z))];
  }
  // The camera sees the front; the centre is about half the object's depth further on
  const push = tabletop ? 0 : def[2] * 0.45;
  const wx = front[0] - Math.sin(bearing) * push;
  const wz = front[1] - Math.cos(bearing) * push;

  const seenWidth = 2 * distance * Math.tan(Math.min(1.2, angularWidth / 2));
  const verticalSpan = (m:Placed) => Math.tan(clamp(m.elevation.max,-1.2,1.2))-Math.tan(clamp(m.elevation.min,-1.2,1.2));
  const heights = complete.map(m=>m.distance*verticalSpan(m)).filter(v=>v>0&&Number.isFinite(v));
  const seenHeight = heights.length>1?median(heights):distance*verticalSpan(best);
  const trust = trustInMeasuredSize(category);
  const width =
    (1 - trust.width) * def[0] + trust.width * clamp(seenWidth, def[0] * 0.65, maxWidth(category));
  const height =
    (1 - trust.height) * def[1] + trust.height * clamp(seenHeight, def[1] * 0.5, maxHeight(category));
  const bottom = views[best.viewIdx].pose.position[1] + distance * Math.tan(clamp(best.elevation.min, -1.2, 1.2));

  const { room } = options;
  const cos = Math.cos(room.rotation);
  const sin = Math.sin(room.rotation);
  const x = wx * cos - wz * sin - (room.minX + room.maxX) / 2;
  const z = wx * sin + wz * cos - (room.minZ + room.maxZ) / 2;

  return normalizeObjectCategoryAndSize({
    ...common,
    position: [Number(x.toFixed(2)), tabletop ? 0.75 : category === 'ac' || isWallOpening(category) ? Number(bottom.toFixed(2)) : 0, Number(z.toFixed(2))],
    size: [Number(width.toFixed(2)), Number(height.toFixed(2)), def[2]],
    rotationY: Math.round((bearing - room.rotation) / (Math.PI / 2)) * (Math.PI / 2),
    supportSurface: tabletop ? 'tabletop' : 'floor',
    placement,
    distanceM: Number(clamp(distance, 0.4, 9).toFixed(2)),
  });
}

/**
 * Turns everything recognised in the individual pictures into one list of furniture: the same
 * object seen from several angles becomes one entry whose name and category are voted on, and
 * something reported once but missing from the other pictures of that spot is dropped.
 */
export function fuseSightings(views: RecognizedView[], options: FusionOptions, links?: WeakMap<Sighting,string>): FittedObject3D[] {
  const placed = views.map((view, i) =>
    dropRepeats(view.sightings).map((s) => placeSighting(s, view, i, options.room, options.provisional))
  );
  let clusters = buildClusters(placed, options);
  if (options.matchBy === 'bearing') {
    clusters = joinCoincident(clusters);
    clusters = clusters.filter((c) => isCredible(c, clusters, views));
  }
  const objects = clusters
    .map((c) => {
      const first = c.members[0];
      const obj = toObject(c, views, options);
      // Stable while more pictures come in, so a selection in the live view survives
      obj.id = `obj-${views[first.viewIdx].frameIdx}-${placed[first.viewIdx].indexOf(first)}`;
      if(links)for(const m of c.members)links.set(m.sighting,obj.id);
      return obj;
    })
    .sort((a, b) => b.confidence - a.confidence || b.size[0] - a.size[0])
    .slice(0, options.maxObjects ?? 30);
  return refineRoomLayout(options.beforeLayout?.(objects) ?? objects, options.structure, options.provisional);
}
