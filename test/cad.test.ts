import { describe, test, expect } from 'bun:test';
import * as T from 'three';
import { extractProfile, profileScan } from '../src/spatial/profile';
import { cornersOf, makeSolid, setDimensions, solidLitres } from '../src/spatial/solid';
import { createDemoRoomScan } from '../src/engine/demoRoom';
import { createExportRoot, serializeRoom, toSolidSTL } from '../src/engine/exporters';
import { fuseSightings } from '../src/engine/objectFusion';
import type { Sighting } from '../src/engine/recognition';
import { ASSUMED_ROOM } from '../src/engine/roomSolver';
import { createDefaultRoomStructure } from '../src/engine/roomFitter';
import { sizeSheet } from '../src/spatial/drawing';

function rectangle(left = 20) {
  const w = 80,
    h = 100,
    mask = new Uint8Array(w * h),
    rgba = new Uint8ClampedArray(4 * w * h).fill(117);
  for (let y = 10; y < 90; y++) mask.fill(1, w * y + left, w * y + 60);
  return { w, h, mask, rgba };
}
const outline = extractProfile(rectangle())!;
const demo = createDemoRoomScan();
describe('orthographic live solids', () => {
  test('phone viewport offset stays in pixels at room and part zoom levels', () => {
    const camera = new T.OrthographicCamera();
    camera.position.z = 10;
    camera.updateMatrixWorld();
    for (const [height, gap] of [[477, 7], [271, 17], [800, 7]]) {
      sizeSheet(camera, 393, height);
      for (const zoom of [1, 52, 500, 3200]) {
        camera.zoom = zoom;
        camera.updateProjectionMatrix();
        const center = new T.Vector3().project(camera);
        expect((1 - center.y) * height / 2).toBeCloseTo(height / 2 - gap, 5);
        expect(center.x).toBeCloseTo(0, 5);
      }
    }
  });

  test('rejects an empty, cropped or split subject', () => {
    const frame = rectangle();
    frame.mask.fill(0);
    expect(extractProfile(frame)).toBeNull();
    expect(extractProfile(rectangle(0))).toBeNull();
    const split = rectangle();
    for (let y = 20; y < 68; y++) split.mask.fill(0, 80 * y + 35, 80 * y + 45);
    expect(extractProfile(split)).toBeNull();
    expect(() => profileScan(outline, 'extrude', 200, 0)).toThrow();
  });
  for (const kind of ['revolve', 'extrude'] as const) {
    test(kind + ' meshes have twin edges with opposite orientation and analytic volume', () => {
      const scan = profileScan(outline, kind, 200, 40),
        obj = scan.objects[0];
      expect(scan.structure.depthObserved).toBe(false);
      expect(obj.size).toEqual([0.1, 0.2, kind === 'revolve' ? 0.1 : 0.04]);
      const { indices: ix } = obj.surface!,
        edges = new Set<string>();
      for (let i = 0; i < ix.length; i++) {
        const a = ix[i],
          b = ix[i % 3 === 2 ? i - 2 : i + 1];
        if (!edges.delete(b + ':' + a)) edges.add(a + ':' + b);
      }
      expect(edges.size).toBe(0);
      expect(solidLitres(obj)).toBeCloseTo(kind === 'revolve' ? Math.PI * 0.5 : 0.8, 2);
      expect(serializeRoom(scan)).not.toContain('data:image');
    });
  }
  test('millimetres persist across resize and GLB preparation', async () => {
    const original = profileScan(outline, 'extrude', 200, 40);
    const scan = setDimensions(original, 'profile', [101, 39, 203]);
    const o = scan.objects[0];
    expect(o.size).toEqual([0.101, 0.203, 0.039]);
    expect(scan.structure.width).toBe(0.101);
    expect(scan.structure.depthObserved).toBe(false);
    expect(original.objects[0].size).toEqual([0.1, 0.2, 0.04]);
    const scene = await createExportRoot(scan);
    const size = new T.Box3().setFromObject(scene).getSize(new T.Vector3());
    expect(size.toArray()).toEqual(o.size);
    const stl = await toSolidSTL(o);
    const n = stl.getUint32(80, true);
    expect(n).toBe(o.surface!.indices.length / 3);
    expect(stl.byteLength).toBe(84 + 50 * n);
    const box = new T.Box3();
    for (let face = 0; face < n; face++)
      for (let k = 0; k < 3; k++) {
        const offset = 96 + face * 50 + k * 12;
        box.expandByPoint(
          new T.Vector3(
            stl.getFloat32(offset, true),
            stl.getFloat32(offset + 4, true),
            stl.getFloat32(offset + 8, true),
          ),
        );
      }
    expect(box.getSize(new T.Vector3()).distanceTo(new T.Vector3(101, 39, 203))).toBeLessThan(0.001);
    expect(box.min.z).toBeCloseTo(0, 5);
    expect(() => setDimensions(scan, 'profile', [10, NaN, 4])).toThrow();
  });
  test('a rotated furniture template fits the annotated world bounds', () => {
    for (const item of demo.objects) {
      const group = makeSolid(item);
      group.updateMatrixWorld(true);
      const expected = new T.Box3().setFromPoints(cornersOf(item));
      const actual = new T.Box3();
      group.traverse((m) => {
        if (m instanceof T.Mesh) actual.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld));
      });
      const localBox = group.clone();
      localBox.rotation.y = 0;
      const measured = new T.Box3();
      localBox.updateMatrixWorld(true);
      localBox.traverse((m) => {
        if (m instanceof T.Mesh)
          measured.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld));
      });
      const dim = measured.getSize(new T.Vector3());
      expect(dim.distanceTo(new T.Vector3(...item.size))).toBeLessThan(1e-5);
      expect(expected.expandByScalar(0.0001).containsBox(actual)).toBe(true);
    }
  });
  test('image boxes agree on one 3D identity and report the number of observations', () => {
    const item: Sighting = {
      name: '书桌',
      category: 'desk',
      rawLabel: 'desk',
      confidence: 0.95,
      box: { x: 0.2, y: 0.38, w: 0.59, h: 0.4 },
    };
    const links = new WeakMap<Sighting, string>();
    const observations = [item, { ...item }];
    const result = fuseSightings(
      observations.map((s, i) => ({
        frameIdx: i,
        aspect: 1,
        depth: null,
        sightings: [s],
        pose: { frameIndex: i, timestamp: i, yaw: 0, pitch: 0, position: [0, 1.35, 0], fovDeg: 60 },
      })),
      {
        room: ASSUMED_ROOM.box,
        structure: createDefaultRoomStructure(),
        matchBy: 'bearing',
        headingTolerance: 0.1,
      },
      links,
    );
    expect(result).toHaveLength(1);
    expect(result[0].observations).toBe(2);
    expect(observations.map((s) => links.get(s))).toEqual([result[0].id, result[0].id]);
  });
});
