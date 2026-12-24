/**
 * Yaw convention used everywhere: 0 looks along -Z and positive yaw turns LEFT
 * (counter-clockwise seen from above), matching three.js and DeviceOrientation `alpha`.
 */
export type PanDirection = 1 | -1;

export const PAN_CLOCKWISE: PanDirection = -1;

/**
 * Camera yaw change implied by the median horizontal image motion between two frames.
 * Turning left moves the scene right in the image, so the signs match.
 * `fovDeg` is the vertical field of view; `aspect` is the true frame aspect ratio.
 */
export function yawDeltaFromFlow(
  medianDx: number,
  flowW: number,
  fovDeg: number,
  aspect: number
): number {
  const tanHalfX = Math.tan((fovDeg * Math.PI) / 360) * aspect;
  return (medianDx / flowW) * 2 * tanHalfX;
}

/** Majority vote over per-pair horizontal flow; `undefined` when the footage gives no clear answer. */
export function votePanDirection(medianDxs: number[]): PanDirection | undefined {
  let votes = 0;
  for (const dx of medianDxs) {
    if (Math.abs(dx) >= 2) votes += Math.sign(dx);
  }
  if (votes === 0) return undefined;
  return votes > 0 ? 1 : -1;
}

/** Picks up to `max` indices spread evenly over the whole `[0, count)` sequence. */
export function pickEvenIndices(count: number, max: number): number[] {
  const n = Math.min(count, max);
  return Array.from({ length: n }, (_, i) => Math.floor((i * count) / n));
}

const LONG_SIDE_FOV_DEG = 66;

/** Vertical field of view of a typical phone main camera, whose long image side spans ~66 deg. */
export function verticalFovDeg(aspect: number): number {
  if (aspect <= 1) return LONG_SIDE_FOV_DEG;
  return (2 * Math.atan(Math.tan((LONG_SIDE_FOV_DEG * Math.PI) / 360) / aspect) * 180) / Math.PI;
}
