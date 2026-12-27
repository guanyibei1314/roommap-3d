import type { CameraPose, FittedObject3D, LiveVlmOverlayItem } from '../types';
import { unprojectPoint } from './roomFitter';
import type { Sighting } from './recognition';

type Frame = { pose: CameraPose; aspect: number };
type Box = Pick<LiveVlmOverlayItem, 'x' | 'y' | 'w' | 'h'>;
const rad = Math.PI / 180;
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const angle = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

// Reproject camera rays, never the fitted furniture. A model can have a guessed
// depth, a standard height or a snapped position several pixels away from the image.
export function projectObservation(box: Box, source: Frame, current: Frame, scale = 1, depth?: number) {
  const a = source.pose,
    b = current.pose;
  if (!(source.aspect > 0 && current.aspect > 0 && box.w > 0 && box.h > 0)) return null;
  const sourcePose = { ...a, fovDeg: (Math.atan(Math.tan((a.fovDeg * rad) / 2) * scale) * 2) / rad };
  const tanY = Math.tan((b.fovDeg * rad) / 2) * scale,
    tanX = tanY * current.aspect;
  const cy = Math.cos(b.yaw),
    sy = Math.sin(b.yaw),
    cp = Math.cos(b.pitch),
    sp = Math.sin(b.pitch);
  const origin = depth ? b.position : a.position;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const u of [box.x, box.x + box.w])
    for (const v of [box.y, box.y + box.h]) {
      const p = unprojectPoint(u, v, depth ?? 1, sourcePose, source.aspect);
      const x = p[0] - origin[0],
        y = p[1] - origin[1],
        z = p[2] - origin[2];
      const R = b.rotation;
      const back = x * sy + z * cy;
      const right = R ? R[0] * x - R[1] * y - R[2] * z : x * cy - z * sy;
      const up = R ? -R[3] * x + R[4] * y + R[5] * z : y * cp + back * sp;
      const forward = R ? R[6] * x - R[7] * y - R[8] * z : y * sp - back * cp;
      if (!(forward > 0.025)) return null;
      const px = 0.5 + right / (2 * forward * tanX),
        py = 0.5 - up / (2 * forward * tanY);
      x0 = Math.min(x0, px);
      x1 = Math.max(x1, px);
      y0 = Math.min(y0, py);
      y1 = Math.max(y1, py);
    }
  const x = clamp(x0),
    y = clamp(y0),
    w = clamp(x1) - x,
    h = clamp(y1) - y;
  const fraction = (w * h) / ((x1 - x0) * (y1 - y0));
  if (!(fraction >= 0.28 && w >= 0.032 && h >= 0.032)) return null;
  return { x, y, w, h, fraction };
}

export type ObservationFrame = Frame & { reply: { sightings: Sighting[] } | null };
type ProjectConfig = {
  current: Frame;
  views: ObservationFrame[];
  objects: FittedObject3D[];
  links: WeakMap<Sighting, string>;
  scale: number;
  target: boolean;
};
// Out-of-order replies only add evidence. Prefer the closest available direction
// for each surviving object, so revisiting a heading needs no extra cloud call.
export function visibleObservations({ current, views, objects, links, scale, target }: ProjectConfig) {
  const candidates = new Map<string, { score: number; item: LiveVlmOverlayItem }>();
  const lookup = new Map(objects.map((o) => [o.id, o]));
  for (const v of views) {
    if (!v.reply?.sightings.length || Math.abs(v.aspect / current.aspect - 1) > 0.08) continue;
    const yaw = angle(current.pose.yaw, v.pose.yaw),
      pitch = Math.abs(current.pose.pitch - v.pose.pitch);
    const distance = Math.hypot(...v.pose.position.map((n, i) => n - current.pose.position[i]));
    const tracking = !!current.pose.rotation;
    if (yaw > (target ? 10 : 27) * rad || pitch > 20 * rad || distance > (tracking ? 0.45 : 0.16)) continue;
    if (tracking !== !!v.pose.rotation) continue;
    for (const s of v.reply.sightings) {
      const id = target ? objects[0]?.id : links.get(s);
      const o = id ? lookup.get(id) : undefined;
      if (!o) continue;
      const depth =
        tracking && o.distanceM ? Math.max(0.25, o.distanceM * Math.cos(v.pose.pitch)) : undefined;
      if (tracking && (!depth || distance > Math.min(0.45, depth * 0.22))) continue;
      const p = projectObservation(s.box, v, current, scale, depth);
      if (!p) continue;
      const { fraction, ...box } = p;
      const score = fraction * 1.5 - Math.hypot(yaw, pitch) * 3 - distance * 0.75 + s.confidence * 0.2;
      if ((candidates.get(o.id)?.score ?? -Infinity) >= score) continue;
      candidates.set(o.id, {
        score,
        item: {
          ...box,
          objectId: o.id,
          name: o.name,
          category: o.category,
          note: s.note,
          confidence: s.rawLabel === 'geometry' ? undefined : s.confidence,
        },
      });
    }
  }
  return [...candidates.values()].sort((a, b) => b.score - a.score).map((c) => c.item);
}

export function observedSectors(yaw: number, fovDeg: number, aspect: number, scale: number, bins = 24) {
  const half = Math.atan(Math.tan((fovDeg * rad) / 2) * aspect * scale);
  const set: number[] = [];
  for (let k = 0; k < bins; k++) {
    if (angle(((k + 0.5) * Math.PI * 2) / bins, yaw) <= half) set.push(k);
  }
  return set;
}
export function coverageHint(bins: number[], yaw: number, total = 24) {
  const occupied = new Set(bins);
  if (occupied.size === total) return '';
  const current = Math.floor(((((yaw % 360) + 360) % 360) * total) / 360);
  for (let step = 1; step <= total; step++) {
    const left = !occupied.has((current + step) % total),
      right = !occupied.has((current - step + total) % total);
    if (left || right)
      return left && right ? '向同一方向慢转' : left ? '往左转，补扫空白区' : '往右转，补扫空白区';
  }
  return '';
}
