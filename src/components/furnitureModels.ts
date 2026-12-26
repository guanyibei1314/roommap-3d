import * as THREE from 'three';
import type { FittedObject3D, ObjectCategory } from '../types';

export type ModelRenderMode = 'realistic' | 'clay' | 'hybrid';

export type ExtendedFittedObject = FittedObject3D & {
  placement?: 'against_wall' | 'corner' | 'center' | 'on_surface' | 'on_wall';
  distanceM?: number;
};

export const CATEGORY_LABELS_ZH: Record<ObjectCategory, string> = {
  bed: '床铺',
  desk: '书桌',
  table: '桌子',
  nightstand: '床头柜',
  chair: '座椅',
  sofa: '沙发',
  wardrobe: '衣柜',
  cabinet: '矮柜',
  shelf: '书架',
  tv: '电视',
  monitor: '显示器',
  laptop: '笔记本',
  lamp: '灯具',
  plant: '绿植',
  ac: '空调',
  fridge: '冰箱',
  washer: '洗衣机',
  appliance: '家电',
  trash_bin: '垃圾桶',
  luggage: '行李箱',
  fan: '风扇',
  door: '房门',
  window: '窗户',
  small_item: '物品',
  building: '建筑',
  vehicle: '车辆',
  object: '目标',
};

/**
 * Clean perceptual Turbo-like colormap for height visualization.
 */
export function heightToTurbo(yNorm: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, yNorm));
  const stops: [number, [number, number, number]][] = [
    [0.0, [0.18, 0.28, 0.62]],
    [0.2, [0.11, 0.56, 0.85]],
    [0.42, [0.12, 0.78, 0.68]],
    [0.65, [0.58, 0.86, 0.34]],
    [0.84, [0.96, 0.72, 0.22]],
    [1.0, [0.92, 0.34, 0.24]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t <= t1) {
      const f = (t - t0) / Math.max(1e-5, t1 - t0);
      return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f,
      ];
    }
  }
  return stops[stops.length - 1][1];
}

/**
 * Gentle contrast & shadow lift so real RGB furniture colors read crisply
 * against the deep-navy studio backdrop without clipping highlights.
 */
export function liftPointRgb(r: number, g: number, b: number): [number, number, number] {
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const sat = 1.16;
  const sr = luma + (r - luma) * sat;
  const sg = luma + (g - luma) * sat;
  const sb = luma + (b - luma) * sat;
  return [
    Math.min(1, Math.max(0.06, sr * 1.07 + 0.045)),
    Math.min(1, Math.max(0.06, sg * 1.07 + 0.045)),
    Math.min(1, Math.max(0.07, sb * 1.07 + 0.055)),
  ];
}

/**
 * Crisp anti-aliased circular disc texture for LiDAR-style point rendering.
 */
export function createPointDiscTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
  grad.addColorStop(0.0, 'rgba(255,255,255,1.0)');
  grad.addColorStop(0.7, 'rgba(252,253,255,0.98)');
  grad.addColorStop(0.86, 'rgba(240,246,252,0.85)');
  grad.addColorStop(0.96, 'rgba(225,236,248,0.18)');
  grad.addColorStop(1.0, 'rgba(225,236,248,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData = { shared: true };
  return tex;
}

/**
 * Soft rounded ambient-occlusion contact shadow placed beneath every object.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const grad = ctx.createRadialGradient(c, c, size * 0.08, c, c, size * 0.5);
  grad.addColorStop(0.0, 'rgba(15, 23, 42, 0.78)');
  grad.addColorStop(0.5, 'rgba(15, 23, 42, 0.45)');
  grad.addColorStop(0.78, 'rgba(15, 23, 42, 0.16)');
  grad.addColorStop(1.0, 'rgba(15, 23, 42, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.userData = { shared: true };
  return tex;
}

/**
 * Refined light architectural oak-plank texture with baked perimeter Ambient Occlusion
 * for realistic floor scale and spatial depth.
 */
export function createArchitecturalFloorTexture(realistic: boolean): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  if (realistic) {
    ctx.fillStyle = '#e7dfd3';
    ctx.fillRect(0, 0, size, size);
    const plankH = 32;
    const tones = ['#ebe3d7', '#e3d9ca', '#efe8dd', '#dfd4c4', '#e8dfd1'];
    for (let row = 0; row < size / plankH; row++) {
      const y = row * plankH;
      const offset = ((row * 173) % 192) - 96;
      for (let col = -1; col < 4; col++) {
        const x = col * 192 + offset;
        ctx.fillStyle = tones[(row * 5 + col + 12) % tones.length];
        ctx.fillRect(x, y, 190, plankH - 1);
        ctx.fillStyle = 'rgba(120, 92, 64, 0.05)';
        ctx.fillRect(x + 4, y + 8, 182, 2);
        ctx.fillRect(x + 8, y + 20, 174, 1.5);
        ctx.strokeStyle = 'rgba(100, 82, 62, 0.16)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x, y, 190, plankH - 1);
      }
    }
  } else {
    ctx.fillStyle = '#f4f5f7';
    ctx.fillRect(0, 0, size, size);
  }

  // Baked soft perimeter wall-floor Ambient Occlusion vignette for instant 3D room depth
  const edge = 58;
  const topG = ctx.createLinearGradient(0, 0, 0, edge);
  topG.addColorStop(0, 'rgba(30, 41, 59, 0.22)');
  topG.addColorStop(1, 'rgba(30, 41, 59, 0)');
  ctx.fillStyle = topG;
  ctx.fillRect(0, 0, size, edge);

  const botG = ctx.createLinearGradient(0, size, 0, size - edge);
  botG.addColorStop(0, 'rgba(30, 41, 59, 0.22)');
  botG.addColorStop(1, 'rgba(30, 41, 59, 0)');
  ctx.fillStyle = botG;
  ctx.fillRect(0, size - edge, size, edge);

  const leftG = ctx.createLinearGradient(0, 0, edge, 0);
  leftG.addColorStop(0, 'rgba(30, 41, 59, 0.22)');
  leftG.addColorStop(1, 'rgba(30, 41, 59, 0)');
  ctx.fillStyle = leftG;
  ctx.fillRect(0, 0, edge, size);

  const rightG = ctx.createLinearGradient(size, 0, size - edge, 0);
  rightG.addColorStop(0, 'rgba(30, 41, 59, 0.22)');
  rightG.addColorStop(1, 'rgba(30, 41, 59, 0)');
  ctx.fillStyle = rightG;
  ctx.fillRect(size - edge, 0, edge, size);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData = { shared: true };
  return tex;
}

/**
 * Baked architectural wall Ambient Occlusion gradient (subtle corner + baseboard + cornice shading)
 * so every wall plane pops in 3D instead of blending into flat white.
 */
export function createWallAoTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;

  const vert = ctx.createLinearGradient(0, 0, 0, h);
  vert.addColorStop(0.0, '#e5eaf1');
  vert.addColorStop(0.1, '#f7f8fa');
  vert.addColorStop(0.84, '#f3f5f8');
  vert.addColorStop(1.0, '#dce2eb');
  ctx.fillStyle = vert;
  ctx.fillRect(0, 0, w, h);

  // Subtle corner shading on left & right edges
  const left = ctx.createLinearGradient(0, 0, 32, 0);
  left.addColorStop(0, 'rgba(30, 41, 59, 0.14)');
  left.addColorStop(1, 'rgba(30, 41, 59, 0)');
  ctx.fillStyle = left;
  ctx.fillRect(0, 0, 32, h);

  const right = ctx.createLinearGradient(w, 0, w - 32, 0);
  right.addColorStop(0, 'rgba(30, 41, 59, 0.14)');
  right.addColorStop(1, 'rgba(30, 41, 59, 0)');
  ctx.fillStyle = right;
  ctx.fillRect(w - 32, 0, 32, h);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData = { shared: true };
  return tex;
}

export function buildScanFrustum(color: number, range = 1.15, opacity = 0.65): THREE.Group {
  const g = new THREE.Group();
  const hw = range * 0.42;
  const hh = range * 0.3;
  const z = -range;
  const verts = new Float32Array([
    0, 0, 0, -hw, hh, z,
    0, 0, 0, hw, hh, z,
    0, 0, 0, hw, -hh, z,
    0, 0, 0, -hw, -hh, z,
    -hw, hh, z, hw, hh, z,
    hw, hh, z, hw, -hh, z,
    hw, -hh, z, -hw, -hh, z,
    -hw, -hh, z, -hw, hh, z,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
  g.add(new THREE.LineSegments(geo, mat));
  return g;
}

export function buildScannerAvatar(): THREE.Group {
  const g = new THREE.Group();

  const outerRing = new THREE.Mesh(
    new THREE.RingGeometry(0.15, 0.21, 32),
    new THREE.MeshBasicMaterial({
      color: 0x2563eb,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    })
  );
  outerRing.rotation.x = -Math.PI / 2;
  outerRing.position.y = 0.016;
  g.add(outerRing);

  const innerDisc = new THREE.Mesh(
    new THREE.CircleGeometry(0.12, 24),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    })
  );
  innerDisc.rotation.x = -Math.PI / 2;
  innerDisc.position.y = 0.015;
  g.add(innerDisc);

  const arrow = new THREE.Mesh(
    new THREE.ConeGeometry(0.075, 0.2, 4),
    new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.3,
      roughness: 0.35,
      transparent: true,
      opacity: 0.9,
    })
  );
  arrow.rotation.x = -Math.PI / 2;
  arrow.position.set(0, 0.06, -0.18);
  g.add(arrow);

  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(0.045, 14, 14),
    new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.35,
      roughness: 0.3,
    })
  );
  dot.position.y = 0.055;
  g.add(dot);

  return g;
}

function harmonizeScannedColor(hex: string | undefined, fallbackHex: number, blendFallback = 0.22): THREE.Color {
  const fb = new THREE.Color(fallbackHex);
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return fb;
  const col = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  col.getHSL(hsl);
  // Prevent overly crushed darks or overblown neon while preserving real scanned hue
  hsl.l = Math.max(0.16, Math.min(0.86, hsl.l));
  hsl.s = Math.min(0.75, hsl.s);
  col.setHSL(hsl.h, hsl.s, hsl.l);
  if (blendFallback > 0) col.lerp(fb, blendFallback);
  return col;
}

/** Scooters, motorcycles and bicycles, told from cars by name or by how narrow and short they are. */
function isTwoWheeler({ name, size: [w, , d] }: FittedObject3D): boolean {
  if (/电动车|电瓶车|电单车|摩托|自行车|单车|踏板|两轮/.test(name)) return !/电动汽车|三轮|四轮/.test(name);
  return Math.min(w, d) < 1.1 && Math.max(w, d) < 2.6;
}

/**
 * Builds rich, realistic 24-category architectural 3D models scaled to measured dimensions
 * and tinted with the object's REAL scanned colors in `realistic` mode, clean maquette in `clay` mode,
 * or translucent wireframe-fused shells in `hybrid` mode.
 */
export function buildParametricFurniture(
  obj: ExtendedFittedObject,
  isSelected: boolean,
  contactShadowTex: THREE.CanvasTexture | null,
  renderMode: ModelRenderMode = 'realistic'
): THREE.Group {
  const group = new THREE.Group();
  const [w, h, d] = obj.size;
  const isRealistic = renderMode === 'realistic';
  const isHybrid = renderMode === 'hybrid';
  const opacity = isHybrid ? (isSelected ? 0.58 : 0.36) : 1.0;

  const primaryCol = isSelected
    ? new THREE.Color(0x93c5fd)
    : isRealistic
      ? harmonizeScannedColor(obj.primaryColor, 0xf2eee7, 0.16)
      : new THREE.Color(0xfaf9f5);
  const accentCol = isSelected
    ? new THREE.Color(0x60a5fa)
    : isRealistic
      ? harmonizeScannedColor(obj.accentColor || obj.primaryColor, 0xd8c3a5, 0.25)
      : new THREE.Color(0xdcc7ab);

  const makeMat = (color: THREE.Color | number, roughness = 0.62, metalness = 0.04, op = opacity) =>
    new THREE.MeshStandardMaterial({
      color,
      roughness,
      metalness,
      transparent: op < 0.99,
      opacity: op,
      depthWrite: op >= 0.9,
    });

  const bodyMat = makeMat(primaryCol, 0.64, 0.03);
  const ivoryMat = makeMat(isSelected ? 0xdbeafe : 0xfaf9f5, 0.62, 0.03);
  const oakMat = makeMat(isSelected ? 0x93c5fd : isRealistic ? harmonizeScannedColor(obj.primaryColor, 0xcfa97e, 0.38) : 0xdcc7ab, 0.56, 0.04);
  const slateMat = makeMat(isSelected ? 0x60a5fa : isRealistic ? accentCol : 0xcad3df, 0.58, 0.05);
  const charcoalMat = makeMat(isSelected ? 0x1d4ed8 : 0x334155, 0.42, 0.16);
  const metalMat = makeMat(isSelected ? 0x3b82f6 : 0x94a3b8, 0.32, 0.45);
  const edgeMat = new THREE.LineBasicMaterial({
    color: isSelected ? 0x2563eb : isHybrid ? 0x38bdf8 : 0x64748b,
    transparent: true,
    opacity: isSelected ? 0.95 : isHybrid ? 0.72 : 0.32,
  });

  const addBox = (
    bw: number,
    bh: number,
    bd: number,
    px: number,
    py: number,
    pz: number,
    m: THREE.Material = bodyMat,
    rx = 0,
    withEdges = true
  ) => {
    const geo = new THREE.BoxGeometry(bw, bh, bd);
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(px, py, pz);
    mesh.rotation.x = rx;
    mesh.castShadow = !isHybrid;
    mesh.receiveShadow = true;
    mesh.userData = { objectId: obj.id };
    if (withEdges) {
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat));
    }
    group.add(mesh);
    return mesh;
  };

  // Grounded AO contact shadow beneath floor & tabletop objects (never under wall-mounted openings)
  if (contactShadowTex && obj.supportSurface !== 'wall') {
    const shadowGeo = new THREE.PlaneGeometry(w * 1.24, d * 1.24);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      opacity: isHybrid ? 0.16 : obj.supportSurface === 'tabletop' ? 0.22 : 0.34,
      depthWrite: false,
    });
    const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
    shadowPlane.rotation.x = -Math.PI / 2;
    shadowPlane.position.y = 0.005;
    group.add(shadowPlane);
  }

  if (obj.category === 'bed') {
    const frameH = h * 0.36;
    const matH = h * 0.36;
    addBox(w * 0.94, frameH * 0.32, d * 0.94, 0, frameH * 0.16, 0, charcoalMat, 0, false);
    addBox(w, frameH * 0.72, d, 0, frameH * 0.64, 0, oakMat);
    addBox(w * 0.94, matH, d * 0.92, 0, frameH + matH * 0.5, d * 0.02, ivoryMat);
    const duvetMat = makeMat(isSelected ? 0x60a5fa : isRealistic ? primaryCol : 0x94a3b8, 0.78, 0.02);
    addBox(w * 0.98, matH * 0.58, d * 0.58, 0, frameH + matH * 0.78, d * 0.19, duvetMat);
    const hbH = Math.max(0.95, h * 1.65);
    addBox(w * 1.02, hbH, 0.09, 0, hbH / 2, -d / 2 + 0.045, oakMat);
    addBox(w * 0.94, hbH * 0.45, 0.035, 0, hbH * 0.68, -d / 2 + 0.1, slateMat);
    addBox(w * 0.36, 0.13, 0.34, -w * 0.23, frameH + matH + 0.06, -d / 2 + 0.32, ivoryMat, 0.24);
    addBox(w * 0.36, 0.13, 0.34, w * 0.23, frameH + matH + 0.06, -d / 2 + 0.32, ivoryMat, 0.24);
  } else if (obj.category === 'nightstand' || (obj.category === 'table' && w < 0.72 && d < 0.72)) {
    addBox(w * 0.9, 0.05, d * 0.88, 0, 0.025, 0, charcoalMat, 0, false);
    addBox(w * 0.96, h - 0.09, d * 0.94, 0, 0.05 + (h - 0.09) / 2, 0, bodyMat);
    addBox(w, 0.042, d, 0, h - 0.021, 0, oakMat);
    addBox(w * 0.84, (h - 0.16) * 0.44, 0.02, 0, h * 0.32, d * 0.47, slateMat);
    addBox(w * 0.84, (h - 0.16) * 0.44, 0.02, 0, h * 0.68, d * 0.47, slateMat);
    addBox(w * 0.24, 0.016, 0.026, 0, h * 0.32, d * 0.49, metalMat, 0, false);
    addBox(w * 0.24, 0.016, 0.026, 0, h * 0.68, d * 0.49, metalMat, 0, false);
  } else if (obj.category === 'desk' || obj.category === 'table') {
    const topT = 0.048;
    addBox(w, topT, d, 0, h - topT / 2, 0, oakMat);
    addBox(w * 0.92, 0.032, d * 0.84, 0, h - topT - 0.016, 0, charcoalMat, 0, false);
    const legW = 0.042;
    const legH = h - topT;
    const ox = w / 2 - 0.07;
    const oz = d / 2 - 0.07;
    addBox(legW, legH, legW, -ox, legH / 2, -oz, charcoalMat);
    addBox(legW, legH, legW, ox, legH / 2, -oz, charcoalMat);
    addBox(legW, legH, legW, -ox, legH / 2, oz, charcoalMat);
    addBox(legW, legH, legW, ox, legH / 2, oz, charcoalMat);
    if (obj.category === 'desk' && w >= 0.95) {
      const pedW = Math.min(0.42, w * 0.28);
      const pedH = legH * 0.86;
      const pedX = w / 2 - pedW / 2 - 0.05;
      addBox(pedW, pedH, d * 0.84, pedX, pedH / 2 + 0.04, 0, ivoryMat);
      for (let i = 0; i < 3; i++) {
        const dy = 0.08 + (i + 0.5) * ((pedH - 0.06) / 3);
        addBox(pedW * 0.86, pedH * 0.25, 0.018, pedX, dy, d * 0.43, slateMat, 0, false);
      }
    }
  } else if (obj.category === 'chair') {
    const seatH = h * 0.44;
    const cushionMat = isRealistic ? makeMat(harmonizeScannedColor(obj.primaryColor, 0x334155, 0.25), 0.65, 0.04) : charcoalMat;
    addBox(w * 0.78, 0.075, d * 0.76, 0, seatH, 0.02, cushionMat);
    addBox(w * 0.74, h * 0.48, 0.06, 0, seatH + h * 0.27, -d * 0.34, cushionMat, -0.14);
    addBox(w * 0.66, 0.09, 0.07, 0, seatH + h * 0.14, -d * 0.32, charcoalMat, -0.12, false);
    const armX = w * 0.42;
    addBox(0.045, 0.18, 0.045, -armX, seatH + 0.1, -0.02, charcoalMat, 0, false);
    addBox(0.045, 0.18, 0.045, armX, seatH + 0.1, -0.02, charcoalMat, 0, false);
    addBox(0.065, 0.032, d * 0.48, -armX, seatH + 0.2, 0.02, charcoalMat);
    addBox(0.065, 0.032, d * 0.48, armX, seatH + 0.2, 0.02, charcoalMat);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.042, seatH - 0.06, 12), metalMat);
    stem.position.y = (seatH - 0.06) / 2 + 0.05;
    stem.castShadow = !isHybrid;
    stem.userData = { objectId: obj.id };
    group.add(stem);
    const armLen = Math.min(w, d) * 0.42;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.032, armLen), charcoalMat);
      spoke.position.set(Math.sin(a) * (armLen * 0.5), 0.045, Math.cos(a) * (armLen * 0.5));
      spoke.rotation.y = a;
      spoke.userData = { objectId: obj.id };
      group.add(spoke);
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.024, 8), charcoalMat);
      wheel.position.set(Math.sin(a) * armLen, 0.024, Math.cos(a) * armLen);
      wheel.userData = { objectId: obj.id };
      group.add(wheel);
    }
  } else if (obj.category === 'sofa') {
    const legH = 0.08;
    const baseH = h * 0.22;
    const fabricMat = isRealistic ? makeMat(harmonizeScannedColor(obj.primaryColor, 0x94a3b8, 0.18), 0.82, 0.02) : slateMat;
    addBox(w, baseH, d * 0.96, 0, legH + baseH / 2, 0, fabricMat);
    const segs = w > 1.7 ? 3 : 2;
    const innerW = w * 0.78;
    const segW = innerW / segs - 0.025;
    for (let i = 0; i < segs; i++) {
      const sx = -innerW / 2 + (i + 0.5) * (innerW / segs);
      addBox(segW, h * 0.19, d * 0.72, sx, legH + baseH + h * 0.095, d * 0.08, bodyMat);
      addBox(segW, h * 0.44, d * 0.24, sx, legH + baseH + h * 0.34, -d * 0.32, fabricMat, -0.16);
    }
    addBox(w * 0.12, h * 0.5, d * 0.94, -w * 0.44, legH + h * 0.26, 0, fabricMat);
    addBox(w * 0.12, h * 0.5, d * 0.94, w * 0.44, legH + h * 0.26, 0, fabricMat);
    for (const lx of [-w * 0.44, w * 0.44]) {
      for (const lz of [-d * 0.38, d * 0.38]) {
        addBox(0.05, legH, 0.05, lx, legH / 2, lz, oakMat, 0, false);
      }
    }
  } else if (obj.category === 'wardrobe') {
    const plinthH = 0.09;
    addBox(w * 0.94, plinthH, d * 0.9, 0, plinthH / 2, -0.02, charcoalMat, 0, false);
    const bodyH = h - plinthH - 0.04;
    addBox(w, bodyH, d * 0.94, 0, plinthH + bodyH / 2, -0.02, bodyMat);
    addBox(w * 1.02, 0.04, d * 1.02, 0, h - 0.02, 0, oakMat);
    const doorW = w * 0.485;
    addBox(doorW, bodyH * 0.97, 0.03, -w * 0.252, plinthH + bodyH / 2, d * 0.47, bodyMat);
    addBox(doorW, bodyH * 0.97, 0.03, w * 0.252, plinthH + bodyH / 2, d * 0.47, bodyMat);
    addBox(0.018, 0.36, 0.025, -0.055, h * 0.52, d * 0.5, charcoalMat, 0, false);
    addBox(0.018, 0.36, 0.025, 0.055, h * 0.52, d * 0.5, charcoalMat, 0, false);
  } else if (obj.category === 'building') {
    addBox(w, h * 0.97, d, 0, h * 0.485, 0, bodyMat);
    addBox(w * 1.03, h * 0.03, d * 1.03, 0, h * 0.985, 0, slateMat);
    const floors = Math.max(1, Math.min(20, Math.round(h / 3)));
    const columns = Math.max(1, Math.min(12, Math.round(w / 3)));
    const pane = [(w / columns) * 0.5, (h / floors) * 0.42];
    for (let f = 0; f < floors; f++) {
      for (let c = 0; c < columns; c++) {
        const px = ((c + 0.5) / columns - 0.5) * w;
        addBox(pane[0], pane[1], 0.04, px, ((f + 0.52) / floors) * h * 0.97, d / 2, charcoalMat, 0, false);
      }
    }
  } else if (obj.category === 'vehicle' && isTwoWheeler(obj)) {
    const alongX = w >= d;
    const [long, wide] = alongX ? [w, d] : [d, w];
    const frame = new THREE.Group();
    frame.rotation.y = alongX ? 0 : Math.PI / 2;
    group.add(frame);
    const add = (geometry: THREE.BufferGeometry, x: number, y: number, m: THREE.Material, turn: [number, number, number] = [0, 0, 0]) => {
      const mesh = new THREE.Mesh(geometry, m);
      mesh.position.set(x * long, y * h, 0);
      mesh.rotation.set(...turn);
      mesh.castShadow = !isHybrid;
      mesh.userData = { objectId: obj.id };
      frame.add(mesh);
    };
    const body = Math.min(0.32, wide * 0.42);
    const tyre = Math.min(h * 0.24, long * 0.17);
    for (const x of [-0.5, 0.5]) {
      add(new THREE.TorusGeometry(tyre * 0.8, tyre * 0.2, 10, 28), x - Math.sign(x) * (tyre / long), tyre / h, charcoalMat);
    }
    add(new THREE.BoxGeometry(long * 0.36, h * 0.09, body), 0.06, 0.26, bodyMat);
    add(new THREE.BoxGeometry(long * 0.36, h * 0.3, body * 0.9), -0.24, 0.5, bodyMat);
    add(new THREE.BoxGeometry(long * 0.38, h * 0.08, body), -0.22, 0.69, charcoalMat);
    add(new THREE.BoxGeometry(long * 0.05, h * 0.6, body), 0.27, 0.54, bodyMat, [0, 0, 0.25]);
    add(new THREE.BoxGeometry(long * 0.08, h * 0.13, body * 0.8), 0.25, 0.87, slateMat);
    add(new THREE.CylinderGeometry(0.018, 0.018, wide * 0.96, 12), 0.22, 0.95, charcoalMat, [Math.PI / 2, 0, 0]);
  } else if (obj.category === 'vehicle') {
    // The longer side runs from bumper to bumper
    const alongX = w >= d;
    const [long, wide] = alongX ? [w, d] : [d, w];
    const part = (l: number, tall: number, across: number, x: number, y: number, m: THREE.Material) =>
      alongX ? addBox(l, tall, across, x, y, 0, m) : addBox(across, tall, l, 0, y, x, m);
    part(long, h * 0.42, wide, 0, h * 0.41, bodyMat);
    part(long * 0.52, h * 0.38, wide * 0.88, -long * 0.04, h * 0.81, slateMat);
    for (const x of [-0.31, 0.31]) {
      for (const side of [-0.42, 0.42]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(h * 0.21, h * 0.21, wide * 0.14, 20), charcoalMat);
        wheel.userData = { objectId: obj.id };
        if (alongX) {
          wheel.rotation.x = Math.PI / 2;
          wheel.position.set(x * long, h * 0.21, side * wide);
        } else {
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(side * wide, h * 0.21, x * long);
        }
        group.add(wheel);
      }
    }
  } else if (obj.category === 'cabinet') {
    // Low media console / shoe cabinet / sideboard
    const legH = 0.1;
    const cabH = Math.max(0.28, h - legH - 0.035);
    addBox(w, cabH, d * 0.95, 0, legH + cabH / 2, 0, bodyMat);
    addBox(w * 1.02, 0.036, d * 1.01, 0, h - 0.018, 0, oakMat);
    const doors = w > 1.1 ? 3 : 2;
    const dw = (w * 0.94) / doors - 0.02;
    for (let i = 0; i < doors; i++) {
      const dx = -w * 0.47 + (i + 0.5) * ((w * 0.94) / doors);
      addBox(dw, cabH * 0.86, 0.02, dx, legH + cabH / 2, d * 0.48, slateMat);
      addBox(dw * 0.32, 0.016, 0.024, dx, legH + cabH * 0.72, d * 0.5, metalMat, 0, false);
    }
    for (const lx of [-w * 0.44, w * 0.44]) {
      for (const lz of [-d * 0.38, d * 0.38]) {
        addBox(0.04, legH, 0.04, lx, legH / 2, lz, charcoalMat, 0, false);
      }
    }
  } else if (obj.category === 'shelf') {
    const sideT = 0.036;
    addBox(sideT, h, d, -w / 2 + sideT / 2, h / 2, 0, oakMat);
    addBox(sideT, h, d, w / 2 - sideT / 2, h / 2, 0, oakMat);
    addBox(w - sideT, h, 0.025, 0, h / 2, -d / 2 + 0.015, ivoryMat);
    const levels = 4;
    const bookColors = [0x64748b, 0xc28a68, 0x4f8a65, 0x3b82f6, 0x94a3b8];
    for (let i = 0; i <= levels; i++) {
      const ly = (i / levels) * (h - 0.04) + 0.02;
      addBox(w - sideT * 1.5, 0.032, d * 0.96, 0, ly, 0, oakMat);
      if (i < levels) {
        const shelfH = (h - 0.04) / levels;
        const innerW = w - sideT * 2.6;
        const bMat1 = makeMat(bookColors[i % bookColors.length], 0.72, 0.02);
        const bMat2 = makeMat(bookColors[(i + 2) % bookColors.length], 0.72, 0.02);
        addBox(innerW * 0.32, shelfH * 0.62, d * 0.58, -innerW * 0.28, ly + 0.016 + shelfH * 0.31, -0.02, bMat1, 0, false);
        addBox(innerW * 0.24, shelfH * 0.52, d * 0.54, innerW * 0.26, ly + 0.016 + shelfH * 0.26, -0.02, bMat2, 0, false);
      }
    }
  } else if (obj.category === 'monitor' || obj.category === 'tv') {
    const screenMat = new THREE.MeshStandardMaterial({
      color: isSelected ? 0x1d4ed8 : 0x0f172a,
      roughness: 0.16,
      metalness: 0.32,
      emissive: isSelected ? 0x1e3a8a : 0x1e293b,
      emissiveIntensity: 0.35,
      transparent: isHybrid,
      opacity: isHybrid ? 0.5 : 1,
    });
    const frameH = h * 0.74;
    addBox(w, frameH, 0.03, 0, h * 0.62, 0, charcoalMat);
    addBox(w * 0.95, frameH * 0.88, 0.008, 0, h * 0.635, 0.018, screenMat, 0, false);
    addBox(w, 0.022, 0.036, 0, h * 0.62 - frameH / 2, 0.004, metalMat, 0, false);
    addBox(0.055, h * 0.32, 0.04, 0, h * 0.22, -0.03, metalMat);
    addBox(w * 0.44, 0.02, Math.max(0.15, d * 0.9), 0, 0.01, -0.01, charcoalMat);
  } else if (obj.category === 'laptop') {
    const screenMat = makeMat(isSelected ? 0x2563eb : 0x1e293b, 0.2, 0.28);
    addBox(w, 0.016, d, 0, 0.008, 0, metalMat);
    addBox(w * 0.86, 0.004, d * 0.56, 0, 0.017, -d * 0.08, charcoalMat, 0, false);
    addBox(w, h * 0.88, 0.012, 0, h * 0.44, -d * 0.46, metalMat, -0.24);
    addBox(w * 0.92, h * 0.78, 0.006, 0, h * 0.44, -d * 0.45, screenMat, -0.24, false);
  } else if (obj.category === 'plant') {
    const potMat = makeMat(isSelected ? 0x60a5fa : 0xc4825c, 0.76, 0.02);
    const soilMat = makeMat(0x3f2e21, 0.95, 0);
    const leafDark = makeMat(isSelected ? 0x38bdf8 : 0x2f6e49, 0.66, 0.02);
    const leafLight = makeMat(isSelected ? 0x7dd3fc : 0x4e9a68, 0.64, 0.02);

    const potH = h * 0.34;
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.34, w * 0.24, potH, 16), potMat);
    pot.position.y = potH / 2;
    pot.castShadow = !isHybrid;
    pot.userData = { objectId: obj.id };
    group.add(pot);

    const rim = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.37, w * 0.35, 0.035, 16), potMat);
    rim.position.y = potH - 0.01;
    rim.userData = { objectId: obj.id };
    group.add(rim);

    const soil = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.31, w * 0.31, 0.015, 14), soilMat);
    soil.position.y = potH;
    group.add(soil);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.028, h * 0.34, 8), soilMat);
    trunk.position.y = potH + h * 0.16;
    group.add(trunk);

    const clusters: [number, number, number, number, boolean][] = [
      [0, h * 0.76, 0, w * 0.34, false],
      [-w * 0.22, h * 0.64, w * 0.14, w * 0.25, true],
      [w * 0.22, h * 0.68, -w * 0.12, w * 0.26, true],
      [w * 0.12, h * 0.56, w * 0.2, w * 0.22, false],
      [-w * 0.16, h * 0.72, -w * 0.18, w * 0.23, false],
    ];
    for (const [cx, cy, cz, rad, isLt] of clusters) {
      const puff = new THREE.Mesh(new THREE.DodecahedronGeometry(rad, 1), isLt ? leafLight : leafDark);
      puff.position.set(cx, cy, cz);
      puff.castShadow = !isHybrid;
      puff.userData = { objectId: obj.id };
      group.add(puff);
    }
  } else if (obj.category === 'lamp') {
    const shadeMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.28,
      roughness: 0.55,
      transparent: isHybrid,
      opacity,
    });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.36, w * 0.42, 0.032, 16), charcoalMat);
    base.position.y = 0.016;
    base.userData = { objectId: obj.id };
    group.add(base);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, h * 0.68, 10), metalMat);
    stem.position.y = h * 0.36;
    stem.userData = { objectId: obj.id };
    group.add(stem);
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.3, w * 0.5, h * 0.3, 18), shadeMat);
    shade.position.y = h * 0.8;
    shade.userData = { objectId: obj.id };
    group.add(shade);
  } else if (obj.category === 'ac') {
    // Wall-mounted split AC unit (or vertical tower AC if tall)
    const acWhite = makeMat(isSelected ? 0xdbeafe : 0xf8fafc, 0.38, 0.08);
    const ledMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    if (h > 1.1) {
      // Floor standing tower AC
      addBox(w, h, d, 0, h / 2, 0, acWhite);
      addBox(w * 0.68, h * 0.36, 0.02, 0, h * 0.72, d * 0.5, charcoalMat, 0, false);
      addBox(w * 0.24, 0.06, 0.022, 0, h * 0.46, d * 0.5, ledMat, 0, false);
    } else {
      // Wall-mounted split AC
      addBox(w, h, d, 0, h / 2, d * 0.2, acWhite);
      addBox(w * 0.9, h * 0.22, 0.02, 0, h * 0.22, d * 0.7, charcoalMat, 0.2, false);
      addBox(0.09, 0.028, 0.015, w * 0.3, h * 0.58, d * 0.71, ledMat, 0, false);
    }
  } else if (obj.category === 'fridge') {
    const fridgeMat = makeMat(isSelected ? 0x93c5fd : isRealistic ? harmonizeScannedColor(obj.primaryColor, 0xdce2ea, 0.35) : 0xe2e8f0, 0.3, 0.28);
    addBox(w, h, d, 0, h / 2, 0, fridgeMat);
    // Horizontal door seam (upper fridge / lower freezer) + vertical brushed handles
    addBox(w * 1.005, 0.014, 0.015, 0, h * 0.38, d * 0.5, charcoalMat, 0, false);
    addBox(0.024, h * 0.3, 0.032, -w * 0.4, h * 0.66, d * 0.51, metalMat, 0, false);
    addBox(0.024, h * 0.2, 0.032, -w * 0.4, h * 0.22, d * 0.51, metalMat, 0, false);
  } else if (obj.category === 'washer') {
    const washerMat = makeMat(isSelected ? 0xdbeafe : 0xf1f5f9, 0.36, 0.12);
    addBox(w, h, d, 0, h / 2, 0, washerMat);
    // Top control bar
    addBox(w * 0.96, h * 0.16, 0.02, 0, h * 0.9, d * 0.5, slateMat, 0, false);
    // Front drum porthole ring & dark glass
    const drumOuter = new THREE.Mesh(
      new THREE.CylinderGeometry(w * 0.32, w * 0.32, 0.04, 24),
      metalMat
    );
    drumOuter.rotation.x = Math.PI / 2;
    drumOuter.position.set(0, h * 0.46, d * 0.5);
    drumOuter.userData = { objectId: obj.id };
    group.add(drumOuter);
    const drumGlass = new THREE.Mesh(
      new THREE.CylinderGeometry(w * 0.24, w * 0.24, 0.045, 24),
      charcoalMat
    );
    drumGlass.rotation.x = Math.PI / 2;
    drumGlass.position.set(0, h * 0.46, d * 0.505);
    drumGlass.userData = { objectId: obj.id };
    group.add(drumGlass);
  } else if (obj.category === 'trash_bin') {
    const binMat = isRealistic ? bodyMat : slateMat;
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.46, w * 0.36, h, 18), binMat);
    cyl.position.y = h / 2;
    cyl.castShadow = !isHybrid;
    cyl.userData = { objectId: obj.id };
    group.add(cyl);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(w * 0.45, 0.015, 8, 20), charcoalMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = h;
    group.add(rim);
  } else if (obj.category === 'luggage') {
    const shellMat = isRealistic ? makeMat(harmonizeScannedColor(obj.primaryColor, 0x475569, 0.2), 0.38, 0.18) : slateMat;
    const bodyH = h * 0.84;
    addBox(w, bodyH, d, 0, 0.05 + bodyH / 2, 0, shellMat);
    // Ribbed accent lines
    addBox(w * 0.86, 0.018, d * 1.02, 0, 0.05 + bodyH * 0.35, 0, charcoalMat, 0, false);
    addBox(w * 0.86, 0.018, d * 1.02, 0, 0.05 + bodyH * 0.65, 0, charcoalMat, 0, false);
    // Telescoping handle
    addBox(0.018, h * 0.22, 0.018, -w * 0.2, bodyH + 0.12, 0, metalMat, 0, false);
    addBox(0.018, h * 0.22, 0.018, w * 0.2, bodyH + 0.12, 0, metalMat, 0, false);
    addBox(w * 0.44, 0.024, 0.028, 0, bodyH + 0.23, 0, charcoalMat, 0, false);
  } else if (obj.category === 'fan') {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.44, w * 0.48, 0.04, 18), ivoryMat);
    base.position.y = 0.02;
    base.userData = { objectId: obj.id };
    group.add(base);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, h * 0.72, 10), metalMat);
    pole.position.y = h * 0.38;
    pole.userData = { objectId: obj.id };
    group.add(pole);
    const cage = new THREE.Mesh(new THREE.TorusGeometry(w * 0.44, 0.016, 10, 24), metalMat);
    cage.position.set(0, h * 0.78, 0.02);
    cage.userData = { objectId: obj.id };
    group.add(cage);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.14, w * 0.14, 0.06, 14), charcoalMat);
    hub.rotation.x = Math.PI / 2;
    hub.position.set(0, h * 0.78, 0.02);
    group.add(hub);
  } else if (obj.category === 'window') {
    // Architectural recessed window mounted on wall + sky glass + subtle floor sunlight glow!
    const frameMat = makeMat(isSelected ? 0x60a5fa : 0xffffff, 0.45, 0.1);
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xbae6fd,
      emissive: 0x7dd3fc,
      emissiveIntensity: 0.42,
      roughness: 0.12,
      metalness: 0.1,
      transparent: true,
      opacity: 0.72,
    });
    const ft = 0.055;
    addBox(w, ft, 0.09, 0, h - ft / 2, 0, frameMat);
    addBox(w + 0.08, ft * 1.15, 0.13, 0, ft / 2, 0.02, frameMat); // sill
    addBox(ft, h, 0.09, -w / 2 + ft / 2, h / 2, 0, frameMat);
    addBox(ft, h, 0.09, w / 2 - ft / 2, h / 2, 0, frameMat);
    addBox(0.032, h - ft * 2, 0.06, 0, h / 2, 0, frameMat, 0, false); // center mullion
    addBox(w - ft * 2, h - ft * 2, 0.022, 0, h / 2, -0.01, glassMat, 0, false);

    // Soft daylight floor spill patch projected inward along +Z
    const sunPatch = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 0.92, 1.05),
      new THREE.MeshBasicMaterial({
        color: 0xfef9c3,
        transparent: true,
        opacity: isHybrid ? 0.08 : 0.16,
        depthWrite: false,
      })
    );
    sunPatch.rotation.x = -Math.PI / 2;
    sunPatch.position.set(0, -obj.position[1] + 0.008, 0.65);
    group.add(sunPatch);
  } else if (obj.category === 'door') {
    // Architectural bedroom/room door with jamb frame, recessed panel, handle & 90° floor swing arc!
    const doorWood = makeMat(isSelected ? 0x93c5fd : isRealistic ? harmonizeScannedColor(obj.primaryColor, 0xd6bfa6, 0.35) : 0xe5dfd6, 0.55, 0.04);
    const jambMat = makeMat(0xffffff, 0.5, 0.05);
    const ft = 0.065;
    addBox(w + ft * 2, ft, 0.11, 0, h - ft / 2, 0, jambMat);
    addBox(ft, h, 0.11, -w / 2 - ft / 2, h / 2, 0, jambMat);
    addBox(ft, h, 0.11, w / 2 + ft / 2, h / 2, 0, jambMat);
    addBox(w, h - ft, 0.055, 0, (h - ft) / 2, 0, doorWood);
    addBox(w * 0.72, h * 0.34, 0.014, 0, h * 0.68, 0.03, slateMat, 0, false);
    addBox(w * 0.72, h * 0.28, 0.014, 0, h * 0.26, 0.03, slateMat, 0, false);
    // Metallic lever handle
    addBox(0.11, 0.024, 0.06, w * 0.36, 0.98, 0.045, metalMat, 0, false);

    // Architectural dashed 90° door swing arc on floor
    const arcPts: THREE.Vector3[] = [];
    const r = w * 0.92;
    const hx = -w * 0.5;
    for (let i = 0; i <= 18; i++) {
      const a = (i / 18) * (Math.PI / 2);
      arcPts.push(new THREE.Vector3(hx + Math.cos(a) * r, 0.014, Math.sin(a) * r));
    }
    arcPts.push(new THREE.Vector3(hx, 0.014, 0));
    const arcGeo = new THREE.BufferGeometry().setFromPoints(arcPts);
    const arcLine = new THREE.Line(
      arcGeo,
      new THREE.LineDashedMaterial({
        color: 0x64748b,
        dashSize: 0.08,
        gapSize: 0.05,
        transparent: true,
        opacity: 0.65,
      })
    );
    arcLine.computeLineDistances();
    arcLine.userData = { keepOnCutaway: true };
    group.add(arcLine);
  } else if (obj.category === 'appliance') {
    addBox(w, h, d, 0, h / 2, 0, bodyMat);
    addBox(w * 0.76, h * 0.14, d * 0.76, 0, h + 0.004, 0, charcoalMat, 0, false);
    const led = new THREE.Mesh(
      new THREE.CircleGeometry(0.018, 12),
      new THREE.MeshBasicMaterial({ color: 0x22c55e })
    );
    led.position.set(0, h * 0.82, d * 0.505);
    group.add(led);
  } else {
    addBox(w, h, d, 0, h / 2, 0, bodyMat);
    addBox(w * 1.02, Math.min(0.045, h * 0.16), d * 1.02, 0, h - Math.min(0.022, h * 0.08), 0, oakMat);
  }

  // Subtle selection pulse ring on the floor/surface
  if (isSelected && obj.supportSurface !== 'wall') {
    const rad = Math.max(w, d) * 0.58;
    const ringGeo = new THREE.RingGeometry(rad, rad + 0.06, 36);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x2563eb,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.016;
    group.add(ring);
  }

  group.position.set(obj.position[0], obj.position[1], obj.position[2]);
  group.rotation.y = obj.rotationY;
  group.userData = { objectId: obj.id };
  return group;
}

/**
 * Compact architectural leader-line pin label with real color dot or circular thumbnail.
 */
export function buildLeaderPinLabel(
  obj: ExtendedFittedObject,
  isSelected: boolean,
  showThumb: boolean,
  distanceLabel?: string,
  stemHeight = 0.28
): THREE.Group {
  const g = new THREE.Group();
  const topY = obj.position[1] + obj.size[1];
  const ax = obj.position[0];
  const az = obj.position[2];

  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(isSelected ? 0.032 : 0.022, 12, 12),
    new THREE.MeshBasicMaterial({ color: isSelected ? 0x2563eb : 0x334155 })
  );
  dot.position.set(ax, topY + 0.025, az);
  g.add(dot);

  const stemTopY = topY + stemHeight;
  const stemGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(ax, topY + 0.025, az),
    new THREE.Vector3(ax, stemTopY, az),
  ]);
  const stemMat = new THREE.LineBasicMaterial({
    color: isSelected ? 0x2563eb : 0x64748b,
    transparent: true,
    opacity: isSelected ? 0.92 : 0.65,
  });
  g.add(new THREE.Line(stemGeo, stemMat));

  const labelText = distanceLabel ? `${obj.name.slice(0, 7)} · ${distanceLabel}` : obj.name.slice(0, 8);
  const hasThumb = Boolean(showThumb && obj.thumbnailUrl);
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 88;
  const ctx = canvas.getContext('2d')!;

  const drawPillFrame = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const padX = 10;
    const pillW = canvas.width - padX * 2;
    const pillH = 66;
    const pillY = 11;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.24)';
    ctx.beginPath();
    ctx.roundRect(padX + 2, pillY + 4, pillW, pillH, 33);
    ctx.fill();

    ctx.fillStyle = isSelected ? 'rgba(37, 99, 235, 0.96)' : 'rgba(15, 23, 42, 0.9)';
    ctx.beginPath();
    ctx.roundRect(padX, pillY, pillW, pillH, 33);
    ctx.fill();

    ctx.strokeStyle = isSelected ? '#93c5fd' : 'rgba(255, 255, 255, 0.32)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 30px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    if (hasThumb) {
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.beginPath();
      ctx.arc(padX + 34, pillY + pillH / 2, 22, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(labelText, padX + 66, pillY + pillH / 2 + 1);
    } else if (obj.primaryColor) {
      // Show subtle real scanned color swatch dot inside badge
      ctx.fillStyle = obj.primaryColor;
      ctx.beginPath();
      ctx.arc(padX + 30, pillY + pillH / 2, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(labelText, padX + 54, pillY + pillH / 2 + 1);
    } else {
      ctx.textAlign = 'center';
      ctx.fillText(labelText, canvas.width / 2, pillY + pillH / 2 + 1);
    }
  };

  drawPillFrame();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
    })
  );
  sprite.renderOrder = isSelected ? 14 : 10;
  sprite.position.set(ax, stemTopY + 0.095, az);
  const scaleMul = isSelected ? 1.2 : 1.02;
  sprite.scale.set(0.78 * scaleMul, 0.18 * scaleMul, 1);
  sprite.userData = { objectId: obj.id };
  g.add(sprite);

  if (hasThumb && obj.thumbnailUrl) {
    const img = new Image();
    img.onload = () => {
      if (sprite.userData?._disposed) return;
      ctx.save();
      ctx.beginPath();
      ctx.arc(44, 44, 21, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(img, 23, 23, 42, 42);
      ctx.restore();
      ctx.strokeStyle = isSelected ? '#bfdbfe' : 'rgba(255,255,255,0.62)';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(44, 44, 21, 0, Math.PI * 2);
      ctx.stroke();
      texture.needsUpdate = true;
    };
    img.src = obj.thumbnailUrl;
  }

  return g;
}

function makeDimensionBadge(
  text: string,
  bg = 'rgba(15, 23, 42, 0.9)',
  fg = '#f8fafc',
  depthTest = true
): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 68;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(8, 8, 240, 52, 26);
  ctx.fill();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.font = 'bold 28px -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 35);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest })
  );
  sprite.renderOrder = depthTest ? 4 : 15;
  sprite.scale.set(0.78, 0.2, 1);
  return sprite;
}

export function buildDimensionRulers(
  cx: number,
  cz: number,
  width: number,
  depth: number,
  height: number
): { group: THREE.Group; heightGroup: THREE.Group } {
  const group = new THREE.Group();
  const halfW = width / 2;
  const halfD = depth / 2;
  const offset = 0.44;
  const tick = 0.06;
  const y = 0.012;

  const lineMat = new THREE.LineBasicMaterial({
    color: 0x475569,
    transparent: true,
    opacity: 0.68,
  });

  const segs: number[] = [];
  const pushSeg = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => {
    segs.push(x1, y1, z1, x2, y2, z2);
  };

  const sz = cz + halfD + offset;
  pushSeg(cx - halfW, y, sz, cx + halfW, y, sz);
  pushSeg(cx - halfW, y, cz + halfD + 0.2, cx - halfW, y, sz + tick);
  pushSeg(cx + halfW, y, cz + halfD + 0.2, cx + halfW, y, sz + tick);

  const ex = cx + halfW + offset;
  pushSeg(ex, y, cz - halfD, ex, y, cz + halfD);
  pushSeg(cx + halfW + 0.2, y, cz - halfD, ex + tick, y, cz - halfD);
  pushSeg(cx + halfW + 0.2, y, cz + halfD, ex + tick, y, cz + halfD);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
  group.add(new THREE.LineSegments(geo, lineMat));

  const wBadge = makeDimensionBadge(`宽 ${width.toFixed(1)}m`, 'rgba(15, 23, 42, 0.88)', '#f8fafc', true);
  wBadge.position.set(cx, 0.11, sz + 0.18);
  group.add(wBadge);

  const dBadge = makeDimensionBadge(`深 ${depth.toFixed(1)}m`, 'rgba(15, 23, 42, 0.88)', '#f8fafc', true);
  dBadge.position.set(ex + 0.2, 0.11, cz);
  group.add(dBadge);

  const heightGroup = new THREE.Group();
  const hx = cx - halfW - 0.3;
  const hz = cz - halfD - 0.3;
  const hSegs = [
    hx, 0, hz, hx, height, hz,
    hx - tick, 0, hz, hx + tick, 0, hz,
    hx - tick, height, hz, hx + tick, height, hz,
  ];
  const hGeo = new THREE.BufferGeometry();
  hGeo.setAttribute('position', new THREE.Float32BufferAttribute(hSegs, 3));
  heightGroup.add(
    new THREE.LineSegments(
      hGeo,
      new THREE.LineBasicMaterial({ color: 0x475569, transparent: true, opacity: 0.52 })
    )
  );
  const hBadge = makeDimensionBadge(`高 ${height.toFixed(1)}m`, 'rgba(30, 41, 59, 0.84)', '#f8fafc', true);
  hBadge.position.set(hx - 0.14, height * 0.56, hz);
  hBadge.scale.set(0.54, 0.14, 1);
  heightGroup.add(hBadge);
  group.add(heightGroup);

  return { group, heightGroup };
}

export function buildFloorDistanceLine(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  distM: number
): THREE.Group {
  const g = new THREE.Group();
  const y = 0.036;
  const pts = [new THREE.Vector3(fromX, y, fromZ), new THREE.Vector3(toX, y, toZ)];
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineDashedMaterial({
    color: 0x2563eb,
    dashSize: 0.12,
    gapSize: 0.07,
    transparent: true,
    opacity: 0.88,
  });
  const line = new THREE.Line(geo, mat);
  line.computeLineDistances();
  g.add(line);

  const badge = makeDimensionBadge(`${distM.toFixed(1)}m`, 'rgba(37, 99, 235, 0.94)', '#ffffff', false);
  badge.position.set((fromX + toX) / 2, 0.16, (fromZ + toZ) / 2);
  badge.scale.set(0.42, 0.115, 1);
  badge.renderOrder = 15;
  g.add(badge);

  return g;
}

export function disposeGroupChildren(group: THREE.Group): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();
  const disposedTexs = new Set<THREE.Texture>();

  group.traverse((obj) => {
    if (obj === group) return;
    if (obj.userData) {
      obj.userData._disposed = true;
    }
    const renderable = obj as THREE.Mesh | THREE.Line | THREE.Points | THREE.Sprite;
    if ('geometry' in renderable && renderable.geometry) {
      const geo = renderable.geometry as THREE.BufferGeometry;
      if (!disposedGeos.has(geo)) {
        disposedGeos.add(geo);
        geo.dispose();
      }
    }
    if ('material' in renderable && renderable.material) {
      const mats = Array.isArray(renderable.material)
        ? renderable.material
        : [renderable.material];
      for (const mat of mats) {
        if (!mat || disposedMats.has(mat)) continue;
        disposedMats.add(mat);
        const tex = (mat as THREE.MeshStandardMaterial | THREE.SpriteMaterial | THREE.MeshBasicMaterial).map;
        if (tex && !tex.userData?.shared && !disposedTexs.has(tex)) {
          disposedTexs.add(tex);
          tex.dispose();
        }
        mat.dispose();
      }
    }
  });

  group.clear();
}

export function buildRoomBoundsWireframe(
  cx: number,
  cz: number,
  width: number,
  depth: number,
  height: number
): THREE.Group {
  const g = new THREE.Group();
  const x0 = cx - width / 2;
  const x1 = cx + width / 2;
  const z0 = cz - depth / 2;
  const z1 = cz + depth / 2;

  const floorVerts = new Float32Array([
    x0, 0.015, z0, x1, 0.015, z0,
    x1, 0.015, z0, x1, 0.015, z1,
    x1, 0.015, z1, x0, 0.015, z1,
    x0, 0.015, z1, x0, 0.015, z0,
  ]);
  const floorGeo = new THREE.BufferGeometry();
  floorGeo.setAttribute('position', new THREE.BufferAttribute(floorVerts, 3));
  g.add(
    new THREE.LineSegments(
      floorGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42 })
    )
  );

  const frameVerts = new Float32Array([
    x0, 0.015, z0, x0, height, z0,
    x1, 0.015, z0, x1, height, z0,
    x1, 0.015, z1, x1, height, z1,
    x0, 0.015, z1, x0, height, z1,
    x0, height, z0, x1, height, z0,
    x1, height, z0, x1, height, z1,
    x1, height, z1, x0, height, z1,
    x0, height, z1, x0, height, z0,
  ]);
  const frameGeo = new THREE.BufferGeometry();
  frameGeo.setAttribute('position', new THREE.BufferAttribute(frameVerts, 3));
  g.add(
    new THREE.LineSegments(
      frameGeo,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.22 })
    )
  );
  return g;
}

export function buildArchitecturalFloorGrid(
  cx: number,
  cz: number,
  width: number,
  depth: number
): THREE.Group {
  const g = new THREE.Group();
  const halfW = width / 2;
  const halfD = depth / 2;
  const minorVerts: number[] = [];
  const majorVerts: number[] = [];
  const y = 0.004;

  const stepsX = Math.floor(halfW / 0.5);
  for (let i = -stepsX; i <= stepsX; i++) {
    const x = cx + i * 0.5;
    const dst = i % 2 === 0 ? majorVerts : minorVerts;
    dst.push(x, y, cz - halfD, x, y, cz + halfD);
  }
  const stepsZ = Math.floor(halfD / 0.5);
  for (let i = -stepsZ; i <= stepsZ; i++) {
    const z = cz + i * 0.5;
    const dst = i % 2 === 0 ? majorVerts : minorVerts;
    dst.push(cx - halfW, y, z, cx + halfW, y, z);
  }

  if (minorVerts.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(minorVerts, 3));
    g.add(
      new THREE.LineSegments(
        geo,
        new THREE.LineBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.48 })
      )
    );
  }
  if (majorVerts.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(majorVerts, 3));
    g.add(
      new THREE.LineSegments(
        geo,
        new THREE.LineBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.72 })
      )
    );
  }
  return g;
}
