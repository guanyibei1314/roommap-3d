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
export function validLensHeight(mm?:number): mm is number {
  return mm !== undefined && Number.isInteger(mm) && mm >= 400 && mm <= 2200;
}
export function lensHeight(mm?:number) {
  return validLensHeight(mm) ? mm / 1000 : 1.35;
}

/** Vertical field of view of a typical phone main camera, whose long image side spans ~66 deg. */
export function verticalFovDeg(aspect: number): number {
  if (aspect <= 1) return LONG_SIDE_FOV_DEG;
  return (2 * Math.atan(Math.tan((LONG_SIDE_FOV_DEG * Math.PI) / 360) / aspect) * 180) / Math.PI;
}

const VIEW_SCALE_KEY = 'roommap3d_view_scale_v1';

/** Remembers the camera's angle of view: outdoors, walking around something, it cannot be measured. */
export function rememberViewScale(measured: { scale: number; spread: number }): void {
  try {
    localStorage.setItem(VIEW_SCALE_KEY, JSON.stringify(measured));
  } catch {
    // Storage may be full or blocked
  }
}

export function recallViewScale(): { scale: number; spread: number } | undefined {
  try {
    const { scale, spread } = JSON.parse(localStorage.getItem(VIEW_SCALE_KEY) ?? '{}');
    return scale > 0.5 && scale < 2 && spread > 0 ? { scale, spread } : undefined;
  } catch {
    return undefined;
  }
}

/** How far in front of the turning body a phone is typically held, relative to the scene's distance. */
const ARM_PARALLAX = 0.1;
const MIN_TURN_RAD = (4 * Math.PI) / 180;
const MAX_TURN_RAD = (16 * Math.PI) / 180;
const MIN_SAMPLES = 8;
const MAX_SAMPLES = 60;

/**
 * Measures the camera's real angle of view, which differs per phone and video mode: turning by an
 * angle the gyroscope knows moves the picture by a number of pixels that depends on nothing else.
 */
export class ViewAngleCalibrator {
  private samples: number[] = [];

  /** True if comparing two pictures taken this far apart is useful. */
  public wants(turnRad: number): boolean {
    const turn = Math.abs(turnRad);
    return this.samples.length < MAX_SAMPLES && turn >= MIN_TURN_RAD && turn <= MAX_TURN_RAD;
  }

  /** `apparentRad` is the same turn as `yawDeltaFromFlow` sees it with the assumed angle of view. */
  public add(turnRad: number, apparentRad: number): void {
    const ratio = turnRad / apparentRad;
    // Anything else is a mismatch, for example on a bare wall
    if (ratio > 0.55 && ratio < 1.8) this.samples.push(ratio);
  }

  /** The factor on the tangent of the assumed half angle, once there is enough agreement. */
  public result(): { scale: number; spread: number } | undefined {
    if (this.samples.length < MIN_SAMPLES) return undefined;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))];
    if (at(0.75) / at(0.25) > 1.35) return undefined;
    // The phone moves sideways as the body turns, which exaggerates the motion of near things
    return { scale: at(0.5) * (1 + ARM_PARALLAX), spread: 0.08 };
  }
}
