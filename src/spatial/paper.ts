import { plate, shaft, type Part, type XY } from './part';
type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;
export type PaperReading = {
  paper: XY;
  size: XY;
  holes: number;
  resolution: number;
  check?: { read: number; known: number };
  example?: boolean;
};
const cross = (a: XY, b: XY, c: XY) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round = (a: number) => Math.round(a * 10) / 10;
function convex(points: XY[]) {
  const chain = (pts: XY[]) => {
    const stack: XY[] = [];
    for (const p of pts) {
      while (stack.length > 1 && cross(stack[stack.length - 2], stack[stack.length - 1], p) <= 0) stack.pop();
      stack.push(p);
    }
    stack.pop();
    return stack;
  };
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return [...chain(points), ...chain(points.reverse())];
}
// Pixel coordinates refer to the edges of pixels. Unit square -> photographed plane.
export function sheetMapping(q: XY[]) {
  if (
    q.length !== 4 ||
    q.some(
      (p, i) =>
        !p.every(Number.isFinite) ||
        dist(p, q[(i + 1) % 4]) < 35 ||
        cross(p, q[(i + 1) % 4], q[(i + 2) % 4]) < 600,
    )
  )
    throw Error('四角须顺时针围住纸面，纸张需完整、清晰');
  const [[x, y], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx = x1 - x2,
    ex = x3 - x2,
    dy = y1 - y2,
    ey = y3 - y2,
    den = dx * ey - ex * dy;
  const a = x - x1 + x2 - x3,
    b = y - y1 + y2 - y3;
  const g = (a * ey - b * ex) / den,
    h = (dx * b - dy * a) / den;
  const t = [1, 1 + g, 1 + h, 1 + g + h];
  if (Math.min(...t) <= 0 || Math.max(...t) > 2.3 * Math.min(...t))
    throw Error('拍摄角度过斜，请移到纸张正上方');
  const A = x1 * (1 + g) - x,
    B = x3 * (1 + h) - x,
    D = y1 * (1 + g) - y,
    E = y3 * (1 + h) - y;
  return {
    at(u: number, v: number): XY {
      const w = 1 + g * u + h * v;
      return [(x + A * u + B * v) / w, (y + D * u + E * v) / w];
    },
    uv([i, j]: XY): XY {
      const k = A - i * g,
        l = B - i * h,
        m = D - j * g,
        n = E - j * h,
        det = k * n - l * m;
      return [((i - x) * n - (j - y) * l) / det, (k * (j - y) - m * (i - x)) / det];
    },
  };
}
// One connected component per region. Row extrema suffice for the convex hull.
function regions(mask: Uint8Array, w: number, target: number, min: number) {
  const n = mask.length,
    seen = new Uint8Array(n),
    queue = new Int32Array(n),
    out = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || mask[i] !== target) continue;
    let size = 1;
    queue[0] = i;
    seen[i] = 1;
    let sx = 0,
      sy = 0,
      x0 = w,
      x1 = 0,
      y0 = n,
      y1 = 0;
    for (let p = 0; p < size; p++) {
      const j = queue[p],
        x = j % w,
        y = (j / w) | 0;
      sx += x + 0.5;
      sy += y + 0.5;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      for (const k of [j - w, j + w, x ? j - 1 : -1, x === w - 1 ? -1 : j + 1]) {
        if (k >= 0 && k < n && !seen[k] && mask[k] === target) {
          queue[size++] = k;
          seen[k] = 1;
        }
      }
    }
    if (size >= min)
      out.push({ size, x0, x1, y0, y1, x: sx / size, y: sy / size, ids: queue.slice(0, size) });
  }
  return out.sort((a, b) => b.size - a.size);
}
function outline(ids: Int32Array, w: number, h: number) {
  const start = new Int32Array(h).fill(w),
    end = new Int32Array(h);
  for (const i of ids) {
    const y = (i / w) | 0,
      x = i % w;
    start[y] = Math.min(start[y], x);
    end[y] = Math.max(end[y], x + 1);
  }
  const pts: XY[] = [];
  for (let y = 0; y < h; y++)
    if (end[y]) pts.push([start[y], y], [end[y], y], [start[y], y + 1], [end[y], y + 1]);
  return convex(pts);
}
const lum = (d: Uint8ClampedArray, i: number) => (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
// A polygon simplified from a sampled contour often loses several pixels at
// sharp corners. Fit straight lines to the middle of all four edges and
// intersect them. Mid-pixel transitions avoid the outward half-pixel bias.
function transitions(ids: Int32Array, w: number, h: number, sx = 1, sy = 1) {
  const grid = new Uint8Array(w * h);
  for (const i of ids) grid[i] = 1;
  const out: XY[] = [];
  for (const i of ids) {
    const x = i % w,
      y = (i / w) | 0;
    if (!grid[i - 1]) out.push([x * sx, (y + 0.5) * sy]);
    if (!grid[i + 1]) out.push([(x + 1) * sx, (y + 0.5) * sy]);
    if (!grid[i - w]) out.push([(x + 0.5) * sx, y * sy]);
    if (!grid[i + w]) out.push([(x + 0.5) * sx, (y + 1) * sy]);
  }
  return out;
}
function fitEdges(q: XY[], points: XY[], pixel: number) {
  if (q.length !== 4) return q;
  const lines = q.map(([x, y], i) => {
    const [u, v] = q[(i + 1) % 4],
      len = Math.hypot(u - x, v - y);
    const dx = (u - x) / len,
      dy = (v - y) / len;
    let hits: XY[] = [];
    for (const [a, b] of points) {
      const t = (a - x) * dx + (b - y) * dy,
        d = (b - y) * dx - (a - x) * dy;
      if (t > len * 0.13 && t < len * 0.87 && Math.abs(d) < Math.max(3 * pixel, len * 0.035))
        hits.push([t, d]);
    }
    for (let pass = 0; pass < 2; pass++) {
      if (hits.length < Math.max(10, (len * 0.38) / pixel)) return null;
      const T = hits.reduce((s, h) => s + h[0], 0) / hits.length,
        D = hits.reduce((s, h) => s + h[1], 0) / hits.length;
      const slope =
        hits.reduce((s, [t, d]) => s + (t - T) * (d - D), 0) / hits.reduce((s, [t]) => s + (t - T) ** 2, 0);
      const b = D - slope * T;
      if (!Number.isFinite(slope) || Math.abs(slope) > 0.09) return null;
      if (pass) return { x: x - dy * b, y: y + dx * b, dx: dx - dy * slope, dy: dy + dx * slope };
      hits = hits.filter(([t, d]) => Math.abs(d - (slope * t + b)) < 1.6 * pixel);
    }
  });
  if (lines.some((l) => !l)) return q;
  return lines
    .map((l, i): XY => {
      const a = l!,
        b = lines[(i + 1) % 4]!;
      const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / (a.dx * b.dy - a.dy * b.dx);
      const p: XY = [a.x + t * a.dx, a.y + t * a.dy];
      return dist(p, q[(i + 1) % 4]) < Math.max(4 * pixel, dist(q[i], q[(i + 1) % 4]) * 0.07)
        ? p
        : q[(i + 1) % 4];
    })
    .map((_, i, r) => r[(i + 3) % 4]);
}

export function findPaper({ data, width: w, height: h }: Pixels): XY[] | null {
  const m = new Uint8Array(w * h),
    hist = new Int32Array(256);
  let sum = 0;
  for (let i = 0; i < m.length; i++) {
    const c = Math.floor(lum(data, i));
    hist[c]++;
    sum += c;
  }
  let best = 0,
    cut = 155,
    total = 0,
    n = 0;
  for (let i = 0; i < 255; i++) {
    n += hist[i];
    total += i * hist[i];
    if (n === 0 || n === m.length) continue;
    const v = (sum * n - total * m.length) ** 2 / (n * (m.length - n));
    if (v > best) {
      cut = i;
      best = v;
    }
  }
  for (let i = 0; i < m.length; i++) m[i] = +(lum(data, i) > Math.max(95, cut));
  const r = regions(m, w, 1, w * h * 0.075)[0];
  if (!r || r.x0 === 0 || r.y0 === 0 || r.x1 === w - 1 || r.y1 === h - 1) return null;
  const q = outline(r.ids, w, h);
  while (q.length > 4) {
    const err = q.map((p, i) => cross(q[(i + q.length - 1) % q.length], p, q[(i + 1) % q.length]));
    q.splice(err.indexOf(Math.min(...err)), 1);
  }
  const score = q.map(([x, y]) => x + y),
    i = score.indexOf(Math.min(...score));
  const result = fitEdges(q.slice(i).concat(q.slice(0, i)), transitions(r.ids, w, h), 1);
  try {
    sheetMapping(result);
    return result;
  } catch {
    return null;
  }
}
function plateFrame(hull: XY[]) {
  let best = Infinity,
    angle = 0,
    mid: XY = [0, 0],
    width = 0,
    length = 0;
  for (let i = 0; i < hull.length; i++) {
    const [x, y] = hull[i],
      [u, v] = hull[(i + 1) % hull.length];
    let a = Math.atan2(v - y, u - x);
    a -= (Math.round(a / (Math.PI / 2)) * Math.PI) / 2;
    const c = Math.cos(a),
      s = Math.sin(a);
    const xs = hull.map(([l, t]) => l * c + t * s),
      ys = hull.map(([l, t]) => t * c - l * s);
    const min = Math.min(...xs),
      top = Math.min(...ys),
      w = Math.max(...xs) - min,
      h = Math.max(...ys) - top;
    if (w * h < best) {
      best = w * h;
      angle = a;
      mid = [min + w / 2, top + h / 2];
      width = w;
      length = h;
    }
  }
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return {
    width,
    length,
    local: ([x, y]: XY): XY => [x * c + y * s - mid[0], mid[1] + x * s - y * c],
    world: (x: number, y: number): XY => [
      (x + mid[0]) * c - (mid[1] - y) * s,
      (x + mid[0]) * s + (mid[1] - y) * c,
    ],
  };
}
function spacing(values: number[], eps: number) {
  const groups: number[][] = [];
  for (const v of values.sort((a, b) => a - b)) {
    const prev = groups.at(-1);
    if (!prev || v - prev[0] > eps) groups.push([v]);
    else prev.push(v);
  }
  const mean = groups.map((g) => g.reduce((a, b) => a + b) / g.length);
  const a = mean[0],
    b = mean.at(-1)!,
    n = mean.length,
    pitch = n === 1 ? 0 : (b - a) / (n - 1);
  return {
    n,
    center: (a + b) / 2,
    pitch,
    valid: n <= 10 && mean.every((v, i) => Math.abs(v - a - i * pitch) <= eps),
  };
}
export function measurePaper(src: Pixels, q: XY[], sheet: XY, contrast = 48) {
  const [W, H] = sheet;
  if (!sheet.every((v) => v >= 20 && v <= 2000) || Math.max(W / H, H / W) > 5)
    throw Error('参考纸边长须为 20–2000 mm，长宽比不超过 5');
  const map = sheetMapping(q);
  const density = Math.min(
    dist(q[0], q[1]) / W,
    dist(q[2], q[3]) / W,
    dist(q[0], q[3]) / H,
    dist(q[1], q[2]) / H,
  );
  const k = 950 / Math.max(W, H),
    w = Math.round(W * k),
    h = Math.round(H * k);
  const mask = new Uint8Array(w * h),
    background: number[] = [],
    luma = new Uint8Array(w * h);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const u = (i + 0.5) / w,
        v = (j + 0.5) / h,
        [x, y] = map.at(u, v);
      const index = Math.floor(y) * src.width + Math.floor(x);
      if (x < 0 || x >= src.width || y < 0 || y >= src.height) throw Error('请把四角放在照片内');
      const border = Math.min(u, v, 1 - u, 1 - v);
      const l = (luma[j * w + i] = lum(src.data, index));
      if (border > 0.025 && border < 0.065) background.push(l);
    }
  background.sort((a, b) => a - b);
  const white = background[background.length >> 1];
  if (white < 95) throw Error('纸面太暗，请检查四个角的位置或增加照明');
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      if (i > 0.02 * w && i < 0.98 * w && j > 0.02 * h && j < 0.98 * h && luma[j * w + i] < white - contrast)
        mask[j * w + i] = 1;
    }
  const r = regions(mask, w, 1, w * h * 0.002)[0];
  if (!r) throw Error('未找到深色零件，请降低阈值或使用对比更强的背景');
  if (r.x0 < 0.028 * w || r.y0 < 0.028 * h || r.x1 > 0.972 * w || r.y1 > 0.972 * h)
    throw Error('零件或阴影靠近纸边，请在四周至少留出 5% 空白');
  const hull = outline(r.ids, w, h).map(([x, y]): XY => [(x * W) / w, (y * H) / h]);
  const frame = plateFrame(hull),
    { width, length } = frame;
  const pix = Math.max(1 / k, 1 / density);
  if (Math.min(width, length) < pix * 22) throw Error('零件占画面太小，请选用更小的参考纸或提高分辨率');
  const bounds = [
    [-1, 1],
    [1, 1],
    [1, -1],
    [-1, -1],
  ].map(([x, y]) => {
    const [a, b] = frame.world((x * width) / 2, (y * length) / 2);
    return [a, b] as XY;
  });
  const fitted = fitEdges(bounds, transitions(r.ids, w, h, W / w, H / h), pix);
  const boundary = fitted.map(([a, b]) => map.at(a / W, b / H));
  const lengthMM = (dist(fitted[0], fitted[3]) + dist(fitted[1], fitted[2])) / 2;
  const widthMM = (dist(fitted[0], fitted[1]) + dist(fitted[3], fitted[2])) / 2;
  const solid = new Uint8Array(w * h);
  for (const i of r.ids) solid[i] = 1;
  const gaps = regions(solid, w, 0, Math.max(20, (4 * k * pix) ** 2)).filter(
    (g) => g.x0 > 0 && g.y0 > 0 && g.x1 < w - 1 && g.y1 < h - 1,
  );
  const holes = gaps
    .filter((g) => {
      const gw = g.x1 - g.x0 + 1,
        gh = g.y1 - g.y0 + 1,
        f = g.size / (gw * gh);
      return Math.abs(gw - gh) / Math.max(gw, gh) < 0.18 && f > 0.64 && f < 0.88;
    })
    .map((g) => ({
      xy: frame.local([(g.x * W) / w, (g.y * H) / h]),
      d: 2 * Math.sqrt((g.size * W * H) / (w * h * Math.PI)),
      point: map.at(g.x / w, g.y / h),
    }));
  const coverage = ((r.size + gaps.reduce((s, g) => s + g.size, 0)) * W * H) / (w * h * width * length);
  const info: PaperReading = {
    paper: sheet,
    size: [round(widthMM), round(lengthMM)],
    holes: holes.length,
    resolution: +pix.toFixed(3),
  };
  const warnings: string[] = [];
  if (gaps.length !== holes.length) warnings.push('有非圆形或模糊的开口，未生成对应孔。');
  const disk =
    Math.abs(width / length - 1) < 0.045 &&
    Math.abs(coverage - Math.PI / 4) < 0.035 &&
    hull.every((v) => Math.abs((2 * Math.hypot(...frame.local(v))) / width - 1) < 0.09);
  let part: Part;
  if (disk) {
    const centered = holes.length === 1 && Math.hypot(...holes[0].xy) < Math.max(1, 2 * pix);
    if (holes.length && !centered) warnings.push('仅生成同心通孔，其他孔未建模。');
    part = {
      ...shaft,
      step: 0,
      diameter: round(2 * Math.sqrt((coverage * width * length) / Math.PI)),
      bore: centered ? round(holes[0].d) : 0,
    };
  } else {
    if (coverage < 0.93) warnings.push('轮廓不规则，外形用最小包围矩形近似。');
    part = {
      ...plate,
      width: round(widthMM),
      length: round(lengthMM),
      radius: 0,
      diameter: 0,
      nx: 1,
      ny: 1,
      px: 0,
      py: 0,
    };
    if (holes.length) {
      const d = holes.reduce((s, g) => s + g.d, 0) / holes.length,
        eps = Math.max(pix * 2, d * 0.09);
      const x = spacing(
          holes.map((g) => g.xy[0]),
          eps,
        ),
        y = spacing(
          holes.map((g) => g.xy[1]),
          eps,
        );
      if (x.n * y.n === holes.length && x.valid && y.valid && holes.every((g) => Math.abs(d - g.d) < eps)) {
        Object.assign(part, {
          diameter: round(d),
          nx: x.n,
          ny: y.n,
          px: round(x.pitch),
          py: round(y.pitch),
          cx: round(x.center),
          cy: round(y.center),
        });
      } else warnings.push('孔位不符合等距同径阵列，请在参数页手动设孔。');
    }
  }
  return { part, boundary, holes, info, warnings };
}
export function checkLength(q: XY[], sheet: XY, pts: XY[]) {
  const m = sheetMapping(q),
    uv = pts.map((p) => m.uv(p));
  if (uv.length !== 2 || uv.flat().some((x) => !Number.isFinite(x) || x < 0 || x > 1))
    throw Error('请在参考纸内选择两个点');
  return Math.hypot((uv[0][0] - uv[1][0]) * sheet[0], (uv[0][1] - uv[1][1]) * sheet[1]);
}
