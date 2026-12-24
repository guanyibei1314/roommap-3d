const DEG = Math.PI / 180;

export interface CameraAngles {
  /** Rear camera heading, positive = turned left [rad]; `null` if the phone reports no heading. */
  yaw: number | null;
  /** Rear camera elevation, positive = looking up [rad]. */
  pitch: number;
}

/**
 * Direction the rear camera points in, from a `deviceorientation` event.
 *
 * `alpha` alone is not the heading: with the phone upright (`beta` near 90 deg) alpha and gamma
 * turn around the same axis and the sensor may split a turn between them in any way, so the
 * viewing direction has to come from the full rotation.
 */
export function cameraAnglesFromOrientation(
  alpha: number | null,
  beta: number | null,
  gamma: number | null
): CameraAngles | null {
  if (beta === null || gamma === null) return null;
  const b = beta * DEG;
  const g = gamma * DEG;
  // The camera looks along -Z of the device; this is that axis rotated by Rz(alpha) Rx(beta) Ry(gamma)
  const pitch = Math.asin(Math.max(-1, Math.min(1, -Math.cos(b) * Math.cos(g))));
  if (alpha === null) return { yaw: null, pitch };
  const a = alpha * DEG;
  const east = -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g));
  const north = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.sin(b) * Math.cos(g));
  // Straight up or down there is no heading
  if (Math.hypot(east, north) < 0.17) return { yaw: null, pitch };
  return { yaw: Math.atan2(-east, north), pitch };
}

const HISTORY_MS = 2500;

/**
 * Recent sensor readings. A camera picture arrives 50 to 250 ms after it was taken, and turning
 * on by several degrees meanwhile is enough to spoil the room measurement, so the direction is
 * looked up for the moment of the picture.
 */
export class OrientationHistory {
  private readings: { t: number; yaw: number | null; pitch: number }[] = [];

  public add(t: number, yaw: number | null, pitch: number): void {
    if (!Number.isFinite(pitch)) return;
    const last = this.readings[this.readings.length - 1];
    if (last && t <= last.t) return;
    this.readings.push({ t, yaw: yaw !== null && Number.isFinite(yaw) ? yaw : null, pitch });
    while (this.readings[0].t < t - HISTORY_MS) this.readings.shift();
  }

  /** Camera direction at time `t`, or null when the sensor has been silent. */
  public at(t: number): { yaw: number | null; pitch: number } | null {
    const { readings } = this;
    const last = readings[readings.length - 1];
    if (!last || t - last.t > HISTORY_MS) return null;
    const i = readings.findIndex((r) => r.t >= t);
    if (i === 0) return readings[0];
    if (i < 0) return last;
    const [a, b] = [readings[i - 1], readings[i]];
    const k = (t - a.t) / (b.t - a.t);
    let yaw = b.yaw;
    if (a.yaw !== null && b.yaw !== null) {
      const turn = Math.PI * 2;
      const d = b.yaw - a.yaw;
      yaw = a.yaw + (d - turn * Math.round(d / turn)) * k;
    }
    return { yaw, pitch: a.pitch + (b.pitch - a.pitch) * k };
  }
}
