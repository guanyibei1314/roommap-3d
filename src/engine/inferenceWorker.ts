/**
 * Runs the on-device models and the room solver off the main thread, so the camera preview and
 * the 3D view stay responsive while a phone spends a second or more on one depth map.
 */
import type * as Transformers from '@huggingface/transformers';
import {
  DEPTH_INPUT_SHORT_SIDE,
  DEPTH_PATCH,
  type DepthOutput,
  type InferenceReply,
  type InferenceRequest,
  type ModelKind,
  type RawDetection,
} from './inferenceProtocol';
import { solveRoomBox } from './roomSolver';
import { solveTarget } from './targetSolver';
import { DEPTH_MODEL_ID, DEPTH_MODEL_REVISION } from '../../shared/modelFiles.js';

// Workers do not see the page's import map, so the library is addressed by its full URL
const TRANSFORMERS_URL =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';

const MODELS: Record<ModelKind, { task: string; id: string; revision: string }> = {
  // Depth Anything V2 Small fine-tuned to estimate metres indoors
  depth: { task: 'depth-estimation', id: DEPTH_MODEL_ID, revision: DEPTH_MODEL_REVISION },
  detector: { task: 'object-detection', id: 'Xenova/yolos-tiny', revision: 'main' },
};
const PROBE_TIMEOUT_MS = 8000;
const MIN_DEPTH_M = 0.05;

const scope = self as unknown as {
  postMessage(message: InferenceReply, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<InferenceRequest>) => void) | null;
};

let library: Promise<typeof Transformers> | null = null;
const pipelines: Partial<Record<ModelKind, any>> = {};

function loadLibrary(): Promise<typeof Transformers> {
  library ??= import(/* @vite-ignore */ TRANSFORMERS_URL).catch((err) => {
    library = null;
    throw err;
  });
  return library;
}

async function load(kind: ModelKind, hosts: string[], onProgress: (pct: number) => void) {
  if (pipelines[kind]) return;
  const transformers = await loadLibrary();
  const { task, id, revision } = MODELS[kind];
  transformers.env.allowLocalModels = false;
  transformers.env.useBrowserCache = true;

  let lastError: unknown = null;
  for (const host of hosts) {
    try {
      // A blocked host tends to hang rather than fail, so ask for a small file first
      const probe = await fetch(`${host}${id}/resolve/${revision}/config.json`, {
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (!probe.ok) throw new Error(`${host} HTTP ${probe.status}`);
      await probe.json();

      transformers.env.remoteHost = host;
      const pipe: any = await transformers.pipeline(task as any, id, {
        dtype: 'q8',
        revision,
        progress_callback: (p: any) => {
          if (p?.status === 'progress' && String(p.file).endsWith('.onnx')) {
            onProgress(Math.round(p.progress));
          }
        },
      });
      if (kind === 'depth') {
        const imageProcessor = pipe.processor.image_processor ?? pipe.processor;
        imageProcessor.size = { width: DEPTH_INPUT_SHORT_SIDE, height: DEPTH_INPUT_SHORT_SIDE };
        imageProcessor.keep_aspect_ratio = true;
        imageProcessor.ensure_multiple_of = DEPTH_PATCH;
      }
      pipelines[kind] = pipe;
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error('没有可用的模型下载源');
}

async function toRawImage(image: { data: Uint8ClampedArray; width: number; height: number }) {
  const { RawImage } = await loadLibrary();
  return new RawImage(image.data, image.width, image.height, 4).rgb();
}

async function handle(req: InferenceRequest): Promise<{ result: unknown; transfer?: Transferable[] }> {
  switch (req.task) {
    case 'load':
      await load(req.payload.kind, req.payload.hosts, (progress) =>
        scope.postMessage({ id: req.id, progress })
      );
      return { result: null };
    case 'depth': {
      const pipe = pipelines.depth;
      // Calls the network directly: the pipeline would also upscale its output and build a preview
      const inputs = await pipe.processor(await toRawImage(req.payload.image));
      const { predicted_depth: tensor } = await pipe.model(inputs);
      const [height, width] = tensor.dims.slice(-2);
      const inverse = Float32Array.from(tensor.data as Float32Array, (metres) => 1 / Math.max(MIN_DEPTH_M, metres));
      const result: DepthOutput = { data: inverse, width, height };
      return { result, transfer: [result.data.buffer as ArrayBuffer] };
    }
    case 'detect': {
      const { image, threshold } = req.payload;
      const found = await pipelines.detector(await toRawImage(image), { threshold, percentage: true });
      const result: RawDetection[] = found.map((d: any) => ({ label: d.label, score: d.score, box: d.box }));
      return { result };
    }
    case 'solveTarget':
      return { result: solveTarget(req.payload.views, req.payload.camera) };
    case 'solve':
      return { result: solveRoomBox(req.payload.frames, req.payload.camera) };
  }
}

// The runtime cannot run two inferences at once, so requests are answered strictly in order
let queue: Promise<void> = Promise.resolve();
scope.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const { result, transfer } = await handle(data);
      scope.postMessage({ id: data.id, result }, transfer);
    } catch (err) {
      scope.postMessage({ id: data.id, error: err instanceof Error ? err.message : String(err) });
    }
  });
};
