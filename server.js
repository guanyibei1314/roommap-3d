import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_WORKERS_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it';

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
  if (isFloorLampName(s) || s.includes('台灯') || s.includes('床头灯')) return 'lamp';
  if (s.includes('电视柜') || s.includes('鞋柜') || s.includes('斗柜') || s.includes('矮柜') || s.includes('边柜') || s.includes('储物柜') || s.includes('抽屉柜')) return 'cabinet';
  if (s.includes('衣柜') || s.includes('衣橱')) return 'wardrobe';
  if (s.includes('书架') || s.includes('书柜') || s.includes('置物架') || s.includes('展示架')) return 'shelf';
  if (s.includes('书桌') || s.includes('电脑桌') || s.includes('办公桌') || s.includes('写字台') || s.includes('梳妆台')) return 'desk';
  if (s.includes('茶几') || s.includes('餐桌') || s.includes('圆桌') || s.includes('边桌')) return 'table';
  if (s.includes('双人床') || s.includes('单人床') || s.includes('床铺') || s.includes('大床') || s === '床' || s.endsWith('床')) return 'bed';
  if (s.includes('沙发')) return 'sofa';
  if (s.includes('椅') || s.includes('凳')) return 'chair';
  if (s.includes('电视')) return 'tv';
  if (s.includes('显示器') || s.includes('电脑屏')) return 'monitor';
  if (s.includes('笔记本') || s.includes('macbook')) return 'laptop';
  if (s.includes('绿植') || s.includes('盆栽') || s.includes('植物') || s.includes('花盆')) return 'plant';
  if (s.includes('净化器') || s.includes('加湿器') || s.includes('饮水机') || s.includes('微波炉') || s.includes('打印机') || s.includes('音箱') || s.includes('路由器')) return 'appliance';
  if (s.includes('窗户') || s.includes('飘窗') || s.includes('落地窗') || s === '窗') return 'window';
  if ((s.includes('房门') || s.includes('木门') || s.includes('入户门') || s.includes('卧室门') || s === '门') && !s.includes('柜') && !s.includes('冰箱')) return 'door';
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
    else if (key.includes('surface') || key.includes('desk') || key.includes('table') || key.includes('桌')) resolved = 'on_surface';
    else if (key.includes('center') || key.includes('中')) resolved = 'center';
    else if (key.includes('wall') || key.includes('墙')) resolved = 'against_wall';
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
  if (typeof value === 'number') num = value;
  else if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    const cmMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(?:cm|厘米)$/);
    const mMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(?:m|米)?$/);
    if (cmMatch) num = Number(cmMatch[1]) / 100;
    else if (mMatch) num = Number(mMatch[1]);
    else return undefined;
  } else return undefined;
  if (!Number.isFinite(num)) return undefined;
  return Number(Math.max(minVal, Math.min(maxVal, num)).toFixed(decimals));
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
  return m ? `#${m[1].toLowerCase()}` : undefined;
}

function parseConfidence(raw, fallback = 0.78) {
  let n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  if (n > 1 && n <= 100) n /= 100;
  return Number(Math.max(0, Math.min(1, n)).toFixed(2));
}

function parseNormalizedBox(item) {
  const normCoord = (v) => {
    let n = Number(v);
    if (!Number.isFinite(n)) return NaN;
    if (n > 1.5 && n <= 1000) n /= 1000;
    else if (n > 1.0 && n <= 1.5) n = 1.0;
    return Math.max(0, Math.min(1, n));
  };
  if (Array.isArray(item.bbox) && item.bbox.length === 4) {
    const [x1, y1, x2, y2] = item.bbox.map(normCoord);
    if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
      const l = Math.min(x1, x2), r = Math.max(x1, x2), t = Math.min(y1, y2), b = Math.max(y1, y2);
      if (r - l >= 0.03 && b - t >= 0.03) {
        return {
          relativeX: Number(((l + r) * 0.5).toFixed(3)),
          relativeY: Number(((t + b) * 0.5).toFixed(3)),
          relativeW: Number(Math.min(0.95, r - l).toFixed(3)),
          relativeH: Number(Math.min(0.95, b - t).toFixed(3)),
        };
      }
    }
  }
  if (Array.isArray(item.box_2d) && item.box_2d.length === 4) {
    const [y1, x1, y2, x2] = item.box_2d.map(normCoord);
    if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
      const l = Math.min(x1, x2), r = Math.max(x1, x2), t = Math.min(y1, y2), b = Math.max(y1, y2);
      if (r - l >= 0.03 && b - t >= 0.03) {
        return {
          relativeX: Number(((l + r) * 0.5).toFixed(3)),
          relativeY: Number(((t + b) * 0.5).toFixed(3)),
          relativeW: Number(Math.min(0.95, r - l).toFixed(3)),
          relativeH: Number(Math.min(0.95, b - t).toFixed(3)),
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
  return { mimeType: 'image/jpeg', cleanBase64, dataUri: `data:image/jpeg;base64,${cleanBase64}` };
}

function tryParseJson(candidate) {
  if (!candidate || typeof candidate !== 'string') return null;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    try {
      const parsed = JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      return null;
    }
  }
  return null;
}

function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const text = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .trim();
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    const fromFence = tryParseJson(fenceMatch[1].trim());
    if (fromFence) return fromFence;
  }
  const direct = tryParseJson(text);
  if (direct) return direct;
  const fallbackMatch = text.match(/\{[\s\S]*\}/);
  return fallbackMatch ? tryParseJson(fallbackMatch[0]) : null;
}

function attachOptionalSpatialFields(out, item, category, name) {
  const distanceM = clampOptionalMeters(item.distanceM ?? item.distance_m ?? item.distance, 0.45, 6.5, 2);
  if (distanceM !== undefined) out.distanceM = distanceM;
  const bounds = getDimBounds(category, name);
  const estWidthM = clampOptionalMeters(item.estWidthM ?? item.est_width_m ?? item.widthM, bounds.w[0], bounds.w[1], 2);
  if (estWidthM !== undefined) out.estWidthM = estWidthM;
  const estDepthM = clampOptionalMeters(item.estDepthM ?? item.est_depth_m ?? item.depthM, bounds.d[0], bounds.d[1], 2);
  if (estDepthM !== undefined) out.estDepthM = estDepthM;
  const estHeightM = clampOptionalMeters(item.estHeightM ?? item.est_height_m ?? item.heightM, bounds.h[0], bounds.h[1], 2);
  if (estHeightM !== undefined) out.estHeightM = estHeightM;
  const color = normalizeHexColor(item.color ?? item.colorHex ?? item.primaryColor);
  if (color) out.color = color;
}

function attachOptionalRoomDims(payload, src) {
  const w = clampOptionalMeters(src.estRoomWidthM ?? src.est_room_width_m ?? src.roomWidthM, 2.0, 9.0, 2);
  if (w !== undefined) payload.estRoomWidthM = w;
  const d = clampOptionalMeters(src.estRoomDepthM ?? src.est_room_depth_m ?? src.roomDepthM, 2.0, 9.0, 2);
  if (d !== undefined) payload.estRoomDepthM = d;
}

function buildBatchPrompt(existingObjects) {
  const safeObjects = Array.isArray(existingObjects) ? existingObjects.slice(0, 30) : [];
  return `你是高精度室内3D空间语义建图视觉助手。这是手机环拍房间提取的编号关键帧拼图。
端侧初检列表：${JSON.stringify(safeObjects)}
只识别画面中清晰可见的真实家具、电器、物品及房门/窗户，严禁猜测模糊物体，严禁输出墙/地板/天花板/窗帘/挂画/地毯。
category 仅限：bed|desk|table|nightstand|chair|sofa|wardrobe|cabinet|shelf|tv|monitor|laptop|lamp|plant|ac|fridge|washer|appliance|trash_bin|luggage|fan|door|window|small_item。
placement 仅限：against_wall|corner|center|on_surface|on_wall。
仅输出严格JSON：{"roomType":"卧室","summary":"...","estRoomWidthM":4.0,"estRoomDepthM":4.2,"refinedObjects":[{"id":"...","name":"...","category":"desk","confidence":0.9,"color":"#c69c6d","distanceM":2.1,"placement":"against_wall","estWidthM":1.4,"estDepthM":0.7,"estHeightM":0.75,"note":"..."}],"extraItems":[{"name":"...","category":"wardrobe","confidence":0.88,"color":"#dcd8d0","frameIndex":0,"bbox":[120,180,420,880],"distanceM":2.6,"placement":"against_wall"}]}`;
}

function buildLivePrompt(knownObjects) {
  const known = Array.isArray(knownObjects)
    ? knownObjects.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()).slice(0, 16)
    : [];
  const knownHint = known.length > 0 ? `\n已建图物体（同一物体请沿用原名）：${JSON.stringify(known)}` : '';
  return `你是高精度实时室内3D建图视觉专家。识别当前镜头中清晰可见的真实立体家具、电器、物品及房门/窗户（最多8个）。${knownHint}
严禁臆造！只输出清晰可见、confidence>=0.65的物体；严禁输出墙/地板/天花板/窗帘/地毯/挂画/阴影。
category：bed|desk|table|nightstand|chair|sofa|wardrobe|cabinet|shelf|tv|monitor|laptop|lamp|plant|ac|fridge|washer|appliance|trash_bin|luggage|fan|door|window|small_item。
bbox 为紧贴轮廓的 [x1,y1,x2,y2]（0-1000整数），color 为主体真实 HEX 颜色，placement：against_wall|corner|center|on_surface|on_wall。
仅输出严格JSON：{"roomType":"卧室","estRoomWidthM":3.8,"estRoomDepthM":4.2,"objects":[{"name":"原木书桌","category":"desk","confidence":0.9,"color":"#c69c6d","bbox":[180,420,740,860],"distanceM":2.0,"placement":"against_wall","estWidthM":1.4,"estDepthM":0.7,"estHeightM":0.75,"note":"木质桌面"}]}`;
}

function normalizeBatchPayload(parsed, provider, model) {
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  const refinedObjects = Array.isArray(src.refinedObjects)
    ? src.refinedObjects
        .filter((item) => item && typeof item === 'object' && item.id != null && !isExcludedArchitecturalItem(item.name, item.category) && parseConfidence(item.confidence, 0.82) >= 0.55)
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
          if (typeof item.note === 'string' && item.note.trim()) out.note = item.note.trim().slice(0, 40);
          return out;
        })
    : [];

  const extraItems = Array.isArray(src.extraItems)
    ? src.extraItems
        .filter((item) => item && typeof item === 'object' && item.name && !isExcludedArchitecturalItem(item.name, item.category) && parseConfidence(item.confidence, 0.8) >= 0.58)
        .slice(0, 14)
        .map((item) => {
          const name = String(item.name).trim().slice(0, 24);
          const category = resolveCategoryWithName(item.category, name);
          const frameIdx = Number.isFinite(Number(item.frameIndex)) ? Math.max(0, Math.floor(Number(item.frameIndex))) : 0;
          const out = {
            name,
            category,
            confidence: parseConfidence(item.confidence, 0.82),
            frameIndex: frameIdx,
            ...parseNormalizedBox(item),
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
  const rawList = Array.isArray(src.objects) ? src.objects : Array.isArray(src.items) ? src.items : [];
  const objects = rawList
    .filter((item) => item && typeof item === 'object' && (item.name || item.label) && !isExcludedArchitecturalItem(item.name || item.label, item.category) && parseConfidence(item.confidence, 0.78) >= 0.58)
    .slice(0, 10)
    .map((item) => {
      const name = String(item.name || item.label).trim().slice(0, 24);
      const category = resolveCategoryWithName(item.category, name);
      const out = {
        name,
        category,
        confidence: parseConfidence(item.confidence, 0.8),
        ...parseNormalizedBox(item),
        placement: normalizePlacement(item.placement, category, name),
      };
      attachOptionalSpatialFields(out, item, category, name);
      if (typeof item.note === 'string' && item.note.trim()) out.note = item.note.trim().slice(0, 40);
      return out;
    })
    .filter((obj) => !(obj.relativeW > 0.92 && obj.relativeH > 0.92));

  const payload = {
    provider,
    model,
    roomType: typeof src.roomType === 'string' && src.roomType.trim() ? src.roomType.trim().slice(0, 24) : '室内房间',
    objects,
  };
  if (typeof src.summary === 'string' && src.summary.trim()) payload.summary = src.summary.trim().slice(0, 120);
  attachOptionalRoomDims(payload, src);
  return payload;
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '16mb' }));

app.get('/api/health', (_req, res) => {
  const hasLocalEnvKey = Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
  res.json({
    status: 'ok',
    service: 'roommap-3d',
    version: '2.1',
    runtime: 'node-express',
    builtinVlm: hasLocalEnvKey,
    vlmModel: hasLocalEnvKey ? process.env.GEMINI_MODEL || process.env.OPENAI_MODEL || 'env-configured' : DEFAULT_WORKERS_AI_MODEL,
    hfProxy: true,
    timestamp: Date.now(),
  });
});

app.get('/api/hf/{*splat}', async (req, res) => {
  try {
    const subPath = req.path.slice('/api/hf/'.length);
    if (!subPath || subPath.includes('..') || !/^(onnx-community|Xenova)\//i.test(subPath)) {
      return res.status(403).json({ error: 'Forbidden model path' });
    }
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    const upstreams = [`https://huggingface.co/${subPath}${qs}`, `https://hf-mirror.com/${subPath}${qs}`];
    let upstreamRes = null;
    for (const target of upstreams) {
      try {
        const r = await fetch(target, { redirect: 'follow', signal: AbortSignal.timeout(25000) });
        if (r.ok || r.status === 206) {
          upstreamRes = r;
          break;
        }
      } catch {
        // try fallback
      }
    }
    if (!upstreamRes) return res.status(502).json({ error: 'Upstream HF proxy failed' });
    res.status(upstreamRes.status);
    res.setHeader('Content-Type', upstreamRes.headers.get('content-type') || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.setHeader('Access-Control-Allow-Origin', '*');
    const buf = Buffer.from(await upstreamRes.arrayBuffer());
    res.send(buf);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'HF proxy failed' });
  }
});

app.post('/api/vlm-identify', async (req, res) => {
  try {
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
    } = req.body || {};

    const mode = rawMode === 'live' ? 'live' : 'batch';
    const imageInput = mode === 'live' ? frameBase64 || contactSheetBase64 : contactSheetBase64 || frameBase64;
    if (!imageInput || typeof imageInput !== 'string') {
      return res.status(400).json({ error: mode === 'live' ? '缺少实时画面图像数据 (frameBase64)' : '缺少关键帧拼图数据 (contactSheetBase64)' });
    }
    const { mimeType, cleanBase64, dataUri } = parseImageInput(imageInput);
    if (!cleanBase64) return res.status(400).json({ error: '图像 Base64 数据为空' });

    let effectiveProvider = rawProvider;
    let effectiveKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    let effectiveBaseUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
    let effectiveModel = typeof model === 'string' ? model.trim() : '';

    if (effectiveProvider === 'builtin' || !effectiveKey) {
      if (process.env.GEMINI_API_KEY) {
        effectiveProvider = 'gemini';
        effectiveKey = process.env.GEMINI_API_KEY.trim();
        effectiveModel = effectiveModel && !effectiveModel.startsWith('@cf/') ? effectiveModel : process.env.GEMINI_MODEL || 'gemini-2.5-flash';
      } else if (process.env.OPENAI_API_KEY) {
        effectiveProvider = 'openai';
        effectiveKey = process.env.OPENAI_API_KEY.trim();
        effectiveBaseUrl = effectiveBaseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
        effectiveModel = effectiveModel && !effectiveModel.startsWith('@cf/') ? effectiveModel : process.env.OPENAI_MODEL || 'gpt-4o-mini';
      } else {
        return res.status(503).json({
          error: '本地 Express 服务未连接 Cloudflare Workers AI。请部署到 Cloudflare Workers 使用内置模型，或设置 GEMINI_API_KEY / OPENAI_API_KEY。',
        });
      }
    }

    const prompt = mode === 'live' ? buildLivePrompt(knownObjects) : buildBatchPrompt(existingObjects);
    let rawText = '';
    let usedModel = effectiveModel;

    if (effectiveProvider === 'gemini') {
      usedModel = effectiveModel || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(usedModel)}:generateContent?key=${encodeURIComponent(effectiveKey)}`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: cleanBase64 } }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: mode === 'live' ? 1200 : 2000, responseMimeType: 'application/json' },
        }),
      });
      if (!response.ok) return res.status(response.status).json({ error: `Gemini API 返回错误 (${response.status}): ${(await response.text()).slice(0, 300)}` });
      const data = await response.json();
      rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else {
      const endpoint = (effectiveBaseUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions';
      usedModel = effectiveModel || 'gpt-4o-mini';
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${effectiveKey}` },
        body: JSON.stringify({
          model: usedModel,
          temperature: 0.1,
          max_tokens: mode === 'live' ? 1200 : 2000,
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUri } }] }],
        }),
      });
      if (!response.ok) return res.status(response.status).json({ error: `VLM API 返回错误 (${response.status}): ${(await response.text()).slice(0, 300)}` });
      const data = await response.json();
      rawText = data?.choices?.[0]?.message?.content || '';
    }

    const parsed = extractJsonObject(rawText);
    return res.json(mode === 'live' ? normalizeLivePayload(parsed, effectiveProvider, usedModel) : normalizeBatchPayload(parsed, effectiveProvider, usedModel));
  } catch (err) {
    console.error('VLM identify error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'VLM 请求失败' });
  }
});

const distDir = path.join(__dirname, 'dist');
app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '365d', immutable: true }));
app.use(express.static(distDir, { maxAge: 0 }));

app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(PORT, HOST, () => {
  console.log(`RoomMap 3D server listening on http://localhost:${PORT}`);
});
