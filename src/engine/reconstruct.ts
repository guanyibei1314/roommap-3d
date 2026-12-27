import {walkBounds,buildSurfaces,type DepthView} from '../spatial/geometry';
import type { CameraPose, PipelineProgress, RoomScanResult, ScanSettings } from '../types';
import { furnitureInFrame, fuseSightings, type RecognizedView } from './objectFusion';
import { pickEvenIndices, validLensHeight } from './panGeometry';
import { RECOGNITION_IMAGE_SIZE, recognizeImage, type RecognitionReply, type Sighting } from './recognition';
import {
  applyVlmRoomHint,
  createDefaultRoomStructure,
  fuseDepthFrame,
  measureRoom,
  visibleTopY,
} from './roomFitter';
import { ASSUMED_ROOM, metricDepthFromRoom, partialDepth, type DepthFrame } from './roomSolver';
import { sampleObjectColors } from './objectColor';
import { cropBoxFromCanvas, loadImageToCanvas, type FrameVisionResult } from './visionAI';
import { errorText, logEvent } from './log';
import { isCloudVlmConfigured } from './vlmRequest';
import { VoxelPointCloud } from './voxelCloud';

const MAX_RECOGNITION_FRAMES = 12;
const RECOGNITION_CONCURRENCY = 3;
/** Photos are assumed to be evenly spaced around the room, which people only roughly manage. */
const HEADING_TOLERANCE = (12 * Math.PI) / 180;

/** Most common non-empty text. */
export function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

export function averageRoomHint(hints: RecognitionReply['roomHint'][]): RecognitionReply['roomHint'] {
  const middle = (values: (number | undefined)[]) => {
    const s = values.filter((v): v is number => v !== undefined).sort((a, b) => a - b);
    return s.length ? s[s.length >> 1] : undefined;
  };
  return { width: middle(hints.map((h) => h.width)), depth: middle(hints.map((h) => h.depth)) };
}

function aspectOf(fr: FrameVisionResult): number {
  return fr.keyframe.width / Math.max(1, fr.keyframe.height);
}

function toDepthFrame(fr: FrameVisionResult): DepthFrame | null {
  if (!fr.inverseDepth) return null;
  return {
    pose: fr.pose,
    aspect: aspectOf(fr),
    inverseDepth: fr.inverseDepth,
    width: fr.depthWidth,
    height: fr.depthHeight,
  };
}

interface CloudResult {
  replies: Map<FrameVisionResult['keyframe'], RecognitionReply>;
  asked: number;
  error?: string;
}

async function recognizeFrames(
  frames: FrameVisionResult[],
  settings: ScanSettings,
  onProgress?: (p: PipelineProgress) => void
): Promise<CloudResult> {
  const queue = pickEvenIndices(frames.length, MAX_RECOGNITION_FRAMES).map((i) => frames[i]);
  const asked = queue.length;
  const replies: CloudResult['replies'] = new Map();
  let error: string | undefined;
  let failures = 0;

  const runNext = async (): Promise<void> => {
    const fr = queue.shift();
    if (!fr) return;
    const { width, height, dataUrl } = fr.keyframe;
    const scale = Math.min(1, RECOGNITION_IMAGE_SIZE / Math.max(width, height));
    try {
      const { canvas } = await loadImageToCanvas(
        dataUrl,
        Math.round(width * scale),
        Math.round(height * scale)
      );
      const known = [...new Set([...replies.values()].flatMap((r) => r.sightings.map((s) => s.name)))];
      const reply = await recognizeImage(settings.vlm, canvas.toDataURL('image/jpeg', 0.85), known.slice(0, 16));
      for (const s of reply.sightings) {
        s.thumbnailUrl = cropBoxFromCanvas(canvas, s.box);
        Object.assign(s, sampleObjectColors(canvas, s.box, s.category));
      }
      replies.set(fr.keyframe, reply);
      onProgress?.({
        stage: 'vlm_refine',
        percent: 88 + Math.round((replies.size / asked) * 9),
        message: `正在逐张识别家具 ${replies.size}/${asked}...`,
      });
    } catch (err) {
      logEvent('warn', 'recognition_failed', { by: 'cloud', frame: fr.keyframe.index, message: errorText(err) });
      error = err instanceof Error ? err.message : '云端识别请求失败';
      // The service is evidently down; do not make the user wait for the rest
      if (++failures >= 3 && replies.size === 0) queue.length = 0;
    }
    return runNext();
  };
  await Promise.all(Array.from({ length: RECOGNITION_CONCURRENCY }, runNext));
  return { replies, asked, error };
}

export function describeRecognitionFailure(recognized: number, asked: number, reason: string): string {
  return recognized === 0
    ? reason
    : `${asked} 个画面中有 ${asked - recognized} 个未能识别，可能漏掉家具（${reason}）`;
}

export async function reconstructAndFitRoom(
  inputFrames: FrameVisionResult[],
  pipelineMode: string,
  settings: ScanSettings,
  title: string,
  onProgress?: (p: PipelineProgress) => void
): Promise<RoomScanResult> {
  const useCloud = isCloudVlmConfigured(settings.vlm);
  const cloud: CloudResult = useCloud
    ? await recognizeFrames(inputFrames, settings, onProgress)
    : { replies: new Map(), asked: 0 };
  const replies = [...cloud.replies.values()];
  const sightingsOf = (fr: FrameVisionResult): Sighting[] =>
    cloud.replies.get(fr.keyframe)?.sightings ??
    fr.detections.map((d) => ({
      name: d.zhName,
      category: d.category,
      rawLabel: d.label,
      confidence: d.score,
      box: d.box,
      thumbnailUrl: d.cropDataUrl,
      primaryColor: d.primaryColor,
      accentColor: d.accentColor,
    }));

  const recognized = inputFrames
    .filter((fr) => cloud.replies.has(fr.keyframe))
    .map((fr) => ({ pose: fr.pose, aspect: aspectOf(fr), sightings: sightingsOf(fr) }));
  const measured = measureRoom(
    inputFrames
      .map(toDepthFrame)
      .filter((f): f is DepthFrame => f !== null)
      .map((f) => ({ ...f, furniture: furnitureInFrame(f, recognized) })),
    settings.scanMotion
  );
  // Once the room is known, depth is re-derived from it; frames without AI depth only know the
  // assumed room and would contradict it
  const frames = !measured
    ? inputFrames.map(fr=>{
        if(settings.scanMotion==='walk')return fr;
        const source=toDepthFrame(fr);
        const depth=source && partialDepth({...source, furniture:furnitureInFrame(source,recognized)});
        return depth ? {...fr,depthMap:depth.depth} : fr;
      })
    : inputFrames.flatMap((fr) => {
        const source = toDepthFrame(fr);
        const metric = source && metricDepthFromRoom(source, measured.solution);
        return metric ? [{ ...fr, depthMap: metric.depth, pose: metric.pose }] : [];
      });

  const walk=settings.scanMotion==='walk'?walkBounds(frames.map(fr=>({
    width:fr.depthWidth,height:fr.depthHeight,depthMap:fr.depthMap,pose:fr.pose,aspect:aspectOf(fr),
  }))):undefined;
  const { box } = walk ?? measured?.solution ?? ASSUMED_ROOM;
  const structure = walk?.structure ?? measured?.structure ?? createDefaultRoomStructure();
  const topY = visibleTopY(Math.min(box.height, structure.height));
  const cx = (box.minX + box.maxX) / 2;
  const cz = (box.minZ + box.maxZ) / 2;
  const cosA = Math.cos(box.rotation);
  const sinA = Math.sin(box.rotation);
  const halfW = structure.width / 2;
  const halfD = structure.depth / 2;

  const patches:DepthView[]=[];
  const voxelCloud = new VoxelPointCloud(0.03, 110000);
  for (const fr of frames) {
    const { depthMap, depthWidth: dw, depthHeight: dh, pose, keyframe } = fr;
    const { data: rgba } = await loadImageToCanvas(keyframe.dataUrl, dw, dh);
    if(fr.inverseDepth||keyframe.tracked)patches.push({depthMap,rgba,width:dw,height:dh,pose,aspect:aspectOf(fr),image:keyframe.dataUrl,tracked:!!keyframe.tracked});
    const targetPerFrame = Math.max(2500, Math.floor(90000 / Math.max(1, frames.length)));
    const stride = Math.max(1, Math.round(Math.sqrt((dw * dh) / targetPerFrame)));
    fuseDepthFrame(
      voxelCloud,
      { depthMap, rgba, width: dw, height: dh, pose, aspect: aspectOf(fr), frameIdx: keyframe.index },
      { stride, weight: 1, topY }
    );
  }

  const trajectory: CameraPose[] = frames.map((fr) => {
    const [px, py, pz] = fr.pose.position;
    return {
      ...fr.pose,
      position: [
        Math.max(-halfW + 0.35, Math.min(halfW - 0.35, px * cosA - pz * sinA - cx)),
        py,
        Math.max(-halfD + 0.35, Math.min(halfD - 0.35, px * sinA + pz * cosA - cz)),
      ],
      yaw: fr.pose.yaw - box.rotation,
    };
  });

  const views: RecognizedView[] = frames
    .filter((fr) => !useCloud || cloud.replies.has(fr.keyframe))
    .map((fr) => ({
      frameIdx: fr.keyframe.index,
      knownLensHeight: !walk && validLensHeight(settings.lensHeightMm),
      pose: fr.pose,
      aspect: aspectOf(fr),
      depth: {
        map: fr.depthMap,
        width: fr.depthWidth,
        height: fr.depthHeight,
        isMeasured: !!fr.keyframe.tracked || fr.inverseDepth !== undefined,
      },
      sightings: sightingsOf(fr),
    }));
  const objects = fuseSightings(views, {
    room: box,
    provisional: !walk && !measured,
    structure,
    headingTolerance: HEADING_TOLERANCE,
    matchBy: settings.scanMotion === 'pan360' ? 'bearing' : 'position',
  });

  const pointCloud = voxelCloud.exportTransformed(cosA, sinA, cx, cz, 0, 1, {
    maxHalfW: !walk && !measured ? 9 : halfW + 0.25,
    maxHalfD: !walk && !measured ? 9 : halfD + 0.25,
    maxY: topY,
  });
  if(walk&&!pointCloud.count)throw Error('没有稳定的三维点，请保持相邻画面重叠并缓慢侧移');
  if (replies.length > 0) {
    pipelineMode += settings.vlm.provider === 'builtin' ? ' + 内置云端视觉模型' : ' + 云端 VLM 语义增强';
  }

  const result: RoomScanResult = {
    id: `scan-${Date.now()}`,
    title,
    createdAt: Date.now(),
    roomType: mostCommon(replies.map((r) => r.roomType)) || '室内房间',
    summary: `共融合 ${pointCloud.count.toLocaleString()} 个体素 3D 点云，识别出 ${objects.length} 件家具和物品。`,
    pipelineMode,
    vlmError:
      cloud.error && describeRecognitionFailure(replies.length, cloud.asked, cloud.error),
    pointCloud,
    surfaces:buildSurfaces(patches,structure,box.rotation,cx,cz),
    trajectory,
    structure,
    objects,
    keyframes: frames.map((f) => ({
      index: f.keyframe.index,
      dataUrl: f.keyframe.dataUrl,
      detections: f.detections,
      depthPreviewUrl: f.depthPreviewUrl,
    })),
  };
  // A visual room-size guess must not stretch metric observations.
  if (walk || frames.some(f=>f.inverseDepth)) return result;
  return applyVlmRoomHint(result, averageRoomHint(replies.map((r) => r.roomHint)));
}
