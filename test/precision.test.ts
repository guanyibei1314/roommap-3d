import { describe, test, expect } from 'bun:test';
import * as T from 'three';
import { fitBox, measureBox, boxPlacement, placeMeasured, type Pixel } from '../src/engine/boxMeasure';
import { snapBoxEdges } from '../src/engine/boxEdges';
import { lensHeight, validLensHeight } from '../src/engine/panGeometry';
import { partialDepth, ASSUMED_ROOM, metricDepthFromRoom, type DepthFrame } from '../src/engine/roomSolver';
import { fuseSightings } from '../src/engine/objectFusion';
import { getMedianDepthInBox, createDefaultRoomStructure } from '../src/engine/roomFitter';
import { createDemoRoomScan } from '../src/engine/demoRoom';
import { createExportRoot, serializeRoom } from '../src/engine/exporters';
import { calibrateReference } from '../src/spatial/geometry';
import { setDimensions } from '../src/spatial/solid';
import type { CameraPose, FittedObject3D } from '../src/types';

const w = 0.8,
  d = 0.6,
  h = 1.42,
  z = 1.85,
  lens = 1.25,
  theta = 0.61;
const image = { width: 1080, height: 1440 };
const pose: CameraPose = {
  frameIndex: 1,
  timestamp: 0,
  position: [0, 1.1, 0],
  yaw: 0,
  pitch: -0.28,
  fovDeg: 66,
};
function corners() {
  const camera = new T.PerspectiveCamera(60, image.width / image.height, 0.1, 100);
  camera.position.set(0, lens, 0);
  camera.rotation.set(-0.24, 0, 0.08, 'YXZ');
  camera.updateMatrixWorld();
  const pixels: Pixel[] = [];
  const c = Math.cos(theta),
    s = Math.sin(theta);
  for (const y of [0, h])
    for (const [x, b] of [
      [-w * c, z + w * s],
      [0, z],
      [d * s, z + d * c],
    ]) {
      const v = new T.Vector3(x, y, -b).project(camera);
      pixels.push([((1 + v.x) * image.width) / 2, ((1 - v.y) * image.height) / 2]);
    }
  return pixels;
}
const base = { axis: 'camera', mm: lens * 1000 } as const;
const fit = () => fitBox(corners(), image);
const close = (values: number[], truth: number[], digits = 5) => {
  expect(values.length).toEqual(truth.length);
  values.forEach((n, i) => expect(n).toBeCloseTo(truth[i], digits));
};
describe('six-corner measurement', () => {
  test('recovers size, focal length, lens pose and range from an independent three.js projection', () => {
    const f = fit(),
      m = measureBox(f, 'left', base);
    close(m.size, [w, h, d]);
    close([m.turn, f.p[1] * lens, f.p[6], f.p[7], f.p[8]], [-theta, z, -0.24, 0.08, Math.sqrt(3) / 2]);
    expect(m.reading.residualPx).toBeLessThan(0.001);
  });
  test('one measured side sets scale, choosing the other front rotates the box without moving it', () => {
    const f = fit(),
      m = measureBox(f, 'left', { axis: 'height', mm: 1420 });
    const right = measureBox(f, 'right', { axis: 'width', mm: 600 }, base);
    close(right.size, [d, h, w]);
    close(right.horizontal, m.horizontal);
    expect(right.reading.check!.deviationPct).toBeCloseTo(0, 5);
    expect(right.turn - m.turn).toBeCloseTo(Math.PI / 2);
    expect(right.lensHeight).toBeCloseTo(lens);
  });
  test('a wrong holdout is exposed and never used for fitting', () => {
    const f = fit(),
      r = measureBox(f, 'left', base, { axis: 'depth', mm: 750 });
    close(r.size, [w, h, d]);
    expect(r.reading.check!.deviationPct).toBeCloseTo(-20, 5);
    expect(() => measureBox(f, 'left', base, base)).toThrow();
    expect(() => measureBox(f, 'left', { axis: 'camera', mm: 0 })).toThrow();
  });
  test('rejects bad order, unusable perspective, missing and corrupted points', () => {
    const p = corners();
    expect(() => fitBox(p.slice(0, 5), image)).toThrow();
    expect(() => fitBox([...p].reverse(), image)).toThrow();
    expect(() =>
      fitBox(
        p.map(([x, y]) => [x * 0.1, y]),
        image,
      ),
    ).toThrow();
    p[4][1] -= 100;
    expect(() => fitBox(p, image)).toThrow();
  });
  test('low contrast does not move the original marks', () => {
    const p = corners();
    expect(() =>
      snapBoxEdges(p, { ...image, data: new Uint8ClampedArray(image.width * image.height * 4) }),
    ).toThrow();
    expect(p).toEqual(corners());
  });
  test('a rotated observation remains metric when the room axes change and during GLB export', async () => {
    const m = measureBox(fit(), 'left', base, { axis: 'depth', mm: 600 });
    const anchor = boxPlacement(m, { ...pose, yaw: Math.PI / 2, position: [1, lens, 2] });
    const obj: FittedObject3D = {
      id: 'box-test',
      name: '柜',
      rawLabel: 'box-measurement',
      category: 'cabinet',
      size: m.size,
      position: [0, 0, 0],
      rotationY: 0,
      frameFirstSeen: 0,
      confidence: 0,
      supportSurface: 'floor',
      boxReading: m.reading,
    };
    const placed = placeMeasured({ object: obj, anchor }, { ...ASSUMED_ROOM.box, rotation: Math.PI / 2 });
    close(placed.position, [m.horizontal[0] - 2, 0, 1 - m.horizontal[1]]);
    expect(placed.rotationY).toBeCloseTo(-theta);
    const scan = { ...createDemoRoomScan(), objects: [placed] };
    const saved = JSON.parse(serializeRoom(scan)).objects[0];
    close(saved.size, [w, h, d]);
    expect(saved.boxReading.check.axis).toBe('depth');
    const scene = await createExportRoot(scan);
    const group = scene.children.find((o) => o.userData.source === 'measured-box')!;
    expect(group.userData.boxReading.reference.mm).toBe(1250);
    group.rotation.set(0, 0, 0);
    const bounds = new T.Box3().setFromObject(group, true);
    close(bounds.getSize(new T.Vector3()).toArray(), [w, h, d], 4);
    expect(setDimensions(scan, obj.id, [850, 1420, 600]).objects[0].boxReading).toBeUndefined();
    expect(calibrateReference(scan, 1, 1.1).objects[0].boxReading).toBeUndefined();
  });
});
describe('partial room depth', () => {
  const width = 120,
    height = 96;
  const frame = (): DepthFrame => ({
    width,
    height,
    aspect: width / height,
    pose,
    inverseDepth: new Float32Array(width * height),
  });
  test('lens height uses millimetres and preserves a non-round input', () => {
    expect(lensHeight(1001)).toBe(1.001);
    expect(lensHeight(2200)).toBe(2.2);
    for (const n of [undefined, NaN, 0, 399, 2201, 1050.5]) {
      expect(validLensHeight(n)).toBe(false);
      expect(lensHeight(n)).toBe(1.35);
    }
  });
  test('recovers a five metre wall and floor with central foreground masked', () => {
    const f = frame();
    f.furniture = [{ x: 0.3, y: 0.43, w: 0.4, h: 0.57 }];
    for (let y = 0; y < height; y++) {
      const down =
        2 * ((y + 0.5) / height - 0.5) * Math.tan((33 * Math.PI) / 180) * Math.cos(pose.pitch) -
        Math.sin(pose.pitch);
      const distance = down > 0 ? Math.min(5, 1.1 / down) : 5;
      for (let x = 0; x < width; x++)
        f.inverseDepth[y * width + x] = 1 / (1.8 * (x >= 36 && x < 84 && y >= 42 ? 1 : distance));
    }
    const metric = partialDepth(f)!;
    expect(metric.floorSupport).toBeGreaterThan(20);
    expect(metric.depth[0]).toBeCloseTo(5, 4);
    expect(metric.depth[width * 70 + 60]).toBeCloseTo(1, 4);
    expect(metricDepthFromRoom(f, ASSUMED_ROOM)!.depth[0]).toBeCloseTo(5, 4);
  });
  test('wall-only observations do not fabricate a floor or stop at the default wall', () => {
    const f = frame();
    f.inverseDepth.fill(1 / (1.5 * 5));
    const result = partialDepth(f)!;
    expect(result.floorSupport).toBe(0);
    expect(result.depth[0]).toBeCloseTo(5);
  });
  test('visible feet with known camera height are not pulled toward a short cabinet prior', () => {
    const [item] = fuseSightings(
      [
        {
          frameIdx: 0,
          aspect: 1,
          pose: { ...pose, pitch: 0, fovDeg: 90 },
          knownLensHeight: true,
          depth: null,
          sightings: [
            {
              category: 'cabinet',
              name: '柜子',
              rawLabel: 'cabinet',
              confidence: 0.98,
              box: { x: 0.4, y: 0.4, w: 0.2, h: 0.375 },
            },
          ],
        },
      ],
      {
        room: ASSUMED_ROOM.box,
        structure: createDefaultRoomStructure(),
        provisional: true,
        matchBy: 'bearing',
        headingTolerance: 0.1,
      },
    );
    // 1.1 m above floor, lower edge projects to v=.775. tan(-elevation)=.55.
    expect(item.distanceM).toBeCloseTo(2);
    expect(item.position[2]).toBeLessThan(-2);
  });
  test('empty depth is unavailable rather than a synthetic distance', () => {
    const f = frame();
    expect(partialDepth(f)).toBeNull();
    expect(getMedianDepthInBox(f.inverseDepth, width, height, { x: 0.1, y: 0.1, w: 0.4, h: 0.4 })).toBeNaN();
  });
});
