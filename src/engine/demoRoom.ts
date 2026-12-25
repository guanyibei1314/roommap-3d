import type {
  CameraPose,
  FittedObject3D,
  ObjectCategory,
  PointCloudData,
  RoomScanResult,
  RoomStructure,
} from '../types';

function seededRandom(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function makeThumbnail(
  title: string,
  accent: string,
  bg: string,
  iconShape: ObjectCategory
): string {
  if (typeof document === 'undefined') return '';
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const grad = ctx.createLinearGradient(0, 0, 160, 160);
  grad.addColorStop(0, bg);
  grad.addColorStop(1, '#141923');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 160, 160);

  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, 152, 152);

  ctx.fillStyle = accent;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;

  if (iconShape === 'bed') {
    ctx.fillRect(28, 66, 104, 42);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(36, 52, 34, 16);
    ctx.fillRect(88, 52, 34, 16);
  } else if (iconShape === 'desk' || iconShape === 'table') {
    ctx.fillRect(24, 58, 112, 14);
    ctx.fillRect(32, 72, 10, 42);
    ctx.fillRect(118, 72, 10, 42);
  } else if (iconShape === 'monitor' || iconShape === 'tv') {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(26, 36, 108, 66);
    ctx.strokeRect(26, 36, 108, 66);
    ctx.fillStyle = accent;
    ctx.fillRect(34, 44, 92, 50);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(72, 102, 16, 14);
    ctx.fillRect(54, 114, 52, 6);
  } else if (iconShape === 'chair') {
    ctx.fillRect(54, 34, 52, 40);
    ctx.fillRect(46, 76, 68, 12);
    ctx.fillRect(76, 88, 8, 24);
    ctx.fillRect(54, 112, 52, 6);
  } else if (iconShape === 'wardrobe' || iconShape === 'shelf') {
    ctx.fillRect(38, 28, 84, 94);
    ctx.strokeRect(38, 28, 84, 94);
    ctx.beginPath();
    ctx.moveTo(80, 28);
    ctx.lineTo(80, 122);
    ctx.stroke();
  } else if (iconShape === 'plant') {
    ctx.fillStyle = '#d97706';
    ctx.fillRect(58, 84, 44, 34);
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.arc(80, 62, 26, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.roundRect(44, 42, 72, 68, 12);
    ctx.fill();
  }

  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(0, 126, 160, 34);
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(title.slice(0, 8), 80, 148);

  return canvas.toDataURL('image/jpeg', 0.82);
}

/**
 * Generates a crisp, realistic, 1:1 geometrically aligned bedroom scan so the user can
 * immediately inspect the split-screen RGB point cloud vs parametric white-model
 * workflow with unmistakable depth, scale, and furniture readability.
 */
export function createDemoRoomScan(): RoomScanResult {
  const rand = seededRandom(20261223);
  const width = 4.6;
  const depth = 3.8;
  const height = 2.75;
  const halfW = width / 2;
  const halfD = depth / 2;

  const structure: RoomStructure = {
    width,
    depth,
    height,
    floorY: 0,
    center: [0, 0],
    rotationY: 0,
    walls: [
      { id: 'w-north', start: [-halfW, -halfD], end: [halfW, -halfD], height, thickness: 0.14 },
      { id: 'w-east', start: [halfW, -halfD], end: [halfW, halfD], height, thickness: 0.14 },
      { id: 'w-south', start: [halfW, halfD], end: [-halfW, halfD], height, thickness: 0.14 },
      { id: 'w-west', start: [-halfW, halfD], end: [-halfW, -halfD], height, thickness: 0.14 },
    ],
  };

  // Walking loop inside the room (24 keyframes)
  const totalFrames = 24;
  const trajectory: CameraPose[] = [];
  for (let i = 0; i < totalFrames; i++) {
    const t = (i / totalFrames) * Math.PI * 2;
    const x = Math.cos(t) * 0.85 + Math.sin(t * 2) * 0.12;
    const z = Math.sin(t) * 0.65;
    const y = 1.34 + Math.sin(t * 3) * 0.025;
    const yaw = -t - Math.PI / 2 + Math.sin(t * 2) * 0.15;
    const pitch = -0.1 + Math.cos(t * 2) * 0.04;
    trajectory.push({
      frameIndex: i,
      timestamp: i * 0.75,
      position: [x, y, z],
      yaw,
      pitch,
      fovDeg: 66,
    });
  }

  const objects: FittedObject3D[] = [
    {
      id: 'obj-bed',
      name: '双人床',
      rawLabel: 'bed',
      category: 'bed',
      confidence: 0.96,
      position: [-1.22, 0, -0.77],
      size: [1.8, 0.56, 2.04],
      rotationY: 0,
      frameFirstSeen: 3,
      note: '靠北墙与西墙，雾霾蓝床品与双枕',
      supportSurface: 'floor',
      placement: 'corner',
      distanceM: 1.44,
      primaryColor: '#6d8299',
      accentColor: '#c9a47a',
      observations: 4,
      confirmed: true,
      thumbnailUrl: makeThumbnail('双人床', '#64748b', '#1e293b', 'bed'),
    },
    {
      id: 'obj-nightstand',
      name: '床头柜',
      rawLabel: 'nightstand',
      category: 'nightstand',
      confidence: 0.91,
      position: [-0.04, 0, -1.57],
      size: [0.46, 0.52, 0.44],
      rotationY: 0,
      frameFirstSeen: 5,
      note: '原木色双抽床头柜',
      supportSurface: 'floor',
      placement: 'against_wall',
      distanceM: 1.57,
      primaryColor: '#d2ae82',
      accentColor: '#efe9df',
      observations: 3,
      confirmed: true,
      thumbnailUrl: makeThumbnail('床头柜', '#d97706', '#451a03', 'nightstand'),
    },
    {
      id: 'obj-desk',
      name: '实木电脑书桌',
      rawLabel: 'desk',
      category: 'desk',
      confidence: 0.95,
      position: [1.22, 0, -1.42],
      size: [1.56, 0.75, 0.74],
      rotationY: 0,
      frameFirstSeen: 7,
      note: '浅橡木桌面，靠北墙窗下',
      supportSurface: 'floor',
      placement: 'against_wall',
      distanceM: 1.87,
      primaryColor: '#caa374',
      accentColor: '#334155',
      observations: 4,
      confirmed: true,
      thumbnailUrl: makeThumbnail('电脑书桌', '#e2e8f0', '#1e293b', 'desk'),
    },
    {
      id: 'obj-monitor',
      name: '27寸4K显示器',
      rawLabel: 'monitor',
      category: 'monitor',
      confidence: 0.95,
      position: [1.22, 0.75, -1.59],
      size: [0.64, 0.44, 0.16],
      rotationY: 0,
      frameFirstSeen: 8,
      note: '位于书桌中央偏后',
      supportSurface: 'tabletop',
      placement: 'on_surface',
      distanceM: 2.0,
      primaryColor: '#1e293b',
      observations: 3,
      confirmed: true,
      thumbnailUrl: makeThumbnail('27寸显示器', '#38bdf8', '#0f172a', 'monitor'),
    },
    {
      id: 'obj-laptop',
      name: '笔记本电脑',
      rawLabel: 'laptop',
      category: 'laptop',
      confidence: 0.92,
      position: [0.74, 0.75, -1.35],
      size: [0.34, 0.22, 0.24],
      rotationY: 0.22,
      frameFirstSeen: 8,
      note: '银灰色轻薄本，位于书桌左侧',
      supportSurface: 'tabletop',
      placement: 'on_surface',
      distanceM: 1.54,
      primaryColor: '#94a3b8',
      observations: 2,
      confirmed: true,
      thumbnailUrl: makeThumbnail('笔记本电脑', '#818cf8', '#1e1b4b', 'laptop'),
    },
    {
      id: 'obj-lamp',
      name: '护眼台灯',
      rawLabel: 'lamp',
      category: 'lamp',
      confidence: 0.89,
      position: [1.74, 0.75, -1.55],
      size: [0.22, 0.42, 0.22],
      rotationY: 0,
      frameFirstSeen: 9,
      note: '书桌右上角暖光台灯',
      supportSurface: 'tabletop',
      placement: 'on_surface',
      distanceM: 2.33,
      primaryColor: '#fef3c7',
      observations: 2,
      confirmed: true,
      thumbnailUrl: makeThumbnail('护眼台灯', '#facc15', '#422006', 'lamp'),
    },
    {
      id: 'obj-chair',
      name: '人体工学椅',
      rawLabel: 'chair',
      category: 'chair',
      confidence: 0.93,
      position: [1.2, 0, -0.69],
      size: [0.62, 1.02, 0.62],
      rotationY: Math.PI + 0.16,
      frameFirstSeen: 10,
      note: '深灰色网布转椅，正对书桌',
      supportSurface: 'floor',
      placement: 'center',
      distanceM: 1.38,
      primaryColor: '#374151',
      observations: 3,
      confirmed: true,
      thumbnailUrl: makeThumbnail('人体工学椅', '#64748b', '#0f172a', 'chair'),
    },
    {
      id: 'obj-shelf',
      name: '四层展示书架',
      rawLabel: 'shelf',
      category: 'shelf',
      confidence: 0.92,
      position: [1.98, 0, 0.56],
      size: [1.22, 1.72, 0.38],
      rotationY: -Math.PI / 2,
      frameFirstSeen: 13,
      note: '靠东墙，摆放彩色书籍与收纳盒',
      supportSurface: 'floor',
      placement: 'against_wall',
      distanceM: 2.06,
      primaryColor: '#c9a277',
      observations: 3,
      confirmed: true,
      thumbnailUrl: makeThumbnail('展示书架', '#f59e0b', '#27272a', 'shelf'),
    },
    {
      id: 'obj-window',
      name: '北墙采光窗',
      rawLabel: 'window',
      category: 'window',
      confidence: 0.94,
      position: [1.18, 0.92, -1.81],
      size: [1.56, 1.32, 0.1],
      rotationY: 0,
      frameFirstSeen: 6,
      note: '书桌正上方双扇采光窗',
      supportSurface: 'wall',
      placement: 'on_wall',
      distanceM: 2.15,
      primaryColor: '#bae6fd',
      observations: 4,
      confirmed: true,
    },
    {
      id: 'obj-ac',
      name: '壁挂空调',
      rawLabel: 'ac',
      category: 'ac',
      confidence: 0.92,
      position: [-2.19, 2.14, -0.75],
      size: [0.92, 0.3, 0.22],
      rotationY: Math.PI / 2,
      frameFirstSeen: 4,
      note: '西墙上方白色壁挂空调',
      supportSurface: 'wall',
      placement: 'on_wall',
      distanceM: 2.32,
      primaryColor: '#f8fafc',
      observations: 3,
      confirmed: true,
    },
    {
      id: 'obj-door',
      name: '卧室房门',
      rawLabel: 'door',
      category: 'door',
      confidence: 0.93,
      position: [0.96, 0, 1.81],
      size: [0.9, 2.08, 0.09],
      rotationY: Math.PI,
      frameFirstSeen: 16,
      note: '南墙东侧实木入室门',
      supportSurface: 'wall',
      placement: 'on_wall',
      distanceM: 2.05,
      primaryColor: '#d4bca2',
      observations: 3,
      confirmed: true,
    },
    {
      id: 'obj-wardrobe',
      name: '双门大衣柜',
      rawLabel: 'wardrobe',
      category: 'wardrobe',
      confidence: 0.95,
      position: [-1.05, 0, 1.48],
      size: [1.58, 2.12, 0.58],
      rotationY: Math.PI,
      frameFirstSeen: 17,
      note: '靠南墙暖白对开门衣柜',
      supportSurface: 'floor',
      placement: 'against_wall',
      distanceM: 1.81,
      thumbnailUrl: makeThumbnail('双门衣柜', '#cbd5e1', '#334155', 'wardrobe'),
    },
    {
      id: 'obj-plant',
      name: '琴叶榕盆栽',
      rawLabel: 'potted plant',
      category: 'plant',
      confidence: 0.91,
      position: [1.84, 0, 1.46],
      size: [0.46, 1.08, 0.46],
      rotationY: 0,
      frameFirstSeen: 15,
      note: '东南角陶盆落地绿植',
      supportSurface: 'floor',
      placement: 'corner',
      distanceM: 2.35,
      thumbnailUrl: makeThumbnail('琴叶榕盆栽', '#22c55e', '#052e16', 'plant'),
    },
  ];

  // Crisp, high-density structured RGB point cloud (~36k pts, 3.8–5.5cm spacing)
  const posList: number[] = [];
  const colList: number[] = [];
  const frameList: number[] = [];

  const assignFrameForPoint = (x: number, z: number): number => {
    const angle = Math.atan2(z, x);
    const normalized = (angle + Math.PI * 2.5) % (Math.PI * 2);
    return Math.floor((normalized / (Math.PI * 2)) * totalFrames) % totalFrames;
  };

  const pushPt = (
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    jitter = 0.011
  ) => {
    const px = x + (rand() - 0.5) * jitter;
    const py = Math.max(0, y + (rand() - 0.5) * jitter * 0.65);
    const pz = z + (rand() - 0.5) * jitter;
    posList.push(px, py, pz);
    colList.push(
      Math.max(0, Math.min(1, r)),
      Math.max(0, Math.min(1, g)),
      Math.max(0, Math.min(1, b))
    );
    frameList.push(assignFrameForPoint(px, pz));
  };

  // Helper matching Three.js Object3D rotation.y convention 1:1
  const pushLocalBox = (
    cx: number,
    cy: number,
    cz: number,
    rotY: number,
    lx0: number,
    ly0: number,
    lz0: number,
    bw: number,
    bh: number,
    bd: number,
    rgb: [number, number, number],
    step = 0.045,
    faces: ('top' | 'front' | 'back' | 'left' | 'right')[] = ['top', 'front', 'back', 'left', 'right'],
    jitter = 0.009
  ) => {
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    const emit = (lx: number, ly: number, lz: number, shade: number) => {
      const wx = cx + lx * cos + lz * sin;
      const wz = cz - lx * sin + lz * cos;
      const wy = cy + ly;
      const v = shade * (0.95 + rand() * 0.1);
      pushPt(wx, wy, wz, rgb[0] * v, rgb[1] * v, rgb[2] * v, jitter);
    };

    const nx = Math.max(2, Math.round(bw / step));
    const ny = Math.max(2, Math.round(bh / step));
    const nz = Math.max(2, Math.round(bd / step));

    if (faces.includes('top')) {
      for (let ix = 0; ix <= nx; ix++) {
        for (let iz = 0; iz <= nz; iz++) {
          emit(lx0 - bw / 2 + (ix / nx) * bw, ly0 + bh / 2, lz0 - bd / 2 + (iz / nz) * bd, 1.05);
        }
      }
    }
    if (faces.includes('front')) {
      for (let ix = 0; ix <= nx; ix++) {
        for (let iy = 0; iy <= ny; iy++) {
          emit(lx0 - bw / 2 + (ix / nx) * bw, ly0 - bh / 2 + (iy / ny) * bh, lz0 + bd / 2, 0.96);
        }
      }
    }
    if (faces.includes('back')) {
      for (let ix = 0; ix <= nx; ix++) {
        for (let iy = 0; iy <= ny; iy++) {
          emit(lx0 - bw / 2 + (ix / nx) * bw, ly0 - bh / 2 + (iy / ny) * bh, lz0 - bd / 2, 0.87);
        }
      }
    }
    if (faces.includes('left')) {
      for (let iz = 0; iz <= nz; iz++) {
        for (let iy = 0; iy <= ny; iy++) {
          emit(lx0 - bw / 2, ly0 - bh / 2 + (iy / ny) * bh, lz0 - bd / 2 + (iz / nz) * bd, 0.91);
        }
      }
    }
    if (faces.includes('right')) {
      for (let iz = 0; iz <= nz; iz++) {
        for (let iy = 0; iy <= ny; iy++) {
          emit(lx0 + bw / 2, ly0 - bh / 2 + (iy / ny) * bh, lz0 - bd / 2 + (iz / nz) * bd, 0.93);
        }
      }
    }
  };

  // 1. Dense hardwood floor planks + woven area rug (5.0cm grid => rich solid floor!)
  const floorStep = 0.05;
  for (let x = -halfW + 0.04; x <= halfW - 0.04; x += floorStep) {
    for (let z = -halfD + 0.04; z <= halfD - 0.04; z += floorStep) {
      const inRug = x >= -1.62 && x <= 0.42 && z >= -0.15 && z <= 0.98;
      if (inRug) {
        const nearBorder = x < -1.5 || x > 0.3 || z < -0.03 || z > 0.86;
        if (nearBorder) {
          pushPt(x, 0.012, z, 0.34, 0.46, 0.58, 0.006);
        } else {
          const weave = ((Math.floor(x * 14) + Math.floor(z * 14)) & 1) === 0 ? 1.03 : 0.96;
          pushPt(x, 0.012, z, 0.8 * weave, 0.76 * weave, 0.69 * weave, 0.006);
        }
      } else {
        const plank = Math.floor((z + halfD) / 0.22);
        const plankTone = 0.92 + ((plank * 37) % 10) * 0.018;
        const seam = Math.abs(((z + halfD) % 0.22) - 0.11) > 0.095 ? 0.78 : 1.0;
        const t = plankTone * seam;
        pushPt(x, 0.005, z, 0.65 * t, 0.49 * t, 0.35 * t, 0.006);
      }
    }
  }

  // 2. Dense architectural walls (5.8cm spacing on back walls with crisp window, door & framed art)
  const sampleWall = (
    side: 'north' | 'west' | 'east' | 'south',
    len: number,
    uStep: number,
    vStep: number,
    upperKeepProb: number
  ) => {
    for (let u = 0.03; u <= len - 0.03; u += uStep) {
      for (let y = 0.03; y <= height - 0.03; y += vStep) {
        const isBaseboard = y < 0.12;
        const isCorner = u < 0.12 || u > len - 0.12;
        const isTopEdge = y > height - 0.12;
        if (!isBaseboard && !isCorner && !isTopEdge && y > 0.45 && rand() > upperKeepProb) {
          continue;
        }

        let x = 0;
        let z = 0;
        if (side === 'north') {
          x = -halfW + u;
          z = -halfD;
        } else if (side === 'west') {
          x = -halfW;
          z = -halfD + u;
        } else if (side === 'east') {
          x = halfW;
          z = -halfD + u;
        } else {
          x = -halfW + u;
          z = halfD;
        }

        // North wall daylight window cutout above desk
        if (side === 'north' && x >= 0.56 && x <= 1.9 && y >= 1.02 && y <= 2.18) {
          const isFrame =
            x < 0.63 ||
            x > 1.83 ||
            y < 1.09 ||
            y > 2.11 ||
            Math.abs(x - 1.23) < 0.04 ||
            Math.abs(y - 1.62) < 0.035;
          if (isFrame) {
            pushPt(x, y, z + 0.02, 0.28, 0.32, 0.38, 0.006);
          } else {
            const skyT = (y - 1.02) / 1.16;
            pushPt(x, y, z - 0.04, 0.68 + skyT * 0.18, 0.85 + skyT * 0.1, 0.98, 0.008);
          }
          continue;
        }

        // West wall bedroom door cutout
        if (side === 'west' && z >= 0.68 && z <= 1.56 && y <= 2.08) {
          const isDoorFrame = z < 0.75 || z > 1.49 || y > 2.0;
          if (isDoorFrame) {
            pushPt(x + 0.02, y, z, 0.48, 0.34, 0.22, 0.006);
          } else {
            pushPt(x + 0.01, y, z, 0.6, 0.45, 0.31, 0.008);
          }
          continue;
        }

        // West wall framed artwork above bed
        if (side === 'west' && z >= -1.32 && z <= -0.32 && y >= 1.28 && y <= 1.92) {
          const isFrame = z < -1.26 || z > -0.38 || y < 1.34 || y > 1.86;
          if (isFrame) {
            pushPt(x + 0.03, y, z, 0.24, 0.22, 0.2, 0.005);
          } else {
            const artY = (y - 1.34) / 0.52;
            pushPt(x + 0.025, y, z, 0.86 - artY * 0.3, 0.69 - artY * 0.12, 0.52 + artY * 0.25, 0.006);
          }
          continue;
        }

        if (isBaseboard) {
          pushPt(x, y, z, 0.48, 0.42, 0.36, 0.006);
        } else {
          const grad = 0.78 + (y / height) * 0.12 - (isCorner ? 0.06 : 0);
          pushPt(x, y, z, grad, grad * 0.98, grad * 0.94, 0.011);
        }
      }
    }
  };

  sampleWall('north', width, 0.06, 0.062, 1.0);
  sampleWall('west', depth, 0.06, 0.062, 1.0);
  sampleWall('east', depth, 0.072, 0.075, 0.42);
  sampleWall('south', width, 0.072, 0.075, 0.38);

  // 3. Detailed solid-surface RGB furniture point clouds aligned 1:1 with fitted objects
  // Bed: walnut frame + headboard + ivory mattress + slate-blue duvet + 2 fluffy pillows
  {
    const b = objects[0];
    const [cx, cy, cz] = b.position;
    const [w, h, d] = b.size;
    pushLocalBox(cx, cy, cz, b.rotationY, 0, h * 0.2, 0, w, h * 0.4, d, [0.48, 0.35, 0.24], 0.044, ['front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, b.rotationY, 0, h * 0.64, -d * 0.22, w * 0.96, h * 0.42, d * 0.5, [0.93, 0.94, 0.96], 0.042, ['top', 'left', 'right']);
    pushLocalBox(cx, cy, cz, b.rotationY, 0, h * 0.66, d * 0.2, w * 0.98, h * 0.45, d * 0.56, [0.32, 0.48, 0.68], 0.04, ['top', 'front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, b.rotationY, 0, h * 0.75, -d / 2 + 0.05, w, h * 1.42, 0.1, [0.38, 0.34, 0.31], 0.042, ['top', 'front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, b.rotationY, -w * 0.24, h * 0.94, -d / 2 + 0.32, w * 0.36, 0.14, 0.36, [0.98, 0.96, 0.91], 0.036, ['top', 'front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, b.rotationY, w * 0.24, h * 0.94, -d / 2 + 0.32, w * 0.36, 0.14, 0.36, [0.98, 0.96, 0.91], 0.036, ['top', 'front', 'left', 'right']);
  }

  // Nightstand
  {
    const n = objects[1];
    const [cx, cy, cz] = n.position;
    const [w, h, d] = n.size;
    pushLocalBox(cx, cy, cz, n.rotationY, 0, h / 2, 0, w, h, d, [0.76, 0.56, 0.36], 0.04);
  }

  // Desk: warm oak top + dark desk mat + steel legs + drawer unit
  {
    const dk = objects[2];
    const [cx, cy, cz] = dk.position;
    const [w, h, d] = dk.size;
    pushLocalBox(cx, cy, cz, dk.rotationY, 0, h - 0.025, 0, w, 0.05, d, [0.84, 0.69, 0.49], 0.038);
    pushLocalBox(cx, cy, cz, dk.rotationY, 0, h + 0.005, 0.08, w * 0.5, 0.01, d * 0.46, [0.16, 0.2, 0.27], 0.038, ['top']);
    pushLocalBox(cx, cy, cz, dk.rotationY, w * 0.34, (h - 0.05) / 2, 0, w * 0.26, h - 0.05, d * 0.84, [0.76, 0.61, 0.42], 0.046, ['front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, dk.rotationY, -w / 2 + 0.06, (h - 0.05) / 2, -d / 2 + 0.06, 0.06, h - 0.05, 0.06, [0.22, 0.25, 0.3], 0.044, ['front', 'left']);
    pushLocalBox(cx, cy, cz, dk.rotationY, -w / 2 + 0.06, (h - 0.05) / 2, d / 2 - 0.06, 0.06, h - 0.05, 0.06, [0.22, 0.25, 0.3], 0.044, ['front', 'left']);
  }

  // Monitor: dark bezel + vivid glowing cyan-blue screen + stand
  {
    const m = objects[3];
    const [cx, cy, cz] = m.position;
    const [w, h, d] = m.size;
    pushLocalBox(cx, cy, cz, m.rotationY, 0, h * 0.64, 0, w, h * 0.72, 0.04, [0.12, 0.16, 0.24], 0.032, ['top', 'back', 'left', 'right']);
    pushLocalBox(cx, cy, cz, m.rotationY, 0, h * 0.64, 0.025, w * 0.92, h * 0.64, 0.01, [0.24, 0.76, 0.99], 0.028, ['front']);
    pushLocalBox(cx, cy, cz, m.rotationY, 0, h * 0.14, 0, 0.1, h * 0.28, d, [0.7, 0.74, 0.8], 0.036, ['top', 'front']);
  }

  // Laptop
  {
    const lp = objects[4];
    const [cx, cy, cz] = lp.position;
    const [w, h, d] = lp.size;
    pushLocalBox(cx, cy, cz, lp.rotationY, 0, 0.015, 0, w, 0.025, d, [0.78, 0.81, 0.86], 0.032, ['top', 'front']);
    pushLocalBox(cx, cy, cz, lp.rotationY, 0, h * 0.52, -d * 0.45, w, h * 0.86, 0.02, [0.38, 0.48, 0.78], 0.032, ['front', 'back']);
  }

  // Lamp
  {
    const lm = objects[5];
    const [cx, cy, cz] = lm.position;
    const [w, h, d] = lm.size;
    pushLocalBox(cx, cy, cz, lm.rotationY, 0, h * 0.25, 0, w * 0.45, h * 0.5, d * 0.45, [0.3, 0.32, 0.36], 0.035, ['front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, lm.rotationY, 0, h * 0.78, 0, w, h * 0.36, d, [0.99, 0.89, 0.48], 0.03);
  }

  // Ergonomic Chair
  {
    const ch = objects[6];
    const [cx, cy, cz] = ch.position;
    const [w, h, d] = ch.size;
    pushLocalBox(cx, cy, cz, ch.rotationY, 0, h * 0.46, 0, w * 0.86, 0.08, d * 0.86, [0.25, 0.31, 0.4], 0.038);
    pushLocalBox(cx, cy, cz, ch.rotationY, 0, h * 0.74, -d * 0.38, w * 0.82, h * 0.52, 0.08, [0.3, 0.36, 0.46], 0.038);
    pushLocalBox(cx, cy, cz, ch.rotationY, 0, h * 0.22, 0, 0.09, h * 0.44, 0.09, [0.6, 0.64, 0.7], 0.042, ['front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, ch.rotationY, 0, 0.04, 0, w * 0.72, 0.05, 0.08, [0.38, 0.42, 0.48], 0.038, ['top']);
    pushLocalBox(cx, cy, cz, ch.rotationY, 0, 0.04, 0, 0.08, 0.05, d * 0.72, [0.38, 0.42, 0.48], 0.038, ['top']);
  }

  // Bookshelf along East wall with colorful book rows
  {
    const sh = objects[7];
    const [cx, cy, cz] = sh.position;
    const [w, h, d] = sh.size;
    pushLocalBox(cx, cy, cz, sh.rotationY, -w / 2 + 0.025, h / 2, 0, 0.05, h, d, [0.74, 0.56, 0.35], 0.046, ['front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, sh.rotationY, w / 2 - 0.025, h / 2, 0, 0.05, h, d, [0.74, 0.56, 0.35], 0.046, ['front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, sh.rotationY, 0, h / 2, -d / 2 + 0.02, w, h, 0.04, [0.66, 0.49, 0.31], 0.06, ['front']);
    const bookColors: [number, number, number][] = [
      [0.24, 0.6, 0.8],
      [0.86, 0.38, 0.3],
      [0.9, 0.74, 0.28],
      [0.26, 0.66, 0.46],
    ];
    for (let lvl = 0; lvl <= 4; lvl++) {
      const ly = (lvl / 4) * (h - 0.06) + 0.03;
      pushLocalBox(cx, cy, cz, sh.rotationY, 0, ly, 0, w - 0.04, 0.04, d, [0.8, 0.62, 0.4], 0.046, ['top', 'front']);
      if (lvl < 4) {
        const bc = bookColors[lvl % bookColors.length];
        pushLocalBox(cx, cy, cz, sh.rotationY, -w * 0.16, ly + 0.15, 0.02, w * 0.44, 0.26, d * 0.68, bc, 0.042, ['top', 'front']);
        const bc2 = bookColors[(lvl + 2) % bookColors.length];
        pushLocalBox(cx, cy, cz, sh.rotationY, w * 0.24, ly + 0.12, 0.02, w * 0.28, 0.2, d * 0.64, bc2, 0.042, ['top', 'front']);
      }
    }
  }

  // Double-door Wardrobe along South wall
  {
    const wd = objects[8];
    const [cx, cy, cz] = wd.position;
    const [w, h, d] = wd.size;
    pushLocalBox(cx, cy, cz, wd.rotationY, 0, h / 2, 0, w, h, d, [0.9, 0.89, 0.86], 0.05, ['top', 'front', 'left', 'right']);
    pushLocalBox(cx, cy, cz, wd.rotationY, 0, h / 2, d / 2 + 0.012, 0.03, h * 0.94, 0.02, [0.42, 0.45, 0.5], 0.044, ['front']);
    pushLocalBox(cx, cy, cz, wd.rotationY, -0.09, h * 0.5, d / 2 + 0.025, 0.03, 0.42, 0.03, [0.6, 0.44, 0.29], 0.04, ['front']);
    pushLocalBox(cx, cy, cz, wd.rotationY, 0.09, h * 0.5, d / 2 + 0.025, 0.03, 0.42, 0.03, [0.6, 0.44, 0.29], 0.04, ['front']);
  }

  // Potted Plant in Southeast Corner
  {
    const pl = objects[9];
    const [cx, cy, cz] = pl.position;
    const [w, h] = pl.size;
    const potH = h * 0.34;
    for (let ring = 0; ring <= 8; ring++) {
      const y = (ring / 8) * potH;
      const r = w * (0.26 + (ring / 8) * 0.11);
      for (let a = 0; a < 24; a++) {
        const th = (a / 24) * Math.PI * 2;
        pushPt(cx + Math.cos(th) * r, cy + y, cz + Math.sin(th) * r, 0.8, 0.44, 0.27, 0.008);
      }
    }
    const clusters: [number, number, number, number][] = [
      [0, h * 0.72, 0, w * 0.42],
      [-w * 0.2, h * 0.62, w * 0.14, w * 0.28],
      [w * 0.2, h * 0.66, -w * 0.12, w * 0.3],
      [0.04, h * 0.86, 0.05, w * 0.28],
    ];
    for (const [ox, oy, oz, rad] of clusters) {
      for (let i = 0; i < 140; i++) {
        const u = rand() * 2 - 1;
        const th = rand() * Math.PI * 2;
        const sr = Math.sqrt(Math.max(0, 1 - u * u)) * rad * (0.82 + rand() * 0.22);
        const shade = 0.82 + rand() * 0.34;
        pushPt(
          cx + ox + Math.cos(th) * sr,
          cy + oy + u * rad * 0.85,
          cz + oz + Math.sin(th) * sr,
          0.17 * shade,
          0.65 * shade,
          0.29 * shade,
          0.012
        );
      }
    }
  }

  const pointCloud: PointCloudData = {
    positions: new Float32Array(posList),
    colors: new Float32Array(colList),
    frameIndices: new Uint16Array(frameList),
    count: posList.length / 3,
  };

  return {
    id: 'demo-bedroom-01',
    title: '示例房间 · 个人卧室与书桌区',
    createdAt: Date.now(),
    isDemo: true,
    roomType: '卧室 / 书房',
    summary:
      '4.6m × 3.8m × 2.75m 标准卧室，含双人床、原木床头柜、实木书桌与显示器、人体工学椅、展示书架、双门衣柜与落地绿植（点击右上角「实时建图」即可体验真机/模拟3D扫描）',
    pipelineMode: '示例数据 · 3D体素融合 + 彩色点云 + 建筑级参数化白模',
    pointCloud,
    trajectory,
    structure,
    objects,
    keyframes: [],
  };
}
