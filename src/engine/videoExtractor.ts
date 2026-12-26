import {coverageScore,WalkKeyframes} from '../spatial/keyframes';
import {SpatialTracker,trackingAdvice} from '../spatial/tracker';
import type { RawKeyframe } from '../types';
import { votePanDirection } from './panGeometry';
import { estimateOpticalFlowBetweenFrames, toGrayscale } from './visionAI';

const FLOW_W = 160;
const FLOW_H = 120;
const PAN_PROBE_GAP_SEC = 0.2;

/**
 * Estimates image sharpness via Laplacian variance on a downsampled grayscale buffer.
 * Used to skip motion-blurred video frames when extracting keyframes from mobile video.
 */
function computeSharpness(ctx: CanvasRenderingContext2D, w: number, h: number): number {
  const data = ctx.getImageData(0, 0, w, h).data;
  const step = 2;
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  const luma = (x: number, y: number) => {
    const idx = (y * w + x) * 4;
    return 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  };

  for (let y = step; y < h - step; y += step) {
    for (let x = step; x < w - step; x += step) {
      const lap =
        4 * luma(x, y) -
        luma(x - step, y) -
        luma(x + step, y) -
        luma(x, y - step) -
        luma(x, y + step);
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

/**
 * Extracts crisp, evenly-spaced keyframes from a smartphone room walk-around video.
 */
export async function extractKeyframesFromVideo(
  file: File,
  targetCount: number,
  onProgress?: (percent: number, msg: string) => void,
  walk = false,
  signal?:AbortSignal
): Promise<RawKeyframe[]> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  const abort = () => new DOMException('已取消导入','AbortError');
  try {
  signal?.throwIfAborted();
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    const stop=()=>finish(abort());
    const timer=setTimeout(()=>finish(new Error('视频载入超时，请检查格式')),15000);
    function finish(err?:Error){
      clearTimeout(timer);
      signal?.removeEventListener('abort',stop);
      video.onloadedmetadata=null;video.onerror=null;
      if(err)reject(err);else resolve();
    }
    signal?.addEventListener('abort',stop,{once:true});
    video.onloadedmetadata = () => finish();
    video.onerror = () => finish(new Error('无法解码该视频格式，请尝试手机原相机录制的 MP4/MOV 视频'));
  });

  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
  const maxDim = 512;
  const scale = Math.min(1, maxDim / Math.max(video.videoWidth || 640, video.videoHeight || 480));
  const width = Math.max(160, Math.round((video.videoWidth || 640) * scale));
  const height = Math.max(120, Math.round((video.videoHeight || 480) * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('浏览器 Canvas 初始化失败');
  }

  // Sample slightly more candidate timestamps and pick the sharpest in each window
  const safeCount = Math.max(6, Math.min(24, targetCount));
  const keyframes: RawKeyframe[] = [];

  const seekTo = (timeSec: number) => new Promise<void>((resolve,reject)=>{
    signal?.throwIfAborted();
    const stop=()=>finish(abort());
    const ready=()=>finish();
    const timer=setTimeout(()=>finish(new Error('读取视频帧超时')),10000);
    function finish(err?:Error){
      clearTimeout(timer);signal?.removeEventListener('abort',stop);
      video.removeEventListener('seeked',ready);
      if(err)reject(err);else resolve();
    }
    signal?.addEventListener('abort',stop,{once:true});
    video.addEventListener('seeked',ready);
    video.currentTime=Math.max(0,Math.min(Math.max(0,duration-.01),timeSec));
  });

  if(walk){
    const tracker=new SpatialTracker();
    const stop=()=>tracker.dispose();
    const total=Math.max(3,Math.min(360,Math.ceil(duration*12)));
    const picks=new WalkKeyframes(safeCount);
    signal?.addEventListener('abort',stop,{once:true});
    try{
      for(let i=0;i<total;i++){
        const fraction=(i+.5)/total;
        const t=fraction*duration;
        await seekTo(t);ctx.drawImage(video,0,0,width,height);
        const tracked=await tracker.step(canvas);
        signal?.throwIfAborted();
        onProgress?.(Math.round((i+1)*100/total),tracker.hint);
        if(!tracked)continue;
        const score=coverageScore(tracked,computeSharpness(ctx,width,height));
        picks.offer(fraction,score,()=>({index:0,timestamp:t,width,height,tracked,dataUrl:canvas.toDataURL('image/jpeg',.89)}));
      }
      const result=picks.frames();
      if(result.length<3)throw Error(trackingAdvice);
      return result;
    }finally{
      signal?.removeEventListener('abort',stop);
      tracker.dispose();
    }
  }

  // Keyframes are too far apart for optical flow, so the sweep direction is measured on
  // separate pairs of nearly consecutive frames.
  const flowCanvas = document.createElement('canvas');
  flowCanvas.width = FLOW_W;
  flowCanvas.height = FLOW_H;
  const flowCtx = flowCanvas.getContext('2d', { willReadFrequently: true });
  const grabGray = async (timeSec: number) => {
    await seekTo(timeSec);
    flowCtx!.drawImage(video, 0, 0, FLOW_W, FLOW_H);
    return toGrayscale(flowCtx!.getImageData(0, 0, FLOW_W, FLOW_H).data, FLOW_W, FLOW_H);
  };
  const panFlows: number[] = [];

  for (let i = 0; i < safeCount; i++) {
    const windowStart = (i / safeCount) * duration;
    const windowEnd = ((i + 1) / safeCount) * duration;
    const candidates = [
      windowStart + (windowEnd - windowStart) * 0.3,
      windowStart + (windowEnd - windowStart) * 0.65,
    ];

    let bestUrl = '';
    let bestSharpness = -1;
    let bestTime = candidates[0];

    for (const t of candidates) {
      await seekTo(t);
      ctx.drawImage(video, 0, 0, width, height);
      const sharp = computeSharpness(ctx, width, height);
      if (sharp > bestSharpness) {
        bestSharpness = sharp;
        bestUrl = canvas.toDataURL('image/jpeg', 0.86);
        bestTime = t;
      }
    }

    if (flowCtx) {
      const probeAt = windowStart + (windowEnd - windowStart) * 0.65;
      const before = await grabGray(probeAt);
      const after = await grabGray(probeAt + PAN_PROBE_GAP_SEC);
      panFlows.push(estimateOpticalFlowBetweenFrames(before, after, FLOW_W, FLOW_H).medianDx);
    }

    keyframes.push({
      index: i,
      timestamp: bestTime,
      width,
      height,
      dataUrl: bestUrl,
    });

    onProgress?.(
      Math.round(((i + 1) / safeCount) * 100),
      `正在从视频提取清晰关键帧 (${i + 1}/${safeCount})...`
    );
  }

  const panDirection = votePanDirection(panFlows);
  return keyframes.map((kf) => ({ ...kf, panDirection }));
  } finally {
    video.pause();video.removeAttribute('src');video.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * Converts a batch of smartphone room photos into normalized keyframes.
 */
export async function extractKeyframesFromPhotos(
  files: File[],
  onProgress?: (percent: number, msg: string) => void
): Promise<RawKeyframe[]> {
  const sorted = [...files].sort((a, b) => a.lastModified - b.lastModified).slice(0, 24);
  const keyframes: RawKeyframe[] = [];
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 初始化失败');

  for (let i = 0; i < sorted.length; i++) {
    const file = sorted[i];
    const url = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error(`无法读取照片 ${file.name}`));
      el.src = url;
    });
    URL.revokeObjectURL(url);

    const maxDim = 512;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const width = Math.max(160, Math.round(img.width * scale));
    const height = Math.max(120, Math.round(img.height * scale));
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(img, 0, 0, width, height);

    keyframes.push({
      index: i,
      timestamp: i * 1.0,
      width,
      height,
      dataUrl: canvas.toDataURL('image/jpeg', 0.86),
    });

    onProgress?.(
      Math.round(((i + 1) / sorted.length) * 100),
      `正在预处理照片 (${i + 1}/${sorted.length})...`
    );
  }

  return keyframes;
}
