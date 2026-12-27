import { describe, expect, test } from 'bun:test';
import {
  coverageHint,
  observedSectors,
  projectObservation,
  visibleObservations,
  type ObservationFrame,
} from '../src/engine/liveProjection';
import { createDefaultRoomStructure, refineRoomLayout } from '../src/engine/roomFitter';
import { fuseSightings } from '../src/engine/objectFusion';
import { ASSUMED_ROOM } from '../src/engine/roomSolver';
import { createExportRoot } from '../src/engine/exporters';
import { hasUnknownBounds } from '../src/engine/roomSize';
import { calibrateReference } from '../src/spatial/geometry';
import type { Sighting } from '../src/engine/recognition';
import type { FittedObject3D, RoomScanResult } from '../src/types';

const rad = Math.PI / 180;
const box = { x: 0.58, y: 0.36, w: 0.21, h: 0.28 };
const camera = (yaw = 0, pitch = 0): ObservationFrame => ({
  aspect: 0.75,
  pose: {
    position: [0, 1.35, 0],
    frameIndex: 0,
    timestamp: 0,
    yaw: yaw * rad,
    pitch: pitch * rad,
    fovDeg: 65,
  },
  reply: null,
});
const fixture = (): FittedObject3D => ({
  id: 'unit',
  category: 'fridge',
  name: '冰箱',
  rawLabel: 'vlm',
  confidence: 0.9,
  frameFirstSeen: 0,
  position: [-0.88, 0, -0.65],
  size: [0.68, 1.6, 0.6],
  placement: 'against_wall',
  supportSurface: 'floor',
  rotationY: 0,
});
describe('pose-aligned capture', () => {
  test('identity on a calibrated inclined camera and across the heading seam', () => {
    const a = camera(359, -13);
    const b = projectObservation(box, a, camera(-1, -13), 1.18)!;
    for (const key of ['x', 'y', 'w', 'h'] as const) expect(b[key]).toBeCloseTo(box[key], 6);
  });
  test('a turn moves the observation without a second recognition result', () => {
    const src = camera(0, -7);
    const shifted = projectObservation(box, src, camera(-9, -7))!;
    expect(shifted.x).toBeLessThan(box.x - 0.12);
    expect(projectObservation(box, src, camera(0, 2))!.y).toBeGreaterThan(box.y + 0.09);
    expect(projectObservation(box, src, camera(180, -7))).toBeNull();
  });
  test('reject tiny slivers, invalid rectangles and clip visible edges', () => {
    const a = camera();
    expect(projectObservation({ ...box, w: 0 }, a, a)).toBeNull();
    expect(projectObservation({ ...box, x: 0.98 }, a, a)).toBeNull();
    const cut = projectObservation({ ...box, x: 0.86 }, a, a)!;
    expect(cut.x + cut.w).toBeCloseTo(1, 6);
    expect(cut.fraction).toBeLessThan(1);
  });
  test('tracked translation uses depth and the inverse camera rotation', () => {
    const a = camera(),
      b = camera();
    a.pose.rotation = b.pose.rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    b.pose.position[0] = 0.12;
    const near = projectObservation(box, a, b, 1, 1)!;
    const far = projectObservation(box, a, b, 1, 2)!;
    expect(near.x).toBeLessThan(far.x);
    expect(box.x - near.x).toBeCloseTo(2 * (box.x - far.x), 6);
    expect(near.y).toBeCloseTo(box.y, 6);
    b.pose.rotation = [0, 0, -1, 0, 1, 0, 1, 0, 0];
    expect(projectObservation(box, a, b, 1, 2)).toBeNull();
    expect(projectObservation(box, b, b, 1, 2)!.x).toBeCloseTo(box.x, 6);
  });
  test('late replies cannot overwrite nearer views or resurrect discarded objects', () => {
    const o = fixture();
    const sight: Sighting = { category: o.category, name: o.name, confidence: 0.92, rawLabel: 'vlm', box };
    const far = { ...sight, box: { ...box, x: 0.24 } };
    const links = new WeakMap([
      [sight, o.id],
      [far, o.id],
    ]);
    const views = [
      { ...camera(359), reply: { sightings: [sight] } },
      { ...camera(19), reply: { sightings: [far] } },
    ];
    const p = { current: camera(-1), views, objects: [o], links, scale: 1, target: false };
    const items = visibleObservations(p);
    expect(items).toHaveLength(1);
    expect(items[0].x).toBeCloseTo(box.x, 5);
    expect(visibleObservations({ ...p, objects: [] })).toHaveLength(0);
    expect(visibleObservations({ ...p, current: camera(58) })).toHaveLength(0);
    expect(visibleObservations({ ...p, current: { ...camera(), aspect: 1.33 } })).toHaveLength(0);
    expect(visibleObservations({ ...p, views: views.reverse() })).toEqual(items);
  });
  test('coverage accounts for the lens, wraparound and the next gap', () => {
    const a = observedSectors(0, 66, 0.75, 1);
    expect(a).toContain(23);
    expect(a).toContain(0);
    expect(a.length).toBeLessThan(observedSectors(0, 66, 1.4, 1).length);
    const bins = Array.from({ length: 24 }, (_, i) => i);
    expect(coverageHint(bins, 0)).toBe('');
    expect(coverageHint(bins.slice(0, 23), 0)).toContain('右');
    expect(
      coverageHint(
        bins.filter((x) => x !== 1),
        0,
      ),
    ).toContain('左');
  });
});
describe('unmeasured room perimeter', () => {
  test('defer wall snapping until there is a known room', () => {
    const obj = fixture(),
      s = createDefaultRoomStructure();
    const draft = refineRoomLayout([fixture()], s, true)[0];
    expect(draft.position).toEqual(obj.position);
    expect(refineRoomLayout([fixture()], s)[0].position).not.toEqual(obj.position);
  });
  test('an opening in an incomplete sweep does not use the placeholder wall as its range', () => {
    const door: Sighting = {
      name: '门',
      category: 'door',
      rawLabel: 'vlm',
      confidence: 0.95,
      distanceM: 3.5,
      box: { x: 0.31, y: 0.08, w: 0.3, h: 0.55 },
    };
    const frame = { ...camera(), frameIdx: 0, sightings: [door], depth: null };
    const options = {
      matchBy: 'bearing' as const,
      room: ASSUMED_ROOM.box,
      structure: createDefaultRoomStructure(),
      headingTolerance: rad * 4,
    };
    const result = fuseSightings([frame], { ...options, provisional: true });
    expect(result[0].position[2]).toBeLessThan(-2.4);
    expect(result[0].supportSurface).toBe('wall');
    expect(fuseSightings([frame], options)[0].position[2]).toBeGreaterThan(-2);
  });
  test('scaling and export keep unknown bounds out of the scene, while measured rooms still export', async () => {
    const scan = {
      structure: createDefaultRoomStructure(),
      objects: [fixture()],
      pointCloud: {
        frameIndices: new Uint16Array(0),
        positions: new Float32Array(0),
        count: 0,
        colors: new Float32Array(0),
      },
      trajectory: [],
      title: 'room',
      pipelineMode: 'test',
      id: 'example',
      createdAt: 1,
      roomType: 'room',
      summary: '',
      keyframes: [],
    } satisfies RoomScanResult;
    const scaled = calibrateReference(scan, 1, 1.1);
    for (const partial of [scan, scaled]) {
      expect(hasUnknownBounds(partial)).toBe(true);
      const root = await createExportRoot(partial);
      expect(root.children).toHaveLength(1);
      expect(root.getObjectByName('Floor')).toBeUndefined();
    }
    const measured = await createExportRoot({
      ...scan,
      structure: { ...scan.structure, sizeSource: 'depth' },
    });
    expect(measured.getObjectByName('Floor')).toBeDefined();
    expect(measured.children).toHaveLength(6);
  });
});
