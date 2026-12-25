/**
 * Prompt, reply parsing and reply clean-up for furniture recognition, shared by the Cloudflare
 * Worker and the local Express server.
 */
import { resolveCustomBaseUrl } from './vlmGuards.js';

/** Sixteen objects take ~700 tokens; a lower cap cuts the reply off mid-object. */
export const MAX_REPLY_TOKENS = 1800;
const MAX_OBJECTS = 16;
const MIN_CONFIDENCE = 0.35;

const VALID_CATEGORIES = new Set([
  'bed',
  'desk',
  'table',
  'nightstand',
  'chair',
  'sofa',
  'wardrobe',
  'shelf',
  'cabinet',
  'fridge',
  'washer',
  'ac',
  'appliance',
  'trash_bin',
  'luggage',
  'fan',
  'tv',
  'monitor',
  'laptop',
  'lamp',
  'plant',
  'door',
  'window',
  'small_item',
]);

const CATEGORY_ALIASES = {
  couch: 'sofa',
  loveseat: 'sofa',
  armchair: 'chair',
  stool: 'chair',
  office_chair: 'chair',
  dining_table: 'table',
  coffee_table: 'table',
  bedside_table: 'nightstand',
  workstation: 'desk',
  closet: 'wardrobe',
  cupboard: 'cabinet',
  dresser: 'cabinet',
  sideboard: 'cabinet',
  tv_stand: 'cabinet',
  tv_cabinet: 'cabinet',
  shoe_cabinet: 'cabinet',
  chest_of_drawers: 'cabinet',
  refrigerator: 'fridge',
  freezer: 'fridge',
  washing_machine: 'washer',
  dryer: 'washer',
  dishwasher: 'washer',
  air_conditioner: 'ac',
  air_conditioning: 'ac',
  microwave: 'appliance',
  oven: 'appliance',
  rice_cooker: 'appliance',
  water_dispenser: 'appliance',
  air_purifier: 'appliance',
  printer: 'appliance',
  trash_can: 'trash_bin',
  garbage_bin: 'trash_bin',
  bin: 'trash_bin',
  suitcase: 'luggage',
  electric_fan: 'fan',
  french_window: 'window',
  bookcase: 'shelf',
  bookshelf: 'shelf',
  rack: 'shelf',
  television: 'tv',
  screen: 'monitor',
  display: 'monitor',
  computer: 'monitor',
  desktop: 'monitor',
  notebook: 'laptop',
  macbook: 'laptop',
  light: 'lamp',
  floor_lamp: 'lamp',
  desk_lamp: 'lamp',
  potted_plant: 'plant',
  flower: 'plant',
};

const VALID_PLACEMENTS = new Set(['against_wall', 'corner', 'center', 'on_surface']);
/** Parts of a wall rather than things standing in the room. */
const WALL_OPENINGS = new Set(['door', 'window']);

const PLACEMENT_ALIASES = {
  wall: 'against_wall',
  by_wall: 'against_wall',
  near_wall: 'against_wall',
  along_wall: 'against_wall',
  againstwall: 'against_wall',
  靠墙: 'against_wall',
  贴墙: 'against_wall',
  沿墙: 'against_wall',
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

const ON_SURFACE_CATEGORIES = new Set(['monitor', 'laptop', 'lamp', 'appliance', 'small_item']);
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
]);

const EXCLUDED_ARCH_ZH_RE =
  /(?:窗帘|纱帘|百叶窗|窗台|柜门|窗框|门框|门洞|门口|墙壁|墙面|墙体|背景墙|隔墙|护墙板|地板|地面|瓷砖|地砖|天花板|屋顶|房顶|吊顶|踢脚线|装饰画|挂画|壁画|油画|画框|相框|照片墙|海报|挂毯|地毯|地垫|脚垫)/;
const EXCLUDED_ARCH_ZH_SUFFIX_RE = /^(?:[\s\u4e00-\u9fa5]{0,4})墙$/;
const EXCLUDED_ARCH_EN_RE =
  /\b(?:curtains?|drapes?|blinds?|doorways?|walls?|floors?|flooring|ceilings?|baseboards?|rugs?|carpets?|mats?|paintings?|posters?|artworks?|wall[\s_-]?art|picture[\s_-]?frames?|photo[\s_-]?frames?|framed[\s_-]?art)\b/i;

const CATEGORY_DIM_BOUNDS = {
  bed: { w: [1.0, 2.4], d: [1.8, 2.35], h: [0.42, 1.35] },
  desk: { w: [0.8, 2.2], d: [0.45, 0.95], h: [0.68, 0.85] },
  table: { w: [0.4, 2.0], d: [0.35, 1.2], h: [0.35, 0.85] },
  chair: { w: [0.4, 0.85], d: [0.4, 0.85], h: [0.7, 1.25] },
  sofa: { w: [1.1, 3.0], d: [0.7, 1.15], h: [0.68, 1.05] },
  wardrobe: { w: [0.7, 2.6], d: [0.45, 0.75], h: [1.7, 2.45] },
  shelf: { w: [0.5, 1.8], d: [0.25, 0.55], h: [0.85, 2.25] },
  cabinet: { w: [0.4, 2.4], d: [0.25, 0.65], h: [0.35, 1.45] },
  fridge: { w: [0.45, 1.0], d: [0.5, 0.8], h: [0.8, 2.0] },
  washer: { w: [0.45, 0.7], d: [0.45, 0.7], h: [0.7, 1.1] },
  ac: { w: [0.35, 1.2], d: [0.18, 0.5], h: [0.25, 1.9] },
  nightstand: { w: [0.35, 0.7], d: [0.32, 0.58], h: [0.4, 0.65] },
  appliance: { w: [0.2, 0.8], d: [0.2, 0.7], h: [0.15, 1.6] },
  trash_bin: { w: [0.18, 0.5], d: [0.18, 0.5], h: [0.2, 0.8] },
  luggage: { w: [0.3, 0.65], d: [0.18, 0.4], h: [0.45, 0.9] },
  fan: { w: [0.2, 0.55], d: [0.2, 0.5], h: [0.3, 1.5] },
  door: { w: [0.65, 2.6], d: [0.04, 0.2], h: [1.8, 2.5] },
  window: { w: [0.4, 4.5], d: [0.04, 0.3], h: [0.4, 2.6] },
  tv: { w: [0.8, 1.9], d: [0.12, 0.35], h: [0.5, 1.15] },
  monitor: { w: [0.45, 0.9], d: [0.12, 0.3], h: [0.32, 0.6] },
  laptop: { w: [0.28, 0.45], d: [0.2, 0.32], h: [0.12, 0.3] },
  lamp: { w: [0.14, 0.5], d: [0.14, 0.5], h: [0.28, 0.65] },
  plant: { w: [0.2, 0.85], d: [0.2, 0.85], h: [0.25, 1.85] },
  small_item: { w: [0.12, 0.7], d: [0.12, 0.6], h: [0.12, 0.55] },
};

const FLOOR_LAMP_DIM_BOUNDS = { w: [0.25, 0.55], d: [0.25, 0.55], h: [1.4, 1.85] };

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
    .replace(/\b(?:floor|wall|table|desk)[\s_-]?lamps?\b/g, '');
  if (EXCLUDED_ARCH_EN_RE.test(enSanitized)) return true;
  return false;
}

function isFloorLampName(name) {
  const s = String(name || '').toLowerCase();
  return s.includes('落地灯') || /\bfloor[\s_-]?lamp\b/.test(s);
}

function isNightstandName(name) {
  const s = String(name || '').toLowerCase();
  return s.includes('床头柜') || /\b(?:nightstand|bedside[\s_-]?table)\b/.test(s);
}

function normalizeCategory(raw) {
  if (typeof raw !== 'string') return 'small_item';
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (VALID_CATEGORIES.has(key)) return key;
  if (CATEGORY_ALIASES[key]) return CATEGORY_ALIASES[key];
  const words = key.split('_');
  for (const cat of VALID_CATEGORIES) {
    if (words.includes(cat)) return cat;
  }
  return 'small_item';
}

function resolveCategoryWithName(rawCategory, name) {
  const s = String(name || '').trim().toLowerCase();
  if (isNightstandName(s)) return 'nightstand';
  if (isFloorLampName(s) || s.includes('台灯') || s.includes('床头灯')) return 'lamp';
  if (/衣柜|衣橱|高柜|顶天立地/.test(s)) return 'wardrobe';
  if (/冰箱|冰柜|冷柜/.test(s)) return 'fridge';
  if (/洗衣机|烘干机|干衣机|洗碗机/.test(s)) return 'washer';
  if (/(?:窗|窗户)$/.test(s)) return 'window';
  if (/门$/.test(s)) return 'door';
  if (/行李箱|拉杆箱|旅行箱/.test(s)) return 'luggage';
  if (/垃圾桶|垃圾箱|垃圾篓|纸篓/.test(s)) return 'trash_bin';
  if (/风扇|电扇|空调扇|循环扇|(?:地|台|塔)扇/.test(s)) return 'fan';
  if (/微波炉|烤箱|电饭煲|饮水机|净化器|空气炸锅|咖啡机|打印机/.test(s)) return 'appliance';
  if (/空调(?!遥控|被|扇)/.test(s)) return 'ac';
  if (/电视柜|鞋柜|餐边柜|斗柜|斗橱|抽屉柜|边柜|矮柜|地柜|文件柜|酒柜|橱柜|浴室柜/.test(s)) return 'cabinet';
  if (s.includes('书架') || s.includes('书柜') || s.includes('置物架') || s.includes('展示架')) return 'shelf';
  if (s.includes('书桌') || s.includes('电脑桌') || s.includes('办公桌') || s.includes('写字台')) return 'desk';
  if (s.includes('双人床') || s.includes('单人床') || s.includes('床铺') || s.includes('大床')) return 'bed';
  if (s.includes('显示器')) return 'monitor';
  if (s.includes('笔记本')) return 'laptop';
  return normalizeCategory(rawCategory);
}

function defaultPlacementForCategory(category, name = '') {
  if (isFloorLampName(name)) return 'corner';
  if (isNightstandName(name)) return 'against_wall';
  if (ON_SURFACE_CATEGORIES.has(category)) return 'on_surface';
  if (CENTER_CATEGORIES.has(category)) return 'center';
  return 'against_wall';
}

function normalizePlacement(raw, category, name = '') {
  if (WALL_OPENINGS.has(category)) return 'on_wall';
  const floorLamp = isFloorLampName(name);
  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    let resolved = null;
    if (VALID_PLACEMENTS.has(key)) resolved = key;
    else if (PLACEMENT_ALIASES[key]) resolved = PLACEMENT_ALIASES[key];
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
  return CATEGORY_DIM_BOUNDS[category] || { w: [0.12, 3.2], d: [0.12, 3.2], h: [0.12, 3.2] };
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
  // Recover if model returned 0-100 percentages or 0-1000 normalized grid coordinates
  if (num > 2 && num <= 100) num /= 100;
  else if (num > 100 && num <= 1000) num /= 1000;
  return Number(Math.max(minVal, Math.min(maxVal, num)).toFixed(3));
}

export function parseImageInput(rawBase64) {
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

function tryParseJson(candidate) {
  if (!candidate || typeof candidate !== 'string') return null;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Try repairing trailing commas before } or ]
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

/** End index of the balanced `{...}` starting at `start`, or -1 if the text ends first. */
function matchBrace(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Recovers the complete entries of a reply that was cut off inside its `objects` array. */
function salvageTruncatedReply(text) {
  const list = text.match(/"objects"\s*:\s*\[/);
  if (!list) return null;
  const objects = [];
  let pos = list.index + list[0].length;
  for (;;) {
    const start = text.indexOf('{', pos);
    if (start === -1) break;
    const end = matchBrace(text, start);
    if (end === -1) break;
    const item = tryParseJson(text.slice(start, end + 1));
    if (item) objects.push(item);
    pos = end + 1;
  }
  if (objects.length === 0) return null;
  const roomType = text.match(/"room(?:Type)?"\s*:\s*"([^"]*)"/)?.[1];
  return { roomType, objects };
}

export function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;

  const text = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<thought>[\s\S]*?<\/thought>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .trim();

  // The list on its own, without the surrounding object
  if (text.startsWith('[')) {
    try {
      const objects = JSON.parse(text);
      if (Array.isArray(objects)) return { objects };
    } catch {
      return salvageTruncatedReply(`"objects":${text}`);
    }
  }

  const direct = tryParseJson(text);
  if (direct) return direct;

  const start = text.indexOf('{');
  if (start === -1) return null;
  const end = matchBrace(text, start);
  const first = end === -1 ? null : tryParseJson(text.slice(start, end + 1));
  // Never fall back to a nested object: a single piece of furniture is not a reply
  return first ?? salvageTruncatedReply(text);
}

export function buildRecognitionPrompt(knownObjects) {
  const known = Array.isArray(knownObjects) ? knownObjects.filter((s) => s.trim()) : [];
  const knownHint =
    known.length > 0
      ? `\n- 其他角度已识别出：${JSON.stringify(known)}。同一件物体请沿用原名；这张照片里看不到的不要写。`
      : '';

  // Every character of the reply costs time: this short form takes a third of the time that one
  // with a field per property takes, and finds as much. `box_2d` + `label` is Gemma's own format;
  // plain lines of numbers are shorter still, but then it misses more.
  return `找出照片里所有的家具、家电、门和窗，先大件后小件，最多 ${MAX_OBJECTS} 个。

- 看遍左侧、中间、右侧、角落和远处，大件不要漏；每件单独一条，两把椅子就写两条。
- 被照片边缘截断的也要写，框只画看得见的部分，紧贴物体边缘。
- 只写看得清、能确定的。镜子里的倒影、屏幕里的画面不算。
- 不写墙、地板、天花板、窗帘、地毯、挂画、抱枕和桌上的小杂物。${knownHint}

类别只能是：bed、desk（书桌、电脑桌）、table（茶几、餐桌、边几）、nightstand（床头柜）、chair（椅、凳）、sofa、wardrobe（比人高的衣柜、储物柜）、shelf（书架、置物架）、cabinet（斗柜、电视柜、鞋柜、餐边柜、文件柜）、fridge、washer（洗衣机、烘干机、洗碗机）、ac（空调，挂机、柜机都算）、appliance（微波炉、饮水机、空气净化器等）、trash_bin、luggage、fan、tv（挂墙或柜上的大屏）、monitor（桌上的屏幕）、laptop、lamp、plant、door（房门，柜门不算）、window、small_item（其他较大的物品）。

只输出 JSON，room 是房间类型，size 是估计的整个房间宽和深（米）：
{"room":"书房","size":[3.8,4.2],"objects":[{"box_2d":[520,310,840,690],"label":"desk 实木书桌","conf":9}]}
box_2d 是 [ymin, xmin, ymax, xmax]，0 到 1000 的整数；label 是"类别 中文名"；conf 是把握程度 1 到 9。`;
}

/** Spells out the short reply form that `buildRecognitionPrompt` asks for. */
function expandShortItem(item) {
  if (typeof item.label !== 'string' || item.category || item.name) return item;
  const [, category = '', name] = item.label.trim().match(/^([a-z_]+)?[\s:：,，]*(.*)$/i);
  const conf = Number(item.conf);
  return {
    ...item,
    category: category.toLowerCase(),
    name: name || category,
    confidence: item.conf == null || !Number.isFinite(conf) ? undefined : conf > 1 ? Math.min(conf / 9.5, 0.95) : conf,
  };
}

function attachOptionalSpatialFields(out, item, category, name) {
  const distanceM = clampOptionalMeters(
    item.distanceM ?? item.distance_m ?? item.distance,
    0.6,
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

  // Ensure key subtypes carry sane dimensions even if the VLM omitted them
  if (isFloorLampName(name)) {
    if (out.estWidthM === undefined) out.estWidthM = 0.36;
    if (out.estDepthM === undefined) out.estDepthM = 0.36;
    if (out.estHeightM === undefined) out.estHeightM = 1.62;
  } else if (isNightstandName(name)) {
    if (out.estWidthM === undefined) out.estWidthM = 0.48;
    if (out.estDepthM === undefined) out.estDepthM = 0.44;
    if (out.estHeightM === undefined) out.estHeightM = 0.52;
  }
}

function attachOptionalRoomDims(payload, src) {
  const [sizeW, sizeD] = Array.isArray(src.size) ? src.size : [];
  const estRoomWidthM = clampOptionalMeters(
    src.estRoomWidthM ?? src.est_room_width_m ?? src.roomWidthM ?? sizeW,
    2.0,
    9.0,
    2
  );
  if (estRoomWidthM !== undefined) payload.estRoomWidthM = estRoomWidthM;

  const estRoomDepthM = clampOptionalMeters(
    src.estRoomDepthM ?? src.est_room_depth_m ?? src.roomDepthM ?? sizeD,
    2.0,
    9.0,
    2
  );
  if (estRoomDepthM !== undefined) payload.estRoomDepthM = estRoomDepthM;
}

/** `[ymin, xmin, ymax, xmax]` on a 0-1000 grid, the native box format of Gemma and Gemini. */
function parseBox2d(raw) {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  let v = raw.map(Number);
  if (!v.every(Number.isFinite)) return null;
  if (v.some((n) => n > 1)) v = v.map((n) => n / 1000);
  v = v.map((n) => Math.max(0, Math.min(1, n)));
  const [y0, x0, y1, x1] = [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])];
  if (x1 - x0 < 0.01 || y1 - y0 < 0.01) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function parseBox(item) {
  const box = parseBox2d(item.box_2d ?? item.box2d ?? item.bbox_2d ?? item.box);
  if (box) return box;
  if (item.relativeX == null || item.relativeY == null) return null;
  const w = clampUnit(item.relativeW, 0.24, 0.03, 1);
  const h = clampUnit(item.relativeH, 0.24, 0.03, 1);
  const x = Math.max(0, clampUnit(item.relativeX, 0.5) - w / 2);
  const y = Math.max(0, clampUnit(item.relativeY, 0.5) - h / 2);
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
}

export function normalizeRecognitionReply(parsed, provider, model) {
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  const rawList = Array.isArray(src.objects) ? src.objects : Array.isArray(src.items) ? src.items : [];

  const objects = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const item = expandShortItem(raw);
    const name = String(item.name || item.label || '').trim().slice(0, 24);
    if (isExcludedArchitecturalItem(name, item.category)) continue;
    // Without a box there is no telling where the object stands
    const box = parseBox(item);
    if (!box) continue;
    const rawConfidence = item.confidence == null ? NaN : Number(item.confidence);
    const confidence = Number.isFinite(rawConfidence) ? clampUnit(rawConfidence, 0.75) : 0.75;
    if (confidence < MIN_CONFIDENCE) continue;

    const category = resolveCategoryWithName(item.category, name);
    const out = {
      name,
      category,
      confidence,
      box: Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Number(v.toFixed(4))])),
      placement: normalizePlacement(item.placement, category, name),
    };
    attachOptionalSpatialFields(out, item, category, name);
    if (typeof item.note === 'string' && item.note.trim()) out.note = item.note.trim().slice(0, 40);
    objects.push(out);
    if (objects.length >= MAX_OBJECTS) break;
  }

  const payload = {
    provider,
    model,
    roomType: String(src.roomType ?? src.room ?? '').trim().slice(0, 24),
    summary: typeof src.summary === 'string' ? src.summary.trim().slice(0, 120) : '',
    objects,
  };
  attachOptionalRoomDims(payload, src);
  return payload;
}

async function postJson(label, endpoint, headers, body) {
  const resp = await fetch(endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const detail = (await resp.text()).slice(0, 300);
    const err = new Error(`${label} 返回错误 (${resp.status}): ${detail}`);
    err.status = resp.status >= 400 ? resp.status : 502;
    throw err;
  }
  return resp.json();
}

export async function runGeminiVlm({ apiKey, model, prompt, image }) {
  const targetModel = model || 'gemini-2.5-flash';
  const data = await postJson(
    'Gemini API',
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      targetModel
    )}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {},
    {
      contents: [
        {
          parts: [
            { inline_data: { mime_type: image.mimeType, data: image.cleanBase64 } },
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: MAX_REPLY_TOKENS,
        responseMimeType: 'application/json',
      },
    }
  );
  return { rawText: data?.candidates?.[0]?.content?.parts?.[0]?.text || '', model: targetModel };
}

export async function runOpenAiCompatibleVlm({ apiKey, baseUrl, model, prompt, image, allowPrivate }) {
  const targetModel = model || 'gpt-4o-mini';
  const data = await postJson(
    'VLM API',
    `${resolveCustomBaseUrl(baseUrl, { allowPrivate })}/chat/completions`,
    { Authorization: `Bearer ${apiKey}` },
    {
      model: targetModel,
      temperature: 0.1,
      max_tokens: MAX_REPLY_TOKENS,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: image.dataUri } },
            { type: 'text', text: prompt },
          ],
        },
      ],
    }
  );
  return { rawText: data?.choices?.[0]?.message?.content || '', model: targetModel };
}

const TARGET_CATEGORIES = new Set(['building', 'vehicle', 'tree', 'object']);

/** Asks for the one thing the user is walking around outdoors. */
export function buildTargetPrompt(knownObjects) {
  const [target] = Array.isArray(knownObjects) ? knownObjects : [];
  const task = target
    ? `用户正在绕着「${target}」拍摄。找出这张照片里的「${target}」；如果照片里没有它，objects 输出空数组。`
    : '用户正在对准一个目标拍摄，目标可能是汽车、电动车、自行车、雕塑、长椅、设备、棚子、房子或楼房。找出这张照片里被对准的那一个目标，通常在画面中央。';

  return `${task}

只输出这一个目标，不要输出背景里的其他东西，也不要只框它的一部分。

字段：
- box_2d：[ymin, xmin, ymax, xmax]，0 到 1000 的整数，框住目标的全部可见部分，下边缘贴着它接触地面的位置。
- name：具体的中文名，2 到 8 个字，如 白色轿车、石狮子、木长椅、三层居民楼。
- category：只能是 building、vehicle、tree、object。房屋、楼房、亭子、棚子用 building；汽车、电动车、摩托车、自行车用 vehicle；树用 tree；其他用 object。
- confidence：把握程度，0 到 1。
- estWidthM：这个目标最长的水平边实际有多长（米），按同类物体的常见尺寸判断，如两轮电动车约 1.8，轿车约 4.6。
- estHeightM：这个目标实际有多高（米）；楼房按层数乘以 3 米估计。

summary 用一句话描述目标。只输出 JSON：
{"summary":"停在路边的白色轿车","objects":[{"box_2d":[420,180,760,850],"name":"白色轿车","category":"vehicle","confidence":0.95,"estWidthM":4.6,"estHeightM":1.5}]}`;
}

export function normalizeTargetReply(parsed, provider, model) {
  const src = parsed && typeof parsed === 'object' ? parsed : {};
  const objects = [];
  for (const item of Array.isArray(src.objects) ? src.objects : []) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim().slice(0, 24);
    const box = parseBox(item);
    const rawConfidence = item.confidence == null ? NaN : Number(item.confidence);
    const confidence = Number.isFinite(rawConfidence) ? clampUnit(rawConfidence, 0.75) : 0.75;
    if (!name || !box || confidence < MIN_CONFIDENCE) continue;
    const category = String(item.category || '').trim().toLowerCase();
    objects.push({
      name,
      category: TARGET_CATEGORIES.has(category) ? category : 'object',
      confidence,
      box: Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Number(v.toFixed(4))])),
      estWidthM: clampOptionalMeters(item.estWidthM, 0.1, 150),
      estHeightM: clampOptionalMeters(item.estHeightM, 0.1, 150),
    });
    break;
  }
  const summary = typeof src.summary === 'string' ? src.summary.trim().slice(0, 120) : '';
  return { provider, model, roomType: '', summary, objects };
}

/** What to ask the vision model for and how to read its answer. */
export function recognitionTask(scene) {
  return scene === 'object'
    ? { buildPrompt: buildTargetPrompt, normalize: normalizeTargetReply }
    : { buildPrompt: buildRecognitionPrompt, normalize: normalizeRecognitionReply };
}
