import { describe, expect, test } from 'bun:test';
import { dominantColors } from '../src/engine/objectColor';
import { furnitureInFrame, fuseSightings, type RecognizedView } from '../src/engine/objectFusion';
import type { Sighting } from '../src/engine/recognition';
import { countFloorOverlaps, createDefaultRoomStructure, DEFAULT_DIMS, refineRoomLayout, resizeScan } from '../src/engine/roomFitter';
import { ASSUMED_ROOM } from '../src/engine/roomSolver';
import type { FittedObject3D, ObjectCategory } from '../src/types';

const DEG = Math.PI / 180;
const ASPECT = 0.75;
const TAN_Y = Math.tan(33 * DEG);
const TAN_X = TAN_Y * ASPECT;

/** A picture taken from the middle of the room in which everything is 1.6 m away. */
function view(yawDeg: number, sightings: Sighting[]): RecognizedView {
  return {
    frameIdx: yawDeg,
    pose: { frameIndex: 0, timestamp: 0, position: [0, 1.35, 0], yaw: yawDeg * DEG, pitch: 0, fovDeg: 66 },
    aspect: ASPECT,
    sightings,
    depth: { map: new Float32Array(48 * 64).fill(1.6), width: 48, height: 64, isMeasured: true },
  };
}

/** Something spanning bearings `from`..`to` (degrees, positive = left) as seen at heading `yaw`. */
function seen(
  yaw: number, from: number, to: number, name: string, category: ObjectCategory, confidence = 0.9
): Sighting {
  const u = (bearing: number) =>
    Math.max(0, Math.min(1, 0.5 - Math.tan(Math.max(-80, Math.min(80, bearing - yaw)) * DEG) / TAN_X / 2));
  const x = u(to);
  return { name, category, rawLabel: 'vlm', confidence, box: { x, y: 0.5, w: u(from) - x, h: 0.35 } };
}

const fuse = (views: RecognizedView[]) =>
  fuseSightings(views, {
    room: ASSUMED_ROOM.box,
    structure: createDefaultRoomStructure(),
    headingTolerance: 4 * DEG,
    matchBy: 'bearing',
  });

describe('furniture fusion', () => {
  test('one object seen from several angles is listed once, under the name most pictures agree on', () => {
    const out = fuse([
      view(0, [seen(0, -8, 8, '办公椅', 'chair')]),
      view(15, [seen(15, -8, 8, '小沙发', 'sofa', 0.6)]),
      view(-15, [seen(-15, -7, 9, '办公椅', 'chair')]),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: '办公椅', category: 'chair' });
    expect(out[0].confidence).toBeGreaterThan(0.9);
  });

  test('two chairs in one picture stay two chairs', () => {
    const chairs = (yaw: number) => [seen(yaw, -14, -2, '餐椅', 'chair'), seen(yaw, 3, 15, '餐椅', 'chair')];
    expect(fuse([view(0, chairs(0)), view(8, chairs(8))])).toHaveLength(2);
  });

  test('a wardrobe cut off by both pictures becomes one', () => {
    const out = fuse([
      view(0, [seen(0, -10, 45, '衣柜', 'wardrobe')]),
      view(35, [seen(35, -10, 45, '衣柜', 'wardrobe')]),
    ]);
    expect(out).toHaveLength(1);
  });

  test('something only one picture reports is dropped when others clearly show the spot', () => {
    const chair = (yaw: number) => seen(yaw, -20, -12, '办公椅', 'chair');
    const out = fuse([
      view(0, [chair(0), seen(0, 4, 14, '行李箱', 'small_item', 0.6)]),
      view(-8, [chair(-8)]),
      view(8, []),
    ]);
    expect(out.map((o) => o.name)).toEqual(['办公椅']);
  });

  test('a TV stays above its cabinet instead of being pushed aside', () => {
    const items = [
      { ...seen(0, -12, 12, '电视', 'tv'), box: { x: 0.25, y: 0.35, w: 0.5, h: 0.2 } },
      { ...seen(0, -16, 16, '电视柜', 'shelf'), box: { x: 0.2, y: 0.62, w: 0.6, h: 0.2 } },
    ] as Sighting[];
    const out = fuse([view(0, items)]);
    const [tv, cabinet] = ['电视', '电视柜'].map((n) => out.find((o) => o.name === n)!);
    expect(Math.abs(tv.position[0] - cabinet.position[0])).toBeLessThan(0.15);
    expect(tv.position[1]).toBeGreaterThan(0.3);
  });

  test('a window sits in the wall where it was seen, whatever the depth behind the glass', () => {
    // 1.8 m to the north wall: 1.6 m wide, from 0.9 m to 2.1 m above the floor
    const yOf = (height: number) => 0.5 - (height - 1.35) / 1.8 / TAN_Y / 2;
    const xOf = (x: number) => 0.5 + x / 1.8 / TAN_X / 2;
    const box = { x: xOf(-0.8), y: yOf(2.1), w: xOf(0.8) - xOf(-0.8), h: yOf(0.9) - yOf(2.1) };
    const pane: Sighting = { name: '窗户', category: 'window', rawLabel: 'vlm', confidence: 0.9, box };
    const [out] = fuse([view(0, [pane])]);
    expect(out).toMatchObject({ category: 'window', supportSurface: 'wall', placement: 'on_wall', rotationY: 0 });
    expect(out.position[0]).toBeCloseTo(0, 1);
    expect(out.position[1]).toBeCloseTo(0.9, 1);
    expect(out.position[2]).toBeCloseTo(-1.8 + 0.085, 2);
    expect(out.size[0]).toBeCloseTo(1.6, 1);
    expect(out.size[1]).toBeCloseTo(1.2, 1);
  });

  test('a door is found on the wall to the left and does not push furniture away', () => {
    const door = (yaw: number) => ({ ...seen(yaw, 78, 102, '房门', 'door' as ObjectCategory), box: { ...seen(yaw, 78, 102, '房门', 'door').box, y: 0.1, h: 0.85 } });
    const chair = seen(90, 70, 85, '椅子', 'chair');
    const out = fuse([view(90, [door(90), chair]), view(75, [door(75)])]);
    const found = out.find((o) => o.category === 'door')!;
    expect(found.position[0]).toBeCloseTo(-2.1 + 0.085, 2);
    expect(found.position[1]).toBe(0);
    expect(found.rotationY).toBeCloseTo(Math.PI / 2);
    expect(Math.abs(found.position[2])).toBeLessThan(0.15);
    const alone = fuse([view(90, [chair])])[0];
    expect(out.find((o) => o.category === 'chair')!.position).toEqual(alone.position);
  });
});

describe('object colours', () => {
  /** Paints a scene from a function of the position, 0 to 1. */
  const paint = (color: (x: number, y: number) => number[]) => {
    const n = 48;
    const rgba = new Uint8ClampedArray(n * n * 4);
    for (let i = 0; i < n * n; i++) rgba.set([...color(((i % n) + 0.5) / n, (Math.floor(i / n) + 0.5) / n), 255], i * 4);
    return dominantColors(rgba, n, n, { x: 0.2, y: 0.2, w: 0.6, h: 0.6 });
  };
  const [wall, red, dark] = [[235, 232, 225], [180, 40, 30], [30, 34, 40]];

  test('the wall around a thing that fills little of its box is not its colour', () => {
    const chair = paint((x, y) => (x > 0.35 && x < 0.65 && y > 0.45 && y < 0.8 ? (y > 0.65 ? dark : red) : wall));
    expect(chair).toEqual({ primaryColor: '#b4281e', accentColor: '#1e2228' });
  });

  test('a white wardrobe in front of a white wall is white', () => {
    expect(paint(() => wall)).toEqual({ primaryColor: '#ebe8e1', accentColor: undefined });
  });
});

test('furniture areas follow the camera from one frame to another', () => {
  const box = { x: 0.3, y: 0.4, w: 0.2, h: 0.3 };
  const source = view(20, [{ name: '床', category: 'bed', rawLabel: 'vlm', confidence: 0.9, box }]);
  const [same] = furnitureInFrame(source, [source]);
  for (const k of ['x', 'y', 'w', 'h'] as const) expect(same[k]).toBeCloseTo(box[k]);
  // Turning left moves the scene to the right
  expect(furnitureInFrame(view(30, []), [source])[0].x).toBeGreaterThan(0.4);
  expect(furnitureInFrame(view(200, []), [source])).toEqual([]);
});

describe('room layout', () => {
  const piece = (name: string, category: ObjectCategory, x: number, z: number, rest: Partial<FittedObject3D> = {}) =>
    ({
      id: name,
      name,
      category,
      confidence: 0.9,
      position: [x, 0, z],
      size: [...DEFAULT_DIMS[category]],
      rotationY: 0,
      supportSurface: 'floor',
      frameFirstSeen: 0,
      ...rest,
    }) as FittedObject3D;
  /** How far two footprints reach into each other [m]. */
  const overlap = (a: FittedObject3D, b: FittedObject3D) => {
    const half = (o: FittedObject3D) => {
      const [c, s] = [Math.abs(Math.cos(o.rotationY)), Math.abs(Math.sin(o.rotationY))];
      return [(o.size[0] * c + o.size[2] * s) / 2, 0, (o.size[0] * s + o.size[2] * c) / 2];
    };
    return Math.max(0, Math.min(...[0, 2].map((k) => half(a)[k] + half(b)[k] - Math.abs(a.position[k] - b.position[k]))));
  };

  test('a bed, desk and chair measured in the same place end up side by side', () => {
    for (const [width, depth] of [[4.2, 3.6], [3, 3], [2.8, 3.4]]) {
      const [bed, desk, chair, wardrobe] = refineRoomLayout(
        [
          piece('双人床', 'bed', -0.6, -0.4),
          piece('书桌', 'desk', 0.2, -0.9),
          piece('办公椅', 'chair', 0.1, -0.3),
          piece('衣柜', 'wardrobe', -1, 0.6),
        ],
        createDefaultRoomStructure(width, depth, 2.7)
      );
      for (const [a, b] of [[bed, desk], [bed, chair], [bed, wardrobe], [desk, wardrobe], [chair, wardrobe]]) {
        expect(overlap(a, b)).toBeLessThan(0.01);
      }
      // A chair may reach under its desk, but not stand inside it
      expect(overlap(chair, desk)).toBeLessThan(0.45);
    }
  });

  test('furniture with enough space stays where it was measured', () => {
    const [table, plant] = refineRoomLayout(
      [piece('茶几', 'table', 0.3, 0.2), piece('绿植', 'plant', 1.2, -0.6)],
      createDefaultRoomStructure(5, 4, 2.7)
    );
    expect(table.position).toEqual([0.3, 0, 0.2]);
    expect(plant.position).toEqual([1.2, 0, -0.6]);
  });

  test('while the walls are unknown, furniture moves apart but keeps its size, direction and place outside the assumed room', () => {
    const seenPieces = [
      piece('双人床', 'bed', -0.6, -0.4),
      piece('书桌', 'desk', 0.2, -0.9),
      piece('办公椅', 'chair', 0.1, -0.3),
      piece('衣柜', 'wardrobe', -1, 0.6),
      piece('沙发', 'sofa', 5, -4),
    ];
    const before = structuredClone(seenPieces);
    expect(countFloorOverlaps(before)).toBeGreaterThan(0);
    const out = refineRoomLayout(seenPieces, createDefaultRoomStructure(), true);
    expect(countFloorOverlaps(out)).toBe(0);
    expect(out.map((o) => [o.size, o.rotationY])).toEqual(before.map((o) => [o.size, o.rotationY]));
    expect(out[4].position).toEqual([5, 0, -4]);
    for (const o of out) expect(o.position.every(Number.isFinite)).toBe(true);
  });

  test('a box measured by hand stays put and the rest makes room, also after the room is resized', () => {
    const box: FittedObject3D = {
      ...piece('方体 1', 'object', 0.4, 0.3),
      size: [1.234, 0.8, 0.567],
      rotationY: 0.4,
      boxReading: { reference: { axis: 'width', mm: 1234 }, residualPx: 0, sensitivityPct: 1 },
    };
    const place = structuredClone(box);
    for (const provisional of [true, false]) {
      const out = refineRoomLayout(
        [piece('双人床', 'bed', 0.3, 0.2), structuredClone(box), piece('书桌', 'desk', 0.5, 0.4)],
        createDefaultRoomStructure(5, 5, 2.7),
        provisional
      );
      expect(countFloorOverlaps(out)).toBe(0);
      expect(out.find((o) => o.boxReading)).toEqual(place);
    }
    const scan = {
      structure: createDefaultRoomStructure(5, 5, 2.7),
      objects: [piece('双人床', 'bed', 0.3, 0.2), structuredClone(box)],
      trajectory: [],
      pointCloud: { positions: new Float32Array(), colors: new Float32Array(), frameIndices: new Uint16Array(), count: 0 },
    };
    const resized = resizeScan(scan, { width: 4.5 }, 'user');
    expect(countFloorOverlaps(resized.objects)).toBe(0);
    expect(resized.objects.find((o) => o.boxReading)!.size).toEqual(box.size);
  });
});
