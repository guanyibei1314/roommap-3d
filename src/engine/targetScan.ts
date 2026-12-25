import type { CameraPose, FittedObject3D, PointCloudData, RoomStructure } from '../types';
import type { Sighting } from './recognition';
import type { DepthFrame } from './roomSolver';
import { rayAngles, type TargetSolution, type TargetView } from './targetSolver';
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

export function toTargetView({ pose, aspect, sighting, depth }: TargetPicture): TargetView {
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
  const cloud = new VoxelPointCloud(Math.max(0.02, Math.min(0.8, largest / 130)), MAX_VOXELS, {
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
      const { box } = sighting;
      // The network's distances are only used for the shape; where the front is, is known better
      const front = distanceInside(frame, box);
      // From the centre of the target to the face that the camera sees
      const toFace = Math.min((halfW * camera.distance) / Math.abs(x), (halfD * camera.distance) / Math.abs(z));
      const scale = Math.max(0.1, camera.distance - toFace) / front;
      for (let row = 0; row < frame.height; row++) {
        for (let col = 0; col < frame.width; col++) {
          const k = row * frame.width + col;
          const [u, v] = [(col + 0.5) / frame.width, (row + 0.5) / frame.height];
          const ray = rayAngles(u, v, corrected, aspect, solution.viewScale);
          const onTarget = u > box.x && u < box.x + box.w && v > box.y && v < box.y + box.h;
          let reach: number;
          if (onTarget) {
            // The network bends large flat faces, so its points are kept inside the measured size
            const span = crossBox([x, camY, z], ray, halfW, halfD, height);
            if (!span) continue;
            reach = scale / frame.inverseDepth[k] / Math.max(0.3, Math.cos(ray.azimuth - yaw));
            reach = Math.min(span.exit, Math.max(span.entry, reach));
          } else if (ray.elevation < -0.02) reach = camY / Math.tan(-ray.elevation);
          else continue;
          const px = x - Math.sin(ray.azimuth) * reach;
          const pz = z - Math.cos(ray.azimuth) * reach;
          const py = onTarget ? camY + Math.tan(ray.elevation) * reach : 0;
          if (!onTarget && (Math.abs(px) > halfW + margin || Math.abs(pz) > halfD + margin)) continue;
          const c = k * 4;
          cloud.addPoint(px, Math.max(0, py), pz, frame.rgba[c] / 255, frame.rgba[c + 1] / 255, frame.rgba[c + 2] / 255, Math.min(65535, frameIdx), 1);
        }
      }
    }
    return { ...pose, position: [x, camY, z], yaw, pitch: corrected.pitch };
  });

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
    supportSurface: 'floor',
    placement: 'center',
  };
  return { structure, object, pointCloud: cloud.toPointCloudData(), trajectory };
}
