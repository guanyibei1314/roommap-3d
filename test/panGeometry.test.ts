import { ViewAngleCalibrator } from '../src/engine/panGeometry';
import { describe, expect, test } from 'bun:test';
import { pickEvenIndices, votePanDirection, yawDeltaFromFlow } from '../src/engine/panGeometry';
import { cameraAnglesFromOrientation, OrientationHistory } from '../src/engine/deviceOrientation';
import { unprojectPoint } from '../src/engine/roomFitter';
import { estimateHorizontalShift } from '../src/engine/visionAI';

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

test('picked frames cover the whole sweep', () => {
  for (let n = 3; n <= 24; n++) {
    const idx = pickEvenIndices(n, 6);
    expect(idx).toHaveLength(Math.min(n, 6));
    expect(new Set(idx).size).toBe(idx.length);
    // The gap after the last pick (back to frame 0) is no larger than the others
    const gaps = idx.map((v, i) => (idx[i + 1] ?? n) - v);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  }
});

describe('device orientation', () => {
  const deg = 180 / Math.PI;

  test('an upright phone looks ahead and alpha turns it left', () => {
    const a = cameraAnglesFromOrientation(30, 90, 0)!;
    expect(a.yaw! * deg).toBeCloseTo(30);
    expect(a.pitch * deg).toBeCloseTo(0);
    expect(cameraAnglesFromOrientation(30, 70, 0)!.pitch * deg).toBeCloseTo(-20);
  });

  test('the same direction split differently between alpha and gamma gives one heading', () => {
    // Upright, alpha and gamma turn around the same axis
    const a = cameraAnglesFromOrientation(50, 90, 0)!;
    const b = cameraAnglesFromOrientation(20, 90, 30)!;
    expect(b.yaw!).toBeCloseTo(a.yaw!);
  });

  test('a phone without a heading still reports pitch', () => {
    expect(cameraAnglesFromOrientation(null, 80, 0)).toMatchObject({ yaw: null });
    expect(cameraAnglesFromOrientation(null, null, null)).toBeNull();
  });

  test('readings are interpolated at the time of the picture, across the wrap', () => {
    const h = new OrientationHistory();
    h.add(1000, 3.1, 0);
    h.add(1100, -3.1, 0.2);
    const { yaw, pitch } = h.at(1050)!;
    expect(Math.abs(yaw!)).toBeCloseTo(Math.PI);
    expect(pitch).toBeCloseTo(0.1);
    expect(h.at(9000)).toBeNull();
  });
});

test('picture shift is found even when the scene moves by a quarter of the image', () => {
  const [w, h] = [120, 160];
  const picture = (shift: number) =>
    Float32Array.from({ length: w * h }, (_, i) => {
      const x = (i % w) - shift;
      const y = Math.floor(i / w);
      return 128 + 60 * Math.sin(x * 0.11 + Math.sin(y * 0.05) * 2) + 40 * Math.sin(x * 0.043 + y * 0.03);
    });
  for (const shift of [0, 5, 30, -28]) {
    expect(Math.abs(estimateHorizontalShift(picture(0), picture(shift), w, h) - shift)).toBeLessThan(1.5);
  }
  const blank = new Float32Array(w * h).fill(200);
  expect(estimateHorizontalShift(blank, blank, w, h)).toBe(0);
});

test('the angle of view comes out of turns the gyroscope measured', () => {
  const calibrator = new ViewAngleCalibrator();
  expect(calibrator.wants(0.02)).toBe(false);
  expect(calibrator.wants(0.15)).toBe(true);
  for (let i = 0; i < 6; i++) calibrator.add(0.15, 0.18);
  expect(calibrator.result()).toBeUndefined();
  for (let i = 0; i < 6; i++) calibrator.add(-0.15, -0.18);
  calibrator.add(0.15, 0.01);
  expect(calibrator.result()!.scale).toBeCloseTo((0.15 / 0.18) * 1.1, 2);
});
