import { describe, expect, test } from 'bun:test';
import { applyVlmRoomHint, createDefaultRoomStructure, measureRoom, resizeScan } from '../src/engine/roomFitter';
import {
  ASSUMED_ROOM,
  metricDepthFromRoom,
  remapBetweenRooms,
  type DisparityFrame,
  type RoomBox,
} from '../src/engine/roomSolver';
import { describeRoomSize, parseRoomDimension } from '../src/engine/roomSize';

const W = 72;
const H = 96;

/** Disparity a depth network would ideally return: true inverse depth with unknown scale and shift. */
function renderFrames(box: RoomBox, count = 12, sweep = Math.PI * 2): DisparityFrame[] {
  return Array.from({ length: count }, (_, i) => {
    const yaw = (i * sweep) / count;
    const pitch = -0.09;
    const position: [number, number, number] = [0, 1.35, 0];
    const tanY = Math.tan((33 * Math.PI) / 180);
    const tanX = (tanY * W) / H;
    const cosR = Math.cos(box.rotation);
    const sinR = Math.sin(box.rotation);
    const disparity = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const rx = ((x + 0.5) / W - 0.5) * 2 * tanX;
        const ry = (0.5 - (y + 0.5) / H) * 2 * tanY;
        const up = ry * Math.cos(pitch) + Math.sin(pitch);
        const back = ry * Math.sin(pitch) - Math.cos(pitch);
        const gx = rx * Math.cos(yaw) + back * Math.sin(yaw);
        const gz = -rx * Math.sin(yaw) + back * Math.cos(yaw);
        const wx = gx * cosR - gz * sinR;
        const wz = gx * sinR + gz * cosR;
        const inv = Math.max(
          wx > 0 ? wx / box.maxX : wx / box.minX,
          wz > 0 ? wz / box.maxZ : wz / box.minZ,
          up > 0 ? up / (box.height - 1.35) : -up / 1.35
        );
        // A block of furniture in the lower corner of every other frame
        const blocked = i % 2 === 0 && x < W * 0.4 && y > H * 0.6;
        disparity[y * W + x] = (3 + i) * (blocked ? Math.max(inv, 0.9) : inv) + i * 0.7;
      }
    }
    return {
      pose: { frameIndex: i, timestamp: i, position, yaw, pitch, fovDeg: 66 },
      aspect: W / H,
      disparity,
      width: W,
      height: H,
    };
  });
}

describe('room measurement', () => {
  const rooms: [string, RoomBox][] = [
    ['small', { minX: -1.1, maxX: 1.3, minZ: -1.4, maxZ: 1.2, height: 2.4, rotation: 0 }],
    ['off-centre, rotated', { minX: -1.2, maxX: 3, minZ: -2.4, maxZ: 1.2, height: 2.7, rotation: 0.4 }],
    ['large and high', { minX: -4.5, maxX: 3, minZ: -2.5, maxZ: 2.5, height: 3.4, rotation: 0 }],
  ];
  for (const [name, box] of rooms) {
    test(`recovers a room that is ${name}`, () => {
      const m = measureRoom(renderFrames(box), 'pan360')!;
      expect(m.structure.sizeSource).toBe('depth');
      expect(Math.abs(m.structure.width / (box.maxX - box.minX) - 1)).toBeLessThan(0.06);
      expect(Math.abs(m.structure.depth / (box.maxZ - box.minZ) - 1)).toBeLessThan(0.06);
      if (m.structure.heightMeasured) {
        expect(Math.abs(m.structure.height - box.height)).toBeLessThan(0.15);
      }
    });
  }

  test('refuses to guess instead of inventing a size', () => {
    const box = rooms[1][1];
    const frames = renderFrames(box);
    expect(measureRoom([], 'pan360')).toBeNull();
    expect(measureRoom(renderFrames(box, 12, Math.PI), 'pan360')).toBeNull();
    expect(measureRoom(frames, 'walk')).toBeNull();
    const blank = frames.map((f) => ({ ...f, disparity: new Float32Array(W * H).fill(1) }));
    expect(measureRoom(blank, 'pan360')).toBeNull();
  });

  test('turns disparity back into metric depth', () => {
    const box = rooms[2][1];
    const { solution } = measureRoom(renderFrames(box), 'pan360')!;
    const [front] = renderFrames(box);
    const { depth } = metricDepthFromRoom(front, solution)!;
    // Image centre of the first frame looks at the north wall, 2.5 m away
    expect(Math.abs(depth[(H / 2) * W + W / 2] - 2.5)).toBeLessThan(0.25);
  });
});

test('objects keep their bearing and wall-relative place when the room is measured', () => {
  const to: RoomBox = { ...ASSUMED_ROOM.box, minX: -4.2, maxX: 4.2 };
  expect(remapBetweenRooms(2.1, 0, ASSUMED_ROOM.box, to)[0]).toBeCloseTo(4.2);
  expect(remapBetweenRooms(0, -0.9, ASSUMED_ROOM.box, to)).toEqual([0, -0.9]);
});

describe('resizing a scan', () => {
  const scan = () => ({
    structure: createDefaultRoomStructure(4, 3, 2.7),
    pointCloud: {
      positions: new Float32Array([2, 2.7, -1.5]),
      colors: new Float32Array(3),
      frameIndices: new Uint16Array(1),
      count: 1,
    },
    trajectory: [],
    objects: [],
  });

  test('user calibration rescales everything without touching the original', () => {
    const original = scan();
    const out = resizeScan(original, { width: 6, depth: 6, height: 3 }, 'user');
    expect(out.structure).toMatchObject({ width: 6, depth: 6, height: 3, sizeSource: 'user' });
    expect(out.structure.walls[0].end).toEqual([3, -3]);
    expect([...out.pointCloud.positions]).toEqual([3, 3, -3]);
    expect([...original.pointCloud.positions].map((v) => +v.toFixed(2))).toEqual([2, 2.7, -1.5]);
  });

  test('a vision-model guess never overrides a measurement', () => {
    const guessed = applyVlmRoomHint(scan(), { width: 5 });
    expect(guessed.structure).toMatchObject({ width: 5, depth: 3, sizeSource: 'vlm' });
    const measured = scan();
    measured.structure.sizeSource = 'depth';
    expect(applyVlmRoomHint(measured, { width: 5 })).toBe(measured);
  });

  test('unmeasured sizes are labelled as such', () => {
    expect(describeRoomSize(createDefaultRoomStructure(), false)?.unmeasured).toBe(true);
    expect(describeRoomSize({ ...createDefaultRoomStructure(), sizeSource: undefined }, false)?.unmeasured).toBe(true);
    expect(describeRoomSize(createDefaultRoomStructure(), true)).toBeNull();
    const vague = { ...createDefaultRoomStructure(), sizeSource: 'depth' as const, sizeErrorPct: 55 };
    expect(describeRoomSize(vague, false)).toMatchObject({ unmeasured: false, warn: true });
    expect(parseRoomDimension('3,6', 1, 20)).toBe(3.6);
    expect(parseRoomDimension('', 1, 20)).toBeNull();
    expect(parseRoomDimension('360', 1, 20)).toBeNull();
  });
});

test('no depth lands behind the walls of the solved room', () => {
  const box: RoomBox = { minX: -2, maxX: 2, minZ: -2, maxZ: 2, height: 2.7, rotation: 0 };
  const frames = renderFrames(box);
  const { solution } = measureRoom(frames, 'pan360')!;
  const [front] = frames;
  // Far-away noise, e.g. from a mirror or a window
  const noisy = { ...front, disparity: front.disparity.slice() };
  for (let i = 0; i < noisy.disparity.length; i += 7) noisy.disparity[i] = 0;
  const { depth } = metricDepthFromRoom(noisy, solution)!;
  expect(depth[(H / 2) * W + W / 2]).toBeLessThan(2.25);
  expect(Math.max(...depth)).toBeLessThan(3.2);
});
