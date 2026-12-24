import { expect, test } from 'bun:test';
import { pickEvenIndices, votePanDirection, yawDeltaFromFlow } from '../src/engine/panGeometry';
import { unprojectPoint } from '../src/engine/roomFitter';

test('flow yaw has the same handedness as unprojection', () => {
  // Scene moving right in the image => camera turned left => view direction swings toward -X
  const yaw = yawDeltaFromFlow(10, 160, 66, 4 / 3);
  expect(yaw).toBeGreaterThan(0);
  const pose = { frameIndex: 0, timestamp: 0, position: [0, 1.35, 0] as [number, number, number], yaw, pitch: 0, fovDeg: 66 };
  expect(unprojectPoint(0.5, 0.5, 1, pose, 4 / 3)[0]).toBeLessThan(0);
  expect(yawDeltaFromFlow(-10, 160, 66, 4 / 3)).toBe(-yaw);
});

test('pan direction needs clear evidence', () => {
  expect(votePanDirection([-6, -8, 2, 0])).toBe(-1);
  expect(votePanDirection([4, 6, 0])).toBe(1);
  expect(votePanDirection([0, 1, -1])).toBeUndefined();
});

test('contact sheet covers the whole sweep', () => {
  for (let n = 3; n <= 24; n++) {
    const idx = pickEvenIndices(n, 6);
    expect(idx).toHaveLength(Math.min(n, 6));
    expect(new Set(idx).size).toBe(idx.length);
    // The gap after the last pick (back to frame 0) is no larger than the others
    const gaps = idx.map((v, i) => (idx[i + 1] ?? n) - v);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  }
});
