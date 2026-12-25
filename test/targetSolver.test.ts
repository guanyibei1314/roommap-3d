import { describe, expect, test } from 'bun:test';
import { resizeScan } from '../src/engine/roomFitter';
import { findTargetByDepth, scanTarget, type TargetPicture } from '../src/engine/targetScan';
import { rayAngles, solveTarget, type TargetView } from '../src/engine/targetSolver';

interface Thing {
  w: number;
  d: number;
  h: number;
  rot: number;
}

/** Pictures of a box-shaped thing standing at the origin, taken `distance` away from its centre. */
function photograph(
  t: Thing,
  bearings: number[],
  distance: number,
  { fov = 66, camY = 1.35, aim = 0.3, noise = 0 } = {}
): TargetView[] {
  const aspect = 3 / 4;
  const tan = Math.tan((fov * Math.PI) / 360);
  return bearings.map((yaw, i) => {
    const camera = [Math.sin(yaw) * distance, camY, Math.cos(yaw) * distance];
    const pitch = Math.atan2(t.h * aim - camY, distance);
    const us: number[] = [];
    const vs: number[] = [];
    for (let k = 0; k < 8; k++) {
      const [x, z] = [(k & 1 ? t.w : -t.w) / 2, (k & 2 ? t.d : -t.d) / 2];
      const world = [
        x * Math.cos(t.rot) + z * Math.sin(t.rot) - camera[0],
        (k & 4 ? t.h : 0) - camera[1],
        -x * Math.sin(t.rot) + z * Math.cos(t.rot) - camera[2],
      ];
      const right = world[0] * Math.cos(yaw) - world[2] * Math.sin(yaw);
      const flat = -world[0] * Math.sin(yaw) - world[2] * Math.cos(yaw);
      const ahead = flat * Math.cos(pitch) + world[1] * Math.sin(pitch);
      const up = world[1] * Math.cos(pitch) - flat * Math.sin(pitch);
      us.push(0.5 + right / ahead / tan / aspect / 2);
      vs.push(0.5 - up / ahead / tan / 2);
    }
    const wobble = (k: number) => noise * Math.sin(i * 7.3 + k * 2.1);
    const clip = (v: number) => Math.max(0, Math.min(1, v));
    const [x0, x1] = [clip(Math.min(...us) + wobble(0)), clip(Math.max(...us) + wobble(1))];
    const [y0, y1] = [clip(Math.min(...vs) + wobble(2)), clip(Math.max(...vs) + wobble(3))];
    return {
      pose: { frameIndex: i, timestamp: i, position: [0, 1.35, 0], yaw, pitch, fovDeg: 66 },
      aspect,
      box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    };
  });
}

const around = (n: number, sweep = Math.PI * 2) => Array.from({ length: n }, (_, i) => (i * sweep) / n);
const off = (a: number, b: number) => Math.abs(a / b - 1);
const known = { scale: 1, spread: 0.05 };

describe('measuring a single thing outdoors', () => {
  const things: [string, Thing, number][] = [
    ['a car', { w: 4.6, d: 1.8, h: 1.5, rot: 0.5 }, 7],
    ['a crate', { w: 0.8, d: 0.6, h: 0.9, rot: 0 }, 2.5],
    ['a shed', { w: 5, d: 4, h: 3.2, rot: 1.1 }, 11],
  ];
  for (const [name, t, distance] of things) {
    test(`walking around ${name}`, () => {
      const s = solveTarget(photograph(t, around(10), distance, { noise: 0.004 }), known)!;
      expect(s.depthObserved).toBe(true);
      const [long, short] = [Math.max(s.width, s.depth), Math.min(s.width, s.depth)];
      expect(off(long, Math.max(t.w, t.d))).toBeLessThan(0.1);
      expect(off(short, Math.min(t.w, t.d))).toBeLessThan(0.15);
      expect(off(s.height, t.h)).toBeLessThan(0.1);
      for (const c of s.cameras) expect(off(c.distance, distance)).toBeLessThan(0.12);
    });
  }

  test('from one spot the depth is reported as a guess', () => {
    const t = { w: 12, d: 9, h: 7, rot: 0 };
    const s = solveTarget(photograph(t, [0, 0.02, -0.02], 18), known)!;
    expect(s.depthObserved).toBe(false);
    expect(off(s.width, t.w)).toBeLessThan(0.12);
    expect(off(s.height, t.h)).toBeLessThan(0.12);
    expect(s.errorPct).toBeGreaterThan(12);
  });

  test('without the ground in view the usual size decides, and the error grows', () => {
    const t = { w: 4.6, d: 1.8, h: 1.5, rot: 0 };
    const views = photograph(t, around(8), 7, { aim: 3 }).map((v) => ({
      ...v,
      typical: { width: 4.5, height: 1.5 },
    }));
    expect(views.every((v) => v.box.y + v.box.h === 1)).toBe(true);
    const s = solveTarget(views, known)!;
    expect(off(Math.max(s.width, s.depth), 4.6)).toBeLessThan(0.3);
    expect(s.errorPct).toBeGreaterThan(20);
  });
});

function toPictures(views: TargetView[]): TargetPicture[] {
  const [w, h] = [150, 200];
  return views.map((v, i): TargetPicture => ({
    frameIdx: i,
    pose: v.pose,
    aspect: v.aspect,
    sighting: { name: '木屋', category: 'building', rawLabel: 'vlm', confidence: 0.9, box: v.box },
    depth: { ...v, inverseDepth: new Float32Array(w * h).fill(0.2), rgba: new Uint8ClampedArray(w * h * 4), width: w, height: h },
  }));
}

test('the points of a tall building are neither dropped nor flattened', () => {
  const views = photograph({ w: 20, d: 12, h: 18, rot: 0 }, around(4), 45, { aim: 0.4 });
  const scan = scanTarget(toPictures(views), known)!;
  const heights = [...scan.pointCloud.positions].filter((_, i) => i % 3 === 1);
  expect(Math.max(...heights)).toBeGreaterThan(scan.structure.height * 0.85);
  expect(heights.filter((y) => y > 6.5).length).toBeGreaterThan(200);
});

test('the finished scan has the size of the target, and calibrating it scales everything', () => {
  const views = photograph({ w: 4, d: 3, h: 2.5, rot: 0.3 }, around(6), 8);
  const scan = scanTarget(toPictures(views), known)!;
  expect(scan.structure).toMatchObject({ kind: 'object', walls: [], sizeSource: 'depth' });
  expect(scan.object).toMatchObject({ name: '木屋', category: 'building', position: [0, 0, 0] });
  expect(scan.pointCloud.count).toBeGreaterThan(500);
  const heights = [...scan.pointCloud.positions].filter((_, i) => i % 3 === 1);
  expect(Math.max(...heights)).toBeLessThanOrEqual(scan.structure.height + 0.05);

  const { width, depth, height } = scan.structure;
  const doubled = resizeScan({ ...scan, objects: [scan.object] }, { width: width * 2, depth: depth * 2, height: height * 2 }, 'user');
  expect(doubled.structure.kind).toBe('object');
  expect(doubled.structure.walls).toEqual([]);
  expect(doubled.objects[0].size[1]).toBeCloseTo(height * 2, 1);
});

/** Depth pictures of flat ground with a thin upright plate on it, like a bicycle seen from the side. */
function photographPlate(yaw: number, distance: number): TargetPicture {
  const [w, h, camY, pitch] = [108, 144, 1.35, -0.3];
  const pose = { frameIndex: 0, timestamp: 0, position: [0, camY, 0] as [number, number, number], yaw, pitch, fovDeg: 66 };
  const inverseDepth = new Float32Array(w * h);
  const rgba = new Uint8ClampedArray(w * h * 4);
  const [us, vs]: number[][] = [[], []];
  for (let k = 0; k < w * h; k++) {
    const [u, v] = [((k % w) + 0.5) / w, (Math.floor(k / w) + 0.5) / h];
    const ray = rayAngles(u, v, pose, 0.75);
    const across = Math.cos(ray.azimuth - yaw);
    const x = Math.tan(ray.azimuth - yaw) * distance;
    const y = camY + (Math.tan(ray.elevation) * distance) / across;
    // Two legs and a beam: most of its outline is see-through
    const hit = Math.abs(x) < 0.9 && y > 0 && y < 1.1 && (y > 0.7 || Math.abs(x) > 0.6);
    const ground = ray.elevation < -0.02 ? (camY / Math.tan(-ray.elevation)) * across : 20;
    // The network's distances are too short, and more so farther away
    const seen = Math.min(20, hit ? distance : ground);
    inverseDepth[k] = 1 / (seen * (0.75 - 0.01 * seen));
    if (hit) {
      us.push(u);
      vs.push(v);
      rgba[k * 4] = 255;
    }
  }
  const [x, y] = [Math.min(...us), Math.min(...vs)];
  const box = { x, y, w: Math.max(...us) - x, h: Math.max(...vs) - y };
  return {
    frameIdx: 0,
    pose,
    aspect: 0.75,
    sighting: { name: '电动车', category: 'vehicle', rawLabel: 'vlm', confidence: 0.9, box, typical: { width: 1.8, height: 1.1 } },
    depth: { pose, aspect: 0.75, inverseDepth, rgba, width: w, height: h },
  };
}

test('the ground and background seen through a thin target do not become part of it', () => {
  const { pointCloud } = scanTarget([photographPlate(0, 3)], known)!;
  let [target, wrong] = [0, 0];
  for (let i = 0; i < pointCloud.count; i++) {
    if (pointCloud.positions[i * 3 + 1] < 0.12) continue;
    if (pointCloud.colors[i * 3] > 0.5) target++;
    else wrong++;
  }
  expect(target).toBeGreaterThan(300);
  expect(wrong).toBeLessThan(target * 0.05);
});

test('without recognition the target is found by its depth', () => {
  const picture = photographPlate(0, 3);
  const { box } = findTargetByDepth(picture.depth!, picture.pose, picture.aspect, 1)!;
  const wanted = picture.sighting.box;
  for (const side of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(box[side] - wanted[side])).toBeLessThan(0.05);

  const empty = { ...picture.depth!, inverseDepth: picture.depth!.inverseDepth.map(() => 0.2) };
  expect(findTargetByDepth(empty, picture.pose, picture.aspect, 1)).toBeNull();
});
