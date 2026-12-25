const DEFAULT_BUILTIN_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const FALLBACK_BUILTIN_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';

const VALID_CATEGORIES = new Set([
  'bed',
  'desk',
  'table',
  'nightstand',
  'chair',
  'sofa',
  'wardrobe',
  'cabinet',
  'shelf',
  'tv',
  'monitor',
  'laptop',
  'lamp',
  'plant',
  'ac',
  'fridge',
  'washer',
  'appliance',
  'trash_bin',
  'luggage',
  'fan',
  'door',
  'window',
  'small_item',
]);

const CATEGORY_ALIASES = {
  couch: 'sofa',
  loveseat: 'sofa',
  sectional: 'sofa',
  armchair: 'chair',
  stool: 'chair',
  office_chair: 'chair',
  gaming_chair: 'chair',
  swivel_chair: 'chair',
  dining_chair: 'chair',
  dining_table: 'table',
  coffee_table: 'table',
  side_table: 'table',
  tea_table: 'table',
  bedside_table: 'nightstand',
  bedside_cabinet: 'nightstand',
  workstation: 'desk',
  computer_desk: 'desk',
  study_desk: 'desk',
  vanity: 'desk',
  dressing_table: 'desk',
  closet: 'wardrobe',
  armoire: 'wardrobe',
  cupboard: 'cabinet',
  dresser: 'cabinet',
  chest_of_drawers: 'cabinet',
  tv_stand: 'cabinet',
  tv_cabinet: 'cabinet',
  media_console: 'cabinet',
  shoe_cabinet: 'cabinet',
  sideboard: 'cabinet',
  console: 'cabinet',
  bookcase: 'shelf',
  bookshelf: 'shelf',
  rack: 'shelf',
  storage_rack: 'shelf',
  shelving: 'shelf',
  television: 'tv',
  screen: 'monitor',
  display: 'monitor',
  computer: 'monitor',
  desktop: 'monitor',
  pc_monitor: 'monitor',
  notebook: 'laptop',
  macbook: 'laptop',
  light: 'lamp',
  floor_lamp: 'lamp',
  desk_lamp: 'lamp',
  table_lamp: 'lamp',
  potted_plant: 'plant',
  flower: 'plant',
  houseplant: 'plant',
  air_conditioner: 'ac',
  aircon: 'ac',
  hvac: 'ac',
  refrigerator: 'fridge',
  freezer: 'fridge',
  washing_machine: 'washer',
  laundry_machine: 'washer',
  dryer: 'washer',
  microwave: 'appliance',
  air_purifier: 'appliance',
  purifier: 'appliance',
  humidifier: 'appliance',
  water_dispenser: 'appliance',
  printer: 'appliance',
  speaker: 'appliance',
  router: 'appliance',
  heater: 'appliance',
  trash: 'trash_bin',
  trashcan: 'trash_bin',
  trash_can: 'trash_bin',
  garbage_bin: 'trash_bin',
  waste_bin: 'trash_bin',
  bin: 'trash_bin',
  suitcase: 'luggage',
  baggage: 'luggage',
  trolley: 'luggage',
  electric_fan: 'fan',
  standing_fan: 'fan',
  tower_fan: 'fan',
  doorway: 'door',
  room_door: 'door',
  bedroom_door: 'door',
  glass_window: 'window',
  bay_window: 'window',
};

const VALID_PLACEMENTS = new Set(['against_wall', 'corner', 'center', 'on_surface', 'on_wall']);

const PLACEMENT_ALIASES = {
  wall: 'against_wall',
  by_wall: 'against_wall',
  near_wall: 'against_wall',
  along_wall: 'against_wall',
  againstwall: 'against_wall',
  靠墙: 'against_wall',
  贴墙: 'against_wall',
  沿墙: 'against_wall',
  wall_mounted: 'on_wall',
  mounted: 'on_wall',
  onwall: 'on_wall',
  hanging: 'on_wall',
  embedded: 'on_wall',
  壁挂: 'on_wall',
  墙上: 'on_wall',
  嵌墙: 'on_wall',
  in_corner: 'corner',
  by_corner: 'corner',
  wall_corner: 'corner',
  角落: 'corner',
  墙角: 'corner',
  middle: 'center',
  room_center: 'center',
  freestanding: 'center',
  free_standing: 'center',
  floor: 'center',
  on_floor: 'center',
  中央: 'center',
  中间: 'center',
  室内中央: 'center',
  surface: 'on_surface',
  on_desk: 'on_surface',
  on_table: 'on_surface',
  tabletop: 'on_surface',
  desktop: 'on_surface',
  onsurface: 'on_surface',
  on_top: 'on_surface',
  桌面: 'on_surface',
  桌上: 'on_surface',
  台面: 'on_surface',
  表面: 'on_surface',
};

const ON_SURFACE_CATEGORIES = new Set(['monitor', 'laptop', 'lamp', 'small_item']);
const ON_WALL_CATEGORIES = new Set(['window', 'door', 'ac']);
const CENTER_CATEGORIES = new Set(['chair', 'table']);

// Exclude flat room surfaces, floor coverings, curtains, wall art & lighting reflections
// (Windows and doors are now supported as true architectural wall openings!)
const EXCLUDED_RAW_CATEGORIES = new Set([
  'wall',
  'floor',
  'ceiling',
  'curtain',
  'curtains',
  'blind',
  'blinds',
  'rug',
  'carpet',
  'mat',
  'painting',
  'poster',
  'artwork',
  'art',
  'frame',
  'picture_frame',
  'photo_frame',
  'wall_art',
  'wallpaper',
  'baseboard',
  'shadow',
  'reflection',
  'person',
  'human',
]);

const EXCLUDED_ARCH_ZH_RE =
  /(?:窗帘|纱帘|百叶窗|墙壁|墙面|墙体|背景墙|隔墙|护墙板|地板|地面|瓷砖|地砖|天花板|屋顶|房顶|吊顶|踢脚线|装饰画|挂画|壁画|油画|画框|相框|照片墙|海报|挂毯|地毯|地垫|脚垫|阴影|反光|人影|人物)/;
const EXCLUDED_ARCH_ZH_SUFFIX_RE = /^(?:[\s\u4e00-\u9fa5]{0,4})墙$/;
const EXCLUDED_ARCH_EN_RE =
  /\b(?:curtains?|drapes?|blinds?|walls?|floors?|flooring|ceilings?|baseboards?|rugs?|carpets?|mats?|paintings?|posters?|artworks?|wall[\s_-]?art|picture[\s_-]?frames?|photo[\s_-]?frames?|framed[\s_-]?art|shadows?|persons?)\b/i;

const CATEGORY_DIM_BOUNDS = {
  bed: { w: [1.0, 2.3], d: [1.85, 2.3], h: [0.45, 1.3] },
  desk: { w: [0.8, 2.2], d: [0.45, 0.95], h: [0.68, 0.85] },
  table: { w: [0.45, 1.9], d: [0.4, 1.15], h: [0.35, 0.82] },
  nightstand: { w: [0.35, 0.68], d: [0.32, 0.56], h: [0.4, 0.65] },
  chair: { w: [0.42, 0.82], d: [0.42, 0.82], h: [0.72, 1.32] },
  sofa: { w: [1.1, 3.0], d: [0.72, 1.15], h: [0.68, 1.05] },
  wardrobe: { w: [0.75, 2.6], d: [0.45, 0.72], h: [1.75, 2.42] },
  cabinet: { w: [0.55, 2.2], d: [0.3, 0.62], h: [0.42, 1.28] },
  shelf: { w: [0.5, 1.8], d: [0.25, 0.52], h: [0.85, 2.25] },
  tv: { w: [0.8, 1.85], d: [0.08, 0.28], h: [0.48, 1.1] },
  monitor: { w: [0.45, 0.88], d: [0.12, 0.28], h: [0.32, 0.58] },
  laptop: { w: [0.28, 0.44], d: [0.2, 0.32], h: [0.14, 0.28] },
  lamp: { w: [0.14, 0.48], d: [0.14, 0.48], h: [0.28, 0.65] },
  plant: { w: [0.22, 0.82], d: [0.22, 0.82], h: [0.28, 1.85] },
  ac: { w: [0.75, 1.15], d: [0.18, 0.32], h: [0.26, 0.38] },
  fridge: { w: [0.52, 0.96], d: [0.54, 0.78], h: [1.35, 1.98] },
  washer: { w: [0.55, 0.72], d: [0.52, 0.7], h: [0.8, 0.96] },
  appliance: { w: [0.2, 0.65], d: [0.2, 0.55], h: [0.22, 0.95] },
  trash_bin: { w: [0.2, 0.4], d: [0.2, 0.4], h: [0.26, 0.55] },
  luggage: { w: [0.34, 0.58], d: [0.22, 0.38], h: [0.52, 0.82] },
  fan: { w: [0.32, 0.52], d: [0.32, 0.52], h: [0.75, 1.42] },
  door: { w: [0.78, 1.15], d: [0.08, 0.16], h: [1.95, 2.25] },
  window: { w: [0.8, 2.4], d: [0.08, 0.18], h: [0.95, 1.85] },
  small_item: { w: [0.12, 0.62], d: [0.12, 0.52], h: [0.12, 0.52] },
};

const FLOOR_LAMP_DIM_BOUNDS = { w: [0.25, 0.52], d: [0.25, 0.52], h: [1.42, 1.82] };
const STANDING_AC_DIM_BOUNDS = { w: [0.38, 0.58], d: [0.34, 0.5], h: [1.65, 1.92] };

const MIME_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.onnx': 'application/octet-stream',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Range',
};

const HASHED_ASSET_RE = /^\/assets\/.+-[a-zA-Z0-9_-]{6,}\.(js|mjs|css|wasm|png|jpg|webp|svg|woff2?)$/i;

function jsonResponse(data, status = 200) {
  return Response.json(data, {
    status,
    headers: CORS_HEADERS,
  });
}

function isExcludedArchitecturalItem(name, rawCategory) {
  if (typeof rawCategory === 'string') {
    const catKey = rawCategory.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (EXCLUDED_RAW_CATEGORIES.has(catKey)) return true;
  }
  const text = String(name || '').trim();
  if (!text) return true;
  if (EXCLUDED_ARCH_ZH_RE.test(text) || EXCLUDED_ARCH_ZH_SUFFIX_RE.test(text)) return true;
  const enSanitized = text
    .toLowerCase()
    .replace(/\b(?:floor|wall|table|desk)[\s_-]?lamps?\b/g, '')
    .replace(/\b(?:double|sliding|two)[\s_-]?door[\s_-]?(?:wardrobe|cabinet|closet|fridge|refrigerator)\b/g, '');
  if (EXCLUDED_ARCH_EN_RE.test(enSanitized)) return true;
  return false;
}

function isFloorLampName(name) {
  const s = String(name || '').toLowerCase();
  return s.includes('落地灯') || /\bfloor[\s_-]?lamp\b/.test(s);
}

function isStandingAcName(name) {
  const s = String(name || '').toLowerCase();
  return s.includes('立式空调') || s.includes('柜机空调') || s.includes('空调柜机');
}

function isNightstandName(name) {
  const s = String(name || '').toLowerCase();
  return s.includes('床头柜') || /\b(?:nightstand|bedside[\s_-]?(?:table|cabinet))\b/.test(s);
}

function normalizeCategory(raw) {
  if (typeof raw !== 'string') return 'small_item';
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (VALID_CATEGORIES.has(key)) return key;
  if (CATEGORY_ALIASES[key]) return CATEGORY_ALIASES[key];
  for (const cat of VALID_CATEGORIES) {
    if (cat.length >= 3 && key.includes(cat)) return cat;
  }
  return 'small_item';
}

function resolveCategoryWithName(rawCategory, name) {
  const s = String(name || '').trim().toLowerCase();
  if (s.includes('空调')) return 'ac';
  if (s.includes('冰箱') || s.includes('冰柜')) return 'fridge';
  if (s.includes('洗衣机') || s.includes('烘干机')) return 'washer';
  if (s.includes('垃圾桶') || s.includes('废纸篓')) return 'trash_bin';
  if (s.includes('行李箱') || s.includes('拉杆箱')) return 'luggage';
  if (s.includes('风扇') || s.includes('电扇') || s.includes('循环扇')) return 'fan';
  if (isNightstandName(s)) return 'nightstand';
  if (isFloorLampName(s) || s.includes('台灯') || s.includes('床头灯') || s.includes('吊灯') || s.includes('吸顶灯')) return 'lamp';
  if (s.includes('电视柜') || s.includes('鞋柜') || s.includes('斗柜') || s.includes('矮柜') || s.includes('边柜') || s.includes('餐边柜') || s.includes('储物柜') || s.includes('抽屉柜')) return 'cabinet';
  if (s.includes('衣柜') || s.includes('衣橱') || s.includes('大柜')) return 'wardrobe';
  if (s.includes('书架') || s.includes('书柜') || s.includes('置物架') || s.includes('展示架') || s.includes('货架') || s.includes('晾衣架')) return 'shelf';
  if (s.includes('书桌') || s.includes('电脑桌') || s.includes('办公桌') || s.includes('写字台') || s.includes('梳妆台') || s.includes('工作台')) return 'desk';
  if (s.includes('茶几') || s.includes('餐桌') || s.includes('圆桌') || s.includes('边桌') || s.includes('小桌')) return 'table';
  if (s.includes('双人床') || s.includes('单人床') || s.includes('床铺') || s.includes('大床') || s === '床' || s.endsWith('床')) return 'bed';
  if (s.includes('沙发') || s.includes('贵妃椅')) return 'sofa';
  if (s.includes('椅') || s.includes('凳') || s.includes('座')) return 'chair';
  if (s.includes('电视')) return 'tv';
  if (s.includes('显示器') || s.includes('电脑屏') || s.includes('一体机')) return 'monitor';
  if (s.includes('笔记本') || s.includes('macbook') || s.includes('手提电脑')) return 'laptop';
  if (s.includes('绿植') || s.includes('盆栽') || s.includes('植物') || s.includes('花盆') || s.includes('龟背竹') || s.includes('发财树')) return 'plant';
  if (s.includes('净化器') || s.includes('加湿器') || s.includes('饮水机') || s.includes('微波炉') || s.includes('烤箱') || s.includes('打印机') || s.includes('音箱') || s.includes('路由器') || s.includes('取暖器') || s.includes('扫地机')) return 'appliance';
  if (s.includes('窗户') || s.includes('飘窗') || s.includes('落地窗') || s.includes('玻璃窗') || s === '窗') return 'window';
  if ((s.includes('房门') || s.includes('木门') || s.includes('入户门') || s.includes('卧室门') || s.includes('推拉门') || s === '门') && !s.includes('柜') && !s.includes('冰箱')) return 'door';
  return normalizeCategory(rawCategory);
}

function defaultPlacementForCategory(category, name = '') {
  if (isFloorLampName(name)) return 'corner';
  if (category === 'ac') return isStandingAcName(name) ? 'corner' : 'on_wall';
  if (ON_WALL_CATEGORIES.has(category)) return 'on_wall';
  if (category === 'trash_bin' || category === 'fan' || category === 'plant') return 'corner';
  if (ON_SURFACE_CATEGORIES.has(category)) return 'on_surface';
  if (CENTER_CATEGORIES.has(category)) return 'center';
  return 'against_wall';
}

function normalizePlacement(raw, category, name = '') {
  const floorLamp = isFloorLampName(name);
  if (category === 'window' || category === 'door') return 'on_wall';
  if (category === 'ac') return isStandingAcName(name) ? 'corner' : 'on_wall';

  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    let resolved = null;
    if (VALID_PLACEMENTS.has(key)) resolved = key;
    else if (PLACEMENT_ALIASES[key]) resolved = PLACEMENT_ALIASES[key];
    else if (key.includes('mount') || key.includes('壁挂') || key.includes('墙上')) resolved = 'on_wall';
    else if (key.includes('corner') || key.includes('角')) resolved = 'corner';
    else if (
      key.includes('surface') ||
      key.includes('tabletop') ||
      key.includes('desktop') ||
      key.includes('on_desk') ||
      key.includes('on_table') ||
      key.includes('桌') ||
      key.includes('台面')
    ) {
      resolved = 'on_surface';
    } else if (key.includes('center') || key.includes('middle') || key.includes('中')) {
      resolved = 'center';
    } else if (key.includes('wall') || key.includes('墙')) {
      resolved = 'against_wall';
    }
    if (resolved) {
      if (floorLamp && resolved === 'on_surface') return 'corner';
      return resolved;
    }
  }
  return defaultPlacementForCategory(category, name);
}

function getDimBounds(category, name = '') {
  if (isFloorLampName(name)) return FLOOR_LAMP_DIM_BOUNDS;
  if (category === 'ac' && isStandingAcName(name)) return STANDING_AC_DIM_BOUNDS;
  return CATEGORY_DIM_BOUNDS[category] || { w: [0.12, 3.0], d: [0.12, 3.0], h: [0.12, 2.5] };
}

function clampOptionalMeters(value, minVal, maxVal, decimals = 2) {
  if (value == null || value === '' || typeof value === 'boolean') return undefined;
  let num;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return undefined;
    const cmMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(?:cm|厘米)$/);
    const mMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(?:m|米)?$/);
    if (cmMatch) {
      num = Number(cmMatch[1]) / 100;
    } else if (mMatch) {
      num = Number(mMatch[1]);
    } else {
      return undefined;
    }
  } else {
    return undefined;
  }
  if (!Number.isFinite(num)) return undefined;
  const clamped = Math.max(minVal, Math.min(maxVal, num));
  return Number(clamped.toFixed(decimals));
}

function clampUnit(value, fallback = 0.5, minVal = 0, maxVal = 1) {
  let num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  if (num > 2 && num <= 100) num /= 100;
  else if (num > 100 && num <= 1000) num /= 1000;
  return Number(Math.max(minVal, Math.min(maxVal, num)).toFixed(3));
}

function normalizeHexColor(raw) {
  if (typeof raw !== 'string') return undefined;
  const m = raw.trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!m) return undefined;
  return `#${m[1].toLowerCase()}`;
}

function parseConfidence(raw, fallback = 0.78) {
  let n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  if (n > 1 && n <= 100) n /= 100;
  return Number(Math.max(0, Math.min(1, n)).toFixed(2));
}

/**
 * Parses bounding box flexibly from:
 * - `bbox: [x1, y1, x2, y2]` (0..1000 or 0..1)
 * - `box_2d: [ymin, xmin, ymax, xmax]` (Gemini/Gemma 0..1000 convention)
 * - legacy `relativeX / relativeY / relativeW / relativeH`
 */
function parseNormalizedBox(item) {
  const normCoord = (v) => {
    let n = Number(v);
    if (!Number.isFinite(n)) return NaN;
    if (n > 1.5 && n <= 1000) n /= 1000;
    else if (n > 1.0 && n <= 1.5) n = 1.0;
    return Math.max(0, Math.min(1, n));
  };

  if (Array.isArray(item.bbox) && item.bbox.length === 4) {
    const x1 = normCoord(item.bbox[0]);
    const y1 = normCoord(item.bbox[1]);
    const x2 = normCoord(item.bbox[2]);
    const y2 = normCoord(item.bbox[3]);
    if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      const top = Math.min(y1, y2);
      const bottom = Math.max(y1, y2);
      const w = right - left;
      const h = bottom - top;
      if (w >= 0.03 && h >= 0.03) {
        return {
          relativeX: Number(((left + right) * 0.5).toFixed(3)),
          relativeY: Number(((top + bottom) * 0.5).toFixed(3)),
          relativeW: Number(Math.min(0.95, w).toFixed(3)),
          relativeH: Number(Math.min(0.95, h).toFixed(3)),
        };
      }
    }
  }

  if (Array.isArray(item.box_2d) && item.box_2d.length === 4) {
    const y1 = normCoord(item.box_2d[0]);
    const x1 = normCoord(item.box_2d[1]);
    const y2 = normCoord(item.box_2d[2]);
    const x2 = normCoord(item.box_2d[3]);
    if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      const top = Math.min(y1, y2);
      const bottom = Math.max(y1, y2);
      const w = right - left;
      const h = bottom - top;
      if (w >= 0.03 && h >= 0.03) {
        return {
          relativeX: Number(((left + right) * 0.5).toFixed(3)),
          relativeY: Number(((top + bottom) * 0.5).toFixed(3)),
          relativeW: Number(Math.min(0.95, w).toFixed(3)),
          relativeH: Number(Math.min(0.95, h).toFixed(3)),
        };
      }
    }
  }

  return {
    relativeX: clampUnit(item.relativeX ?? item.x ?? item.cx, 0.5, 0.03, 0.97),
    relativeY: clampUnit(item.relativeY ?? item.y ?? item.cy, 0.5, 0.03, 0.97),
    relativeW: clampUnit(item.relativeW ?? item.w ?? item.width, 0.22, 0.04, 0.94),
    relativeH: clampUnit(item.relativeH ?? item.h ?? item.height, 0.22, 0.04, 0.94),
  };
}

function parseImageInput(rawBase64) {
  const trimmed = rawBase64.trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (match) {
    const mimeType = match[1].toLowerCase();
    const cleanBase64 = match[2].replace(/\s+/g, '');
    return { mimeType, cleanBase64, dataUri: `data:${mimeType};base64,${cleanBase64}` };
  }
  const cleanBase64 = trimmed.replace(/^data:image\/\w+;base64,/, '').replace(/\s+/g, '');
  return {
    mimeType: 'image/jpeg',
    cleanBase64,
    dataUri: `data:image/jpeg;base64,${cleanBase64}`,
  };
}

function extractWorkersAiText(result) {
  if (result == null) return '';
  if (typeof result === 'string') return result;

  const choice = Array.isArray(result.choices) ? result.choices[0] : null;
  if (choice) {
    const msg = choice.message || choice.delta || {};
    if (typeof msg.content === 'string' && msg.content.trim()) {
      return msg.content;
    }
    if (Array.isArray(msg.content)) {
      const joined = msg.content
        .map((part) => (typeof part === 'string' ? part : part?.text || ''))
        .join('');
      if (joined.trim()) return joined;
    }
    if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.trim()) {
      return msg.reasoning_content;
    }
    if (typeof msg.reasoning === 'string' && msg.reasoning.trim()) {
      return msg.reasoning;
    }
  }

  if (typeof result.response === 'string') return result.response;
  if (result.response && typeof result.response === 'object') {
    return JSON.stringify(result.response);
  }
  if (typeof result.result === 'string') return result.result;
  if (result.result && typeof result.result.response === 'string') {
    return result.result.response;
  }
  return '';
}

function tryParseJson(candidate) {
  if (!candidate || typeof candidate !== 'string') return null;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    try {
      const repaired = candidate.replace(/,\s*([}\]])/g, '$1');
      const parsed = JSON.parse(repaired);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;

  let text = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .trim();

  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    const fromFence = tryParseJson(fenceMatch[1].trim());
    if (fromFence) return fromFence;
  }

  const direct = tryParseJson(text);
  if (direct) return direct;

  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const parsed = tryParseJson(text.slice(start, i + 1));
          if (parsed) return parsed;
          break;
        }
      }
    }
  }

  const fallbackMatch = text.match(/\{[\s\S]*\}/);
  if (fallbackMatch) {
    const parsed = tryParseJson(fallbackMatch[0]);
    if (parsed) return parsed;
  }

  return salvageTruncatedVlmJson(text);
}

/**
 * Salvages complete JSON objects from a truncated VLM JSON response (e.g. if output hit token cap
 * on the last item), preventing all previously recognized objects in the frame from being discarded.
 */
function salvageTruncatedVlmJson(text) {
  if (!text || (!text.includes('"objects"') && !text.includes('"refinedObjects"') && !text.includes('"extraItems"'))) {
    return null;
  }

  const extractArrayObjects = (key) => {
    const keyIdx = text.indexOf(`"${key}"`);
    if (keyIdx === -1) return [];
    const arrStart = text.indexOf('[', keyIdx);
    if (arrStart === -1) return [];
    const items = [];
    let i = arrStart + 1;
    while (i < text.length) {
      const objStart = text.indexOf('{', i);
      if (objStart === -1) break;
      // Stop if we closed the array before the next object
      const between = text.slice(i, objStart);
      if (between.includes(']')) break;
      let depth = 0;
      let inStr = false;
      let esc = false;
      let objEnd = -1;
      for (let j = objStart; j < text.length; j++) {
        const ch = text[j];
        if (esc) {
          esc = false;
          continue;
        }
        if (ch === '\\' && inStr) {
          esc = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (inStr) continue;
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            objEnd = j;
            break;
          }
        }
      }
      if (objEnd === -1) break;
      const obj = tryParseJson(text.slice(objStart, objEnd + 1));
      if (obj) items.push(obj);
      i = objEnd + 1;
    }
    return items;
  };

  const objects = extractArrayObjects('objects');
  const refinedObjects = extractArrayObjects('refinedObjects');
  const extraItems = extractArrayObjects('extraItems');
  if (objects.length === 0 && refinedObjects.length === 0 && extraItems.length === 0) {
    return null;
  }

  const out = {};
  const rtMatch = text.match(/"roomType"\s*:\s*"([^"]{1,24})"/);
  if (rtMatch) out.roomType = rtMatch[1];
  const rwMatch = text.match(/"estRoomWidthM"\s*:\s*(\d+(?:\.\d+)?)/);
  if (rwMatch) out.estRoomWidthM = Number(rwMatch[1]);
  const rdMatch = text.match(/"estRoomDepthM"\s*:\s*(\d+(?:\.\d+)?)/);
  if (rdMatch) out.estRoomDepthM = Number(rdMatch[1]);
  if (objects.length > 0) out.objects = objects;
  if (refinedObjects.length > 0) out.refinedObjects = refinedObjects;
  if (extraItems.length > 0) out.extraItems = extraItems;
  return out;
}

function buildBatchPrompt(existingObjects) {
  const safeObjects = Array.isArray(existingObjects) ? existingObjects.slice(0, 30) : [];
  return `你是高精度室内3D空间语义建图视觉助手。这是手机环拍房间提取的编号关键帧拼图。
端侧初检列表：${JSON.stringify(safeObjects)}

严格规则：
1. 只识别画面中清晰可见、有明确轮廓的真实家具/电器/物品及房门/窗户，严禁猜测或编造画面外/模糊物体！看不清宁可不输出。
2. 严禁输出：墙面、地板、天花板、窗帘、挂画、海报、相框、地毯、阴影。
3. category 仅限：bed|desk|table|nightstand|chair|sofa|wardrobe|cabinet|shelf|tv|monitor|laptop|lamp|plant|ac|fridge|washer|appliance|trash_bin|luggage|fan|door|window|small_item。
   - 准确区分：床头柜用 nightstand；电视柜/鞋柜/斗柜用 cabinet；高衣柜用 wardrobe；书架/置物架用 shelf；壁挂空调/房门/窗户用 on_wall。
4. placement 仅限：against_wall|corner|center|on_surface|on_wall。
5. color 填物体主体真实十六进制颜色（如 "#8b5a2b"、"#2c3e50"、"#e8e4dc"）。
6. confidence 填 0.60-0.99 真实把握度；distanceM 填相机到物体米数(0.5-6.5)。

仅输出严格JSON：
{
  "roomType": "卧室/书房/客厅/公寓",
  "summary": "一句话描述房间真实布局",
  "estRoomWidthM": 4.0,
  "estRoomDepthM": 4.2,
  "refinedObjects": [
    {
      "id": "原ID",
      "name": "精准中文名（如 胡桃木书桌、黑色电竞椅、27寸显示器）",
      "category": "desk",
      "confidence": 0.92,
      "color": "#7c5838",
      "distanceM": 2.1,
      "placement": "against_wall",
      "estWidthM": 1.4,
      "estDepthM": 0.7,
      "estHeightM": 0.75,
      "note": "简短真实材质与颜色特征"
    }
  ],
  "extraItems": [
    {
      "name": "画面明显可见但漏检的真实物品/家具/门窗中文名",
      "category": "wardrobe",
      "confidence": 0.88,
      "color": "#dcd8d0",
      "frameIndex": 0,
      "bbox": [120, 180, 420, 880],
      "distanceM": 2.6,
      "placement": "against_wall",
      "estWidthM": 1.4,
      "estDepthM": 0.58,
      "estHeightM": 2.1
    }
  ]
}`;
}

function buildLivePrompt(knownObjects) {
  const known = Array.isArray(knownObjects)
    ? knownObjects
        .filter((s) => typeof s === 'string' && s.trim())
        .map((s) => s.trim())
        .slice(0, 14)
    : [];
  const knownHint =
    known.length > 0 ? `\n已建图物体（同一物体请沿用原名）：${JSON.stringify(known)}` : '';

  return `识别当前室内画面中清晰可见的家具、电器、物品及门窗（最多7个）。${knownHint}
规则：
1. 只输出轮廓清晰的真实物体，confidence >= 0.65，严禁猜测或输出墙/地板/天花板/窗帘/挂画/地毯/阴影/人。
2. category 仅限：bed|desk|table|nightstand|chair|sofa|wardrobe|cabinet|shelf|tv|monitor|laptop|lamp|plant|ac|fridge|washer|fan|appliance|trash_bin|luggage|door|window|small_item。
3. bbox 为紧贴物体的 [x1,y1,x2,y2]（0-1000整数）；color 为主体真实 HEX（如 "#8b5a2b"）；placement 为 against_wall|corner|center|on_surface|on_wall（门/窗/壁挂空调填 on_wall）。
4. distanceM 填距离(米)，estWidthM/estDepthM/estHeightM 填真实尺寸(米)。

严格输出紧凑单行或标准JSON（不要Markdown代码块）：
{"roomType":"卧室","estRoomWidthM":3.8,"estRoomDepthM":4.2,"objects":[{"name":"原木电脑桌","category":"desk","confidence":0.91,"color":"#c69c6d","bbox":[180,420,740,860],"distanceM":2.0,"placement":"against_wall","estWidthM":1.4,"estDepthM":0.7,"estHeightM":0.75}]}`;
}

function attachOptionalSpatialFields(out, item, category, name) {
  const distanceM = clampOptionalMeters(
    item.distanceM ?? item.distance_m ?? item.distance,
    0.45,
    6.5,
    2
  );
  if (distanceM !== undefined) out.distanceM = distanceM;

  const bounds = getDimBounds(category, name);
  const estWidthM = clampOptionalMeters(
    item.estWidthM ?? item.est_width_m ?? item.widthM,
    bounds.w[0],
    bounds.w[1],
    2
  );
  if (estWidthM !== undefined) out.estWidthM = estWidthM;

  const estDepthM = clampOptionalMeters(
    item.estDepthM ?? item.est_depth_m ?? item.depthM,
    bounds.d[0],
    bounds.d[1],
    2
  );
  if (estDepthM !== undefined) out.estDepthM = estDepthM;

  const estHeightM = clampOptionalMeters(
    item.estHeightM ?? item.est_height_m ?? item.heightM,
    bounds.h[0],
    bounds.h[1],
    2
  );
  if (estHeightM !== undefined) out.estHeightM = estHeightM;

  const color = normalizeHexColor(item.color ?? item.colorHex ?? item.primaryColor);
  if (color) out.color = color;

  if (isFloorLampName(name)) {
    if (out.estWidthM === undefined) out.estWidthM = 0.36;
    if (out.estDepthM === undefined) out.estDepthM = 0.36;
    if (out.estHeightM === undefined) out.estHeightM = 1.62;
  } else if (category === 'nightstand') {
    if (out.estWidthM === undefined) out.estWidthM = 0.48;
    if (out.estDepthM === undefined) out.estDepthM = 0.44;
    if (out.estHeightM === undefined) out.estHeightM = 0.52;
  } else if (category === 'ac' && !isStandingAcName(name)) {
    if (out.estWidthM === undefined) out.estWidthM = 0.92;
    if (out.estDepthM === undefined) out.estDepthM = 0.22;
    if (out.estHeightM === undefined) out.estHeightM = 0.3;
  }
}

function attachOptionalRoomDims(payload, src) {
  const estRoomWidthM = clampOptionalMeters(
    src.estRoomWidthM ?? src.est_room_width_m ?? src.roomWidthM,
    2.0,
    9.0,
    2
  );
  if (estRoomWidthM !== undefined) payload.estRoomWidthM = estRoomWidthM;

  const estRoomDepthM = clampOptionalMeters(
    src.estRoomDepthM ?? src.est_room_depth_m ?? src.roomDepthM,
    2.0,
    9.0,
    2
  );
  if (estRoomDepthM !== undefined) payload.estRoomDepthM = estRoomDepthM;
}

function normalizeBatchPayload(parsed, provider, model) {
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  const refinedObjects = Array.isArray(src.refinedObjects)
    ? src.refinedObjects
        .filter((item) => {
          if (!item || typeof item !== 'object' || item.id == null) return false;
          const rawName = String(item.name || '').trim() || '室内物品';
          if (isExcludedArchitecturalItem(rawName, item.category)) return false;
          const conf = parseConfidence(item.confidence, 0.82);
          return conf >= 0.55;
        })
        .slice(0, 30)
        .map((item) => {
          const name = String(item.name || '').trim() || '室内物品';
          const category = resolveCategoryWithName(item.category, name);
          const out = {
            id: String(item.id),
            name,
            category,
            confidence: parseConfidence(item.confidence, 0.84),
            placement: normalizePlacement(item.placement, category, name),
          };
          attachOptionalSpatialFields(out, item, category, name);
          if (typeof item.note === 'string' && item.note.trim()) {
            out.note = item.note.trim().slice(0, 40);
          }
          return out;
        })
    : [];

  const extraItems = Array.isArray(src.extraItems)
    ? src.extraItems
        .filter((item) => {
          if (!item || typeof item !== 'object' || !item.name) return false;
          if (isExcludedArchitecturalItem(item.name, item.category)) return false;
          return parseConfidence(item.confidence, 0.8) >= 0.58;
        })
        .slice(0, 14)
        .map((item) => {
          const name = String(item.name).trim().slice(0, 24);
          const category = resolveCategoryWithName(item.category, name);
          const frameIdx = Number.isFinite(Number(item.frameIndex))
            ? Math.max(0, Math.floor(Number(item.frameIndex)))
            : 0;
          const box = parseNormalizedBox(item);
          const out = {
            name,
            category,
            confidence: parseConfidence(item.confidence, 0.82),
            frameIndex: frameIdx,
            ...box,
            placement: normalizePlacement(item.placement, category, name),
          };
          attachOptionalSpatialFields(out, item, category, name);
          return out;
        })
    : [];

  const payload = {
    provider,
    model,
    roomType: typeof src.roomType === 'string' && src.roomType.trim() ? src.roomType.trim().slice(0, 24) : '室内房间',
    summary: typeof src.summary === 'string' ? src.summary.trim().slice(0, 160) : '',
    refinedObjects,
    extraItems,
  };
  attachOptionalRoomDims(payload, src);
  return payload;
}

function normalizeLivePayload(parsed, provider, model) {
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  const rawList = Array.isArray(src.objects)
    ? src.objects
    : Array.isArray(src.items)
      ? src.items
      : [];

  const objects = rawList
    .filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const rawName = item.name || item.label;
      if (!rawName) return false;
      if (isExcludedArchitecturalItem(rawName, item.category)) return false;
      const conf = parseConfidence(item.confidence, 0.78);
      if (conf < 0.58) return false;
      return true;
    })
    .slice(0, 10)
    .map((item) => {
      const name = String(item.name || item.label).trim().slice(0, 24);
      const category = resolveCategoryWithName(item.category, name);
      const box = parseNormalizedBox(item);
      const out = {
        name,
        category,
        confidence: parseConfidence(item.confidence, 0.8),
        ...box,
        placement: normalizePlacement(item.placement, category, name),
      };
      attachOptionalSpatialFields(out, item, category, name);
      if (typeof item.note === 'string' && item.note.trim()) {
        out.note = item.note.trim().slice(0, 40);
      }
      return out;
    })
    .filter((obj) => !(obj.relativeW > 0.92 && obj.relativeH > 0.92));

  const payload = {
    provider,
    model,
    roomType: typeof src.roomType === 'string' && src.roomType.trim() ? src.roomType.trim().slice(0, 24) : '室内房间',
    objects,
  };
  if (typeof src.summary === 'string' && src.summary.trim()) {
    payload.summary = src.summary.trim().slice(0, 120);
  }
  attachOptionalRoomDims(payload, src);
  return payload;
}

function isQuotaOrRateLimitError(err) {
  if (!err) return false;
  if (err.status === 429) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('4006') ||
    msg.includes('daily free allocation') ||
    msg.includes('10,000 neurons') ||
    msg.includes('neurons') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('quota')
  );
}

async function runWorkersAiModel(env, modelId, prompt, dataUri, mode) {
  const maxTokens = mode === 'live' ? 1150 : 1900;
  const messages = [
    {
      role: 'system',
      content:
        '你是高精度室内3D语义视觉识别引擎。严格仅返回合法紧凑JSON，严禁虚构不存在的物体，不要任何解释文字或Markdown代码块。',
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: dataUri } },
      ],
    },
  ];

  const payload = {
    messages,
    temperature: 0.1,
    max_tokens: maxTokens,
  };

  if (modelId.includes('gemma-4')) {
    payload.max_completion_tokens = maxTokens;
    payload.chat_template_kwargs = { enable_thinking: false };
  }

  const aiResp = await env.AI.run(modelId, payload);
  return extractWorkersAiText(aiResp);
}

async function runBuiltinWorkersAi(env, requestedModel, prompt, dataUri, mode) {
  const primaryModel =
    typeof requestedModel === 'string' && /^@(cf|hf)\//.test(requestedModel.trim())
      ? requestedModel.trim()
      : DEFAULT_BUILTIN_MODEL;

  const candidates =
    primaryModel === FALLBACK_BUILTIN_MODEL
      ? [primaryModel]
      : [primaryModel, FALLBACK_BUILTIN_MODEL];

  let lastError = null;
  let lastRawText = '';
  let usedModel = primaryModel;

  for (const modelId of candidates) {
    usedModel = modelId;
    try {
      const rawText = await runWorkersAiModel(env, modelId, prompt, dataUri, mode);
      lastRawText = rawText;
      const parsed = extractJsonObject(rawText);
      if (parsed) {
        return { parsed, model: modelId, rawText, quotaExceeded: false };
      }
      console.error(
        JSON.stringify({
          event: 'workers_ai_unparseable_json',
          model: modelId,
          mode,
          rawPreview: rawText.slice(0, 260),
        })
      );
    } catch (err) {
      lastError = err;
      const quotaHit = isQuotaOrRateLimitError(err);
      console.error(
        JSON.stringify({
          event: quotaHit ? 'workers_ai_quota_limit' : 'workers_ai_run_error',
          model: modelId,
          mode,
          message: err instanceof Error ? err.message : String(err),
        })
      );
      if (quotaHit) {
        return {
          parsed: null,
          model: modelId,
          rawText: '',
          quotaExceeded: true,
          warning: '云端免费视觉额度已达今日上限，已自动切换至端侧 AI 识别模式（次日自动恢复，也可在云端视觉设置填写自定义 API Key）',
        };
      }
    }
  }

  if (lastError && !lastRawText) {
    throw lastError;
  }
  return { parsed: null, model: usedModel, rawText: lastRawText, quotaExceeded: false };
}

async function runGeminiVlm({ apiKey, model, prompt, mimeType, cleanBase64, mode }) {
  const targetModel = (typeof model === 'string' && model.trim()) || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    targetModel
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            { inline_data: { mime_type: mimeType, data: cleanBase64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: mode === 'live' ? 1200 : 2000,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    const err = new Error(`Gemini API 返回错误 (${resp.status}): ${errText.slice(0, 300)}`);
    err.status = resp.status;
    throw err;
  }

  const data = await resp.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return { rawText, model: targetModel };
}

async function runOpenAiCompatibleVlm({ apiKey, baseUrl, model, prompt, dataUri, mode }) {
  const endpoint =
    (typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : 'https://api.openai.com/v1').replace(
      /\/$/,
      ''
    ) + '/chat/completions';
  const targetModel = (typeof model === 'string' && model.trim()) || 'gpt-4o-mini';

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: targetModel,
      temperature: 0.1,
      max_tokens: mode === 'live' ? 1200 : 2000,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: dataUri } },
          ],
        },
      ],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    const err = new Error(`VLM API 返回错误 (${resp.status}): ${errText.slice(0, 300)}`);
    err.status = resp.status;
    throw err;
  }

  const data = await resp.json();
  const rawText = data?.choices?.[0]?.message?.content || '';
  return { rawText, model: targetModel };
}

/**
 * Edge-cached HuggingFace ONNX model proxy (/api/hf/<repo>/resolve/<rev>/<file>)
 * Allows mobile phones on restricted/slow networks to fetch Depth Anything V2 through
 * Cloudflare's global edge with zero CORS issues and automatic hf-mirror fallback.
 */
async function proxyHuggingFace(request, url, ctx) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
  }

  const subPath = url.pathname.slice('/api/hf/'.length);
  if (!subPath || subPath.includes('..') || !/^(onnx-community|Xenova)\//i.test(subPath)) {
    return jsonResponse({ error: 'Forbidden model path' }, 403);
  }

  const hasRange = Boolean(request.headers.get('Range'));
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(url.toString(), { method: 'GET' });

  if (cache && !hasRange && request.method === 'GET') {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const upstreams = [
    `https://huggingface.co/${subPath}${url.search}`,
    `https://hf-mirror.com/${subPath}${url.search}`,
  ];

  const reqHeaders = new Headers();
  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) reqHeaders.set('Range', rangeHeader);
  reqHeaders.set('User-Agent', 'RoomMap3D-EdgeProxy/1.0');

  let upstreamRes = null;
  for (const target of upstreams) {
    try {
      const r = await fetch(target, {
        method: request.method,
        headers: reqHeaders,
        redirect: 'follow',
        cf: { cacheEverything: true, cacheTtl: 604800 },
      });
      if (r.ok || r.status === 206) {
        upstreamRes = r;
        break;
      }
      if (!upstreamRes) upstreamRes = r;
    } catch {
      // try next mirror
    }
  }

  if (!upstreamRes) {
    return jsonResponse({ error: 'Upstream model fetch failed' }, 502);
  }

  const outHeaders = new Headers();
  const ct = upstreamRes.headers.get('Content-Type') || resolveMimeType(subPath) || 'application/octet-stream';
  outHeaders.set('Content-Type', ct);
  const cl = upstreamRes.headers.get('Content-Length');
  if (cl) outHeaders.set('Content-Length', cl);
  const cr = upstreamRes.headers.get('Content-Range');
  if (cr) outHeaders.set('Content-Range', cr);
  const ar = upstreamRes.headers.get('Accept-Ranges');
  if (ar) outHeaders.set('Accept-Ranges', ar);
  outHeaders.set('Cache-Control', 'public, max-age=604800, immutable');
  outHeaders.set('Access-Control-Allow-Origin', '*');
  outHeaders.set('Cross-Origin-Resource-Policy', 'cross-origin');

  const response = new Response(request.method === 'HEAD' ? null : upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders,
  });

  if (cache && !hasRange && request.method === 'GET' && upstreamRes.status === 200) {
    const putPromise = cache.put(cacheKey, response.clone()).catch(() => {});
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(putPromise);
    }
  }

  return response;
}

function resolveMimeType(pathname) {
  const lower = pathname.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx !== -1 && dotIdx > lower.lastIndexOf('/')) {
    const ext = lower.slice(dotIdx);
    if (MIME_TYPES[ext]) return MIME_TYPES[ext];
  }
  return null;
}

async function serveStaticAsset(request, env, url) {
  const cleanRequest = new Request(url.toString(), { method: 'GET' });
  const assetRes = await env.ASSETS.fetch(cleanRequest);
  const headers = new Headers(assetRes.headers);

  headers.delete('etag');
  if (HASHED_ASSET_RE.test(url.pathname) && assetRes.ok) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    headers.set('Cache-Control', 'no-cache');
  }

  const explicitMime = resolveMimeType(url.pathname);
  if (explicitMime) {
    if (assetRes.ok) {
      headers.set('Content-Type', explicitMime);
    }
  } else if (assetRes.ok) {
    headers.set('Content-Type', 'text/html; charset=utf-8');
  }

  return new Response(request.method === 'HEAD' ? null : assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return jsonResponse({
        status: 'ok',
        service: 'roommap-3d',
        version: '2.1',
        runtime: 'cloudflare-workers',
        builtinVlm: Boolean(env.AI),
        vlmModel: DEFAULT_BUILTIN_MODEL,
        hfProxy: true,
        timestamp: Date.now(),
      });
    }

    if (url.pathname.startsWith('/api/hf/')) {
      return proxyHuggingFace(request, url, ctx);
    }

    if (url.pathname === '/api/vlm-identify') {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method Not Allowed' }, 405);
      }

      try {
        const body = await request.json();
        const {
          mode: rawMode = 'batch',
          provider: rawProvider = 'builtin',
          apiKey,
          baseUrl,
          model,
          contactSheetBase64,
          frameBase64,
          existingObjects = [],
          knownObjects = [],
        } = body || {};

        const mode = rawMode === 'live' ? 'live' : 'batch';
        const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
        const useBuiltin = rawProvider === 'builtin' || !trimmedKey;
        const effectiveProvider = useBuiltin
          ? 'builtin'
          : rawProvider === 'gemini'
            ? 'gemini'
            : 'openai';

        const imageInput =
          mode === 'live' ? frameBase64 || contactSheetBase64 : contactSheetBase64 || frameBase64;

        if (!imageInput || typeof imageInput !== 'string') {
          return jsonResponse(
            { error: mode === 'live' ? '缺少实时画面图像数据 (frameBase64)' : '缺少关键帧拼图数据 (contactSheetBase64)' },
            400
          );
        }

        const { mimeType, cleanBase64, dataUri } = parseImageInput(imageInput);
        if (!cleanBase64) {
          return jsonResponse({ error: '图像 Base64 数据为空' }, 400);
        }

        const prompt = mode === 'live' ? buildLivePrompt(knownObjects) : buildBatchPrompt(existingObjects);

        let parsed = null;
        let usedModel = DEFAULT_BUILTIN_MODEL;
        let quotaExceeded = false;
        let warning;

        if (effectiveProvider === 'builtin') {
          if (!env.AI) {
            return jsonResponse(
              { error: '云端内置视觉模型绑定 (env.AI) 尚未启用，请检查 Worker AI 绑定配置' },
              503
            );
          }
          const builtinResult = await runBuiltinWorkersAi(env, model, prompt, dataUri, mode);
          parsed = builtinResult.parsed;
          usedModel = builtinResult.model;
          quotaExceeded = Boolean(builtinResult.quotaExceeded);
          warning = builtinResult.warning;
        } else if (effectiveProvider === 'gemini') {
          const gemResult = await runGeminiVlm({
            apiKey: trimmedKey,
            model,
            prompt,
            mimeType,
            cleanBase64,
            mode,
          });
          usedModel = gemResult.model;
          parsed = extractJsonObject(gemResult.rawText);
        } else {
          const oaResult = await runOpenAiCompatibleVlm({
            apiKey: trimmedKey,
            baseUrl,
            model,
            prompt,
            dataUri,
            mode,
          });
          usedModel = oaResult.model;
          parsed = extractJsonObject(oaResult.rawText);
        }

        const resultPayload =
          mode === 'live'
            ? normalizeLivePayload(parsed, effectiveProvider, usedModel)
            : normalizeBatchPayload(parsed, effectiveProvider, usedModel);
        if (quotaExceeded) {
          resultPayload.quotaExceeded = true;
          if (warning) resultPayload.warning = warning;
        }
        return jsonResponse(resultPayload);
      } catch (err) {
        const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
        console.error(
          JSON.stringify({
            event: 'vlm_identify_error',
            status,
            message: err instanceof Error ? err.message : String(err),
          })
        );
        return jsonResponse(
          { error: err instanceof Error ? err.message : 'VLM 请求失败' },
          status
        );
      }
    }

    if (env.ASSETS) {
      return serveStaticAsset(request, env, url);
    }

    return new Response('Not Found', { status: 404 });
  },
};
