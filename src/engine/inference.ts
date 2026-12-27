import { errorText, logEvent } from './log';
import type { ScanSettings } from '../types';
import { MODEL_PROXY_PREFIX } from '../../shared/modelFiles.js';
import {
  DEPTH_INPUT_SHORT_SIDE,
  DEPTH_PATCH,
  type DepthOutput,
  type ImagePayload,
  type InferenceReply,
  type InferenceTask,
  type InferenceTasks,
  type ModelKind,
  type RawDetection,
} from './inferenceProtocol';
import type { DepthFrame, RoomSolution, ViewScaleHint } from './roomSolver';
import type { TargetPicture, TargetScan } from './targetScan';

export interface ModelStatus {
  state: 'idle' | 'loading' | 'ready' | 'failed';
  /** Download progress in percent. */
  progress: number;
}

interface PendingCall {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  onProgress?: (pct: number) => void;
}

const RETRY_AFTER_MS = 20000;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, PendingCall>();

const status: Record<ModelKind, ModelStatus & { failedAt: number; loading: Promise<boolean> | null }> = {
  depth: { state: 'idle', progress: 0, failedAt: 0, loading: null },
  detector: { state: 'idle', progress: 0, failedAt: 0, loading: null },
};

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('./inferenceWorker.ts', import.meta.url), { type: 'module' });
  created.onmessage = ({ data }: MessageEvent<InferenceReply>) => {
    const call = pending.get(data.id);
    if (!call) return;
    if ('progress' in data) {
      call.onProgress?.(data.progress);
      return;
    }
    pending.delete(data.id);
    if ('error' in data) call.reject(new Error(data.error));
    else call.resolve(data.result);
  };
  created.onerror = (ev) => {
    // The worker is gone (failed to start, or killed for memory) and its models with it
    created.terminate();
    worker = null;
    for (const s of Object.values(status)) if (s.state === 'ready') s.state = 'idle';
    const calls = [...pending.values()];
    pending.clear();
    for (const call of calls) call.reject(new Error(ev.message || '后台推理线程异常退出'));
  };
  worker = created;
  return created;
}

function call<T extends InferenceTask>(
  task: T,
  payload: InferenceTasks[T]['request'],
  transfer: Transferable[] = [],
  onProgress?: (pct: number) => void
): Promise<InferenceTasks[T]['response']> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, onProgress });
    try {
      getWorker().postMessage({ id, task, payload }, transfer);
    } catch (err) {
      pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function modelHosts(mirror: ScanSettings['mirror']): string[] {
  const own = `${location.origin}${MODEL_PROXY_PREFIX}`;
  const huggingFace = 'https://huggingface.co/';
  const chinaMirror = 'https://hf-mirror.com/';
  if (mirror === 'huggingface') return [huggingFace, own, chinaMirror];
  if (mirror === 'hf-mirror') return [chinaMirror, own, huggingFace];
  return [own, huggingFace, chinaMirror];
}

/** Loads a model once. A failed attempt may be repeated after a pause, e.g. when back online. */
export function loadModel(
  kind: ModelKind,
  settings: ScanSettings,
  onProgress?: (pct: number) => void
): Promise<boolean> {
  const s = status[kind];
  if (s.state === 'ready') return Promise.resolve(true);
  if (s.loading) return s.loading;
  if (s.state === 'failed' && Date.now() - s.failedAt < RETRY_AFTER_MS) return Promise.resolve(false);

  s.state = 'loading';
  s.progress = 0;
  const startedAt = Date.now();
  s.loading = call('load', { kind, hosts: modelHosts(settings.mirror) }, [], (pct) => {
    s.progress = pct;
    onProgress?.(pct);
  })
    .then(() => {
      s.state = 'ready';
      logEvent('info', 'model_loaded', { model: kind, ms: Date.now() - startedAt });
      return true;
    })
    .catch((err) => {
      logEvent('warn', 'model_failed', { model: kind, ms: Date.now() - startedAt, message: errorText(err) });
      s.state = 'failed';
      s.failedAt = Date.now();
      return false;
    })
    .finally(() => {
      s.loading = null;
    });
  return s.loading;
}

export function modelStatus(kind: ModelKind): ModelStatus {
  return { state: status[kind].state, progress: status[kind].progress };
}

type FrameSource = HTMLCanvasElement | HTMLVideoElement;

function readPixels(source: FrameSource, width: number, height: number): ImagePayload {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return { data: ctx.getImageData(0, 0, width, height).data, width, height };
}

/** Network input size for a frame: fixed short side, both sides a multiple of the patch size. */
export function depthInputSize(aspect: number): { width: number; height: number } {
  const long = (ratio: number) => Math.round((DEPTH_INPUT_SHORT_SIDE * ratio) / DEPTH_PATCH) * DEPTH_PATCH;
  return aspect >= 1
    ? { width: long(aspect), height: DEPTH_INPUT_SHORT_SIDE }
    : { width: DEPTH_INPUT_SHORT_SIDE, height: long(1 / aspect) };
}

/** Pixels are copied before this returns, so the source may change right after the call. */
export function runDepth(source: FrameSource, aspect: number): Promise<DepthOutput> {
  const { width, height } = depthInputSize(aspect);
  const image = readPixels(source, width, height);
  return call('depth', { image }, [image.data.buffer as ArrayBuffer]);
}

export function runDetector(source: HTMLCanvasElement, threshold: number): Promise<RawDetection[]> {
  const image = readPixels(source, source.width, source.height);
  return call('detect', { image, threshold }, [image.data.buffer as ArrayBuffer]);
}

export function solveRoomInBackground(
  frames: DepthFrame[],
  camera?: ViewScaleHint
): Promise<RoomSolution | null> {
  const plain = frames.map(({ pose, aspect, inverseDepth, width, height, furniture }) => ({
    pose,
    aspect,
    inverseDepth,
    width,
    height,
    furniture,
  }));
  return call('solve', { frames: plain, camera });
}

export function scanTargetInBackground(
  pictures: TargetPicture[],
  camera: ViewScaleHint
): Promise<TargetScan | null> {
  return call('scanTarget', { pictures, camera });
}
