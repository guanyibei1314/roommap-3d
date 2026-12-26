'use strict';
const headings = [
    '正面',
    '右侧',
    '背面',
    '左侧',
    '右前 45°',
    '左前 45°',
    '右后 45°',
    '左后 45°',
    '正上方',
  ],
  angles = [0, 90, 180, -90, 45, -45, 135, -135, 0];

const rad = Math.PI / 180;
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale3 = (a, n) => a.map((x) => x * n),
  cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  plus = (a, b) => a.map((x, i) => x + b[i]);
function normals(p, ix) {
  let n = new Float32Array(p.length);
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3,
      b = ix[i + 1] * 3,
      c = ix[i + 2] * 3,
      x = p[b] - p[a],
      y = p[b + 1] - p[a + 1],
      z = p[b + 2] - p[a + 2],
      u = p[c] - p[a],
      v = p[c + 1] - p[a + 1],
      w = p[c + 2] - p[a + 2];
    for (let k of [a, b, c]) {
      n[k] += y * w - z * v;
      n[k + 1] += z * u - x * w;
      n[k + 2] += x * v - y * u;
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    let f = Math.hypot(n[i], n[i + 1], n[i + 2]);
    if (!f) n[i + 1] = 1;
    else for (let j = 0; j < 3; j++) n[i + j] /= f;
  }
  return n;
}
function takeMask(c) {
  const w = c.width,
    h = c.height,
    rgba = c.getContext('2d').getImageData(0, 0, w, h).data,
    border = [];
  for (let y = 0; y < h; y += 2)
    for (let x = 0; x < w; x += 2)
      if (Math.min(x, y, w - 1 - x, h - 1 - y) < 5) border.push(4 * (x + y * w));
  const bg = [0, 1, 2, 3].map(
    (k) => border.map((i) => rgba[i + k]).sort((a, b) => a - b)[border.length >> 1]
  );
  const a = { c, w, h, rgba, bg, mask: new Uint8Array(w * h), tol: 48, fill: true };
  separate(a);
  return a;
}
function separate({ w, h, rgba, bg, mask, tol, fill }) {
  let seen = new Uint8Array(w * h),
    q = new Int32Array(w * h),
    size = 0;
  function flood(n, target) {
    for (let j = 0; j < n; j++) {
      const k = q[j],
        x = k % w;
      for (let t of [x ? k - 1 : -1, x < w - 1 ? k + 1 : -1, k - w, k + w])
        if (seen[t] === target && !mask[t]) {
          seen[t] = 1 - target;
          q[n++] = t;
        }
    }
    return n;
  }
  mask.fill(0);
  for (let i = 0; i < w * h; i++) {
    let d = 0;
    for (let j = 0; j < 3; j++) d += (rgba[i * 4 + j] - bg[j]) ** 2;
    seen[i] = rgba[i * 4 + 3] > 100 && (d > tol * tol || rgba[i * 4 + 3] > bg[3]);
  }
  for (let i = 0; i < w * h; i++)
    if (seen[i]) {
      seen[i] = 0;
      q[0] = i;
      let n = flood(1, 1);
      if (n > size) {
        size = n;
        mask.fill(0);
        for (let j = 0; j < n; j++) mask[q[j]] = 1;
      }
    }
  if (fill) {
    let n = 0;
    for (let i = 0; i < w * h; i++)
      if (!mask[i] && (i < w || i >= w * (h - 1) || !((i + 1) % w) || !(i % w))) {
        q[n++] = i;
        seen[i] = 1;
      }
    flood(n, 0);
    for (let i = 0; i < w * h; i++) if (!seen[i]) mask[i] = 1;
  }
}
function validMask(a) {
  let l = a.w,
    r = -1,
    t = a.h,
    b = -1,
    n = 0;
  a.mask.forEach((v, i) => {
    if (v) {
      let x = i % a.w,
        y = Math.floor(i / a.w);
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
      n++;
    }
  });
  Object.assign(a, { cx: (l + r) / 2, cy: (t + b) / 2, width: r - l + 1, height: b - t + 1 });
  return Math.min(a.width, a.height) >= 12 && n > 100 && n < a.mask.length * 0.965;
}
function paintMask(a, c) {
  c.width = a.w;
  c.height = a.h;
  const g = c.getContext('2d'),
    img = g.createImageData(a.w, a.h),
    p = img.data;
  p.set(a.rgba);
  for (let i = 0; i < a.mask.length; i++) {
    let j = 4 * i;
    if (!a.mask[i]) {
      p[j] *= 0.12;
      p[j + 1] = p[j + 1] * 0.16 + 19;
      p[j + 2] = p[j + 2] * 0.2 + 38;
      p[j + 3] = 255;
    } else if (!a.mask[i - 1] || !a.mask[i + 1] || !a.mask[i - a.w] || !a.mask[i + a.w]) {
      p[j] = 75;
      p[j + 1] = 255;
      p[j + 2] = 200;
    }
  }
  g.putImageData(img, 0, 0);
}
// A two-cell empty border surrounds the occupied lattice in every direction.
// A separable binomial filter estimates the fraction occupied near each edge.
// Each pass has gain 16, so the final range is 0..4096 and fits in 16 bits.
function surfaceDensity(field, nx, stride, scratch) {
  let src = field;
  for (const [pass, step] of [1, nx, stride].entries()) {
    const dst = new Uint16Array(scratch, (pass % 2) * field.length * 2, field.length);
    for (let i = 0; i < field.length; i++) {
      dst[i] = (src[i - 2 * step] ?? 0) + 4 * (src[i - step] ?? 0) + 6 * src[i]
        + 4 * (src[i + step] ?? 0) + (src[i + 2 * step] ?? 0);
    }
    src = dst;
  }
  return src;
}
// Intersect silhouettes on an orthographic voxel lattice.
function buildVolume(views, roundSides = false, fine = false) {
  if (!views[0] || !views[1] || views.some((a) => a && !validMask(a)))
    throw Error('请先检查正面、右侧和各角度的轮廓');

  const width = views[0].width / views[0].height,
    depth = views[1].width / views[1].height;
  const big = Math.max(1, width, depth),
    sx = width / big,
    sy = 1 / big,
    sz = depth / big;
  const grid = fine ? 112 : 82,
    nx = 5 + Math.ceil(sx * grid),
    ny = 5 + Math.ceil(sy * grid),
    nz = 5 + Math.ceil(sz * grid),
    stride = nx * ny;
  const field = new Uint8Array(stride * nz),
    cameras = [];
  views.forEach((a, i) => {
    if (!a) return;
    const co = Math.cos(angles[i] * rad),
      si = Math.sin(angles[i] * rad),
      top = i === 8,
      scale = i < 4 ? a.width / (i % 2 ? sz : sx) : a.height / sy;
    cameras.push({
      a,
      dir: top ? [0, 1, 0] : [si, 0, co],
      x: top ? a.width / sx : co * scale,
      z: top ? 0 : -si * scale,
      y: top ? 0 : -a.height / sy,
      t: top ? a.height / sz : 0,
    });
  });
  const coord = (p, n) => (p - (n - 1) / 2) / grid;
  function project(b, x, y, z) {
    let u = Math.round(b.a.cx + x * b.x + z * b.z);
    return u < 0 || u >= b.a.w ? -1 : u + Math.round(b.a.cy + y * b.y + z * b.t) * b.a.w;
  }
  function section(a, y, s) {
    const k = Math.round(a.cy - (y * a.height) / sy) * a.w;
    let l = 0,
      r = a.w - 1;
    while (l < a.w && !a.mask[k + l]) l++;
    while (r >= 0 && !a.mask[k + r]) r--;
    return [((l + r - 2 * a.cx) * 0.5 * s) / a.width, (Math.max(1, r - l + 1) * 0.5 * s) / a.width];
  }
  const sections = new Array(ny);
  for (let j = 2; j < ny - 2; j++) {
    let y = coord(j, ny),
      [cx, rx] = section(views[0], y, sx),
      [cz, rz] = section(views[1], y, sz);
    if (roundSides) sections[j] = { cx, rx, cz, rz };
    for (let k = 2; k < nz - 2; k++)
      for (let i = 2; i < nx - 2; i++) {
        const x = coord(i, nx),
          z = coord(k, nz);
        if (roundSides && ((x - cx) / rx) ** 2 + ((z + cz) / rz) ** 2 > 1) continue;
        if (cameras.every((b) => b.a.mask[project(b, x, y, z)])) field[i + j * nx + k * stride] = 1;
      }
  }
  const queue = new Int32Array(field.length),
    inc = [1, -1, nx, -nx, stride, -stride];
  let largest = [];
  for (let i = 0; i < field.length; i++)
    if (field[i]) {
      let n = 1;
      queue[0] = i;
      field[i] = 0;
      for (let j = 0; j < n; j++)
        for (let delta of inc) {
          let m = queue[j] + delta;
          if (field[m]) {
            field[m] = 0;
            queue[n++] = m;
          }
        }
      if (n > largest.length) largest = queue.slice(0, n);
    }
  if (largest.length < 100) throw Error('轮廓重叠不足，请检查方向和亮区');
  for (let i of largest) field[i] = 1;
  // Reuse the completed flood-fill queue without retaining two extra volumes.
  const density = surfaceDensity(field, nx, stride, queue.buffer);
  const pos = [],
    ix = [],
    edges = new Map();
  function point(i) {
    return [coord(i % nx, nx), coord(Math.floor(i / nx) % ny, ny), coord(Math.floor(i / stride), nz)];
  }
  function radialOffset(i, v) {
    const section = sections[Math.floor(i / nx) % ny];
    if (!section) return NaN;
    const { cx, rx, cz, rz } = section;
    return (1 - Math.hypot((v[0] - cx) / rx, (v[2] + cz) / rz)) * Math.min(rx, rz);
  }
  function edge(a, b) {
    const key = Math.min(a, b) * field.length + Math.max(a, b);
    if (edges.has(key)) return edges.get(key);
    let n = pos.length / 3;
    // Keep the binary crossing topology, including thin parts. Only adjust
    // positions along crossed edges, keeping adjacent vertices distinct.
    const da = Math.max(100, field[a] ? density[a] - 2048 : 2048 - density[a]);
    const db = Math.max(100, field[b] ? density[b] - 2048 : 2048 - density[b]);
    const pa = point(a), pb = point(b);
    let t = da / (da + db);
    if (roundSides) {
      // Use the measured elliptical section only when it actually clips the
      // edge. Other views can still cut away parts of that section.
      const ra = radialOffset(a, pa), rb = radialOffset(b, pb);
      if (ra !== rb && (field[a] ? ra >= 0 && rb <= 0 : rb >= 0 && ra <= 0)) {
        t = Math.max(0.03, Math.min(0.97, ra / (ra - rb)));
      }
    }
    pos.push(...plus(scale3(pa, 1 - t), scale3(pb, t)));
    edges.set(key, n);
    return n;
  }
  function face(a, b, c, d) {
    let p = pos.slice(a * 3, a * 3 + 3),
      u = minus(pos.slice(b * 3, b * 3 + 3), p),
      v = minus(pos.slice(c * 3, c * 3 + 3), p);
    if (dot3(cross3(u, v), d) < 0) ix.push(a, c, b);
    else ix.push(a, b, c);
  }
  // Marching tetrahedra with consistent shared diagonals.
  const ring = [1, 1 + nx, nx, nx + stride, stride, stride + 1],
    diag = 1 + nx + stride;
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        let m = k * stride + j * nx + i;
        if (field[m] === field[m + diag] && ring.every((r) => field[m + r] === field[m])) continue;
        for (let l = 0; l < 6; l++) {
          let ins = [],
            out = [];
          for (let u of [m, m + ring[l], m + ring[(l + 1) % 6], m + diag])
            (field[u] ? ins : out).push(u);
          if (!ins.length || !out.length) continue;
          let dir = minus(point(out[0]), point(ins[0]));
          if (ins.length === 3) [ins, out] = [out, ins];
          let [a, b] = ins,
            [c, d, e] = out;
          if (ins.length === 1) face(edge(a, c), edge(a, d), edge(a, e), dir);
          else {
            face(edge(a, c), edge(a, d), edge(b, d), dir);
            face(edge(a, c), edge(b, d), edge(b, c), dir);
          }
        }
      }
  let p = new Float32Array(pos),
    indices = new Uint32Array(ix),
    sum = new Float32Array(p.length),
    degree = new Uint16Array(p.length / 3);
  for (let a of indices) degree[a]++;
  for (let iter = 0; iter < 10; iter++) {
    sum.fill(0);
    for (let j = 0; j < ix.length; j += 3)
      for (let k = 0; k < 3; k++) {
        let a = ix[j + k] * 3,
          b = ix[j + ((k + 1) % 3)] * 3;
        for (let n = 0; n < 3; n++) sum[a + n] += p[b + n];
      }
    for (let j = 0; j < p.length; j++) p[j] = 0.4 * p[j] + (0.6 * sum[j]) / degree[(j / 3) | 0];
  }
  // Orthographic visibility maps reject colour samples hidden behind another
  // surface in the same view (for example the far side of a handle).
  const visibleDepth=cameras.map(b=>{
    const nearest=new Float32Array(b.a.w*b.a.h).fill(-Infinity);
    for(let i=0;i<p.length;i+=3){
      const k=project(b,p[i],p[i+1],p[i+2]);
      if(!b.a.mask[k])continue;
      nearest[k]=Math.max(nearest[k],p[i]*b.dir[0]+p[i+1]*b.dir[1]+p[i+2]*b.dir[2]);
    }
    return nearest;
  });
  let normal = normals(p, indices),
    rgb = new Uint8Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    let weight = 0,
      c = [0, 0, 0],
      n = normal.subarray(i, i + 3);
    for (let j = 0; j < cameras.length; j++) {
      const b = cameras[j], a = b.a;
      const u = a.cx + p[i] * b.x + p[i + 2] * b.z;
      const v = a.cy + p[i + 1] * b.y + p[i + 2] * b.t;
      const x = Math.floor(u), y = Math.floor(v);
      const depth = p[i] * b.dir[0] + p[i + 1] * b.dir[1] + p[i + 2] * b.dir[2];
      const viewWeight = 0.001 + Math.max(0, dot3(n, b.dir)) ** 4;
      // Blend subpixel colour without sampling background or occluded texels.
      for (let dy = 0; dy <= 1; dy++) for (let dx = 0; dx <= 1; dx++) {
        if (x + dx < 0 || x + dx >= a.w || y + dy < 0 || y + dy >= a.h) continue;
        const k = x + dx + (y + dy) * a.w;
        if (!a.mask[k] || visibleDepth[j][k] - depth > 2 / grid) continue;
        const w = viewWeight * (dx ? u - x : 1 - (u - x)) * (dy ? v - y : 1 - (v - y));
        for (let ch = 0; ch < 3; ch++) c[ch] += w * a.rgba[4 * k + ch];
        weight += w;
      }
    }
    for (let j = 0; j < 3; j++) rgb[i + j] = weight ? Math.round(c[j] / weight) : 174;
  }
  return { p, ix: indices, rgb };
}
function bottleView(ang) {
  const c = document.createElement('canvas');
  c.width = 380;
  c.height = 520;
  c.dataset.demo = '1';
  let g = c.getContext('2d'),
    image = g.createImageData(380, 520);
  for (let i = 0; i < image.data.length; i += 4) {
    image.data[i] = 244;
    image.data[i + 1] = 247;
    image.data[i + 2] = 250;
    image.data[i + 3] = 255;
  }
  const profile = [
    [0, 68],
    [4, 75],
    [12, 78],
    [38, 78],
    [40, 74],
    [44, 75],
    [48, 78],
    [64, 78],
    [67, 75],
    [69, 68],
    [72, 67],
    [78, 67],
    [81, 76],
    [85, 78],
    [93, 80],
    [97, 85],
    [107, 95],
    [121, 109],
    [138, 116],
    [151, 118],
    [378, 118],
    [391, 116],
    [404, 112],
    [411, 105],
    [414, 96],
    [421, 96],
    [424, 86],
  ];
  for (let y = 0; y < 424; y++) {
    let k = profile.findIndex((a) => a[0] > y),
      [p, r] = profile[k - 1],
      [q, s] = profile[k],
      w = r + ((s - r) * (y - p)) / (q - p);
    let color =
      y < 68 || y > 411
        ? [36, 50, 63]
        : y < 81 || (y > 392 && y < 399)
          ? [162, 183, 191]
          : [246, 132, 45];
    for (let x = -Math.floor(w); x <= w; x++) {
      let t = x / w,
        theta = Math.asin(t) + ang * rad,
        light = 0.72 + 0.24 * Math.sqrt(1 - t * t) - 0.22 * t;
      if (y > 77 && y < 141) light += 0.13;
      if (y < 38 && y > 7) light += 0.13 * Math.cos(theta * 68);
      let spec = 33 * Math.exp(-((t + 0.41) ** 2) / 0.018) + 22 * Math.exp(-((t - 0.84) ** 2) / 0.004);
      let label =
        Math.cos(theta) > 0.6 &&
        ((y > 208 && y < 267 && Math.abs(Math.abs(Math.sin(theta) * 112) - (y - 208) * 0.7) < 7) ||
          (y > 261 && y < 270 && Math.abs(Math.sin(theta)) < 0.41));
      const o = 4 * (x + 190 + (y + 48) * 380);
      for (let ch = 0; ch < 3; ch++) image.data[o + ch] = (label ? 28 : color[ch]) * light + spec;
    }
  }
  g.putImageData(image, 0, 0);
  return c;
}

export { headings, angles, takeMask, separate, validMask, paintMask, buildVolume, bottleView };
