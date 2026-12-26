import { verticalFovDeg } from '../engine/panGeometry';
import type { RawKeyframe, TrackedView } from '../types';

type Report = {
  status: string;
  pose?: { R: number[]; C: number[] };
  points: number[][];
  error?: string;
};
export const trackingAdvice =
  '视差不足或画面模糊。请对准有纹理的静止物体，保持朝向，慢慢横移拍摄连续视频。';
export const scaleNotice = '单目相对尺度 · 初始中位深度假设 2 m，请按实测尺寸校准';

export function trackedPose(report: Report): TrackedView | undefined {
  if (!report.pose || report.status === 'lost') return;
  const { C, R } = report.pose;
  const samples = report.points
    .map(([u, v, x, y, z]) => [u, v, R[6] * (x - C[0]) + R[7] * (y - C[1]) + R[8] * (z - C[2])])
    .filter(([u, v, d]) => u >= 0 && v >= 0 && u < 1 && v < 1 && d > 0.16 && d < 12);
  if (samples.length < 12) return;
  return {
    position: [C[0], 1.35 - C[1], -C[2]],
    yaw: Math.atan2(-R[6], R[8]),
    pitch: Math.asin(Math.max(-1, Math.min(1, -R[7]))),
    rotation: R,
    samples,
  };
}

export class SpatialTracker {
  private worker?: Worker;
  private canvas = document.createElement('canvas');
  private stopped = false;
  private cancel?: () => void;
  hint = '正在加载本机跟踪组件…';
  dispose() {
    this.stopped = true;
    this.cancel?.();
    this.worker?.terminate();
  }
  private send(data: object): Promise<Report> {
    const worker = this.worker!;
    return new Promise((resolve, reject) => {
      const done = (err?: string, report?: Report) => {
        clearTimeout(timer);
        this.cancel = undefined;
        if (err) {
          worker.terminate();
          this.worker = undefined;
          reject(new Error(err));
        } else resolve(report!);
      };
      this.cancel = () => done('跟踪已停止');
      const timer = setTimeout(() => done('跟踪组件响应超时，请检查网络后重试'), 30000);
      worker.onerror = (e) => done(e.message || '跟踪组件加载失败');
      worker.onmessage = ({ data }) => done(data.error, data);
      worker.postMessage(data, data instanceof ArrayBuffer ? [data] : []);
    });
  }
  async step(source: HTMLCanvasElement | HTMLImageElement) {
    const aspect = source.width / source.height;
    const c = this.canvas;
    if (!this.worker) {
      const { cvUrl } = await import('./assets');
      if (this.stopped) return;
      c.width = Math.round(Math.min(400, 400 * aspect));
      c.height = Math.round(c.width / aspect);
      const f = (c.height * 0.5) / Math.tan((verticalFovDeg(aspect) * Math.PI) / 360);
      this.worker = new Worker(new URL('./motion.js', import.meta.url), { type: 'classic' });
      await this.send({
        cvUrl: new URL(cvUrl, document.baseURI).href,
        w: c.width,
        h: c.height,
        f,
        scale: 2,
      });
    }
    if (Math.abs(c.width / c.height / aspect - 1) > 0.04) throw Error('请保持相同画幅和手机方向');
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(source, 0, 0, c.width, c.height);
    const report = await this.send(ctx.getImageData(0, 0, c.width, c.height).data.buffer);
    const result = trackedPose(report);
    this.hint = result
      ? '跟踪中 · ' + result.samples.length + ' 个匹配点，保持缓慢移动'
      : report.status === 'texture'
        ? '纹理不足，请对准静止物体的边角'
        : report.status === 'lost'
          ? '跟踪丢失，已暂停写入，请回到上一个视角'
          : '保持镜头朝向，向侧面慢移以建立视差';
    return result;
  }
}

export async function trackImages(images: RawKeyframe[]) {
  const tracker = new SpatialTracker();
  const result: RawKeyframe[] = [];
  try {
    for (const frame of images) {
      const image = new Image();
      image.src = frame.dataUrl;
      await image.decode();
      const tracked = await tracker.step(image);
      if (tracked) result.push({ ...frame, index: result.length, tracked });
    }
  } finally {
    tracker.dispose();
  }
  if (result.length < 2) throw Error(trackingAdvice);
  return result;
}

function median(values: number[]) {
  return values.sort((a, b) => a - b)[values.length >> 1];
}

// Sparse optical depth, interpolated locally only. No support means zero, never a room wall.
// Optional monocular depth is scaled to the median ratio on visible correspondences.
export function trackedDepth(view: TrackedView, w: number, h: number, network?: Float32Array) {
  const out = new Float32Array(w * h);
  const cell = Math.max(3, Math.round(Math.max(w, h) / 32));
  const nx = Math.ceil(w / cell),
    ny = Math.ceil(h / cell);
  const bins = Array.from({ length: nx * ny }, () => [] as number[]);
  const ratios: number[] = [];
  for (const [u, v, d] of view.samples) {
    const x = Math.floor(u * w),
      y = Math.floor(v * h);
    if (x < 0 || x >= w || y < 0 || y >= h || !(d > 0.16 && d < 12)) continue;
    bins[Math.floor(y / cell) * nx + Math.floor(x / cell)].push(d);
    const net = network?.[y * w + x];
    if (net && net > 0.1) ratios.push(d / net);
  }
  const depths = bins.map(median);
  const ratio = ratios.length >= 12 ? median(ratios) : 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const k = y * w + x;
      const u = (x + 0.5) / cell - 0.5,
        v = (y + 0.5) / cell - 0.5;
      let sum = 0,
        weight = 0,
        nearest = 6,
        ref = 0;
      for (let j = Math.max(0, Math.round(v) - 2); j <= Math.min(ny - 1, Math.round(v) + 2); j++)
        for (let i = Math.max(0, Math.round(u) - 2); i <= Math.min(nx - 1, Math.round(u) + 2); i++) {
          const z = depths[j * nx + i],
            r = (i - u) ** 2 + (j - v) ** 2;
          if (z && r < nearest) {
            ref = z;
            nearest = r;
          }
        }
      if (!ref) continue;
      const predicted = ratio * (network?.[k] ?? 0);
      if (predicted > 0 && Math.abs(predicted - ref) < ref * 0.25) {
        out[k] = predicted;
        continue;
      }
      for (let j = Math.max(0, Math.round(v) - 2); j <= Math.min(ny - 1, Math.round(v) + 2); j++)
        for (let i = Math.max(0, Math.round(u) - 2); i <= Math.min(nx - 1, Math.round(u) + 2); i++) {
          const z = depths[j * nx + i];
          if (z && Math.abs(z - ref) < ref * 0.09) {
            const a = 1 / (0.2 + (i - u) ** 2 + (j - v) ** 2);
            sum += z * a;
            weight += a;
          }
        }
      out[k] = weight ? sum / weight : ref;
    }
  return out;
}
