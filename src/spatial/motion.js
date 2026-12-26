'use strict';
// Sparse VO. World and camera use OpenCV axes internally, x right, y down, z forward.
let V,
  W,
  H,
  F,
  K,
  prev,
  tracks = [],
  pose,
  refs = [],
  frame = 0,
  origin,
  refAge = 0,
  scale = 1,
  lost = 0;
const I = [1, 0, 0, 0, 1, 0, 0, 0, 1],
  zero = [0, 0, 0];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  len = (a) => Math.sqrt(dot(a, a)),
  sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  unit = (a) => mul(a, 1 / (len(a) || 1));
const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  med = (a) => a.sort((a, b) => a - b)[a.length >> 1] || 0;
const mv = (A, x) => [
  A[0] * x[0] + A[1] * x[1] + A[2] * x[2],
  A[3] * x[0] + A[4] * x[1] + A[5] * x[2],
  A[6] * x[0] + A[7] * x[1] + A[8] * x[2],
];
const tr = (A) => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const mm = (A, B) => tr([0, 3, 6].flatMap((i) => mv(A, tr(B).slice(i, i + 3))));
function exp(v) {
  let t = len(v),
    [x, y, z] = unit(v),
    a = Math.cos(t),
    b = Math.sin(t),
    c = 1 - a;
  return [
    a + x * x * c,
    x * y * c - z * b,
    x * z * c + y * b,
    y * x * c + z * b,
    a + y * y * c,
    y * z * c - x * b,
    z * x * c - y * b,
    z * y * c + x * b,
    a + z * z * c,
  ];
}
function solve(A, n) {
  for (let i = 0; i < n; i++) {
    let k = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[k][i])) k = j;
    [A[i], A[k]] = [A[k], A[i]];
    let p = A[i][i];
    if (Math.abs(p) < 1e-12) return null;
    for (let j = i; j <= n; j++) A[i][j] /= p;
    for (let r = 0; r < n; r++)
      if (r !== i) {
        let q = A[r][i];
        for (let j = i; j <= n; j++) A[r][j] -= q * A[i][j];
      }
  }
  return A.map((r) => r[n]);
}
const normal = () => Array.from({ length: 6 }, () => new Float64Array(7));
function accumulate(A, j, e, w) {
  for (let i = 0; i < 6; i++) {
    let a = w * j[i];
    for (let k = 0; k < 6; k++) A[i][k] += a * j[k];
    A[i][6] -= a * e;
  }
}
const ray = (x, y) => [(x - W / 2) / F, (y - H / 2) / F, 1];
function project(T, P) {
  const [x, y, z] = mv(T.R, sub(P, T.C));
  return [(x * F) / z + W / 2, (y * F) / z + H / 2, z];
}
function triang(A, B, a, b, minPar = 0.021, maxErr = 1.6) {
  let u = unit(mv(A.Q, a)),
    v = unit(mv(B.Q, b)),
    c = dot(u, v),
    s = 1 - c * c;
  if (s < minPar * minPar || c < 0.25) return;
  let d = sub(B.C, A.C),
    l = dot(d, u),
    r = dot(d, v),
    z = (l - c * r) / s,
    h = (l * c - r) / s;
  if (z < 0.055 || h < 0.055 || z > 35 || h > 35) return;
  let p = add(A.C, mul(u, z)),
    q = add(B.C, mul(v, h));
  if (len(sub(p, q)) * F > maxErr * (z + h)) return;
  return mul(add(p, q), 0.5);
}
function fitEpipolar(pairs, t, start) {
  let R = start;
  for (let iter = 0; iter < 13; iter++) {
    let A = normal(),
      width = iter < 3 ? 4 : iter < 7 ? 1.7 : 0.85;
    for (let [a, b] of pairs) {
      let p = mv(R, a),
        n = cross(t, p),
        l = cross(b, t),
        e = dot(n, b),
        den = n[0] ** 2 + n[1] ** 2 + l[0] ** 2 + l[1] ** 2 + 1e-7;
      let w = 1 / (den + ((F * e) / width) ** 2);
      accumulate(A, cross(p, l).concat(cross(p, b)), e, w);
    }
    accumulate(A, zero.concat(t), 0, pairs.length);
    for (let i = 0; i < 6; i++) A[i][i] += 0.00001;
    let dx = solve(A, 6);
    if (!dx) return;
    R = mm(exp(dx.slice(0, 3)), R);
    t = unit(add(t, dx.slice(3)));
    if (Math.hypot(...dx) < 1e-6) break;
  }
  return { R, Q: tr(R), C: mul(mv(tr(R), t), -1) };
}
function initialize(corr) {
  let pairs = corr.map((q) => [q.r, ray(q.x, q.y)]),
    dx = med(corr.map((q) => q.x - q.ox)),
    dy = med(corr.map((q) => q.y - q.oy));
  if (med(corr.map((q) => Math.hypot(q.x - q.ox, q.y - q.oy))) < F * 0.052) return;
  let best = 0,
    res,
    rot = exp([-dy / F, dx / F, 0]);
  // Reject near-pure rotation by fitting a rotation-only model.
  for (let k = 0; k < 6; k++) {
    let A = normal();
    for (let [a, b] of pairs) {
      let p = mv(rot, a),
        err = sub(unit(p), unit(b)),
        w = 1 / (1 + dot(err, err) * 3000);
      for (let i = 0; i < 3; i++)
        accumulate(A, cross(p, I.slice(3 * i, 3 * i + 3)).concat(zero), err[i] * len(p), w);
    }
    for (let i = 0; i < 6; i++) A[i][i] += 0.0001;
    rot = mm(exp(solve(A, 6).slice(0, 3)), rot);
  }
  if (med(pairs.map(([a, b]) => len(cross(unit(mv(rot, a)), unit(b))) * F)) < 1.25) return;
  let train = pairs.filter((_, i) => i % Math.max(1, Math.floor(pairs.length / 145)) === 0);
  for (let seed of [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [-1, 0, 1],
    [1, 1, 0],
  ]) {
    for (let start of [I, rot]) {
      let T = fitEpipolar(train, unit(seed), start);
      if (!T) continue;
      for (let sign of [1, -1]) {
        let B = { ...T, C: mul(T.C, sign) },
          points = pairs.map(([a, b]) => triang(origin, B, a, b, 0.027, 1.3));
        let good = points.filter(Boolean);
        if (good.length < Math.max(32, pairs.length * 0.59)) continue;
        let mid = med(good.map((p) => p[2]));
        if (mid < 2 || mid > 24) continue;
        let score = good.length - 4 * len(sub(B.R.slice(6), [0, 0, 1]));
        if (score > best) {
          best = score;
          res = { B, points, mid };
        }
      }
    }
  }
  if (!res) return;
  let { B, points, mid } = res,
    k = scale / mid;
  B.C = mul(B.C, k);
  corr.forEach((q, i) => {
    if (points[i]) q.p = mul(points[i], k);
  });
  return B;
}
function grayOf(img) {
  const g = new V.Mat(H, W, V.CV_8UC1),
    a = g.data,
    b = img;
  for (let i = 0, j = 0; i < a.length; i++, j += 4)
    a[i] = (b[j] * 77 + b[j + 1] * 150 + b[j + 2] * 29) >> 8;
  return g;
}
function release(...a) {
  for (let m of a) m.delete();
}
function features(g, list, T) {
  let corners = new V.Mat(),
    mask = new V.Mat(),
    keep = new Set(),
    step = 9;
  const hash = (x, y) => Math.floor(x / step) + Math.floor(y / step) * 1000;
  for (let a of list) keep.add(hash(a.x, a.y));
  V.goodFeaturesToTrack(g, corners, 620, 0.006, 7, mask, 5);
  const pts = corners.data32F;
  for (let i = 0; i < pts.length && list.length < 480; i += 2) {
    let x = pts[i],
      y = pts[i + 1],
      k = hash(x, y);
    if (keep.has(k) || x < 7 || y < 7 || x > W - 7 || y > H - 7) continue;
    list.push({ x, y, ox: x, oy: y, r: ray(x, y), A: T });
    keep.add(k);
  }
  release(corners, mask);
  return list;
}
function flow(g, h, list, grid = false, wide = false) {
  if (!list.length) return [];
  let src = V.matFromArray(
    list.length,
    1,
    V.CV_32FC2,
    list.flatMap((q) => [q.x, q.y])
  );
  let dst = new V.Mat(),
    st = new V.Mat(),
    err = new V.Mat(),
    back = new V.Mat(),
    ok = new V.Mat(),
    rev = new V.Mat();
  let k = grid ? 13 : 21,
    sz = new V.Size(k, k),
    levels = wide ? 4 : 3;
  try {
    V.calcOpticalFlowPyrLK(g, h, src, dst, st, err, sz, levels);
    V.calcOpticalFlowPyrLK(h, g, dst, back, ok, rev, sz, levels);
    const result = [],
      xy = dst.data32F,
      z = back.data32F,
      v = st.data,
      r = ok.data,
      e = err.data32F;
    for (let i = 0; i < list.length; i++) {
      let q = list[i],
        x = xy[2 * i],
        y = xy[2 * i + 1];
      if (
        v[i] &&
        r[i] &&
        e[i] < (grid ? 16 : 24) &&
        x > 4 &&
        x < W - 4 &&
        y > 4 &&
        y < H - 4 &&
        Math.hypot(z[2 * i] - q.x, z[2 * i + 1] - q.y) < (grid ? 0.72 : 1.15)
      ) {
        result.push({ ...q, x, y });
      }
    }
    return result;
  } finally {
    release(src, dst, st, err, back, ok, rev);
  }
}
function pnp(list) {
  let known = list.filter((q) => q.p);
  if (known.length < 10) return;
  let obj = V.matFromArray(
      known.length,
      1,
      V.CV_64FC3,
      known.flatMap((q) => q.p)
    ),
    im = V.matFromArray(
      known.length,
      1,
      V.CV_64FC2,
      known.flatMap((q) => [q.x, q.y])
    );
  let r = new V.Mat(),
    t = new V.Mat(),
    rot = new V.Mat(),
    idx = new V.Mat(),
    d = new V.Mat();
  try {
    let ok = V.solvePnPRansac(obj, im, K, d, r, t, false, 100, 2.6, 0.995, idx, V.SOLVEPNP_EPNP);
    if (!ok || idx.rows < Math.max(10, 0.45 * known.length)) return;
    V.Rodrigues(r, rot);
    let R = Array.from(rot.data64F),
      Q = tr(R),
      C = mul(mv(Q, t.data64F), -1);
    let T = { R, Q, C };
    let errors = known.map((q) => {
      let [x, y, z] = project(T, q.p);
      return z <= 0 ? 999 : Math.hypot(x - q.x, y - q.y);
    });
    if (med(errors) > 2.6 || !C.every(Number.isFinite)) return;
    return T;
  } finally {
    release(obj, im, r, t, rot, idx, d);
  }
}
function remember(g) {
  let keep = tracks.filter((q) => q.p);
  if (keep.length < 16) return;
  if (refs.length >= 14) refs.splice(1, 1)[0].g.delete();
  refs.push({ g: g.clone(), pose, list: keep });
  refAge = 0;
}
function recover(g) {
  let best = 0,
    result;
  let pool = [...refs].sort((a, b) => len(sub(a.pose.C, pose.C)) - len(sub(b.pose.C, pose.C)));
  if (refs.length && lost > 2) pool.unshift(refs[lost % refs.length]);
  for (let key of pool.slice(0, 3)) {
    let list = flow(key.g, g, key.list, false, true),
      T = pnp(list);
    if (T && list.length > best) {
      result = { list, T };
      best = list.length;
      if (best > 70) break;
    }
  }
  return result;
}
function dense(g, key) {
  const grid = [];
  for (let y = 9; y < H - 9; y += 7)
    for (let x = 9; x < W - 9; x += 7) grid.push({ x, y, ox: x, oy: y });
  const a = flow(key.g, g, grid, true, true),
    pts = [];
  for (let q of a) {
    const p = triang(key.pose, pose, ray(q.ox, q.oy), ray(q.x, q.y), 0.025, 1.12);
    if (p && len(sub(p, pose.C)) < scale * 5) {
      q.p = p;
      pts.push(q);
    }
  }
  const cells = new Map(pts.map((q) => [q.oy * W + q.ox, q]));
  const valid = pts.filter((q) => {
    const k = q.oy * W + q.ox,
      u = len(sub(q.p, pose.C));
    let n = 0;
    for (let i of [-7, 0, 7])
      for (let j of [-7, 0, 7]) {
        if (i || j) {
          let b = cells.get(k + i * W + j);
          if (b && len(sub(b.p, q.p)) < u * 0.11) n++;
        }
      }
    return n >= 2;
  });
  // Densify only triangles with a short, depth-consistent baseline between neighbors.
  const out = [];
  for (let q of valid) {
    out.push(q);
    const k = q.oy * W + q.ox,
      u = len(sub(q.p, pose.C));
    for (let j of [7, 7 * W, 7 + 7 * W]) {
      let b = cells.get(k + j);
      if (!b || len(sub(b.p, q.p)) > u * 0.058) continue;
      out.push({ x: 0.5 * (q.x + b.x), y: 0.5 * (q.y + b.y), p: mul(add(q.p, b.p), 0.5) });
    }
  }
  return out;
}
let bootstrap;
function step(img) {
  const g = grayOf(img);
  frame++;
  refAge++;
  let cloud = [],
    status = 'tracking',
    recovered = false;
  if (!prev) {
    origin = { R: I, Q: I, C: zero };
    prev = g;
    bootstrap = { pose: origin, g: g.clone() };
    tracks = features(g, [], origin);
    return report('start', img, [], tracks);
  }
  let list = flow(prev, g, tracks);
  if (!pose) {
    if (list.length >= 34 && frame % 2 === 0) pose = initialize(list);
    if (!pose) {
      if (list.length < Math.max(34, tracks.length * 0.42) || frame % 70 === 0) {
        bootstrap.g.delete();
        bootstrap = { pose: origin, g: g.clone() };
        list = features(g, [], origin);
      }
      tracks = list;
      prev.delete();
      prev = g;
      return report(list.length < 34 ? 'texture' : 'start', img, [], list);
    }
    cloud = dense(g, bootstrap);
    bootstrap.g.delete();
    bootstrap = null;
    status = 'init';
  } else {
    let T = pnp(list);
    if (T && (len(sub(T.C, pose.C)) > scale * 0.47 || dot(T.R.slice(6), pose.R.slice(6)) < 0.84))
      T = null;
    if (!T) {
      lost++;
      let match = lost % 2 === 1 ? recover(g) : null;
      if (!match) {
        g.delete();
        return report('lost', img, [], []);
      }
      T = match.T;
      list = match.list;
      recovered = true;
      status = 'recovered';
    }
    pose = T;
    lost = 0;
    if (frame % 12 === 0 && refs.length > 2) {
      let key = refs
        .filter(
          (k) =>
            len(sub(k.pose.C, pose.C)) < scale * 0.17 && dot(k.pose.R.slice(6), pose.R.slice(6)) > 0.94
        )
        .at(0);
      if (key && key !== refs.at(-1)) {
        let re = flow(key.g, g, key.list, false, true),
          aligned = pnp(re);
        if (aligned && re.length >= 30 && len(sub(aligned.C, pose.C)) < 0.09 * scale) {
          pose = aligned;
          list = re.concat(list.filter((q) => !q.p));
          status = 'recovered';
        }
      }
    }
    let key = refs.at(-1);
    if (key && refAge >= 3 && len(sub(pose.C, key.pose.C)) > 0.057 * scale) cloud = dense(g, key);
  }
  tracks = [];
  for (let q of list) {
    if (q.p) {
      let [x, y, z] = project(pose, q.p);
      if (z > 0 && Math.hypot(x - q.x, y - q.y) < 2.8) tracks.push(q);
    } else {
      if (len(sub(q.A.C, pose.C)) > 0.035 * scale) {
        let p = triang(q.A, pose, q.r, ray(q.x, q.y), 0.032, 1.2);
        if (p && len(sub(p, pose.C)) < scale * 5) q.p = p;
      }
      tracks.push(q);
    }
  }
  if (tracks.length < 340 || frame % 5 === 0) features(g, tracks, pose);
  if (!refs.length || cloud.length || recovered || refAge > 27) remember(g);
  prev.delete();
  prev = g;
  return report(status, img, cloud, tracks);
}
function report(status, bytes, cloud, list) {
  let known = list.filter((q) => q.p),
    points = [];
  for (let q of known.concat(cloud)) {
    let i = 4 * (Math.round(q.y) * W + Math.round(q.x));
    points.push([q.x / W, q.y / H, ...q.p, bytes[i], bytes[i + 1], bytes[i + 2]]);
  }
  let good = pose && status !== 'lost';
  return {
    status,
    frame,
    count: list.length,
    known: known.length,
    points,
    pose: good ? pose : null,
    uv: list.slice(0, 260).map((p) => [p.x / W, p.y / H, !!p.p]),
  };
}
function start(config) {
  W = config.w;
  H = config.h;
  F = config.f;
  scale = config.scale || 1;
  K = V.matFromArray(3, 3, V.CV_64F, [F, 0, W / 2, 0, F, H / 2, 0, 0, 1]);
}

// One worker per capture. Keep the classic-worker build of OpenCV outside the UI bundle.
self.onmessage = async ({ data }) => {
  try {
    if (data.cvUrl) {
      importScripts(data.cvUrl);
      V = await self.cv;
      start(data);
      postMessage({ ready: true });
    } else {
      const { status, points, pose, known } = step(new Uint8ClampedArray(data));
      postMessage({ status, points, pose, known });
    }
  } catch (err) {
    postMessage({ error: String(err?.message || err) });
  }
};
