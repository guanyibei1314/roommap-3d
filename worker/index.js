import {
  HttpError,
  MAX_BODY_BYTES,
  assertImageAllowed,
  isAllowedOrigin,
  requireParsedReply,
  resolveCustomBaseUrl,
  sanitizeExistingObjects,
  sanitizeKnownNames,
} from '../shared/vlmGuards.js';

const DEFAULT_BUILTIN_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const FALLBACK_BUILTIN_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';

const VALID_CATEGORIES = new Set([
  'bed',
  'desk',
  'table',
  'chair',
  'sofa',
  'wardrobe',
  'shelf',
  'tv',
  'monitor',
  'laptop',
  'lamp',
  'plant',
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
  nightstand: 'table',
  workstation: 'desk',
  closet: 'wardrobe',
  cabinet: 'wardrobe',
  cupboard: 'wardrobe',
  dresser: 'wardrobe',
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

const ON_SURFACE_CATEGORIES = new Set(['monitor', 'laptop', 'lamp', 'small_item']);
const CENTER_CATEGORIES = new Set(['chair', 'table']);

const EXCLUDED_RAW_CATEGORIES = new Set([
  'window',
  'door',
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
  /(?:窗户|窗帘|纱帘|百叶窗|飘窗|玻璃窗|落地窗|窗台|窗框|门框|门洞|门口|墙壁|墙面|墙体|背景墙|隔墙|护墙板|地板|地面|瓷砖|地砖|天花板|屋顶|房顶|吊顶|踢脚线|装饰画|挂画|壁画|油画|画框|相框|照片墙|海报|挂毯|地毯|地垫|脚垫)/;
const EXCLUDED_ARCH_ZH_SUFFIX_RE = /^(?:[\s\u4e00-\u9fa5]{0,4})(?:窗|门|墙)$/;
const EXCLUDED_ARCH_EN_RE =
  /\b(?:windows?|curtains?|drapes?|blinds?|doors?|doorways?|walls?|floors?|flooring|ceilings?|baseboards?|rugs?|carpets?|mats?|paintings?|posters?|artworks?|wall[\s_-]?art|picture[\s_-]?frames?|photo[\s_-]?frames?|framed[\s_-]?art)\b/i;

const CATEGORY_DIM_BOUNDS = {
  bed: { w: [1.0, 2.4], d: [1.8, 2.35], h: [0.42, 1.35] },
  desk: { w: [0.8, 2.2], d: [0.45, 0.95], h: [0.68, 0.85] },
  table: { w: [0.4, 2.0], d: [0.35, 1.2], h: [0.35, 0.85] },
  chair: { w: [0.4, 0.85], d: [0.4, 0.85], h: [0.7, 1.25] },
  sofa: { w: [1.1, 3.0], d: [0.7, 1.15], h: [0.68, 1.05] },
  wardrobe: { w: [0.7, 2.6], d: [0.45, 0.75], h: [1.7, 2.45] },
  shelf: { w: [0.5, 1.8], d: [0.25, 0.55], h: [0.85, 2.25] },
  tv: { w: [0.8, 1.9], d: [0.12, 0.35], h: [0.5, 1.15] },
  monitor: { w: [0.45, 0.9], d: [0.12, 0.3], h: [0.32, 0.6] },
  laptop: { w: [0.28, 0.45], d: [0.2, 0.32], h: [0.12, 0.3] },
  lamp: { w: [0.14, 0.5], d: [0.14, 0.5], h: [0.28, 0.65] },
  plant: { w: [0.2, 0.85], d: [0.2, 0.85], h: [0.25, 1.85] },
  small_item: { w: [0.12, 0.7], d: [0.12, 0.6], h: [0.12, 0.55] },
};

const FLOOR_LAMP_DIM_BOUNDS = { w: [0.25, 0.55], d: [0.25, 0.55], h: [1.4, 1.85] };
const NIGHTSTAND_DIM_BOUNDS = { w: [0.35, 0.7], d: [0.32, 0.58], h: [0.4, 0.65] };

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
};

function jsonResponse(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers });
}

async function readJsonBody(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) {
    throw new HttpError(413, '请求体过大');
  }
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, '请求体过大');
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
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
    .replace(/\b(?:double|sliding|two)[\s_-]?door[\s_-]?(?:wardrobe|cabinet|closet)\b/g, '');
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
  for (const cat of VALID_CATEGORIES) {
    if (key.includes(cat)) return cat;
  }
  return 'small_item';
}

function resolveCategoryWithName(rawCategory, name) {
  const s = String(name || '').trim().toLowerCase();
  if (isNightstandName(s)) return 'table';
  if (isFloorLampName(s) || s.includes('台灯') || s.includes('床头灯')) return 'lamp';
  if (s.includes('衣柜') || s.includes('衣橱')) return 'wardrobe';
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
  if (isNightstandName(name)) return NIGHTSTAND_DIM_BOUNDS;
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

  // OpenAI-compatible chat completion output (e.g. Gemma 4 26B A4B, Qwen 3.8)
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

  // Legacy Workers AI response format (e.g. Mistral Small 3.1, Llama)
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

function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;

  // Strip optional reasoning/thinking blocks and markdown fences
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

  // Balanced-brace scan to find the first valid JSON object in noisy output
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

  // Fallback greedy match
  const fallbackMatch = text.match(/\{[\s\S]*\}/);
  if (fallbackMatch) {
    return tryParseJson(fallbackMatch[0]);
  }
  return null;
}

function buildBatchPrompt(existingObjects) {
  const safeObjects = Array.isArray(existingObjects) ? existingObjects.slice(0, 30) : [];
  return `你是室内3D空间语义建图助手。这是一张手机环拍房间提取的编号关键帧拼图。
端侧初检物体列表（带ID和粗略类别）：
${JSON.stringify(safeObjects)}

要求：
- 仅识别真实立体的家具与物品，严禁输出建筑结构、墙面装饰或地面铺装（如 窗户、窗、门、墙、地板、天花板、窗帘、装饰画、挂画、相框、地毯）。
- category 仅限：bed|desk|table|chair|sofa|wardrobe|shelf|tv|monitor|laptop|lamp|plant|small_item（注意：床头柜用 table，落地灯/台灯用 lamp）。
- placement 仅限：against_wall（靠墙）| corner（墙角）| center（中央）| on_surface（桌面/台面上，落地灯勿用 on_surface）。
- distanceM：相机到物体估算距离（米，0.6-6.5）。
- 若可判断房间尺寸，可填 estRoomWidthM / estRoomDepthM（米，2.0-9.0）。

请仅输出严格JSON（不要解释或多余文字）：
{
  "roomType": "卧室/书房/客厅/工作室",
  "summary": "一句话描述房间布局和风格",
  "estRoomWidthM": 4.0,
  "estRoomDepthM": 4.5,
  "refinedObjects": [
    {
      "id": "对应上面列表中的物体 id",
      "name": "更精准的中文名称（如 27寸显示器、人体工学椅、实木书桌、双人床）",
      "category": "desk",
      "distanceM": 2.2,
      "placement": "against_wall",
      "note": "简短外观特征，如 黑色 / 白色木质 / 靠窗"
    }
  ],
  "extraItems": [
    {
      "name": "画面中明显可见但初检漏掉的大型家具或物品中文名（如 衣柜、书架、绿植，切勿填窗户/挂画/地毯/窗帘）",
      "category": "wardrobe",
      "frameIndex": 0,
      "relativeX": 0.5,
      "relativeY": 0.5,
      "distanceM": 2.8,
      "placement": "against_wall"
    }
  ]
}`;
}

function buildLivePrompt(knownObjects) {
  const known = Array.isArray(knownObjects)
    ? knownObjects
        .filter((s) => typeof s === 'string' && s.trim())
        .map((s) => s.trim())
        .slice(0, 20)
    : [];
  const knownHint =
    known.length > 0
      ? `\n已识别物体参考（相同物体尽量沿用原名）：${JSON.stringify(known)}`
      : '';

  return `你是实时室内3D空间建图助手。识别画面中清晰可见的主要立体家具与物品（最多8个），并估算真实空间距离与尺寸。${knownHint}

要求：
1. 严禁输出建筑结构、墙面装饰或地面铺装（忽略 窗户、窗、门、墙、地板、天花板、窗帘、装饰画、挂画、相框、地毯）。
2. name：简短自然中文（2-8字，如 双人床、实木书桌、人体工学椅、显示器、衣柜、床头柜、落地灯）。
3. category：bed|desk|table|chair|sofa|wardrobe|shelf|tv|monitor|laptop|lamp|plant|small_item（床头柜用 table，落地灯/台灯用 lamp）。
4. relativeX/Y：中心点归一化坐标(0-1)；relativeW/H：包围框宽高(0.06-0.95)。
5. distanceM：相机到物体的估算距离（米，0.6-6.5）。
6. placement：against_wall（靠墙）| corner（墙角）| center（室内中央）| on_surface（桌面/台面上；落地灯用 corner 或 against_wall）。
7. estWidthM/estDepthM/estHeightM：物体真实宽/深/高（米，如 落地灯高 1.5-1.75、床头柜高 0.45-0.6、书桌高 0.72-0.78）。
8. 若可判断房间尺度，填 estRoomWidthM 与 estRoomDepthM（米，2.0-9.0），看不清可省略。
9. 仅输出严格JSON，无多余文字：
{
  "roomType": "卧室/书房/客厅/办公室",
  "summary": "一句话简述空间布局",
  "estRoomWidthM": 3.8,
  "estRoomDepthM": 4.2,
  "objects": [
    {
      "name": "实木书桌",
      "category": "desk",
      "relativeX": 0.5,
      "relativeY": 0.6,
      "relativeW": 0.35,
      "relativeH": 0.28,
      "distanceM": 2.1,
      "placement": "against_wall",
      "estWidthM": 1.4,
      "estDepthM": 0.7,
      "estHeightM": 0.75,
      "note": "原木色靠墙"
    }
  ]
}`;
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
          return !isExcludedArchitecturalItem(rawName, item.category);
        })
        .slice(0, 30)
        .map((item) => {
          const name = String(item.name || '').trim() || '室内物品';
          const category = resolveCategoryWithName(item.category, name);
          const out = {
            id: String(item.id),
            name,
            category,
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
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            item.name &&
            !isExcludedArchitecturalItem(item.name, item.category)
        )
        .slice(0, 12)
        .map((item) => {
          const name = String(item.name).trim().slice(0, 24);
          const category = resolveCategoryWithName(item.category, name);
          const frameIdx = Number.isFinite(Number(item.frameIndex))
            ? Math.max(0, Math.floor(Number(item.frameIndex)))
            : 0;
          const out = {
            name,
            category,
            frameIndex: frameIdx,
            relativeX: clampUnit(item.relativeX, 0.5, 0, 1),
            relativeY: clampUnit(item.relativeY, 0.5, 0, 1),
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
      return !isExcludedArchitecturalItem(rawName, item.category);
    })
    .slice(0, 10)
    .map((item) => {
      const name = String(item.name || item.label).trim().slice(0, 24);
      const category = resolveCategoryWithName(item.category, name);
      const out = {
        name,
        category,
        relativeX: clampUnit(item.relativeX ?? item.x ?? item.cx, 0.5, 0, 1),
        relativeY: clampUnit(item.relativeY ?? item.y ?? item.cy, 0.5, 0, 1),
        relativeW: clampUnit(item.relativeW ?? item.w ?? item.width, 0.24, 0.05, 1),
        relativeH: clampUnit(item.relativeH ?? item.h ?? item.height, 0.24, 0.05, 1),
        placement: normalizePlacement(item.placement, category, name),
      };
      attachOptionalSpatialFields(out, item, category, name);
      if (typeof item.note === 'string' && item.note.trim()) {
        out.note = item.note.trim().slice(0, 40);
      }
      return out;
    });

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

async function runWorkersAiModel(env, modelId, prompt, dataUri, mode) {
  const maxTokens = mode === 'live' ? 768 : 1280;
  const messages = [
    {
      role: 'system',
      content:
        '你是一个精准的室内三维语义视觉识别助手。始终仅返回一个合法的 JSON 对象，不要包含任何解释文字或 Markdown 标记。',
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
    temperature: 0.15,
    max_tokens: maxTokens,
  };

  if (modelId.includes('gemma-4')) {
    payload.max_completion_tokens = maxTokens;
    payload.chat_template_kwargs = { enable_thinking: false };
  }

  const aiResp = await env.AI.run(modelId, payload);
  return extractWorkersAiText(aiResp);
}

// The model is fixed server-side: callers must not be able to pick what the owner pays for.
async function runBuiltinWorkersAi(env, prompt, dataUri, mode) {
  const candidates = [DEFAULT_BUILTIN_MODEL, FALLBACK_BUILTIN_MODEL];

  let lastError = null;
  let lastRawText = '';
  let usedModel = DEFAULT_BUILTIN_MODEL;

  for (const modelId of candidates) {
    usedModel = modelId;
    try {
      const rawText = await runWorkersAiModel(env, modelId, prompt, dataUri, mode);
      lastRawText = rawText;
      const parsed = extractJsonObject(rawText);
      if (parsed) {
        return { parsed, model: modelId, rawText };
      }
      console.error(
        JSON.stringify({
          event: 'workers_ai_unparseable_json',
          model: modelId,
          mode,
          rawPreview: rawText.slice(0, 240),
        })
      );
    } catch (err) {
      lastError = err;
      console.error(
        JSON.stringify({
          event: 'workers_ai_run_error',
          model: modelId,
          mode,
          message: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  if (lastError && !lastRawText) {
    throw lastError;
  }
  return { parsed: null, model: usedModel, rawText: lastRawText };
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
        temperature: 0.2,
        maxOutputTokens: mode === 'live' ? 768 : 1400,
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
  const endpoint = `${resolveCustomBaseUrl(baseUrl)}/chat/completions`;
  const targetModel = (typeof model === 'string' && model.trim()) || 'gpt-4o-mini';

  const resp = await fetch(endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: targetModel,
      temperature: 0.2,
      max_tokens: mode === 'live' ? 768 : 1400,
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
  // Re-fetch with a clean GET request (stripping conditional headers) to avoid empty Content-Type / 304 glitches
  const cleanRequest = new Request(url.toString(), { method: 'GET' });
  const assetRes = await env.ASSETS.fetch(cleanRequest);
  const headers = new Headers(assetRes.headers);

  headers.delete('etag');
  headers.set('Cache-Control', 'no-cache');

  const explicitMime = resolveMimeType(url.pathname);
  if (explicitMime) {
    if (assetRes.ok) {
      headers.set('Content-Type', explicitMime);
    }
  } else if (assetRes.ok) {
    // SPA fallback routes without file extension serve index.html
    headers.set('Content-Type', 'text/html; charset=utf-8');
  }

  return new Response(request.method === 'HEAD' ? null : assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (
      url.pathname.startsWith('/api/') &&
      !isAllowedOrigin(request.headers.get('Origin'), url.host, env.ALLOWED_ORIGINS)
    ) {
      return jsonResponse({ error: '不允许跨站调用该接口' }, 403);
    }

    if (url.pathname === '/api/health') {
      return jsonResponse({
        status: 'ok',
        service: 'roommap-3d',
        runtime: 'cloudflare-workers',
        builtinVlm: Boolean(env.AI),
        vlmModel: DEFAULT_BUILTIN_MODEL,
        timestamp: Date.now(),
      });
    }

    if (url.pathname === '/api/vlm-identify') {
      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method Not Allowed' }, 405);
      }

      try {
        if (env.VLM_RATE_LIMITER) {
          const { success } = await env.VLM_RATE_LIMITER.limit({
            key: request.headers.get('CF-Connecting-IP') || 'unknown',
          });
          if (!success) {
            return jsonResponse({ error: '识别请求过于频繁，请稍后再试' }, 429, { 'Retry-After': '60' });
          }
        }

        const body = await readJsonBody(request);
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

        const image = parseImageInput(imageInput);
        assertImageAllowed(image);
        const { mimeType, cleanBase64, dataUri } = image;

        const prompt =
          mode === 'live'
            ? buildLivePrompt(sanitizeKnownNames(knownObjects))
            : buildBatchPrompt(sanitizeExistingObjects(existingObjects));

        let parsed = null;
        let usedModel = DEFAULT_BUILTIN_MODEL;

        if (effectiveProvider === 'builtin') {
          if (!env.AI) {
            return jsonResponse(
              { error: '云端内置视觉模型绑定 (env.AI) 尚未启用，请检查 Worker AI 绑定配置' },
              503
            );
          }
          const builtinResult = await runBuiltinWorkersAi(env, prompt, dataUri, mode);
          parsed = builtinResult.parsed;
          usedModel = builtinResult.model;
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

        requireParsedReply(parsed);
        if (mode === 'live') {
          return jsonResponse(normalizeLivePayload(parsed, effectiveProvider, usedModel));
        }
        return jsonResponse(normalizeBatchPayload(parsed, effectiveProvider, usedModel));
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
