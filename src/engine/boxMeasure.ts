import type { CameraPose, FittedObject3D } from '../types';
import type { RoomBox } from './roomSolver';

export type Pixel = [number, number];
export type Basis = 'camera' | 'width' | 'depth' | 'height';
export type Reference = { axis: Basis; mm: number };
type Rect = { width: number; height: number };
export type Reading = {
  reference: Reference;
  check?: Reference & { deviationPct: number };
  residualPx: number;
  sensitivityPct: number;
};
export type MeasuredBox = {
  size: [number, number, number];
  horizontal: Pixel;
  turn: number;
  lensHeight: number;
  reading: Reading;
};
const rad = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(v, b));
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
const cost = (r: number[]) => dot(r, r);

// Use the lens height as the unit length. The two horizontal edges meeting at
// the front corner are orthogonal. The three upper vertices share one height.
// Variables are front-corner X and range, left/right spans, height, azimuth,
// pitch, roll and focal length in long-image-side units. No furniture priors.
function project(p: number[]) {
  const [x, z, l, r, h, a, pitch, roll, f] = p;
  const c = Math.cos(a),
    s = Math.sin(a),
    cp = Math.cos(pitch),
    sp = Math.sin(pitch),
    cr = Math.cos(roll),
    sr = Math.sin(roll);
  const vertices = [
    [x - l * c, z + l * s],
    [x, z],
    [x + r * s, z + r * c],
  ];
  const out: number[] = [];
  for (const y of [-1, h - 1])
    for (const [u, d] of vertices) {
      const w = d * cp + y * sp;
      const v = d * sp - y * cp;
      if (w <= 0.04) return Array(12).fill(1e5) as number[];
      out.push((f * (cr * u - sr * v)) / w, (f * (sr * u + cr * v)) / w);
    }
  return out;
}
function linear(matrix: number[][], rhs: number[]) {
  const n = rhs.length;
  const m = matrix.map((row, i) => [...row, rhs[i]]);
  for (let i = 0; i < n; i++) {
    let best = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[best][i])) best = k;
    if (!(Math.abs(m[best][i]) > 1e-13)) return;
    [m[i], m[best]] = [m[best], m[i]];
    const v = m[i][i];
    for (let j = i; j <= n; j++) m[i][j] /= v;
    for (let k = 0; k < n; k++)
      if (k !== i) {
        const t = m[k][i];
        for (let j = i; j <= n; j++) m[k][j] -= t * m[i][j];
      }
  }
  return m.map((row) => row[n]);
}
function derivatives(p: number[]) {
  const columns = p.map((v, i) => {
    const step = 1e-5 * Math.max(1, Math.abs(v));
    const q = p.slice();
    q[i] += step;
    const plus = project(q);
    q[i] -= 2 * step;
    return project(q).map((minus, j) => (plus[j] - minus) / (2 * step));
  });
  return { columns, normal: columns.map((a) => columns.map((b) => dot(a, b))) };
}

function fit(points: number[], initial: number[]) {
  const residual = (p: number[]) => project(p).map((x, i) => points[i] - x);
  let p = initial,
    r = residual(p),
    loss = cost(r),
    lambda = 0.002;
  const lo = [-12, 0.08, 0.015, 0.015, 0.02, 2 * rad, -67 * rad, -33 * rad, 0.42];
  const hi = [12, 18, 12, 12, 12, 88 * rad, 37 * rad, 33 * rad, 1.7];
  for (let k = 0; k < 55 && loss > 1e-19; k++) {
    const { columns, normal } = derivatives(p);
    normal.forEach((row, i) => (row[i] += lambda * Math.max(row[i], 1e-6)));
    const step = linear(
      normal,
      columns.map((col) => dot(col, r)),
    );
    if (!step || cost(step) < 1e-19) break;
    const q = p.map((v, i) => clamp(v + step[i], lo[i], hi[i]));
    const next = residual(q),
      nextLoss = cost(next);
    if (nextLoss < loss) {
      p = q;
      r = next;
      loss = nextLoss;
      lambda = Math.max(1e-10, lambda * 0.35);
    } else if ((lambda *= 6) > 1e6) break;
  }
  return { p, r, loss };
}

export type BoxFit = { p: number[]; residualPx: number; normal: number[][]; noise: number; fitted: Pixel[] };
export function fitBox(pixels: Pixel[], frame: Rect): BoxFit {
  const { width: w, height: h } = frame;
  if (
    !(w > 0 && h > 0) ||
    pixels.length !== 6 ||
    pixels.some(([x, y]) => !(x >= 0 && x <= w && y >= 0 && y <= h))
  )
    throw Error('请在画面内标出六个角');
  const span = Math.max(w, h);
  const xy = pixels.flatMap(([x, y]) => [(x - w / 2) / span, (y - h / 2) / span]);
  for (const i of [0, 1, 2]) {
    if (xy[i * 2 + 1] - xy[i * 2 + 7] < 0.105) throw Error('上下角太近或顺序有误，请完整拍到三条竖边');
    if (i !== 1 && Math.min(...[0, 6].map((k) => Math.sign(i - 1) * (xy[k + 2 * i] - xy[k + 2]))) < 0.045)
      throw Error('请斜拍两个面，每排都从左向右标点');
  }
  const mid = xy[3],
    top = xy[9];
  const roll = clamp(Math.atan2(xy[8] - xy[2], mid - top), -0.42, 0.42);
  const slope = Math.atan2(xy[1] - mid, xy[2] - xy[0]);
  const tilt = Math.atan2(xy[5] - mid, xy[4] - xy[2]);
  if (slope + tilt > -0.07) throw Error('底边中点应是朝向你的近角，请稍微俯拍');
  const tries = [0.78, 0.57, 1.14].map((f, i) => {
    const b = [1.55, 0.85, 2.8][i];
    const pitch = -Math.atan(1 / b) - Math.atan2(mid, f);
    const a = clamp(Math.atan(Math.sqrt(Math.abs((slope + roll) / (tilt - roll || -0.01)))), 0.3, 1.27);
    return fit(xy, [
      (xy[2] * b) / f,
      b,
      ((xy[2] - xy[0]) * b) / (f * Math.cos(a)),
      ((xy[4] - xy[2]) * b) / (f * Math.sin(a)),
      ((mid - top) * b) / f,
      a,
      pitch,
      roll,
      f,
    ]);
  });
  const { p, r, loss } = tries.sort((a, b) => a.loss - b.loss)[0];
  const residualPx = Math.sqrt(loss / 6) * span;
  const [x, z, , , , angle, , , f] = p;
  if (
    !p.every(Number.isFinite) ||
    !(residualPx <= Math.max(1.8, span * 0.004)) ||
    Math.max(...r.map(Math.abs)) > 0.008
  )
    throw Error('六点与直角方体不符，请对齐上下角，避开圆角、踢脚和把手');
  if (
    f < 0.45 ||
    f > 1.6 ||
    angle < 0.1 ||
    angle > 1.47 ||
    Math.cos(angle) * x >= Math.sin(angle) * z ||
    -Math.sin(angle) * x >= Math.cos(angle) * z
  )
    throw Error('透视不足，请靠近并斜拍，避免广角或数码变焦');
  const predicted = project(p);
  return {
    p,
    residualPx,
    normal: derivatives(p).normal,
    noise: Math.max(0.0012, 1.2 / span, Math.sqrt(loss / 3)),
    fitted: pixels.map((_, i) => [predicted[2 * i] * span + w / 2, predicted[2 * i + 1] * span + h / 2]),
  };
}

// First-order relative sensitivity to corner placement. It does not capture
// distortion, off-centre crops, wrong reference lengths or non-rectangular parts.
export function measureBox(
  fit: BoxFit,
  front: 'left' | 'right',
  reference: Reference,
  verify?: Reference,
): MeasuredBox {
  const { p, noise, normal, residualPx } = fit;
  const axis = { width: front === 'left' ? 2 : 3, height: 4, depth: front === 'left' ? 3 : 2, camera: -1 };
  const base = axis[reference.axis];
  const value = (i: number) => (i === -1 ? 1 : p[i]);
  if (!Number.isFinite(reference.mm) || reference.mm < 10 || reference.mm > 10000)
    throw Error('请输入实测基准长度，单位为毫米');
  const metre = reference.mm / 1000 / value(base);
  const size: [number, number, number] = [p[axis.width] * metre, p[4] * metre, p[axis.depth] * metre];
  if (!(metre >= 0.15 && metre <= 4) || size.some((n) => !(n > 0.025 && n < 12)))
    throw Error('基准与画面比例异常，请核对单位和所选正面');
  const sensitivity = (i: number) => {
    const g = p.map((_, k) => ((k === i ? 1 : 0) - (k === base ? 1 : 0)) / p[k]);
    const v = linear(normal, g);
    return v ? noise * Math.sqrt(Math.max(0, dot(g, v))) : Infinity;
  };
  const sensitivityPct = 100 * Math.max(...[2, 3, 4].map(sensitivity));
  if (!(sensitivityPct <= 12)) throw Error('角点对尺寸影响过大，请靠近拍摄，让两个面都清晰可见');
  let check: Reading['check'];
  if (verify) {
    if (verify.axis === reference.axis || !(verify.mm >= 10 && verify.mm <= 10000))
      throw Error('请用另一条实测长度复核');
    check = { ...verify, deviationPct: ((value(axis[verify.axis]) * metre * 1000) / verify.mm - 1) * 100 };
  }
  const [x, z, l, r, , a] = p;
  const horizontal: Pixel = [
    (x + (-l * Math.cos(a) + r * Math.sin(a)) / 2) * metre,
    (z + (l * Math.sin(a) + r * Math.cos(a)) / 2) * metre,
  ];
  return {
    size,
    horizontal,
    lensHeight: metre,
    turn: (front === 'left' ? 0 : Math.PI / 2) - a,
    reading: { reference, check, residualPx, sensitivityPct },
  };
}

export function boxPlacement(m: MeasuredBox, pose: CameraPose) {
  const c = Math.cos(pose.yaw),
    s = Math.sin(pose.yaw),
    [x, z] = m.horizontal;
  return { x: pose.position[0] + c * x - s * z, z: pose.position[2] - s * x - c * z, yaw: pose.yaw + m.turn };
}
export type BoxLock = { object: FittedObject3D; anchor: ReturnType<typeof boxPlacement> };
export function placeMeasured({ object, anchor }: BoxLock, room: RoomBox): FittedObject3D {
  const { x, z, yaw } = anchor,
    c = Math.cos(room.rotation),
    s = Math.sin(room.rotation);
  return {
    ...object,
    position: [c * x - s * z - (room.minX + room.maxX) / 2, 0, s * x + c * z - (room.minZ + room.maxZ) / 2],
    rotationY: yaw - room.rotation,
  };
}
