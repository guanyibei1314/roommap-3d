import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { createDemoRoomScan } from '../src/engine/demoRoom';
import { createExportRoot, serializeRoom } from '../src/engine/exporters';
import { createDefaultRoomStructure, resizeScan, unprojectPoint } from '../src/engine/roomFitter';
import { buildVolume } from '../src/spatial/hull.js';
import { surfaceMesh } from '../src/spatial/scene';
import {
  attachHull,
  buildSurfaces,
  calibrateReference,
  hullScan,
  walkBounds,
} from '../src/spatial/geometry';
import { trackedDepth, trackedPose } from '../src/spatial/tracker';
import type { CameraPose, TrackedView } from '../src/types';

const demo = createDemoRoomScan();
const eye = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const pose: CameraPose = {
  frameIndex: 0,
  timestamp: 0,
  position: [0, 1.35, 0],
  rotation: eye,
  yaw: 0,
  pitch: 0,
  fovDeg: 60,
};

describe('SpatialLab geometry', () => {
  function shot() {
    const w = 40,
      h = 48,
      mask = new Uint8Array(w * h),
      rgba = new Uint8ClampedArray(4 * w * h).fill(195);
    for (let y = 4; y < 44; y++)
      for (let x = 0; x < w; x++) if (Math.abs(x - 20) < (y < 14 ? 8 : 16)) mask[y * w + x] = 1;
    return { w, h, mask, rgba };
  }
  test('views must include usable front and right silhouettes', () => {
    expect(() => buildVolume([shot(), null])).toThrow();
    expect(() => buildVolume([shot(), { ...shot(), mask: new Uint8Array(1920) }])).toThrow();
  });
  test('round sections preserve a narrow cylinder and reject background colour', () => {
    const w = 50, h = 90, diameter = 22;
    const mask = new Uint8Array(w * h), rgba = new Uint8ClampedArray(4 * w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = x + y * w;
        mask[k] = Number(x >= 14 && x < 36 && y >= 4 && y < 86);
        rgba.set(mask[k] ? [220, 60, 40, 255] : [0, 255, 0, 255], k * 4);
      }
    }
    const view = { w, h, mask, rgba };
    const { p, rgb } = buildVolume([view, view], true);
    let samples = 0, squares = 0, green = 0;
    for (let i = 0; i < p.length; i += 3) {
      // Exclude the end caps. The cylinder height spans 82 lattice intervals.
      if (Math.abs(p[i + 1]) > 0.38) continue;
      squares += (82 * Math.hypot(p[i], p[i + 2]) - diameter / 2) ** 2;
      samples++;
      if (rgb[i + 1] > rgb[i]) green++;
    }
    expect(samples).toBeGreaterThan(1000);
    expect(Math.sqrt(squares / samples)).toBeLessThan(0.08);
    expect(green).toBe(0);
  });
  test('photographed colours keep their original lighting, clay retains shading', () => {
    const surface = {
      positions: new Float32Array([0,0,0, 1,0,0, 0,1,0]),
      indices: new Uint32Array([0,1,2]),
      colors: new Float32Array(9).fill(0.5),
      views: 2,
      source: 'silhouette' as const,
    };
    const photo = surfaceMesh(surface);
    const clay = surfaceMesh(surface, 'clay');
    expect(photo.material).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect(photo.material.vertexColors).toBe(true);
    expect(clay.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(clay.material.vertexColors).toBe(false);
  });
  test('closed model at input height, no extra room or floor, replace by id without moving', async () => {
    const scan = hullScan(buildVolume([shot(), shot()], true), 2, 0.25, 'sample');
    expect(scan.structure.height).toBe(0.25);
    const surface = scan.objects[0].surface!;
    expect(surface.positions.every(Number.isFinite)).toBe(true);
    expect(surface.indices.length).toBeGreaterThan(1000);
    const edges = new Map<number, number>();
    for (let i = 0; i < surface.indices.length; i++) {
      const a = surface.indices[i],
        b = surface.indices[i % 3 === 2 ? i - 2 : i + 1];
      const k = Math.min(a, b) * surface.positions.length + Math.max(a, b);
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
    expect([...edges.values()].every((count) => count === 2)).toBe(true);
    const group = await createExportRoot(scan);
    expect(group.children.length).toBe(1);
    expect(new THREE.Box3().setFromObject(group).max.y).toBeCloseTo(0.25, 5);
    const original = demo.objects.find((o) => o.category === 'chair')!;
    const copy = attachHull(demo, original.id, surface);
    expect(copy.id).not.toBe(demo.id);
    expect(original.surface).toBeUndefined();
    const edited = copy.objects.find((o) => o.id === original.id)!;
    expect(edited.position).toEqual(original.position);
    expect(edited.size).toEqual(original.size);
    expect(edited.rotationY).toEqual(original.rotationY);
    const root = await createExportRoot(copy);
    const child = root.getObjectByName(original.name)!;
    expect(child.position.toArray()).toEqual(original.position);
    expect(child.rotation.y).toBe(original.rotationY);
    expect((child.children[0] as THREE.Mesh).geometry.index?.count).toBe(surface.indices.length);
  });
  test('chair GLB source geometry includes separate parts', async () => {
    const root = await createExportRoot(demo);
    const chair = demo.objects.find((o) => o.category === 'chair')!;
    const part = root.getObjectByName(chair.name)!;
    expect(part.children.filter((o) => o instanceof THREE.Mesh).length).toBeGreaterThan(4);
    expect(part.position.toArray()).toEqual(chair.position);
  });
  test('no triangles span a foreground/background depth jump or empty pixel', () => {
    const depthMap = Float32Array.from({ length: 256 }, (_, i) =>
      i % 16 < 7 ? 1 : i % 16 === 7 ? 0 : 2
    );
    const frame = {
      width: 16,
      height: 16,
      pose,
      aspect: 1,
      depthMap,
      rgba: new Uint8ClampedArray(1024),
    };
    const [s] = buildSurfaces([frame, frame], createDefaultRoomStructure(6, 6, 3));
    expect(s.indices.length).toBeGreaterThan(30);
    let crossed = false;
    for (let i = 0; i < s.indices.length; i += 3) {
      const zz = [0, 1, 2].map((j) => s.positions[s.indices[i + j] * 3 + 2]);
      if (Math.max(...zz) !== Math.min(...zz)) crossed = true;
    }
    expect(crossed).toBe(false);
    expect(buildSurfaces([frame, frame], createDefaultRoomStructure(6, 6, 3))).toHaveLength(1);
    expect(buildSurfaces([{ ...frame, depthMap: new Float32Array(256) }], demo.structure)).toHaveLength(
      0
    );
  });
  test('typed arrays survive JSON, images require an explicit full export', () => {
    const dataUrl = 'data:image/jpeg;base64,PRIVATE';
    const scan = {
      ...demo,
      objects: [{ ...demo.objects[0], thumbnailUrl: dataUrl }],
      keyframes: [{ index: 0, dataUrl, detections: [] }],
      surfaces: [
        {
          positions: new Float32Array([1, 2, 3]),
          colors: new Float32Array(3),
          indices: new Uint32Array([0]),
          source: 'depth' as const,
          texture: dataUrl,
          views: 1,
        },
      ],
    };
    const shared = serializeRoom(scan),
      full = serializeRoom(scan, true);
    expect(shared.includes('PRIVATE')).toBe(false);
    expect(JSON.parse(shared).surfaces[0].positions).toEqual([1, 2, 3]);
    expect(JSON.parse(full).keyframes[0].dataUrl).toBe(dataUrl);
  });
});

describe('moving camera', () => {
  test('preserves signed motion and suppresses lost/insufficient frames', () => {
    for (const x of [-0.3, 0, 0.3]) {
      const report = {
        status: 'tracking',
        pose: { C: [x, 0.1, 0.1], R: eye },
        points: Array.from({ length: 15 }, () => [0.5, 0.5, x, 0.1, 2.1]),
      };
      const t = trackedPose(report)!;
      expect(t.position).toEqual([x, 1.25, -0.1]);
      expect(unprojectPoint(0.5, 0.5, t.samples[0][2], { ...pose, ...t }, 1)).toEqual([x, 1.25, -2.1]);
      expect(trackedPose({ ...report, status: 'lost' })).toBeUndefined();
      expect(trackedPose({ ...report, points: [] })).toBeUndefined();
    }
  });
  test('sparse matches rescale dense predictions only with local support', () => {
    const t: TrackedView = {
      ...pose,
      rotation: eye,
      samples: Array.from({ length: 14 }, () => [0.5, 0.5, 2]),
    };
    const depth = trackedDepth(t, 100, 100, new Float32Array(10000).fill(4));
    expect(depth[5050]).toBeCloseTo(2);
    expect(depth[0]).toBe(0);
  });
  test('walk extent keeps distant points and excludes invented walls', () => {
    const { structure, box } = walkBounds([
      { width: 24, height: 24, depthMap: new Float32Array(576).fill(4), aspect: 1, pose },
    ]);
    expect(box.minZ).toBeLessThan(-4);
    expect(box.maxZ).toBeGreaterThan(0);
    expect(structure.walls).toHaveLength(0);
    expect(structure.sizeSource).toBe('tracking');
  });
  test('uniform calibration scales trajectory, objects, depth meshes and point cloud together', () => {
    const scan = {
      ...demo,
      trajectory: [pose],
      structure: { ...demo.structure, walls: [], sizeSource: 'tracking' as const },
      surfaces: [
        {
          positions: new Float32Array([1, 2, 3]),
          colors: new Float32Array(3),
          indices: new Uint32Array([0]),
          source: 'multiview' as const,
          views: 1,
        },
      ],
    };
    const res = calibrateReference(scan, 1, 2);
    expect(res.trajectory[0].position[1]).toBe(2.7);
    expect(res.objects[0].size[0]).toBe(2 * scan.objects[0].size[0]);
    expect(res.pointCloud.positions[0]).toBe(2 * scan.pointCloud.positions[0]);
    expect(Array.from(res.surfaces![0].positions)).toEqual([2, 4, 6]);
    expect(() => calibrateReference(scan, 0, 1)).toThrow();
  });
  test('width only edit leaves a range along Z unchanged', () => {
    const scan = {
      ...demo,
      trajectory: [pose],
      objects: [
        {
          ...demo.objects[0],
          frameFirstSeen: 0,
          position: [0, 0, 1] as [number, number, number],
          distanceM: 1,
        },
      ],
    };
    expect(resizeScan(scan, { width: scan.structure.width * 2 }, 'user').objects[0].distanceM).toBe(1);
  });
});

test('manual anchors keep their coordinate without inventing geometry or dimensions', async () => {
  const item = {
    ...demo.objects[0],
    name: 'anchor',
    manualPoint: true,
    position: [0.2, 0.4, -0.3] as [number, number, number],
    size: [0, 0, 0] as [number, number, number],
  };
  const scan = { ...demo, objects: [item] };
  const root = await createExportRoot(scan);
  const anchor = root.getObjectByName('anchor')!;
  expect(anchor.position.toArray()).toEqual(item.position);
  expect(anchor.userData.source).toBe('manual');
  expect(anchor.children.length).toBe(0);
  const scaled = resizeScan(scan, { height: scan.structure.height * 2 }, 'user');
  expect(scaled.objects[0].position[1]).toBeCloseTo(0.8, 3);
  expect(scan.objects[0].position[1]).toBe(0.4);
});
