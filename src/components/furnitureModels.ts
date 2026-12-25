import * as THREE from 'three';
import type { FittedObject3D } from '../types';

export type ExtendedFittedObject = FittedObject3D & {
  placement?: 'against_wall' | 'corner' | 'center' | 'on_surface';
  distanceM?: number;
};

/**
 * Clean perceptual Turbo-like colormap for height visualization:
 * deep indigo floor -> cyan/teal low furniture -> warm emerald/gold mid -> amber/coral high.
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
  grad.addColorStop(0.68, 'rgba(252,253,255,0.98)');
  grad.addColorStop(0.84, 'rgba(240,246,252,0.84)');
  grad.addColorStop(0.95, 'rgba(225,236,248,0.18)');
  grad.addColorStop(1.0, 'rgba(225,236,248,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData = { shared: true };
  return tex;
}

/**
 * Soft rounded ambient-occlusion contact shadow placed beneath every object
 * so furniture feels physically weighted and planted on floor or tabletops.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  const grad = ctx.createRadialGradient(c, c, size * 0.1, c, c, size * 0.5);
  grad.addColorStop(0.0, 'rgba(15, 23, 42, 0.72)');
  grad.addColorStop(0.52, 'rgba(15, 23, 42, 0.42)');
  grad.addColorStop(0.78, 'rgba(15, 23, 42, 0.14)');
  grad.addColorStop(1.0, 'rgba(15, 23, 42, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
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

/**
 * Sleek, low-profile architectural floor scanner indicator (ring + directional chevron,
 * height <= 0.14m) so the scanner position/heading is clear without ever blocking furniture.
 */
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

  // Small forward-pointing directional chevron cone along -Z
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

  // Center beacon dot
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

/**
 * Architectural clay maquette furniture models with unmistakable silhouettes,
 * subtle warm ivory/oak/slate clay material accents, dark architectural edge lines,
 * and grounded AO contact shadows.
 */
/** Scooters, motorcycles and bicycles, told from cars by name or by how narrow and short they are. */
function isTwoWheeler({ name, size: [w, , d] }: FittedObject3D): boolean {
  if (/电动车|电瓶车|电单车|摩托|自行车|单车|踏板|两轮/.test(name)) return !/电动汽车|三轮|四轮/.test(name);
  return Math.min(w, d) < 1.1 && Math.max(w, d) < 2.6;
}

export function buildParametricFurniture(
  obj: ExtendedFittedObject,
  isSelected: boolean,
  contactShadowTex: THREE.CanvasTexture
): THREE.Group {
  const group = new THREE.Group();
  const [w, h, d] = obj.size;

  const ivoryMat = new THREE.MeshStandardMaterial({
    color: isSelected ? 0xdbeafe : 0xfaf9f5,
    roughness: 0.62,
    metalness: 0.03,
  });
  const oakMat = new THREE.MeshStandardMaterial({
    color: isSelected ? 0x93c5fd : 0xdcc7ab,
    roughness: 0.58,
    metalness: 0.04,
  });
  const slateMat = new THREE.MeshStandardMaterial({
    color: isSelected ? 0x60a5fa : 0xcad3df,
    roughness: 0.55,
    metalness: 0.06,
  });
  const charcoalMat = new THREE.MeshStandardMaterial({
    color: isSelected ? 0x1d4ed8 : 0x3b485b,
    roughness: 0.42,
    metalness: 0.14,
  });
  const edgeMat = new THREE.LineBasicMaterial({
    color: isSelected ? 0x1d4ed8 : 0x64748b,
    transparent: true,
    opacity: isSelected ? 0.92 : 0.36,
  });

  const addBox = (
    bw: number,
    bh: number,
    bd: number,
    px: number,
    py: number,
    pz: number,
    m: THREE.Material = ivoryMat,
    rx = 0,
    withEdges = true
  ) => {
    const geo = new THREE.BoxGeometry(bw, bh, bd);
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(px, py, pz);
    mesh.rotation.x = rx;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { objectId: obj.id };
    if (withEdges) {
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat));
    }
    group.add(mesh);
    return mesh;
  };

  // Grounded AO contact shadow directly beneath object
  const shadowGeo = new THREE.PlaneGeometry(w * 1.24, d * 1.24);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: contactShadowTex,
    transparent: true,
    opacity: obj.supportSurface === 'tabletop' ? 0.2 : 0.32,
    depthWrite: false,
  });
  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.005;
  if (obj.supportSurface !== 'wall') group.add(shadowPlane);

  if (obj.category === 'bed') {
    // Low wooden frame + inset legs + plush white mattress + folded slate duvet + tall padded headboard + 2 tilted pillows
    const frameH = h * 0.36;
    const matH = h * 0.36;
    addBox(w * 0.94, frameH * 0.32, d * 0.94, 0, frameH * 0.16, 0, charcoalMat, 0, false);
    addBox(w, frameH * 0.72, d, 0, frameH * 0.64, 0, oakMat);
    addBox(w * 0.94, matH, d * 0.92, 0, frameH + matH * 0.5, d * 0.02, ivoryMat);
    // Folded duvet / blanket covering lower 60% of mattress
    const duvetMat = new THREE.MeshStandardMaterial({
      color: isSelected ? 0x60a5fa : 0x94a3b8,
      roughness: 0.78,
    });
    addBox(w * 0.98, matH * 0.56, d * 0.58, 0, frameH + matH * 0.78, d * 0.19, duvetMat);
    // Padded headboard with top trim
    const hbH = Math.max(0.95, h * 1.65);
    addBox(w * 1.02, hbH, 0.09, 0, hbH / 2, -d / 2 + 0.045, oakMat);
    addBox(w * 0.94, hbH * 0.45, 0.035, 0, hbH * 0.68, -d / 2 + 0.1, slateMat);
    // Two slightly angled fluffy pillows
    addBox(w * 0.36, 0.13, 0.34, -w * 0.23, frameH + matH + 0.06, -d / 2 + 0.32, ivoryMat, 0.24);
    addBox(w * 0.36, 0.13, 0.34, w * 0.23, frameH + matH + 0.06, -d / 2 + 0.32, ivoryMat, 0.24);
  } else if (obj.category === 'desk' || obj.category === 'table') {
    const isSmallNightstand = obj.category === 'table' && w < 0.72 && d < 0.72;
    if (isSmallNightstand) {
      // Compact nightstand cabinet with 2 drawer fronts & warm oak top
      addBox(w * 0.9, 0.05, d * 0.88, 0, 0.025, 0, charcoalMat, 0, false);
      addBox(w * 0.96, h - 0.09, d * 0.94, 0, 0.05 + (h - 0.09) / 2, 0, ivoryMat);
      addBox(w, 0.045, d, 0, h - 0.0225, 0, oakMat);
      addBox(w * 0.84, (h - 0.16) * 0.44, 0.02, 0, h * 0.32, d * 0.47, slateMat);
      addBox(w * 0.84, (h - 0.16) * 0.44, 0.02, 0, h * 0.68, d * 0.47, slateMat);
    } else {
      // Thick light-oak tabletop + under-apron + 4 sleek charcoal legs (+ side drawer pedestal for desks)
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
        // 3 drawer front accents
        for (let i = 0; i < 3; i++) {
          const dy = 0.08 + (i + 0.5) * ((pedH - 0.06) / 3);
          addBox(pedW * 0.86, pedH * 0.25, 0.018, pedX, dy, d * 0.43, slateMat, 0, false);
        }
      }
    }
  } else if (obj.category === 'chair') {
    // Ergonomic rolling office chair: curved angled backrest + cushioned seat + armrests + stem + 5-star base
    const seatH = h * 0.44;
    addBox(w * 0.78, 0.075, d * 0.76, 0, seatH, 0.02, charcoalMat);
    // Angled backrest + lumbar cross-bar
    addBox(w * 0.74, h * 0.48, 0.06, 0, seatH + h * 0.27, -d * 0.34, slateMat, -0.14);
    addBox(w * 0.66, 0.09, 0.07, 0, seatH + h * 0.14, -d * 0.32, charcoalMat, -0.12, false);
    // Armrests
    const armX = w * 0.42;
    addBox(0.045, 0.18, 0.045, -armX, seatH + 0.1, -0.02, charcoalMat, 0, false);
    addBox(0.045, 0.18, 0.045, armX, seatH + 0.1, -0.02, charcoalMat, 0, false);
    addBox(0.065, 0.032, d * 0.48, -armX, seatH + 0.2, 0.02, charcoalMat);
    addBox(0.065, 0.032, d * 0.48, armX, seatH + 0.2, 0.02, charcoalMat);
    // Stem + 5-star base
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.042, seatH - 0.06, 12), charcoalMat);
    stem.position.y = (seatH - 0.06) / 2 + 0.05;
    stem.castShadow = true;
    stem.userData = { objectId: obj.id };
    group.add(stem);
    const armLen = Math.min(w, d) * 0.42;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.032, armLen), charcoalMat);
      spoke.position.set(Math.sin(a) * (armLen * 0.5), 0.045, Math.cos(a) * (armLen * 0.5));
      spoke.rotation.y = a;
      spoke.castShadow = true;
      spoke.userData = { objectId: obj.id };
      group.add(spoke);
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.024, 8), charcoalMat);
      wheel.position.set(Math.sin(a) * armLen, 0.024, Math.cos(a) * armLen);
      wheel.userData = { objectId: obj.id };
      group.add(wheel);
    }
  } else if (obj.category === 'sofa') {
    // Segmented 2-3 seat cushions, angled back cushions, padded armrests & wooden feet
    const legH = 0.08;
    const baseH = h * 0.22;
    addBox(w, baseH, d * 0.96, 0, legH + baseH / 2, 0, slateMat);
    const segs = w > 1.7 ? 3 : 2;
    const innerW = w * 0.78;
    const segW = innerW / segs - 0.025;
    for (let i = 0; i < segs; i++) {
      const sx = -innerW / 2 + (i + 0.5) * (innerW / segs);
      addBox(segW, h * 0.19, d * 0.72, sx, legH + baseH + h * 0.095, d * 0.08, ivoryMat);
      addBox(segW, h * 0.44, d * 0.24, sx, legH + baseH + h * 0.34, -d * 0.32, slateMat, -0.16);
    }
    addBox(w * 0.12, h * 0.5, d * 0.94, -w * 0.44, legH + h * 0.26, 0, slateMat);
    addBox(w * 0.12, h * 0.5, d * 0.94, w * 0.44, legH + h * 0.26, 0, slateMat);
    // Four short oak legs
    for (const lx of [-w * 0.44, w * 0.44]) {
      for (const lz of [-d * 0.38, d * 0.38]) {
        addBox(0.05, legH, 0.05, lx, legH / 2, lz, oakMat, 0, false);
      }
    }
  } else if (obj.category === 'wardrobe') {
    // Recessed plinth + crisp cabinet + recessed double doors + sleek vertical handles + top crown
    const plinthH = 0.09;
    addBox(w * 0.94, plinthH, d * 0.9, 0, plinthH / 2, -0.02, charcoalMat, 0, false);
    const bodyH = h - plinthH - 0.04;
    addBox(w, bodyH, d * 0.94, 0, plinthH + bodyH / 2, -0.02, ivoryMat);
    addBox(w * 1.02, 0.04, d * 1.02, 0, h - 0.02, 0, oakMat);
    // Double door panels with crisp center reveal gap
    const doorW = w * 0.485;
    addBox(doorW, bodyH * 0.97, 0.03, -w * 0.252, plinthH + bodyH / 2, d * 0.47, ivoryMat);
    addBox(doorW, bodyH * 0.97, 0.03, w * 0.252, plinthH + bodyH / 2, d * 0.47, ivoryMat);
    // Vertical brushed bar handles
    addBox(0.018, 0.34, 0.025, -0.055, h * 0.52, d * 0.5, charcoalMat, 0, false);
    addBox(0.018, 0.34, 0.025, 0.055, h * 0.52, d * 0.5, charcoalMat, 0, false);
  } else if (obj.category === 'building') {
    addBox(w, h * 0.97, d, 0, h * 0.485, 0, ivoryMat);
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
      mesh.castShadow = true;
      mesh.userData = { objectId: obj.id };
      frame.add(mesh);
    };
    const body = Math.min(0.32, wide * 0.42);
    const tyre = Math.min(h * 0.24, long * 0.17);
    for (const x of [-0.5, 0.5]) {
      add(new THREE.TorusGeometry(tyre * 0.8, tyre * 0.2, 10, 28), x - Math.sign(x) * (tyre / long), tyre / h, charcoalMat);
    }
    add(new THREE.BoxGeometry(long * 0.36, h * 0.09, body), 0.06, 0.26, ivoryMat);
    add(new THREE.BoxGeometry(long * 0.36, h * 0.3, body * 0.9), -0.24, 0.5, ivoryMat);
    add(new THREE.BoxGeometry(long * 0.38, h * 0.08, body), -0.22, 0.69, charcoalMat);
    add(new THREE.BoxGeometry(long * 0.05, h * 0.6, body), 0.27, 0.54, ivoryMat, [0, 0, 0.25]);
    add(new THREE.BoxGeometry(long * 0.08, h * 0.13, body * 0.8), 0.25, 0.87, slateMat);
    add(new THREE.CylinderGeometry(0.018, 0.018, wide * 0.96, 12), 0.22, 0.95, charcoalMat, [Math.PI / 2, 0, 0]);
  } else if (obj.category === 'vehicle') {
    // The longer side runs from bumper to bumper
    const alongX = w >= d;
    const [long, wide] = alongX ? [w, d] : [d, w];
    const part = (l: number, tall: number, across: number, x: number, y: number, m: THREE.Material) =>
      alongX ? addBox(l, tall, across, x, y, 0, m) : addBox(across, tall, l, 0, y, x, m);
    part(long, h * 0.42, wide, 0, h * 0.41, ivoryMat);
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
    // Low sideboard: plinth, body, oak top and a row of fronts
    addBox(w * 0.96, 0.07, d * 0.88, 0, 0.035, -0.01, charcoalMat, 0, false);
    addBox(w, h - 0.11, d * 0.95, 0, 0.07 + (h - 0.11) / 2, -0.01, ivoryMat);
    addBox(w * 1.02, 0.04, d * 1.02, 0, h - 0.02, 0, oakMat);
    const fronts = Math.max(2, Math.min(5, Math.round(w / 0.45)));
    for (let i = 0; i < fronts; i++) {
      const fx = ((i + 0.5) / fronts - 0.5) * w * 0.97;
      addBox((w / fronts) * 0.92, h * 0.72, 0.02, fx, h * 0.5, d * 0.475, slateMat);
    }
  } else if (obj.category === 'fridge') {
    addBox(w, h - 0.04, d * 0.92, 0, 0.04 + (h - 0.04) / 2, -d * 0.03, slateMat);
    const split = h * 0.36;
    addBox(w * 0.98, split - 0.05, 0.05, 0, 0.05 + (split - 0.05) / 2, d * 0.45, ivoryMat);
    addBox(w * 0.98, h - split - 0.02, 0.05, 0, split + (h - split) / 2, d * 0.45, ivoryMat);
    addBox(0.025, h * 0.3, 0.035, w * 0.4, h * 0.62, d * 0.49, charcoalMat, 0, false);
    addBox(0.025, h * 0.16, 0.035, w * 0.4, h * 0.24, d * 0.49, charcoalMat, 0, false);
  } else if (obj.category === 'washer') {
    addBox(w, h, d * 0.94, 0, h / 2, -d * 0.03, ivoryMat);
    addBox(w * 0.96, h * 0.13, 0.02, 0, h * 0.91, d * 0.45, slateMat, 0, false);
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.31, w * 0.31, 0.04, 28), charcoalMat);
    drum.rotation.x = Math.PI / 2;
    drum.position.set(0, h * 0.45, d * 0.45);
    drum.userData = { objectId: obj.id };
    group.add(drum);
  } else if (obj.category === 'ac') {
    addBox(w, h, d, 0, h / 2, 0, ivoryMat);
    const isTall = h > w;
    addBox(w * 0.86, isTall ? h * 0.16 : h * 0.14, 0.015, 0, isTall ? h * 0.82 : h * 0.12, d / 2, charcoalMat, 0, false);
  } else if (obj.category === 'shelf') {
    // Open bookcase with side panels, back panel, 4 shelves, and muted architectural book blocks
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
        // Place subtle architectural books & storage cube on shelf
        const shelfH = (h - 0.04) / levels;
        const innerW = w - sideT * 2.6;
        const bMat1 = new THREE.MeshStandardMaterial({ color: bookColors[i % bookColors.length], roughness: 0.72 });
        const bMat2 = new THREE.MeshStandardMaterial({ color: bookColors[(i + 2) % bookColors.length], roughness: 0.72 });
        addBox(innerW * 0.32, shelfH * 0.62, d * 0.58, -innerW * 0.28, ly + 0.016 + shelfH * 0.31, -0.02, bMat1, 0, false);
        addBox(innerW * 0.24, shelfH * 0.52, d * 0.54, innerW * 0.26, ly + 0.016 + shelfH * 0.26, -0.02, bMat2, 0, false);
      }
    }
  } else if (obj.category === 'monitor' || obj.category === 'tv') {
    // Matte-black bezel + sleek glossy screen + thin silver chin + angled neck & weighted base
    const screenMat = new THREE.MeshStandardMaterial({
      color: isSelected ? 0x1d4ed8 : 0x111827,
      roughness: 0.18,
      metalness: 0.28,
      emissive: isSelected ? 0x1e3a8a : 0x0f172a,
      emissiveIntensity: 0.35,
    });
    const frameH = h * 0.72;
    addBox(w, frameH, 0.032, 0, h * 0.62, 0, charcoalMat);
    addBox(w * 0.95, frameH * 0.88, 0.008, 0, h * 0.635, 0.018, screenMat, 0, false);
    addBox(w, 0.022, 0.036, 0, h * 0.62 - frameH / 2, 0.004, slateMat, 0, false);
    addBox(0.055, h * 0.34, 0.04, 0, h * 0.22, -0.03, slateMat);
    addBox(w * 0.44, 0.02, Math.max(0.16, d * 0.9), 0, 0.01, -0.01, charcoalMat);
  } else if (obj.category === 'laptop') {
    const screenMat = new THREE.MeshStandardMaterial({
      color: isSelected ? 0x2563eb : 0x1e293b,
      roughness: 0.22,
      metalness: 0.25,
    });
    addBox(w, 0.016, d, 0, 0.008, 0, slateMat);
    addBox(w * 0.86, 0.004, d * 0.56, 0, 0.017, -d * 0.08, charcoalMat, 0, false);
    addBox(w, h * 0.88, 0.012, 0, h * 0.44, -d * 0.46, slateMat, -0.24);
    addBox(w * 0.92, h * 0.78, 0.006, 0, h * 0.44, -d * 0.45, screenMat, -0.24, false);
  } else if (obj.category === 'plant') {
    // Tapered terracotta pot + dark soil disc + layered organic green foliage clusters
    const potMat = new THREE.MeshStandardMaterial({ color: isSelected ? 0x60a5fa : 0xc4825c, roughness: 0.76 });
    const soilMat = new THREE.MeshStandardMaterial({ color: 0x3f2e21, roughness: 0.95 });
    const leafDark = new THREE.MeshStandardMaterial({ color: isSelected ? 0x38bdf8 : 0x3d7a55, roughness: 0.66 });
    const leafLight = new THREE.MeshStandardMaterial({ color: isSelected ? 0x7dd3fc : 0x5ba373, roughness: 0.64 });

    const potH = h * 0.34;
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.34, w * 0.24, potH, 16), potMat);
    pot.position.y = potH / 2;
    pot.castShadow = true;
    pot.receiveShadow = true;
    pot.userData = { objectId: obj.id };
    group.add(pot);

    const rim = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.37, w * 0.35, 0.035, 16), potMat);
    rim.position.y = potH - 0.01;
    rim.castShadow = true;
    rim.userData = { objectId: obj.id };
    group.add(rim);

    const soil = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.31, w * 0.31, 0.015, 14), soilMat);
    soil.position.y = potH;
    group.add(soil);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.028, h * 0.34, 8), soilMat);
    trunk.position.y = potH + h * 0.16;
    trunk.castShadow = true;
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
      puff.castShadow = true;
      puff.receiveShadow = true;
      puff.userData = { objectId: obj.id };
      group.add(puff);
    }
  } else if (obj.category === 'lamp') {
    const shadeMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.24,
      roughness: 0.55,
    });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.36, w * 0.42, 0.032, 16), charcoalMat);
    base.position.y = 0.016;
    base.castShadow = true;
    base.userData = { objectId: obj.id };
    group.add(base);

    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.02, h * 0.68, 10), charcoalMat);
    stem.position.y = h * 0.36;
    stem.castShadow = true;
    stem.userData = { objectId: obj.id };
    group.add(stem);

    const shade = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.3, w * 0.5, h * 0.3, 18), shadeMat);
    shade.position.y = h * 0.8;
    shade.castShadow = true;
    shade.userData = { objectId: obj.id };
    group.add(shade);
  } else {
    addBox(w, h, d, 0, h / 2, 0, ivoryMat);
    addBox(w * 1.02, Math.min(0.05, h * 0.16), d * 1.02, 0, h - Math.min(0.025, h * 0.08), 0, oakMat);
  }

  // Subtle selection pulse ring on the floor/surface
  if (isSelected) {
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
 * Compact architectural leader-line pin label (thin vertical stem + anchor dot + sleek pill badge
 * with optional tiny circular thumbnail on the left). Never obscures furniture with bulky white squares.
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

  // Small anchor dot right above furniture
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(isSelected ? 0.032 : 0.022, 12, 12),
    new THREE.MeshBasicMaterial({ color: isSelected ? 0x2563eb : 0x334155 })
  );
  dot.position.set(ax, topY + 0.025, az);
  g.add(dot);

  // Crisp vertical leader line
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

  // Sleek high-DPI horizontal pill sprite sized cleanly for crisp at-a-glance legibility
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

/**
 * Architectural 3D Dimension Rulers outside the open South (width) and East (depth)
 * floor slab edges plus a toggleable North-West vertical (height) ruler.
 */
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

  // South width ruler (X span — open front margin, never behind back walls)
  const sz = cz + halfD + offset;
  pushSeg(cx - halfW, y, sz, cx + halfW, y, sz);
  pushSeg(cx - halfW, y, cz + halfD + 0.2, cx - halfW, y, sz + tick);
  pushSeg(cx + halfW, y, cz + halfD + 0.2, cx + halfW, y, sz + tick);

  // East depth ruler (Z span — open right margin, never over wardrobe/furniture)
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

  // Toggleable vertical height ruler at North-West back corner (hidden in top-down view)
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

/**
 * Floor-level dashed distance indicator from scanner avatar (or origin) to a target object.
 */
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
  const y = 0.003;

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
        new THREE.LineBasicMaterial({ color: 0xdbe2ea, transparent: true, opacity: 0.6 })
      )
    );
  }
  if (majorVerts.length > 0) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(majorVerts, 3));
    g.add(
      new THREE.LineSegments(
        geo,
        new THREE.LineBasicMaterial({ color: 0xb8c5d6, transparent: true, opacity: 0.82 })
      )
    );
  }
  return g;
}
