import * as THREE from 'three';
import { verticalFovDeg } from '../engine/panGeometry';

function createHardwoodTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#b4845a';
  ctx.fillRect(0, 0, 512, 512);

  const plankH = 64;
  const tones = ['#b9895e', '#a9774d', '#c3946a', '#9f6e45', '#b6855b'];
  for (let row = 0; row < 8; row++) {
    const y = row * plankH;
    const offset = (row % 3) * 140;
    for (let col = -1; col < 3; col++) {
      const x = col * 256 + offset;
      ctx.fillStyle = tones[(row * 3 + col + 10) % tones.length];
      ctx.fillRect(x, y, 254, plankH - 2);
      // Wood grain streaks
      ctx.fillStyle = 'rgba(72, 42, 18, 0.1)';
      for (let g = 0; g < 6; g++) {
        ctx.fillRect(x + 4, y + 6 + g * 9, 246, 2);
      }
      ctx.strokeStyle = 'rgba(58, 34, 16, 0.45)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, 254, plankH - 2);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}

function createRugTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ddd4c5';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#b8a994';
  ctx.lineWidth = 6;
  ctx.strokeRect(14, 14, 228, 228);
  ctx.fillStyle = '#c8baa5';
  for (let y = 38; y < 220; y += 36) {
    ctx.fillRect(28, y, 200, 10);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createScreenTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 160;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 256, 160);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(1, '#1e3a5f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 160);
  // Subtle desktop editor UI blocks
  ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
  ctx.fillRect(14, 16, 62, 122);
  ctx.fillStyle = 'rgba(248, 250, 252, 0.14)';
  ctx.fillRect(84, 16, 158, 74);
  ctx.fillStyle = 'rgba(52, 211, 153, 0.35)';
  ctx.fillRect(92, 28, 84, 8);
  ctx.fillStyle = 'rgba(147, 197, 253, 0.45)';
  ctx.fillRect(92, 44, 128, 6);
  ctx.fillRect(92, 58, 104, 6);
  ctx.fillStyle = 'rgba(251, 191, 36, 0.3)';
  ctx.fillRect(84, 98, 158, 40);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPosterTexture(bg: string, accent: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 160;
  c.height = 200;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 160, 200);
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(80, 78, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.7)';
  ctx.beginPath();
  ctx.moveTo(16, 178);
  ctx.lineTo(68, 110);
  ctx.lineTo(116, 152);
  ctx.lineTo(148, 124);
  ctx.lineTo(148, 178);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Real-time Three.js furnished bedroom simulator (4.2m x 3.6m x 2.7m)
 * used by LiveScanView's "模拟演示流" fallback so live mapping & Cloud VLM
 * receive realistic multi-angle indoor photography frames.
 */
export class SimRoomRenderer {
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private disposed = false;

  constructor(canvas: HTMLCanvasElement) {
    const w = canvas.width || 480;
    const h = canvas.height || 360;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xdce7f5);

    this.camera = new THREE.PerspectiveCamera(verticalFovDeg(w / h), w / h, 0.08, 25);
    this.camera.rotation.order = 'YXZ';

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.buildBedroom();
  }

  private buildBedroom(): void {
    const W = 4.2;
    const D = 3.6;
    const H = 2.7;
    const halfW = W / 2;
    const halfD = D / 2;

    // Warm indoor daylight + ceiling bounce + window directional light
    this.scene.add(new THREE.HemisphereLight(0xfffaf2, 0xb8a38d, 1.05));

    const sun = new THREE.DirectionalLight(0xfff7e6, 1.15);
    sun.position.set(-1.6, 2.3, -0.4);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    this.scene.add(sun);

    const fill = new THREE.PointLight(0xffeed9, 0.85, 8);
    fill.position.set(0, 2.45, 0);
    this.scene.add(fill);

    // Materials
    const floorTex = createHardwoodTexture();
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.65 });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xede7dc, roughness: 0.88 });
    const accentWallMat = new THREE.MeshStandardMaterial({ color: 0xe2dbd0, roughness: 0.88 });
    const ceilMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.92 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.6 });
    const oakMat = new THREE.MeshStandardMaterial({ color: 0xb98556, roughness: 0.58 });
    const walnutMat = new THREE.MeshStandardMaterial({ color: 0x6f4a2d, roughness: 0.55 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.62 });
    const duvetMat = new THREE.MeshStandardMaterial({ color: 0x475e78, roughness: 0.82 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.42, metalness: 0.18 });
    const greyCloth = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.78 });

    const addMesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      ry = 0,
      rx = 0
    ) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, 0);
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);
      return m;
    };

    // Floor & ceiling
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W, D), ceilMat);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = H;
    this.scene.add(ceil);

    // Flush ceiling LED fixture
    const lampDome = new THREE.Mesh(
      new THREE.CylinderGeometry(0.26, 0.28, 0.06, 20),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff6dd, emissiveIntensity: 0.8 })
    );
    lampDome.position.set(0, H - 0.03, 0);
    this.scene.add(lampDome);

    // 4 Walls + baseboards
    addMesh(new THREE.BoxGeometry(W, H, 0.08), accentWallMat, 0, H / 2, -halfD - 0.04);
    addMesh(new THREE.BoxGeometry(W, H, 0.08), wallMat, 0, H / 2, halfD + 0.04);
    addMesh(new THREE.BoxGeometry(0.08, H, D), wallMat, -halfW - 0.04, H / 2, 0);
    addMesh(new THREE.BoxGeometry(0.08, H, D), wallMat, halfW + 0.04, H / 2, 0);

    addMesh(new THREE.BoxGeometry(W, 0.11, 0.025), trimMat, 0, 0.055, -halfD + 0.012);
    addMesh(new THREE.BoxGeometry(W, 0.11, 0.025), trimMat, 0, 0.055, halfD - 0.012);
    addMesh(new THREE.BoxGeometry(0.025, 0.11, D), trimMat, -halfW + 0.012, 0.055, 0);
    addMesh(new THREE.BoxGeometry(0.025, 0.11, D), trimMat, halfW - 0.012, 0.055, 0);

    // Daylight Window on West Wall
    const winSky = new THREE.MeshStandardMaterial({
      color: 0xdbeafe,
      emissive: 0xbfdbfe,
      emissiveIntensity: 0.75,
    });
    addMesh(new THREE.BoxGeometry(0.03, 1.35, 1.45), winSky, -halfW + 0.015, 1.58, -0.15);
    addMesh(new THREE.BoxGeometry(0.05, 1.42, 0.06), trimMat, -halfW + 0.025, 1.58, -0.88);
    addMesh(new THREE.BoxGeometry(0.05, 1.42, 0.06), trimMat, -halfW + 0.025, 1.58, 0.58);
    addMesh(new THREE.BoxGeometry(0.05, 0.06, 1.52), trimMat, -halfW + 0.025, 2.27, -0.15);
    addMesh(new THREE.BoxGeometry(0.05, 0.06, 1.52), trimMat, -halfW + 0.025, 0.89, -0.15);
    addMesh(new THREE.BoxGeometry(0.045, 1.36, 0.04), trimMat, -halfW + 0.025, 1.58, -0.15);
    // Soft linen curtains flanking window
    const curtainMat = new THREE.MeshStandardMaterial({ color: 0xf1ece3, roughness: 0.9 });
    addMesh(new THREE.BoxGeometry(0.09, 2.2, 0.24), curtainMat, -halfW + 0.06, 1.25, -1.0);
    addMesh(new THREE.BoxGeometry(0.09, 2.2, 0.24), curtainMat, -halfW + 0.06, 1.25, 0.7);

    // Framed Wall Art above bed & desk
    const p1 = new THREE.MeshStandardMaterial({ map: createPosterTexture('#f4ede1', '#d97757'), roughness: 0.7 });
    const p2 = new THREE.MeshStandardMaterial({ map: createPosterTexture('#e7eef5', '#3b82f6'), roughness: 0.7 });
    addMesh(new THREE.BoxGeometry(0.54, 0.68, 0.025), walnutMat, -1.05, 1.68, -halfD + 0.015);
    addMesh(new THREE.BoxGeometry(0.46, 0.6, 0.03), p1, -1.05, 1.68, -halfD + 0.02);
    addMesh(new THREE.BoxGeometry(0.54, 0.68, 0.025), darkMat, 1.12, 1.72, -halfD + 0.015);
    addMesh(new THREE.BoxGeometry(0.46, 0.6, 0.03), p2, 1.12, 1.72, -halfD + 0.02);

    // Area Rug on Floor
    const rug = new THREE.Mesh(
      new THREE.PlaneGeometry(2.1, 1.6),
      new THREE.MeshStandardMaterial({ map: createRugTexture(), roughness: 0.95 })
    );
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(-0.35, 0.005, 0.05);
    rug.receiveShadow = true;
    this.scene.add(rug);

    // 1. Double Bed (North-West, x=-1.05, z=-0.72)
    addMesh(new THREE.BoxGeometry(1.66, 0.24, 2.02), walnutMat, -1.05, 0.16, -0.72);
    addMesh(new THREE.BoxGeometry(1.58, 0.22, 1.92), whiteMat, -1.05, 0.39, -0.7);
    addMesh(new THREE.BoxGeometry(1.64, 0.16, 1.2), duvetMat, -1.05, 0.46, -0.34);
    addMesh(new THREE.BoxGeometry(1.7, 1.05, 0.09), walnutMat, -1.05, 0.54, -1.7);
    addMesh(new THREE.BoxGeometry(0.58, 0.14, 0.36), whiteMat, -1.42, 0.56, -1.44, 0, 0.22);
    addMesh(new THREE.BoxGeometry(0.58, 0.14, 0.36), whiteMat, -0.68, 0.56, -1.44, 0, 0.22);

    // 2. Nightstand + Bedside Lamp (x=0.05, z=-1.52)
    addMesh(new THREE.BoxGeometry(0.46, 0.5, 0.44), oakMat, 0.05, 0.25, -1.52);
    addMesh(new THREE.CylinderGeometry(0.08, 0.1, 0.03, 14), darkMat, 0.05, 0.515, -1.52);
    addMesh(new THREE.CylinderGeometry(0.015, 0.018, 0.22, 8), darkMat, 0.05, 0.63, -1.52);
    addMesh(
      new THREE.CylinderGeometry(0.09, 0.14, 0.18, 16),
      new THREE.MeshStandardMaterial({ color: 0xfef3c7, emissive: 0xf59e0b, emissiveIntensity: 0.45 }),
      0.05,
      0.79,
      -1.52
    );

    // 3. Computer Desk + Monitor + Keyboard + Office Chair (North-East, x=1.18, z=-1.4)
    addMesh(new THREE.BoxGeometry(1.42, 0.045, 0.7), oakMat, 1.18, 0.73, -1.4);
    for (const lx of [0.54, 1.82]) {
      for (const lz of [-1.68, -1.12]) {
        addMesh(new THREE.BoxGeometry(0.045, 0.71, 0.045), darkMat, lx, 0.355, lz);
      }
    }
    // 27" Monitor + Keyboard
    const scrMat = new THREE.MeshStandardMaterial({
      map: createScreenTexture(),
      emissive: 0x1e3a5f,
      emissiveIntensity: 0.35,
      roughness: 0.2,
    });
    addMesh(new THREE.BoxGeometry(0.64, 0.38, 0.03), darkMat, 1.18, 1.07, -1.56);
    addMesh(new THREE.BoxGeometry(0.6, 0.34, 0.01), scrMat, 1.18, 1.07, -1.54);
    addMesh(new THREE.BoxGeometry(0.055, 0.18, 0.04), darkMat, 1.18, 0.84, -1.58);
    addMesh(new THREE.BoxGeometry(0.28, 0.02, 0.18), darkMat, 1.18, 0.76, -1.56);
    addMesh(new THREE.BoxGeometry(0.38, 0.016, 0.13), darkMat, 1.14, 0.76, -1.28);
    addMesh(new THREE.BoxGeometry(0.07, 0.02, 0.11), darkMat, 1.44, 0.76, -1.28);

    // Ergonomic Chair (x=1.16, z=-0.78, facing desk)
    addMesh(new THREE.BoxGeometry(0.52, 0.07, 0.5), greyCloth, 1.16, 0.46, -0.78);
    addMesh(new THREE.BoxGeometry(0.48, 0.52, 0.06), greyCloth, 1.16, 0.74, -0.54, 0, 0.12);
    addMesh(new THREE.CylinderGeometry(0.032, 0.04, 0.42, 10), darkMat, 1.16, 0.24, -0.78);
    addMesh(new THREE.BoxGeometry(0.5, 0.035, 0.05), darkMat, 1.16, 0.04, -0.78);
    addMesh(new THREE.BoxGeometry(0.05, 0.035, 0.5), darkMat, 1.16, 0.04, -0.78);

    // 4. Tall Bookshelf against East Wall (x=1.88, z=0.42)
    addMesh(new THREE.BoxGeometry(0.38, 1.72, 1.16), walnutMat, 1.88, 0.86, 0.42);
    const bookPalette = [0x3b82f6, 0xef4444, 0x10b981, 0xf59e0b, 0x8b5cf6, 0xe2e8f0];
    for (let s = 0; s < 4; s++) {
      const sy = 0.24 + s * 0.38;
      addMesh(new THREE.BoxGeometry(0.34, 0.03, 1.08), oakMat, 1.86, sy, 0.42);
      for (let b = 0; b < 5; b++) {
        const bm = new THREE.MeshStandardMaterial({ color: bookPalette[(s * 3 + b) % bookPalette.length], roughness: 0.7 });
        addMesh(new THREE.BoxGeometry(0.22, 0.24 + (b % 2) * 0.05, 0.12), bm, 1.82, sy + 0.14, 0.02 + b * 0.19);
      }
    }

    // 5. Double-Door Wardrobe against South-West Wall (x=-1.1, z=1.48)
    addMesh(new THREE.BoxGeometry(1.54, 2.12, 0.56), whiteMat, -1.1, 1.06, 1.48);
    addMesh(new THREE.BoxGeometry(1.58, 0.04, 0.58), oakMat, -1.1, 2.14, 1.48);
    addMesh(new THREE.BoxGeometry(0.015, 2.02, 0.02), darkMat, -1.1, 1.06, 1.19);
    addMesh(new THREE.BoxGeometry(0.02, 0.36, 0.03), walnutMat, -1.16, 1.08, 1.18);
    addMesh(new THREE.BoxGeometry(0.02, 0.36, 0.03), walnutMat, -1.04, 1.08, 1.18);

    // 6. Potted Fiddle-Leaf Plant in South-East Corner (x=1.68, z=1.38)
    const potMat = new THREE.MeshStandardMaterial({ color: 0xc8744c, roughness: 0.78 });
    const leafMat1 = new THREE.MeshStandardMaterial({ color: 0x2d6a4f, roughness: 0.65 });
    const leafMat2 = new THREE.MeshStandardMaterial({ color: 0x40916c, roughness: 0.65 });
    addMesh(new THREE.CylinderGeometry(0.18, 0.13, 0.36, 16), potMat, 1.68, 0.18, 1.38);
    addMesh(new THREE.CylinderGeometry(0.022, 0.03, 0.45, 8), walnutMat, 1.68, 0.54, 1.38);
    addMesh(new THREE.DodecahedronGeometry(0.24, 1), leafMat1, 1.68, 0.88, 1.38);
    addMesh(new THREE.DodecahedronGeometry(0.18, 1), leafMat2, 1.54, 0.74, 1.28);
    addMesh(new THREE.DodecahedronGeometry(0.19, 1), leafMat2, 1.8, 0.78, 1.46);
    addMesh(new THREE.DodecahedronGeometry(0.17, 1), leafMat1, 1.64, 0.68, 1.52);

    // 7. Floor Lamp (South-Center, x=0.32, z=1.42)
    addMesh(new THREE.CylinderGeometry(0.16, 0.18, 0.03, 16), darkMat, 0.32, 0.015, 1.42);
    addMesh(new THREE.CylinderGeometry(0.018, 0.022, 1.36, 10), darkMat, 0.32, 0.7, 1.42);
    addMesh(
      new THREE.CylinderGeometry(0.16, 0.24, 0.34, 18),
      new THREE.MeshStandardMaterial({ color: 0xfef3c7, emissive: 0xfbbf24, emissiveIntensity: 0.35 }),
      0.32,
      1.48,
      1.42
    );
  }

  /**
   * Renders one realistic bedroom frame matching LiveRoomMapper's camera pose convention
   * (yaw=0 looks along -Z, +yaw turns counter-clockwise, pitch<0 looks slightly downward).
   */
  public renderFrame(yawRad: number, pitchRad = -0.09): void {
    if (this.disposed) return;
    // Gentle interior walking ellipse so optical flow gets real translation parallax
    const camX = Math.sin(yawRad * 0.6) * 0.22;
    const camZ = Math.cos(yawRad * 0.6) * 0.16;
    const camY = 1.32 + Math.sin(yawRad * 1.2) * 0.025;
    this.camera.position.set(camX, camY, camZ);
    this.camera.rotation.set(pitchRad, yawRad, 0, 'YXZ');
    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    const texs = new Set<THREE.Texture>();
    this.scene.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry && !geos.has(m.geometry)) {
        geos.add(m.geometry);
        m.geometry.dispose();
      }
      if (m.material) {
        const list = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of list) {
          if (!mat || mats.has(mat)) continue;
          mats.add(mat);
          const map = (mat as THREE.MeshStandardMaterial).map;
          if (map && !texs.has(map)) {
            texs.add(map);
            map.dispose();
          }
          mat.dispose();
        }
      }
    });
    this.scene.clear();
    this.renderer.dispose();
  }
}
