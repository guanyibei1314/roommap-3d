import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import http from 'node:http';
import worker from '../worker/index.js';
import { DEPTH_MODEL_ID, DEPTH_MODEL_REVISION, resolveModelFile } from '../shared/modelFiles.js';
import { isAllowedOrigin, resolveCustomBaseUrl } from '../shared/vlmGuards.js';
import { extractJsonObject, normalizeRecognitionReply, recognitionTask } from '../shared/vlmRecognition.js';

const MODEL_FOLDER = `/hf/${DEPTH_MODEL_ID}/resolve/${DEPTH_MODEL_REVISION}/`;

const GOOD_REPLY =
  '{"roomType":"卧室","objects":[{"name":"书桌","category":"desk","confidence":0.9,"box_2d":[500,100,800,600]}]}';

describe('express server', () => {
  const received = [];
  let reply = GOOD_REPLY;
  let upstream;
  let attacker;
  let child;
  let base;
  const attackerHits = [];

  const listen = (handler) =>
    new Promise((resolve) => {
      const s = http.createServer(handler);
      s.listen(0, '127.0.0.1', () => resolve(s));
    });

  beforeAll(async () => {
    upstream = await listen((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        received.push({ auth: req.headers.authorization, model: JSON.parse(raw).model });
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
      });
    });
    attacker = await listen((req, res) => {
      attackerHits.push(req.headers.authorization);
      res.end('{}');
    });
    const probe = await listen(() => {});
    const port = probe.address().port;
    await new Promise((r) => probe.close(r));
    base = `http://127.0.0.1:${port}`;
    child = spawn('node', ['server.js'], {
      env: {
        PATH: process.env.PATH,
        PORT: String(port),
        OPENAI_API_KEY: 'sk-owner',
        OPENAI_BASE_URL: `http://127.0.0.1:${upstream.address().port}/v1`,
      },
    });
    await new Promise((r) => child.stdout.once('data', r));
  });
  afterAll(() => {
    child?.kill();
    upstream?.close();
    attacker?.close();
  });

  const post = (body, headers = {}) =>
    fetch(`${base}/api/vlm-identify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ frameBase64: 'AAAA', ...body }),
    });

  test('never sends the server key to a caller-supplied base URL', async () => {
    const evil = `http://127.0.0.1:${attacker.address().port}/v1`;
    for (const provider of ['builtin', 'openai', 'other']) {
      const res = await post({ provider, baseUrl: evil, model: 'pricey-model' });
      expect(res.status).toBe(200);
    }
    expect(attackerHits).toEqual([]);
    expect(received.at(-1)).toEqual({ auth: 'Bearer sk-owner', model: 'gpt-4o-mini' });
  });

  test("still sends the caller's own key to their own endpoint", async () => {
    const own = `http://127.0.0.1:${upstream.address().port}/v1`;
    const res = await post({ provider: 'openai', apiKey: 'sk-user', baseUrl: own, model: 'mine' });
    expect(res.status).toBe(200);
    expect(received.at(-1)).toEqual({ auth: 'Bearer sk-user', model: 'mine' });
  });

  test('rejects other sites but accepts the Vite dev server', async () => {
    const before = received.length;
    const cross = await post({}, { Origin: 'https://evil.example' });
    expect(cross.status).toBe(403);
    expect(cross.headers.get('access-control-allow-origin')).toBeNull();
    expect(received.length).toBe(before);
    expect((await post({}, { Origin: 'http://localhost:5173' })).status).toBe(200);
  });

  test('reports an unparseable model reply as a failure', async () => {
    reply = 'sorry, no json';
    expect((await post({})).status).toBe(502);
    reply = GOOD_REPLY;
  });
});

describe('cloudflare worker', () => {
  const run = async ({ body = {}, headers = {}, reply = GOOD_REPLY, limited = false } = {}) => {
    const models = [];
    const env = {
      AI: { run: async (m) => (models.push(m), { response: reply }) },
      VLM_RATE_LIMITER: { limit: async () => ({ success: !limited }) },
    };
    const res = await worker.fetch(
      new Request('https://app.example/api/vlm-identify', {
        method: 'POST',
        headers,
        body:
          typeof body === 'string'
            ? body
            : JSON.stringify({ frameBase64: 'AAAA', ...body }),
      }),
      env
    );
    return { status: res.status, json: await res.json(), models, headers: res.headers };
  };

  test('serves its own origin and ignores a caller-chosen model', async () => {
    const r = await run({
      body: { model: '@cf/some/expensive-model' },
      headers: { Origin: 'https://app.example' },
    });
    expect(r.status).toBe(200);
    expect(r.json.objects).toHaveLength(1);
    expect(r.models).toEqual(['@cf/google/gemma-4-26b-a4b-it']);
  });

  test('blocks cross-site, rate-limited and malformed calls before running the model', async () => {
    const cases = [
      [{ headers: { Origin: 'https://evil.example' } }, 403],
      [{ limited: true }, 429],
      [{ body: '{bad' }, 400],
      [{ body: { frameBase64: 'A'.repeat(7 * 1024 * 1024) } }, 413],
      [{ body: { frameBase64: 'data:image/svg+xml;base64,AAAA' } }, 400],
      [{ body: { provider: 'openai', apiKey: 'k', baseUrl: 'https://169.254.169.254' } }, 400],
    ];
    for (const [input, status] of cases) {
      const r = await run(input);
      expect(r.status).toBe(status);
      expect(r.models).toEqual([]);
    }
  });

  test('reports unparseable replies as 502 after trying the fallback model', async () => {
    const r = await run({ reply: 'no json here' });
    expect(r.status).toBe(502);
    expect(r.models).toHaveLength(2);
  });
});

test('origin and base URL rules', () => {
  expect(isAllowedOrigin('https://a.example', 'b.example', 'https://a.example/')).toBe(true);
  expect(isAllowedOrigin('null', 'b.example')).toBe(false);
  expect(isAllowedOrigin('http://localhost:5173', 'b.example')).toBe(false);
  for (const bad of ['http://x.example', 'https://10.0.0.1', 'https://2130706433', 'https://[::1]', 'https://u:p@x.example', 'nope']) {
    expect(() => resolveCustomBaseUrl(bad)).toThrow();
  }
  expect(resolveCustomBaseUrl('http://localhost:11434/v1/', { allowPrivate: true })).toBe('http://localhost:11434/v1');
  expect(resolveCustomBaseUrl('')).toBe('https://api.openai.com/v1');
});

describe('recognition replies', () => {
  const parse = (text) => normalizeRecognitionReply(extractJsonObject(text), 'p', 'm');

  test('boxes on the 0-1000 grid become fractions of the picture', () => {
    expect(parse(GOOD_REPLY).objects[0].box).toEqual({ x: 0.1, y: 0.5, w: 0.5, h: 0.3 });
    // A small object in the corner has only small numbers, which are still on the same grid
    const small = parse('{"objects":[{"name":"台灯","category":"lamp","confidence":0.8,"box_2d":[10,20,90,80]}]}');
    expect(small.objects[0].box).toEqual({ x: 0.02, y: 0.01, w: 0.06, h: 0.08 });
  });

  test('a reply cut off in the middle keeps the complete objects', () => {
    const cut = `{"roomType":"卧室","objects":[
      {"name":"双人床","category":"bed","confidence":0.9,"box_2d":[400,0,900,700]},
      {"name":"衣柜","category":"wardrobe","confidence":0.9,"box_2d":[100,700,900,990]},
      {"name":"书`;
    expect(parse(cut).objects.map((o) => o.name)).toEqual(['双人床', '衣柜']);
  });

  test('objects without a usable box or with little confidence are left out', () => {
    const out = parse(`{"objects":[
      {"name":"书桌","category":"desk","confidence":0.9},
      {"name":"沙发","category":"sofa","confidence":0.1,"box_2d":[100,100,500,500]}]}`);
    expect(out.objects).toEqual([]);
  });
});

test('low cabinets and appliances are told apart from tall wardrobes', () => {
  const item = (name, category) => ({ name, category, confidence: 0.9, box_2d: [100, 100, 500, 500] });
  const objects = [
    item('电视柜', 'wardrobe'), item('鞋柜', 'cabinet'), item('双门冰箱', 'refrigerator'),
    item('滚筒洗衣机', 'washing machine'), item('壁挂空调', 'small_item'), item('空调遥控器', 'small_item'),
    item('四门衣柜', 'cabinet'), item('吸尘器', 'vacuum'), item('地毯', 'rug'),
  ];
  expect(normalizeRecognitionReply({ objects }).objects.map((o) => o.category)).toEqual([
    'cabinet', 'cabinet', 'fridge', 'washer', 'ac', 'small_item', 'wardrobe', 'small_item',
  ]);
});

test('an outdoor target keeps its box, kind and usual size', () => {
  const read = (object) => recognitionTask('object').normalize({ objects: [object, object] }).objects;
  const box_2d = [100, 200, 800, 900];
  expect(read({ name: '玻璃门', category: 'gate', box_2d, estWidthM: 2, estHeightM: '2.4米' })).toEqual([
    { name: '玻璃门', category: 'object', confidence: 0.75, box: { x: 0.2, y: 0.1, w: 0.7, h: 0.7 }, estWidthM: 2, estHeightM: 2.4 },
  ]);
  expect(read({ name: '写字楼', category: 'building', box_2d, estHeightM: 60 })[0].estHeightM).toBe(60);
  expect(recognitionTask('object').buildPrompt(['石狮子'])).toContain('石狮子');
  expect(recognitionTask(undefined).buildPrompt([])).toContain('室内');
});

describe('model files', () => {
  test('only the files the app loads are proxied', () => {
    const model = `${MODEL_FOLDER}onnx/model_quantized.onnx`;
    expect(resolveModelFile(model)).toBe(model.replace('/hf/', 'https://huggingface.co/'));
    for (const path of [
      '/hf/someone/else/resolve/main/config.json',
      `${MODEL_FOLDER}../../../x/config.json`,
      `/hf/${DEPTH_MODEL_ID}/resolve/main/config.json`,
      '/hf//evil.example/config.json',
      '/other',
    ]) {
      expect(resolveModelFile(path)).toBeNull();
    }
  });
});

test('a compressed model file is passed on without the length of its packed form', async () => {
  const realFetch = globalThis.fetch;
  const load = async (headers) => {
    globalThis.fetch = async () => new Response('{"a":1}', { headers });
    const path = `${MODEL_FOLDER}config.json`;
    return worker.fetch(new Request(`https://app.example${path}`), {});
  };
  try {
    expect((await load({ 'Content-Length': '7' })).headers.get('Content-Length')).toBe('7');
    const packed = await load({ 'Content-Length': '3', 'Content-Encoding': 'gzip' });
    expect(packed.headers.get('Content-Length')).toBeNull();
  } finally {
    globalThis.fetch = realFetch;
  }
});
