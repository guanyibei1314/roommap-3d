import { describe, expect, test } from 'bun:test';
import { furnitureInFrame, fuseSightings, type RecognizedView } from '../src/engine/objectFusion';
import type { Sighting } from '../src/engine/recognition';
import { createDefaultRoomStructure } from '../src/engine/roomFitter';
import { ASSUMED_ROOM } from '../src/engine/roomSolver';
import type { ObjectCategory } from '../src/types';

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
