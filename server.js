import express from 'express';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import {
  MAX_BODY_BYTES,
  assertImageAllowed,
  isAllowedOrigin,
  requireParsedReply,
  sanitizeKnownNames,
} from './shared/vlmGuards.js';
import {
  extractJsonObject,
  recognitionTask,
  parseImageInput,
  runGeminiVlm,
  runOpenAiCompatibleVlm,
} from './shared/vlmRecognition.js';
import { CROSS_ORIGIN_ISOLATION_HEADERS, resolveModelFile } from './shared/modelFiles.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_WORKERS_AI_MODEL = '@cf/google/gemma-4-26b-a4b-it';

// Cloud Run sets K_SERVICE; otherwise the server is only reachable from this machine
const IS_PUBLIC = Boolean(process.env.K_SERVICE);

const app = express();
app.use('/api', (req, res, next) => {
  if (!isAllowedOrigin(req.get('origin'), req.get('host'), process.env.ALLOWED_ORIGINS)) {
    return res.status(403).json({ error: '不允许跨站调用该接口' });
  }
  next();
});
app.use(express.json({ limit: MAX_BODY_BYTES }));

app.get('/api/health', (_req, res) => {
  const hasLocalEnvKey = Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
  const vlmModel = process.env.GEMINI_API_KEY
    ? process.env.GEMINI_MODEL || 'gemini-2.5-flash'
    : process.env.OPENAI_API_KEY
      ? process.env.OPENAI_MODEL || 'gpt-4o-mini'
      : DEFAULT_WORKERS_AI_MODEL;

  res.json({
    status: 'ok',
    service: 'roommap-3d',
    runtime: 'node-express',
    builtinVlm: hasLocalEnvKey,
    vlmModel,
    timestamp: Date.now(),
  });
});

/**
 * Cloud VLM semantic identification proxy.
 * In production on Cloudflare Workers, 'builtin' uses Workers AI (env.AI) with zero config.
 * Locally in Express, falls back to GEMINI_API_KEY / OPENAI_API_KEY env vars or request apiKey.
 */
app.post('/api/vlm-identify', async (req, res) => {
  const startedAt = Date.now();
  try {
    const { provider, apiKey, baseUrl, model, frameBase64, knownObjects, scene } = req.body ?? {};
    if (!frameBase64 || typeof frameBase64 !== 'string') {
      return res.status(400).json({ error: '缺少画面图像数据 (frameBase64)' });
    }
    const image = parseImageInput(frameBase64);
    assertImageAllowed(image);
    const task = recognitionTask(scene);
    const prompt = task.buildPrompt(sanitizeKnownNames(knownObjects));

    const ownKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    let effectiveProvider;
    let request;
    if (provider !== 'builtin' && ownKey) {
      effectiveProvider = provider === 'gemini' ? 'gemini' : 'openai';
      request = {
        apiKey: ownKey,
        baseUrl,
        model: typeof model === 'string' ? model.trim() : '',
        allowPrivate: !IS_PUBLIC,
      };
    } else if (process.env.GEMINI_API_KEY) {
      // The server's own key only ever goes to the endpoint and model configured on the server.
      // Request fields must never influence where it is sent.
      effectiveProvider = 'gemini';
      request = { apiKey: process.env.GEMINI_API_KEY.trim(), model: process.env.GEMINI_MODEL };
    } else if (process.env.OPENAI_API_KEY) {
      effectiveProvider = 'openai';
      request = {
        apiKey: process.env.OPENAI_API_KEY.trim(),
        baseUrl: process.env.OPENAI_BASE_URL,
        model: process.env.OPENAI_MODEL,
        allowPrivate: true,
      };
    } else {
      return res.status(503).json({
        error:
          '本地 Express 开发服务未连接 Cloudflare Workers AI（env.AI 仅在线上 Cloudflare Workers 可用）。请部署后直接使用内置云端视觉模型，或在本地设置 GEMINI_API_KEY / OPENAI_API_KEY 环境变量，或在 VLM 设置中填写自定义 API Key。',
      });
    }

    const run = effectiveProvider === 'gemini' ? runGeminiVlm : runOpenAiCompatibleVlm;
    const { rawText, model: usedModel } = await run({ ...request, prompt, image });
    const parsed = requireParsedReply(extractJsonObject(rawText));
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
    return res.json(reply);
  } catch (err) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    console.error(
      JSON.stringify({
        event: 'vlm_identify_error',
        status,
        ms: Date.now() - startedAt,
        message: err instanceof Error ? err.message : String(err),
      })
    );
    res.status(status).json({ error: err instanceof Error ? err.message : 'VLM 请求失败' });
  }
});

app.get('/hf/{*file}', async (req, res) => {
  const target = resolveModelFile(req.path);
  if (!target) return res.status(404).end();
  try {
    const upstream = await fetch(target);
    if (!upstream.ok) return res.status(502).end();
    // The length of a compressed response is not that of the unpacked body passed on here
    const names = upstream.headers.has('Content-Encoding') ? ['Content-Type'] : ['Content-Type', 'Content-Length'];
    for (const name of names) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader('Cache-Control', 'public, max-age=2592000');
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    console.error('Model file proxy error:', err);
    if (!res.headersSent) res.status(502).end();
    else res.destroy();
  }
});

app.use((_req, res, next) => {
  res.set(CROSS_ORIGIN_ISOLATION_HEADERS);
  next();
});

const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir, { maxAge: '1h' }));

app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const PORT = Number(process.env.PORT) || 8080;
const HOST = IS_PUBLIC ? '0.0.0.0' : '127.0.0.1';

app.listen(PORT, HOST, () => {
  console.log(`RoomMap 3D server listening on http://localhost:${PORT}`);
});
