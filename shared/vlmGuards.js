/**
 * Request guards shared by the Cloudflare Worker and the local Express server.
 */

export const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BASE64_CHARS = 6 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(hostname);
}

function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (isLoopbackHost(host) || /(?:^|\.)(?:localhost|local|internal)$/.test(host)) return true;
  // No public VLM endpoint is addressed by a bare IPv6 literal
  if (host.startsWith('[')) return true;
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Only the app's own pages may call the API from a browser. Requests without an `Origin`
 * header (curl, scripts) carry no cross-site risk and are limited by the rate limiter instead.
 */
export function isAllowedOrigin(origin, requestHost, extraOrigins = '') {
  if (!origin) return true;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.host === requestHost) return true;
  if (
    String(extraOrigins || '')
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .includes(url.origin)
  ) {
    return true;
  }
  // Vite dev server (:5173) proxying to the local API (:8080)
  let host;
  try {
    host = new URL(`http://${requestHost}`).hostname;
  } catch {
    return false;
  }
  return isLoopbackHost(url.hostname) && isLoopbackHost(host);
}

/**
 * Validates a caller-supplied OpenAI-compatible base URL. `allowPrivate` is only for a server
 * bound to loopback, where pointing at a local model (e.g. Ollama) is legitimate.
 */
export function resolveCustomBaseUrl(baseUrl, { allowPrivate = false } = {}) {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!raw) return 'https://api.openai.com/v1';
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, 'Base URL 格式不正确');
  }
  if (url.username || url.password) {
    throw new HttpError(400, 'Base URL 不能包含用户名或密码');
  }
  if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
    throw new HttpError(400, 'Base URL 必须使用 https');
  }
  if (!allowPrivate && isPrivateHost(url.hostname)) {
    throw new HttpError(400, 'Base URL 不能指向内网地址');
  }
  return raw.replace(/\/+$/, '');
}

export function assertImageAllowed({ mimeType, cleanBase64 }) {
  if (!cleanBase64) throw new HttpError(400, '图像 Base64 数据为空');
  if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
    throw new HttpError(400, '仅支持 JPEG / PNG / WebP 图像');
  }
  if (cleanBase64.length > MAX_IMAGE_BASE64_CHARS) throw new HttpError(413, '图像过大');
}

/** Caps client-supplied text that is interpolated into the prompt. */
export function sanitizeKnownNames(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((s) => typeof s === 'string')
    .slice(0, 20)
    .map((s) => s.slice(0, 40));
}

export function sanitizeExistingObjects(list) {
  if (!Array.isArray(list)) return [];
  const text = (v) => (v == null ? undefined : String(v).slice(0, 40));
  return list
    .filter((o) => o && typeof o === 'object')
    .slice(0, 30)
    .map((o) => ({
      id: text(o.id),
      rawLabel: text(o.rawLabel),
      name: text(o.name),
      category: text(o.category),
    }));
}

/** An unparseable model reply is a failure, not "no furniture in view". */
export function requireParsedReply(parsed) {
  if (!parsed) throw new HttpError(502, '视觉模型未返回可解析的结果，请重试');
  return parsed;
}
