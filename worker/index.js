import {
  HttpError,
  MAX_BODY_BYTES,
  QUOTA_USED_UP,
  assertImageAllowed,
  isAllowedOrigin,
  isQuotaError,
  requireParsedReply,
  sanitizeKnownNames,
} from '../shared/vlmGuards.js';
import {
  MAX_REPLY_TOKENS,
  extractJsonObject,
  recognitionTask,
  parseImageInput,
  runGeminiVlm,
  runOpenAiCompatibleVlm,
} from '../shared/vlmRecognition.js';
import { CROSS_ORIGIN_ISOLATION_HEADERS, HASHED_FILE_RE, resolveModelFile } from '../shared/modelFiles.js';

const DEFAULT_BUILTIN_MODEL = '@cf/google/gemma-4-26b-a4b-it';
const FALLBACK_BUILTIN_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct';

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

async function runWorkersAiModel(env, modelId, prompt, dataUri) {
  const messages = [
    {
      role: 'system',
      content:
        '你是一个精准的三维语义视觉识别助手。始终仅返回一个合法的 JSON 对象，不要包含任何解释文字或 Markdown 标记。',
    },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: dataUri } },
        { type: 'text', text: prompt },
      ],
    },
  ];

  const payload = {
    messages,
    temperature: 0.1,
    max_tokens: MAX_REPLY_TOKENS,
  };

  if (modelId.includes('gemma-4')) {
    payload.max_completion_tokens = MAX_REPLY_TOKENS;
    payload.chat_template_kwargs = { enable_thinking: false };
  }

  const aiResp = await env.AI.run(modelId, payload);
  return extractWorkersAiText(aiResp);
}

// The model is fixed server-side: callers must not be able to pick what the owner pays for.
async function runBuiltinWorkersAi(env, prompt, dataUri) {
  const candidates = [DEFAULT_BUILTIN_MODEL, FALLBACK_BUILTIN_MODEL];

  let lastError = null;
  let lastRawText = '';
  let usedModel = DEFAULT_BUILTIN_MODEL;

  for (const modelId of candidates) {
    usedModel = modelId;
    try {
      const rawText = await runWorkersAiModel(env, modelId, prompt, dataUri);
      lastRawText = rawText;
      const parsed = extractJsonObject(rawText);
      if (parsed) {
        return { parsed, model: modelId, rawText };
      }
      console.error(
        JSON.stringify({
          event: 'workers_ai_unparseable_json',
          model: modelId,
          rawPreview: rawText.slice(0, 240),
        })
      );
    } catch (err) {
      lastError = err;
      if (isQuotaError(err)) break; // Shared by all models
      console.error(
        JSON.stringify({
          event: 'workers_ai_run_error',
          model: modelId,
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
  // Built files carry a hash of their content in the name. A missing one is answered with the
  // start page, which must not be kept under that name.
  const isPage = (headers.get('Content-Type') ?? '').startsWith('text/html');
  const isBuiltFile = assetRes.ok && !isPage && HASHED_FILE_RE.test(url.pathname);
  headers.set('Cache-Control', isBuiltFile ? 'public, max-age=31536000, immutable' : 'no-cache');

  const explicitMime = resolveMimeType(url.pathname);
  if (explicitMime) {
    if (assetRes.ok) {
      headers.set('Content-Type', explicitMime);
    }
  } else if (assetRes.ok) {
    // SPA fallback routes without file extension serve index.html
    headers.set('Content-Type', 'text/html; charset=utf-8');
  }

  for (const [name, value] of Object.entries(CROSS_ORIGIN_ISOLATION_HEADERS)) headers.set(name, value);

  return new Response(request.method === 'HEAD' ? null : assetRes.body, {
    status: assetRes.status,
    statusText: assetRes.statusText,
    headers,
  });
}

/** Streams a depth/detection model file, kept in Cloudflare's edge cache. */
async function serveModelFile(request, upstreamUrl) {
  if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
  const upstream = await fetch(upstreamUrl, { cf: { cacheEverything: true, cacheTtl: 2592000 } });
  if (!upstream.ok) return new Response('Model file unavailable', { status: 502 });
  const headers = new Headers({ 'Cache-Control': 'public, max-age=2592000' });
  // The length of a compressed response is not that of the unpacked body passed on here
  const names = upstream.headers.has('Content-Encoding') ? ['Content-Type'] : ['Content-Type', 'Content-Length'];
  for (const name of names) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(upstream.body, { headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const modelFile = resolveModelFile(url.pathname);
    if (modelFile) return serveModelFile(request, modelFile);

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

      const startedAt = Date.now();
      try {
        if (env.VLM_RATE_LIMITER) {
          const { success } = await env.VLM_RATE_LIMITER.limit({
            key: request.headers.get('CF-Connecting-IP') || 'unknown',
          });
          if (!success) {
            console.warn(JSON.stringify({ event: 'vlm_identify_rate_limited' }));
            return jsonResponse({ error: '识别请求过于频繁，请稍后再试' }, 429, { 'Retry-After': '60' });
          }
        }

        const body = await readJsonBody(request);
        const { provider, apiKey, baseUrl, model, frameBase64, knownObjects, scene } = body || {};
        if (!frameBase64 || typeof frameBase64 !== 'string') {
          return jsonResponse({ error: '缺少画面图像数据 (frameBase64)' }, 400);
        }
        const image = parseImageInput(frameBase64);
        assertImageAllowed(image);
        const task = recognitionTask(scene);
        const prompt = task.buildPrompt(sanitizeKnownNames(knownObjects));

        const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
        const customModel = typeof model === 'string' ? model.trim() : '';
        let effectiveProvider = 'builtin';
        let parsed = null;
        let usedModel = DEFAULT_BUILTIN_MODEL;

        if (provider === 'builtin' || !trimmedKey) {
          if (!env.AI) {
            return jsonResponse(
              { error: '云端内置视觉模型绑定 (env.AI) 尚未启用，请检查 Worker AI 绑定配置' },
              503
            );
          }
          const result = await runBuiltinWorkersAi(env, prompt, image.dataUri);
          parsed = result.parsed;
          usedModel = result.model;
        } else {
          effectiveProvider = provider === 'gemini' ? 'gemini' : 'openai';
          const request = { apiKey: trimmedKey, baseUrl, model: customModel, prompt, image };
          const result =
            effectiveProvider === 'gemini'
              ? await runGeminiVlm(request)
              : await runOpenAiCompatibleVlm(request);
          parsed = extractJsonObject(result.rawText);
          usedModel = result.model;
        }

        requireParsedReply(parsed);
        const reply = task.normalize(parsed, effectiveProvider, usedModel);
        console.log(
          JSON.stringify({
            event: 'vlm_identify_ok',
            provider: effectiveProvider,
            model: usedModel,
            ms: Date.now() - startedAt,
            objects: reply.objects?.length ?? 0,
            imageKb: Math.round((image.cleanBase64.length * 0.75) / 1024),
          })
        );
        return jsonResponse(reply);
      } catch (err) {
        const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
        console.error(
          JSON.stringify({
            event: 'vlm_identify_error',
            status,
            ms: Date.now() - startedAt,
            message: err instanceof Error ? err.message : String(err),
          })
        );
        if (isQuotaError(err)) {
          const error = '云端免费识别额度今天已用完，北京时间早上 8 点恢复';
          return jsonResponse({ error, code: QUOTA_USED_UP }, 429);
        }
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
