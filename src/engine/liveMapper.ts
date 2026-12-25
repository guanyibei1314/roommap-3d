import type {
  BoundingBox2D,
  CameraPose,
  FittedObject3D,
  LiveMapperStats,
  LiveMapperUpdate,
  LiveVlmOverlayItem,
  ObjectCategory,
  PointCloudData,
  RoomScanResult,
  RoomStructure,
  ScanKeyframeSummary,
  ScanSettings,
} from '../types';
import { VoxelPointCloud } from './voxelCloud';
import {
  buildPlanarDfmMetricDepth,
  computeDepthEdgeMask,
  computeFrameSharpness,
  cropBoxFromCanvas,
  detectForegroundClustersFromDepth,
  detectLocalAiObjects,
  ensureLiveDepthModel,
  ensureLiveDetectModel,
  estimateAiDepthMap,
  estimateOpticalFlowBetweenFrames,
  isLiveDepthModelReady,
  isLiveDetectModelReady,
  toGrayscale,
} from './visionAI';
import {
  DEFAULT_DIMS,
  createDefaultRoomStructure,
  deduplicateFittedObjects,
  fitRoomStructureFromPoints,
  getMedianDepthInBox,
  isIgnoredArchitecturalFeature,
  isTabletopCategory,
  isValidObjectCategory,
  isWallMountedObject,
  mergeFittedObjectIncremental,
  normalizeObjectCategoryAndSize,
  parseVlmSpatialHints,
  projectWorldPointToScreen,
  refineRoomLayout,
  sampleObjectForegroundStats,
  unprojectPoint,
} from './roomFitter';

const VOXEL_SIZE_M = 0.045;
const MAX_VOXELS = 56000;
const MAX_KEYFRAMES = 24;
const MAX_TRAJECTORY = 260;
const COVERAGE_BINS = 24; // 15° per bin across 360°
const VLM_INTERVAL_MS = 3800;
const VLM_FAST_PAN_MS = 2100;
const VLM_PAN_TRIGGER_RAD = (32 * Math.PI) / 180;
const AI_DEPTH_INTERVAL_MS = 1150;
const AI_DEPTH_MIN_YAW_RAD = (8 * Math.PI) / 180;
const LOCAL_AI_DETECT_INTERVAL_MS = 1900;
const POINT_EMIT_INTERVAL_MS = 220;
const CAMERA_FOV_DEG = 66;
const CAMERA_HEIGHT_M = 1.35;
const STALE_OVERLAY_YAW_RAD = (24 * Math.PI) / 180;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

interface VlmFrameSnapshot {
  generation: number;
  frameIdx: number;
  pose: CameraPose;
  depthMap: Float32Array;
  depthWidth: number;
  depthHeight: number;
  rgba: Uint8ClampedArray;
  rgbW: number;
  rgbH: number;
  aspect: number;
  frameBase64: string;
  cropCanvas: HTMLCanvasElement;
  sentAtMs: number;
}

interface ProvisionalCandidate {
  obj: FittedObject3D;
  seenCount: number;
  lastSeenAt: number;
}

/**
 * High-FPS Real-time incremental 3D room mapper with:
 * - 3D spatial voxel fusion + flying-pixel edge rejection
 * - Background Depth Anything V2 (via edge-cached /api/hf proxy + WebGPU/q8) with planar DfM fallback
 * - Motion-blur gated crisp 512px Cloud VLM pipeline with multi-frame confirmation
 * - Real foreground RGB color & local 3D micro-voxel extraction per detected object
 * - Continuous 3D-to-2D AR bounding-box projection tracking across camera motion
 */
export class LiveRoomMapper {
  private settings: ScanSettings;
  private onUpdate: (update: LiveMapperUpdate) => void;

  private sessionId = `live-${Date.now()}`;
  private generation = 0;
  private ingesting = false;

  // 3D spatial voxel fusion grid
  private voxelCloud = new VoxelPointCloud(VOXEL_SIZE_M, MAX_VOXELS);
  private cachedPointCloud: PointCloudData = {
    positions: new Float32Array(0),
    colors: new Float32Array(0),
    frameIndices: new Uint16Array(0),
    count: 0,
  };
  private lastPointExportAt = 0;
  private pointCloudDirty = true;

  // Depth engine state
  private depthEngine: 'ai_depth' | 'dfm_planar' = 'dfm_planar';
  private switchedToAiDepth = false;
  private aiDepthInFlight = false;
  private lastAiDepthAt = 0;
  private lastAiDepthYaw = 0;

  // Local AI detection fallback state (runs automatically if Cloud VLM is disabled or quota-limited)
  private localDetectInFlight = false;
  private lastLocalDetectAt = 0;

  // Live scene state
  private trajectory: CameraPose[] = [];
  private keyframes: ScanKeyframeSummary[] = [];
  private objects: FittedObject3D[] = [];
  private provisional: ProvisionalCandidate[] = [];
  private rawVlmOverlays: LiveVlmOverlayItem[] = [];
  private lastOverlayYaw = 0;
  private lastOverlayAt = 0;
  private lastAspect = 4 / 3;
  private structure: RoomStructure = createDefaultRoomStructure();
  private vlmRoomHint: { width?: number; depth?: number } = {};
  private roomType = '室内房间';
  private summary = '正在实时扫描并重建房间三维结构...';

  // Reusable offscreen canvases
  private workCanvas: HTMLCanvasElement | null = null;
  private workCtx: CanvasRenderingContext2D | null = null;
  private flowCanvas: HTMLCanvasElement | null = null;
  private flowCtx: CanvasRenderingContext2D | null = null;
  private rgbSampleCanvas: HTMLCanvasElement | null = null;
  private rgbSampleCtx: CanvasRenderingContext2D | null = null;
  private vlmCanvas: HTMLCanvasElement | null = null;
  private vlmCtx: CanvasRenderingContext2D | null = null;

  // Optical flow & frame tracking
  private prevGray: Float32Array | null = null;
  private prevFlowW = 0;
  private prevFlowH = 0;
  private acceptedFrames = 0;
  private lastAcceptedYaw = 0;
  private lastAcceptedPitch = -0.09;
  private lastAcceptedPosX = 0;
  private lastAcceptedPosZ = 0;
  private lastKeyframeYaw = 0;
  private lastFrameTimestamp = 0;
  private fps = 0;
  private lastSharpness = 100;

  // Pose & sensor fusion state
  private yaw = 0;
  private pitch = -0.09;
  private posX = 0;
  private posZ = 0;
  private prevYawForBlur = 0;

  private hasGyro = false;
  private gyroOriginYaw: number | null = null;
  private gyroYaw = 0;
  private gyroPitch = -0.09;
  private lastGyroAt = 0;

  private velX = 0;
  private velZ = 0;
  private motionOffsetX = 0;
  private motionOffsetZ = 0;

  // Horizontal angular coverage tracker
  private visitedBins = new Set<number>();

  // Cloud VLM throttled state
  private vlmInFlight = false;
  private vlmCalls = 0;
  private vlmStatus: LiveMapperStats['vlmStatus'] = 'idle';
  private vlmLastError: string | undefined = undefined;
  private vlmLatencyMs: number | undefined = undefined;
  private vlmQuotaExhausted = false;
  private lastVlmTriggerAt = 0;
  private lastVlmYaw = 0;
  private lastDepthMap: Float32Array | null = null;
  private lastDepthW = 0;
  private lastDepthH = 0;
  private lastPose: CameraPose | null = null;

  constructor(settings: ScanSettings, onUpdate: (update: LiveMapperUpdate) => void) {
    this.settings = settings;
    this.onUpdate = onUpdate;
    if (this.settings.mode === 'ai_hybrid') {
      void ensureLiveDepthModel(this.settings);
      if (!this.canCallCloudVlm()) {
        void ensureLiveDetectModel(this.settings);
      }
    }
  }

  public updateOrientation(yawRad: number, pitchRad: number): void {
    if (!Number.isFinite(yawRad) || !Number.isFinite(pitchRad)) return;
    const clampedPitch = clamp(pitchRad, -0.65, 0.55);

    if (this.gyroOriginYaw === null) {
      this.gyroOriginYaw = yawRad;
      this.gyroYaw = 0;
      this.gyroPitch = clampedPitch;
    } else {
      const relYaw = wrapAngle(yawRad - this.gyroOriginYaw);
      const delta = wrapAngle(relYaw - this.gyroYaw);
      this.gyroYaw = wrapAngle(this.gyroYaw + delta * 0.42);
      this.gyroPitch = this.gyroPitch * 0.58 + clampedPitch * 0.42;
    }

    this.hasGyro = true;
    this.lastGyroAt = nowMs();
  }

  public updateMotion(ax: number, _ay: number, az: number, dtSec: number): void {
    if (!Number.isFinite(ax) || !Number.isFinite(az) || !Number.isFinite(dtSec)) return;
    const dt = clamp(dtSec, 0.005, 0.25);

    const fax = Math.abs(ax) > 0.28 ? clamp(ax, -3.5, 3.5) : 0;
    const faz = Math.abs(az) > 0.28 ? clamp(az, -3.5, 3.5) : 0;

    const decay = Math.exp(-dt * 4.8);
    this.velX = clamp((this.velX + fax * dt * 0.32) * decay, -0.75, 0.75);
    this.velZ = clamp((this.velZ + faz * dt * 0.32) * decay, -0.75, 0.75);

    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);
    const worldVx = this.velX * cosY + this.velZ * sinY;
    const worldVz = -this.velX * sinY + this.velZ * cosY;

    this.motionOffsetX = clamp(this.motionOffsetX + worldVx * dt, -2.2, 2.2);
    this.motionOffsetZ = clamp(this.motionOffsetZ + worldVz * dt, -2.2, 2.2);
  }

  public async ingestFrame(source: HTMLVideoElement | HTMLCanvasElement): Promise<void> {
    if (this.ingesting || typeof document === 'undefined') return;

    const isVideo = typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement;
    if (isVideo && (source.readyState < 2 || source.videoWidth === 0 || source.videoHeight === 0)) {
      return;
    }
    const srcW = isVideo ? source.videoWidth : source.width;
    const srcH = isVideo ? source.videoHeight : source.height;
    if (!srcW || !srcH) return;

    this.ingesting = true;
    const now = nowMs();

    try {
      const dtMs = this.lastFrameTimestamp > 0 ? Math.max(16, now - this.lastFrameTimestamp) : 120;
      if (this.lastFrameTimestamp > 0) {
        const instFps = 1000 / dtMs;
        this.fps = this.fps === 0 ? instFps : this.fps * 0.72 + instFps * 0.28;
      }
      this.lastFrameTimestamp = now;

      const aspect = srcW / Math.max(1, srcH);
      this.lastAspect = aspect;
      const workW = aspect >= 1 ? 240 : Math.max(135, Math.round(240 * aspect));
      const workH = aspect >= 1 ? Math.max(135, Math.round(240 / aspect)) : 240;
      const flowW = aspect >= 1 ? 144 : 108;
      const flowH = aspect >= 1 ? 108 : 144;

      const workCtx = this.ensureWorkCanvas(workW, workH);
      const flowCtx = this.ensureFlowCanvas(flowW, flowH);
      if (!workCtx || !flowCtx || !this.workCanvas || !this.flowCanvas) return;

      workCtx.drawImage(source, 0, 0, workW, workH);
      flowCtx.drawImage(this.workCanvas, 0, 0, flowW, flowH);

      const flowRgba = flowCtx.getImageData(0, 0, flowW, flowH).data;
      const currGray = toGrayscale(flowRgba, flowW, flowH);
      this.lastSharpness = computeFrameSharpness(currGray, flowW, flowH);

      if (this.prevFlowW !== flowW || this.prevFlowH !== flowH) {
        this.prevGray = null;
        this.prevFlowW = flowW;
        this.prevFlowH = flowH;
      }

      // 1. Fast optical flow between consecutive frames
      let medianDx = 0;
      let medianDy = 0;
      let flowMagMap: Float32Array;
      if (this.prevGray) {
        const flow = estimateOpticalFlowBetweenFrames(this.prevGray, currGray, flowW, flowH);
        medianDx = flow.medianDx;
        medianDy = flow.medianDy;
        flowMagMap = flow.flowMagMap;
      } else {
        flowMagMap = new Float32Array(flowW * flowH);
      }
      this.prevGray = currGray;

      // 2. Update camera orientation (gyro primary, optical flow fallback)
      const prevYaw = this.yaw;
      const gyroActive = this.hasGyro && now - this.lastGyroAt < 2500;
      if (gyroActive) {
        this.yaw = this.gyroYaw;
        this.pitch = this.gyroPitch;
      } else if (this.acceptedFrames > 0) {
        const fovRad = (CAMERA_FOV_DEG * Math.PI) / 180;
        const dx = Math.abs(medianDx) >= 1 ? medianDx : 0;
        const dy = Math.abs(medianDy) >= 1 ? medianDy : 0;
        const dyaw = (-dx / flowW) * fovRad * 1.15;
        const dpitch = (dy / flowH) * fovRad * 0.42;
        this.yaw = wrapAngle(this.yaw + dyaw);
        this.pitch = clamp(this.pitch * 0.88 + dpitch, -0.5, 0.4);
      }
      const angularSpeed = Math.abs(wrapAngle(this.yaw - prevYaw)) / Math.max(0.05, dtMs / 1000);
      this.prevYawForBlur = angularSpeed;

      // Update camera position
      const flowMag = Math.hypot(medianDx, medianDy);
      if (this.settings.scanMotion === 'walk') {
        const step = flowMag > 2.2 ? 0.14 : 0;
        const moveHeading = this.yaw + Math.PI / 2;
        this.posX = clamp(
          (this.posX + Math.sin(moveHeading) * step + this.motionOffsetX * 0.12) * 0.97,
          -2.2,
          2.2
        );
        this.posZ = clamp(
          (this.posZ - Math.cos(moveHeading) * step + this.motionOffsetZ * 0.12) * 0.97,
          -2.2,
          2.2
        );
      } else {
        this.posX = clamp(Math.sin(this.yaw) * 0.16 + this.motionOffsetX * 0.35, -1.8, 1.8);
        this.posZ = clamp(-Math.cos(this.yaw) * 0.16 + this.motionOffsetZ * 0.35, -1.8, 1.8);
      }

      if (
        this.rawVlmOverlays.length > 0 &&
        (Math.abs(wrapAngle(this.yaw - this.lastOverlayYaw)) > STALE_OVERLAY_YAW_RAD ||
          now - this.lastOverlayAt > 5500)
      ) {
        this.rawVlmOverlays = [];
      }

      // 3. Static-frame check
      const dYaw = Math.abs(wrapAngle(this.yaw - this.lastAcceptedYaw));
      const dPitch = Math.abs(this.pitch - this.lastAcceptedPitch);
      const dPos = Math.hypot(this.posX - this.lastAcceptedPosX, this.posZ - this.lastAcceptedPosZ);
      const isStatic =
        this.acceptedFrames >= 2 && dYaw < 0.024 && dPitch < 0.024 && dPos < 0.04 && flowMag < 1.2;

      const pose: CameraPose = {
        frameIndex: this.acceptedFrames,
        timestamp: now / 1000,
        position: [this.posX, CAMERA_HEIGHT_M, this.posZ],
        yaw: this.yaw,
        pitch: this.pitch,
        fovDeg: CAMERA_FOV_DEG,
      };

      const depthMap = buildPlanarDfmMetricDepth(
        currGray,
        flowMagMap,
        flowMag,
        flowW,
        flowH,
        pose,
        aspect,
        {
          halfW: this.structure.width / 2,
          halfD: this.structure.depth / 2,
          height: this.structure.height,
        }
      );

      if (!this.switchedToAiDepth || !this.lastDepthMap) {
        this.lastDepthMap = depthMap;
        this.lastDepthW = flowW;
        this.lastDepthH = flowH;
      }
      this.lastPose = pose;

      if (isStatic) {
        this.maybeTriggerVlm(now, source, aspect, flowRgba, flowW, flowH);
        this.emitUpdate(false);
        return;
      }

      // 4. Accept frame: update trajectory, coverage, voxel point cloud, keyframes, and room walls
      const frameIdx = this.acceptedFrames;
      this.acceptedFrames++;
      this.lastAcceptedYaw = this.yaw;
      this.lastAcceptedPitch = this.pitch;
      this.lastAcceptedPosX = this.posX;
      this.lastAcceptedPosZ = this.posZ;

      this.markYawCoverage(this.yaw);
      this.appendTrajectoryPose(pose);

      const aiReady = this.settings.mode === 'ai_hybrid' && isLiveDepthModelReady();
      if (aiReady) {
        this.depthEngine = 'ai_depth';
        const aiYawMoved = Math.abs(wrapAngle(this.yaw - this.lastAiDepthYaw)) >= AI_DEPTH_MIN_YAW_RAD;
        const aiElapsed = now - this.lastAiDepthAt;
        const shouldRunAiDepth =
          !this.aiDepthInFlight &&
          (!this.switchedToAiDepth ||
            (aiElapsed >= AI_DEPTH_INTERVAL_MS && (aiYawMoved || aiElapsed >= 2400)));
        if (shouldRunAiDepth) {
          this.triggerAsyncAiDepth(this.workCanvas, pose, aspect, frameIdx);
        } else {
          this.fuseDepthIntoVoxels(depthMap, flowRgba, flowW, flowH, pose, aspect, frameIdx, 0.85, 2);
        }
      } else {
        this.depthEngine = 'dfm_planar';
        this.fuseDepthIntoVoxels(depthMap, flowRgba, flowW, flowH, pose, aspect, frameIdx, 1.0, 2);
      }

      this.maybeCaptureKeyframe(frameIdx, this.yaw);

      if (this.acceptedFrames <= 10 || this.acceptedFrames % 3 === 0) {
        this.refitLiveStructure();
      }

      // 5. Fallback local AI (YOLOS) or heuristic objects when Cloud VLM is disabled, quota-exhausted, or failing
      const canCallVlm = this.canCallCloudVlm();
      const needLocalDetect = !canCallVlm || this.vlmQuotaExhausted || this.vlmStatus === 'error';

      if (needLocalDetect && this.workCanvas) {
        if (isLiveDetectModelReady()) {
          if (!this.localDetectInFlight && now - this.lastLocalDetectAt >= LOCAL_AI_DETECT_INTERVAL_MS) {
            this.triggerAsyncLocalDetect(this.workCanvas, depthMap, flowRgba, flowW, flowH, pose, aspect, frameIdx);
          }
        } else {
          void ensureLiveDetectModel(this.settings);
          const shouldRunHeuristic =
            (!canCallVlm && this.acceptedFrames % 5 === 1) ||
            ((this.vlmQuotaExhausted || this.vlmStatus === 'error') &&
              this.objects.length < 4 &&
              this.acceptedFrames % 6 === 0);
          if (shouldRunHeuristic) {
            this.runFallbackDepthDetections(this.workCanvas, depthMap, flowRgba, flowW, flowH, pose, aspect, frameIdx);
          }
        }
      }

      // 6. Fast non-blocking Cloud VLM recognition (with blur gate)
      this.maybeTriggerVlm(now, source, aspect, flowRgba, flowW, flowH);

      // 7. Emit fresh snapshot (point cloud throttled for zero-GC mobile FPS, AR overlays instant!)
      const shouldRefreshPoints = now - this.lastPointExportAt >= POINT_EMIT_INTERVAL_MS;
      this.emitUpdate(shouldRefreshPoints);
    } finally {
      this.ingesting = false;
    }
  }

  private triggerAsyncAiDepth(
    workCanvas: HTMLCanvasElement,
    pose: CameraPose,
    aspect: number,
    frameIdx: number
  ): void {
    const gen = this.generation;
    const snapW = Math.min(208, workCanvas.width);
    const snapH = Math.max(112, Math.round((snapW * workCanvas.height) / Math.max(1, workCanvas.width)));
    const snapCanvas = document.createElement('canvas');
    snapCanvas.width = snapW;
    snapCanvas.height = snapH;
    const sctx = snapCanvas.getContext('2d');
    if (!sctx) return;
    sctx.drawImage(workCanvas, 0, 0, snapW, snapH);

    const poseCopy: CameraPose = {
      ...pose,
      position: [...pose.position] as [number, number, number],
    };

    this.aiDepthInFlight = true;
    this.lastAiDepthAt = nowMs();
    this.lastAiDepthYaw = pose.yaw;

    void (async () => {
      try {
        const res = await estimateAiDepthMap(snapCanvas, poseCopy, aspect, 144);
        if (!res || gen !== this.generation) return;
        const rgbCtx = this.ensureRgbSampleCanvas(res.width, res.height);
        if (!rgbCtx) return;
        rgbCtx.drawImage(snapCanvas, 0, 0, res.width, res.height);
        const rgba = rgbCtx.getImageData(0, 0, res.width, res.height).data;

        this.switchedToAiDepth = true;
        this.depthEngine = 'ai_depth';
        this.lastDepthMap = res.depthMap;
        this.lastDepthW = res.width;
        this.lastDepthH = res.height;

        this.fuseDepthIntoVoxels(
          res.depthMap,
          rgba,
          res.width,
          res.height,
          poseCopy,
          aspect,
          frameIdx,
          2.2,
          1
        );
        this.refitLiveStructure();
        this.emitUpdate(true);
      } finally {
        if (gen === this.generation) {
          this.aiDepthInFlight = false;
        }
      }
    })();
  }

  private triggerAsyncLocalDetect(
    workCanvas: HTMLCanvasElement,
    depthMap: Float32Array,
    rgba: Uint8ClampedArray,
    dw: number,
    dh: number,
    pose: CameraPose,
    aspect: number,
    frameIdx: number
  ): void {
    const gen = this.generation;
    const snapCanvas = document.createElement('canvas');
    snapCanvas.width = workCanvas.width;
    snapCanvas.height = workCanvas.height;
    const sctx = snapCanvas.getContext('2d');
    if (!sctx) return;
    sctx.drawImage(workCanvas, 0, 0);

    const poseCopy: CameraPose = {
      ...pose,
      position: [...pose.position] as [number, number, number],
    };
    const depthCopy = new Float32Array(depthMap);
    const rgbaCopy = new Uint8ClampedArray(rgba);

    this.localDetectInFlight = true;
    this.lastLocalDetectAt = nowMs();

    void (async () => {
      try {
        const dets = await detectLocalAiObjects(snapCanvas, frameIdx);
        if (gen !== this.generation || dets.length === 0) return;

        const fovRad = (poseCopy.fovDeg * Math.PI) / 180;
        const tanHalfY = Math.tan(fovRad / 2);
        const tanHalfX = tanHalfY * aspect;
        const now = nowMs();
        const nextOverlays: LiveVlmOverlayItem[] = [];

        for (const det of dets.slice(0, 6)) {
          const cx = det.box.x + det.box.w * 0.5;
          const cy = det.box.y + det.box.h * 0.52;
          const fg = sampleObjectForegroundStats(
            depthCopy,
            dw,
            dh,
            rgbaCopy,
            dw,
            dh,
            det.box,
            poseCopy,
            aspect
          );
          const d = fg.depthM;
          const [ox, , oz] = unprojectPoint(cx, cy, d, poseCopy, aspect);
          const def = DEFAULT_DIMS[det.category];
          const boxW = clamp(det.box.w * 2 * tanHalfX * d, def[0] * 0.62, def[0] * 1.38);
          const boxH = clamp(det.box.h * 2 * tanHalfY * d, def[1] * 0.62, def[1] * 1.35);
          const tabletop = isTabletopCategory(det.category);
          const conf = clamp(det.score, 0.58, 0.92);

          const fitted = normalizeObjectCategoryAndSize({
            id: `local-${frameIdx}-${det.id}`,
            name: det.zhName,
            rawLabel: det.label,
            category: det.category,
            confidence: Number(conf.toFixed(2)),
            position: [Number(ox.toFixed(2)), tabletop ? 0.75 : 0, Number(oz.toFixed(2))],
            size: [
              Number((0.55 * def[0] + 0.45 * (fg.measuredWidthM ?? boxW)).toFixed(2)),
              Number((0.58 * def[1] + 0.42 * (fg.measuredHeightM ?? boxH)).toFixed(2)),
              Number((0.68 * def[2] + 0.32 * (fg.measuredDepthM ?? def[2])).toFixed(2)),
            ],
            rotationY: Math.round((poseCopy.yaw + Math.PI) / (Math.PI / 2)) * (Math.PI / 2),
            frameFirstSeen: frameIdx,
            thumbnailUrl: det.cropDataUrl,
            supportSurface: tabletop ? 'tabletop' : 'floor',
            distanceM: Number(d.toFixed(2)),
            primaryColor: fg.primaryColor,
            accentColor: fg.accentColor,
            voxelPoints: fg.voxelPoints.length >= 6 ? fg.voxelPoints : undefined,
            observations: 1,
            confirmed: conf >= 0.65,
          });

          const confirmed = this.promoteOrStoreProvisional(fitted, now);
          nextOverlays.push({
            id: fitted.id,
            name: fitted.name,
            category: fitted.category,
            x: det.box.x,
            y: det.box.y,
            w: det.box.w,
            h: det.box.h,
            confidence: fitted.confidence,
            distanceM: Number(d.toFixed(1)),
            confirmed,
            tracked: false,
          });

          if (confirmed) {
            this.objects = this.objects.filter((existing) => {
              if (existing.rawLabel !== 'dfm_fallback') return true;
              return Math.hypot(existing.position[0] - ox, existing.position[2] - oz) > 0.95;
            });
            this.objects = mergeFittedObjectIncremental(this.objects, fitted, this.structure, 24);
          }
        }

        if (nextOverlays.length > 0 && Math.abs(wrapAngle(this.yaw - poseCopy.yaw)) <= STALE_OVERLAY_YAW_RAD) {
          this.rawVlmOverlays = nextOverlays;
          this.lastOverlayYaw = poseCopy.yaw;
          this.lastOverlayAt = now;
        }
        this.emitUpdate(false);
      } finally {
        if (gen === this.generation) {
          this.localDetectInFlight = false;
        }
      }
    })();
  }

  private refitLiveStructure(): void {
    const rawView = this.voxelCloud.getRawPositionsView();
    if (rawView.count < 80) return;
    const fit = fitRoomStructureFromPoints(rawView.positions, rawView.count, {
      estimateRotation: false,
      symmetricOrigin: true,
      prevStructure: this.structure,
      vlmRoomHint: this.vlmRoomHint,
    });
    this.structure = fit.structure;
    if (this.objects.length > 0) {
      this.objects = refineRoomLayout(this.objects, this.structure);
    }
    if (this.vlmCalls === 0) {
      this.summary = `实时建图中 · 估算空间约 ${this.structure.width}m × ${this.structure.depth}m × ${this.structure.height}m`;
    }
  }

  /**
   * Continuously projects confirmed 3D objects into the current live camera view
   * so 2D bounding boxes, names, and real-time distances move smoothly at full frame rate!
   */
  private buildLiveTrackedOverlays(): LiveVlmOverlayItem[] {
    const pose = this.lastPose;
    const overlays: LiveVlmOverlayItem[] = [];
    const coveredNames = new Set<string>();

    // 1. Live 3D-projected boxes for confirmed objects in the room
    if (pose && this.objects.length > 0) {
      const aspect = this.lastAspect || 4 / 3;
      for (const obj of this.objects) {
        if (obj.rawLabel === 'dfm_fallback') continue;
        const [ox, oy, oz] = obj.position;
        const [sw, sh, sd] = obj.size;
        const cos = Math.cos(obj.rotationY);
        const sin = Math.sin(obj.rotationY);
        const hw = sw * 0.5;
        const hd = sd * 0.5;

        const centerProj = projectWorldPointToScreen(ox, oy + sh * 0.5, oz, pose, aspect);
        if (!centerProj) continue;
        if (centerProj.u < -0.1 || centerProj.u > 1.1 || centerProj.v < -0.1 || centerProj.v > 1.1) {
          continue;
        }

        let minU = Infinity;
        let maxU = -Infinity;
        let minV = Infinity;
        let maxV = -Infinity;
        let visibleCorners = 0;

        for (const sx of [-hw, hw]) {
          for (const sy of [0, sh]) {
            for (const sz of [-hd, hd]) {
              const wx = ox + sx * cos + sz * sin;
              const wy = oy + sy;
              const wz = oz - sx * sin + sz * cos;
              const p = projectWorldPointToScreen(wx, wy, wz, pose, aspect);
              if (!p) continue;
              visibleCorners++;
              if (p.u < minU) minU = p.u;
              if (p.u > maxU) maxU = p.u;
              if (p.v < minV) minV = p.v;
              if (p.v > maxV) maxV = p.v;
            }
          }
        }

        if (visibleCorners < 4) continue;
        const x0 = clamp(minU, 0.01, 0.94);
        const y0 = clamp(minV, 0.01, 0.94);
        const x1 = clamp(maxU, x0 + 0.05, 0.99);
        const y1 = clamp(maxV, y0 + 0.05, 0.99);
        const bw = x1 - x0;
        const bh = y1 - y0;
        if (bw < 0.05 || bh < 0.05 || (bw > 0.92 && bh > 0.92)) continue;

        const liveDist = Math.hypot(ox - pose.position[0], oz - pose.position[2]);
        overlays.push({
          id: obj.id,
          name: obj.name,
          category: obj.category,
          x: Number(x0.toFixed(3)),
          y: Number(y0.toFixed(3)),
          w: Number(bw.toFixed(3)),
          h: Number(bh.toFixed(3)),
          confidence: obj.confidence,
          distanceM: Number(liveDist.toFixed(1)),
          confirmed: true,
          tracked: true,
          note: obj.note,
        });
        coveredNames.add(obj.name);
      }
    }

    // 2. Include fresh provisional / unprojected VLM detections from current angle
    for (const raw of this.rawVlmOverlays) {
      if (coveredNames.has(raw.name)) continue;
      overlays.push(raw);
    }

    return overlays.slice(0, 10);
  }

  public getCurrentScan(refreshPointCloud = true): RoomScanResult {
    if (refreshPointCloud || this.pointCloudDirty) {
      this.cachedPointCloud = this.voxelCloud.toPointCloudData(1);
      this.lastPointExportAt = nowMs();
      this.pointCloudDirty = false;
    }

    const depthLabel = this.depthEngine === 'ai_depth' ? 'AI深度(边缘加速)' : '平面光流DfM';
    const modeTag = this.canCallCloudVlm()
      ? this.settings.vlm.provider === 'builtin'
        ? `实时 ${depthLabel} + 3D体素 + 内置云端视觉模型`
        : `实时 ${depthLabel} + 3D体素 + 云端 VLM`
      : `实时纯本地 ${depthLabel} + 3D体素建图`;

    return {
      id: this.sessionId,
      title: `实时建图 · ${this.roomType}`,
      createdAt: Date.now(),
      roomType: this.roomType,
      summary: this.summary,
      pipelineMode: modeTag,
      pointCloud: this.cachedPointCloud,
      trajectory: this.trajectory.map((p) => ({
        ...p,
        position: [...p.position] as [number, number, number],
      })),
      structure: {
        ...this.structure,
        center: [...this.structure.center] as [number, number],
        walls: this.structure.walls.map((w) => ({
          ...w,
          start: [...w.start] as [number, number],
          end: [...w.end] as [number, number],
        })),
      },
      objects: this.objects.map((o) => ({
        ...o,
        position: [...o.position] as [number, number, number],
        size: [...o.size] as [number, number, number],
      })),
      keyframes: this.keyframes,
    };
  }

  public finalize(title?: string): RoomScanResult {
    this.generation++;
    this.vlmInFlight = false;
    this.aiDepthInFlight = false;
    this.localDetectInFlight = false;

    const rawView = this.voxelCloud.getRawPositionsView();
    const { structure, rawFloorY, alignRot, centerX, centerZ } = fitRoomStructureFromPoints(
      rawView.positions,
      rawView.count,
      {
        estimateRotation: true,
        symmetricOrigin: false,
        vlmRoomHint: this.vlmRoomHint,
      }
    );

    const cosA = Math.cos(alignRot);
    const sinA = Math.sin(alignRot);
    const halfW = structure.width / 2;
    const halfD = structure.depth / 2;

    const pointCloud = this.voxelCloud.exportTransformed(cosA, sinA, centerX, centerZ, rawFloorY, 1, {
      maxHalfW: halfW + 0.25,
      maxHalfD: halfD + 0.25,
      maxY: 2.65,
    });

    const finalTrajectory: CameraPose[] = this.trajectory.map((p) => {
      const [px, py, pz] = p.position;
      const rx = px * cosA - pz * sinA - centerX;
      const rz = px * sinA + pz * cosA - centerZ;
      return {
        ...p,
        position: [
          clamp(rx, -halfW + 0.35, halfW - 0.35),
          clamp(py - rawFloorY, 0.95, 1.75),
          clamp(rz, -halfD + 0.35, halfD - 0.35),
        ],
        yaw: p.yaw - alignRot,
      };
    });

    const hasSemantic = this.objects.some((o) => o.rawLabel !== 'dfm_fallback');
    const sourceObjects = hasSemantic
      ? this.objects.filter((o) => o.rawLabel !== 'dfm_fallback')
      : this.objects;

    const transformedObjects: FittedObject3D[] = sourceObjects.map((o) => {
      const [ox, oy, oz] = o.position;
      const rx = ox * cosA - oz * sinA - centerX;
      const rz = ox * sinA + oz * cosA - centerZ;
      return {
        ...o,
        position: [
          Number(rx.toFixed(2)),
          o.supportSurface === 'tabletop'
            ? Math.max(0.55, oy)
            : o.supportSurface === 'wall'
              ? oy
              : 0,
          Number(rz.toFixed(2)),
        ],
        size: [...o.size] as [number, number, number],
        rotationY: o.rotationY - alignRot,
      };
    });

    const finalObjects = deduplicateFittedObjects(transformedObjects, structure, 26);

    const refPose = finalTrajectory[finalTrajectory.length - 1]?.position ?? [0, CAMERA_HEIGHT_M, 0];
    for (const obj of finalObjects) {
      if (typeof obj.distanceM !== 'number' || !Number.isFinite(obj.distanceM)) {
        const d = Math.hypot(obj.position[0] - refPose[0], obj.position[2] - refPose[2]);
        obj.distanceM = Number(clamp(d, 0.4, 6.5).toFixed(2));
      }
    }

    const finalTitle = title?.trim() || `实时建图 · ${this.roomType}`;
    const finalSummary =
      this.vlmCalls > 0 &&
      this.summary &&
      !this.summary.startsWith('正在实时扫描') &&
      !this.summary.startsWith('实时建图中')
        ? this.summary
        : `估算空间约 ${structure.width}m × ${structure.depth}m × ${structure.height}m，实时采集 ${this.acceptedFrames} 帧、融合 ${pointCloud.count.toLocaleString()} 个体素点云，确认识别 ${finalObjects.length} 个室内物体。`;

    const depthLabel = this.depthEngine === 'ai_depth' ? 'AI深度' : '平面光流DfM';
    const modeTag =
      this.vlmCalls > 0
        ? this.settings.vlm.provider === 'builtin'
          ? `实时 ${depthLabel} + 3D体素 + 内置云端视觉模型`
          : `实时 ${depthLabel} + 3D体素 + 云端 VLM`
        : `实时纯本地 ${depthLabel} + 3D体素建图`;

    return {
      id: `scan-${Date.now()}`,
      title: finalTitle,
      createdAt: Date.now(),
      roomType: this.roomType,
      summary: finalSummary,
      pipelineMode: modeTag,
      pointCloud,
      trajectory: finalTrajectory,
      structure,
      objects: finalObjects,
      keyframes: this.keyframes,
    };
  }

  public reset(): void {
    this.generation++;
    this.sessionId = `live-${Date.now()}`;
    this.ingesting = false;
    this.switchedToAiDepth = false;
    this.aiDepthInFlight = false;
    this.lastAiDepthAt = 0;
    this.lastAiDepthYaw = 0;
    this.localDetectInFlight = false;
    this.lastLocalDetectAt = 0;

    this.voxelCloud.clear();
    this.cachedPointCloud = {
      positions: new Float32Array(0),
      colors: new Float32Array(0),
      frameIndices: new Uint16Array(0),
      count: 0,
    };
    this.lastPointExportAt = 0;
    this.pointCloudDirty = true;
    this.depthEngine = isLiveDepthModelReady() && this.settings.mode === 'ai_hybrid' ? 'ai_depth' : 'dfm_planar';
    this.trajectory = [];
    this.keyframes = [];
    this.objects = [];
    this.provisional = [];
    this.rawVlmOverlays = [];
    this.lastOverlayYaw = 0;
    this.lastOverlayAt = 0;
    this.structure = createDefaultRoomStructure();
    this.vlmRoomHint = {};
    this.roomType = '室内房间';
    this.summary = '正在实时扫描并重建房间三维结构...';

    this.prevGray = null;
    this.prevFlowW = 0;
    this.prevFlowH = 0;
    this.acceptedFrames = 0;
    this.lastAcceptedYaw = 0;
    this.lastAcceptedPitch = -0.09;
    this.lastAcceptedPosX = 0;
    this.lastAcceptedPosZ = 0;
    this.lastKeyframeYaw = 0;
    this.lastFrameTimestamp = 0;
    this.fps = 0;

    this.yaw = 0;
    this.pitch = -0.09;
    this.posX = 0;
    this.posZ = 0;
    this.hasGyro = false;
    this.gyroOriginYaw = null;
    this.gyroYaw = 0;
    this.gyroPitch = -0.09;
    this.lastGyroAt = 0;
    this.velX = 0;
    this.velZ = 0;
    this.motionOffsetX = 0;
    this.motionOffsetZ = 0;

    this.visitedBins.clear();
    this.vlmInFlight = false;
    this.vlmCalls = 0;
    this.vlmStatus = 'idle';
    this.vlmLastError = undefined;
    this.vlmLatencyMs = undefined;
    this.vlmQuotaExhausted = false;
    this.lastVlmTriggerAt = 0;
    this.lastVlmYaw = 0;
    this.lastDepthMap = null;
    this.lastPose = null;

    if (this.settings.mode === 'ai_hybrid') {
      void ensureLiveDepthModel(this.settings);
      if (!this.canCallCloudVlm()) {
        void ensureLiveDetectModel(this.settings);
      }
    }

    this.emitUpdate(true);
  }

  private ensureWorkCanvas(w: number, h: number): CanvasRenderingContext2D | null {
    if (!this.workCanvas) {
      this.workCanvas = document.createElement('canvas');
      this.workCtx = this.workCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (this.workCanvas.width !== w || this.workCanvas.height !== h) {
      this.workCanvas.width = w;
      this.workCanvas.height = h;
    }
    return this.workCtx;
  }

  private ensureFlowCanvas(w: number, h: number): CanvasRenderingContext2D | null {
    if (!this.flowCanvas) {
      this.flowCanvas = document.createElement('canvas');
      this.flowCtx = this.flowCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (this.flowCanvas.width !== w || this.flowCanvas.height !== h) {
      this.flowCanvas.width = w;
      this.flowCanvas.height = h;
    }
    return this.flowCtx;
  }

  private ensureRgbSampleCanvas(w: number, h: number): CanvasRenderingContext2D | null {
    if (!this.rgbSampleCanvas) {
      this.rgbSampleCanvas = document.createElement('canvas');
      this.rgbSampleCtx = this.rgbSampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (this.rgbSampleCanvas.width !== w || this.rgbSampleCanvas.height !== h) {
      this.rgbSampleCanvas.width = w;
      this.rgbSampleCanvas.height = h;
    }
    return this.rgbSampleCtx;
  }

  private ensureVlmCanvas(w: number, h: number): CanvasRenderingContext2D | null {
    if (!this.vlmCanvas) {
      this.vlmCanvas = document.createElement('canvas');
      this.vlmCtx = this.vlmCanvas.getContext('2d');
    }
    if (this.vlmCanvas.width !== w || this.vlmCanvas.height !== h) {
      this.vlmCanvas.width = w;
      this.vlmCanvas.height = h;
    }
    return this.vlmCtx;
  }

  private canCallCloudVlm(): boolean {
    return (
      !this.vlmQuotaExhausted &&
      this.settings.vlm.enabled &&
      (this.settings.vlm.provider === 'builtin' || Boolean(this.settings.vlm.apiKey.trim()))
    );
  }

  private markYawCoverage(yawRad: number): void {
    const deg = ((yawRad * 180) / Math.PI + 3600) % 360;
    const centerBin = Math.floor((deg / 360) * COVERAGE_BINS) % COVERAGE_BINS;
    for (let offset = -1; offset <= 1; offset++) {
      const bin = (centerBin + offset + COVERAGE_BINS) % COVERAGE_BINS;
      this.visitedBins.add(bin);
    }
  }

  private appendTrajectoryPose(pose: CameraPose): void {
    if (this.trajectory.length >= MAX_TRAJECTORY) {
      const thinned: CameraPose[] = [];
      for (let i = 0; i < this.trajectory.length; i += 2) {
        thinned.push(this.trajectory[i]);
      }
      this.trajectory = thinned;
    }
    this.trajectory.push(pose);
  }

  private fuseDepthIntoVoxels(
    depthMap: Float32Array,
    rgba: Uint8ClampedArray,
    dw: number,
    dh: number,
    pose: CameraPose,
    aspect: number,
    frameIdx: number,
    sampleWeight: number,
    stride = 2
  ): void {
    const edgeMask = computeDepthEdgeMask(depthMap, dw, dh, 0.14);
    const clampedFrame = Math.min(65535, frameIdx);
    const yStart = Math.max(2, Math.floor(dh * 0.08));

    for (let y = yStart; y < dh - 2; y += stride) {
      for (let x = 2; x < dw - 2; x += stride) {
        const idx = y * dw + x;
        if (edgeMask[idx] === 1) continue;
        const d = depthMap[idx];
        if (d < 0.65 || d > 4.8) continue;

        const [wx, wy, wz] = unprojectPoint((x + 0.5) / dw, (y + 0.5) / dh, d, pose, aspect);
        if (wy < -0.02 || wy > 2.65) continue;

        const c4 = idx * 4;
        this.voxelCloud.addPoint(
          wx,
          clamp(wy, 0, 2.65),
          wz,
          rgba[c4] / 255,
          rgba[c4 + 1] / 255,
          rgba[c4 + 2] / 255,
          clampedFrame,
          sampleWeight
        );
      }
    }
    this.pointCloudDirty = true;
  }

  private maybeCaptureKeyframe(frameIdx: number, yawRad: number): void {
    if (!this.workCanvas) return;
    const yawDiff = Math.abs(wrapAngle(yawRad - this.lastKeyframeYaw));
    const shouldSave =
      this.keyframes.length === 0 || yawDiff >= 0.26 || frameIdx % 8 === 0;
    if (!shouldSave) return;

    this.lastKeyframeYaw = yawRad;
    const dataUrl = this.workCanvas.toDataURL('image/jpeg', 0.68);
    if (this.keyframes.length >= MAX_KEYFRAMES) {
      this.keyframes.splice(1, 1);
    }
    this.keyframes.push({
      index: frameIdx,
      dataUrl,
      detections: [],
    });
  }

  private runFallbackDepthDetections(
    workCanvas: HTMLCanvasElement,
    depthMap: Float32Array,
    rgba: Uint8ClampedArray,
    dw: number,
    dh: number,
    pose: CameraPose,
    aspect: number,
    frameIdx: number
  ): void {
    const dets = detectForegroundClustersFromDepth(workCanvas, depthMap, dw, dh, frameIdx);
    const fovRad = (pose.fovDeg * Math.PI) / 180;
    const tanHalfY = Math.tan(fovRad / 2);
    const tanHalfX = tanHalfY * aspect;

    for (const det of dets.slice(0, 2)) {
      const u = det.box.x + det.box.w * 0.5;
      const v = det.box.y + det.box.h * 0.55;
      const fg = sampleObjectForegroundStats(depthMap, dw, dh, rgba, dw, dh, det.box, pose, aspect);
      const d = fg.depthM;
      const [ox, , oz] = unprojectPoint(u, v, d, pose, aspect);
      const def = DEFAULT_DIMS[det.category];
      const estW = clamp(det.box.w * 2 * tanHalfX * d, def[0] * 0.6, def[0] * 1.35);
      const estH = clamp(det.box.h * 2 * tanHalfY * d, def[1] * 0.65, def[1] * 1.25);
      const tabletop = isTabletopCategory(det.category);

      const candidate: FittedObject3D = {
        id: `fb-${frameIdx}-${det.id}`,
        name: det.zhName,
        rawLabel: 'dfm_fallback',
        category: det.category,
        confidence: 0.52,
        position: [Number(ox.toFixed(2)), tabletop ? 0.75 : 0, Number(oz.toFixed(2))],
        size: [
          Number((0.6 * def[0] + 0.4 * estW).toFixed(2)),
          Number((0.65 * def[1] + 0.35 * estH).toFixed(2)),
          def[2],
        ],
        rotationY: Math.round((pose.yaw + Math.PI) / (Math.PI / 2)) * (Math.PI / 2),
        frameFirstSeen: frameIdx,
        thumbnailUrl: det.cropDataUrl,
        supportSurface: tabletop ? 'tabletop' : 'floor',
        distanceM: Number(d.toFixed(2)),
        primaryColor: fg.primaryColor,
        accentColor: fg.accentColor,
        voxelPoints: fg.voxelPoints.length >= 6 ? fg.voxelPoints : undefined,
        observations: 1,
        confirmed: false,
      };

      this.objects = mergeFittedObjectIncremental(this.objects, candidate, this.structure, 22);
    }
  }

  private maybeTriggerVlm(
    now: number,
    source: HTMLVideoElement | HTMLCanvasElement,
    aspect: number,
    flowRgba: Uint8ClampedArray,
    flowW: number,
    flowH: number
  ): void {
    if (!this.canCallCloudVlm() || this.vlmInFlight) return;
    if (!this.lastDepthMap || !this.lastPose || !this.workCanvas) return;

    const readyForFirst = this.vlmCalls === 0 && this.lastVlmTriggerAt === 0 && this.acceptedFrames >= 1;
    const elapsed = now - this.lastVlmTriggerAt;
    const pannedFar = Math.abs(wrapAngle(this.yaw - this.lastVlmYaw)) >= VLM_PAN_TRIGGER_RAD;

    const timeReady = readyForFirst || elapsed >= VLM_INTERVAL_MS || (pannedFar && elapsed >= VLM_FAST_PAN_MS);
    if (!timeReady) return;

    // Motion-blur rejection: if camera is spinning super fast & blurry, defer 150ms (unless >2.6s overdue)
    const isBlurrySpin = !readyForFirst && this.prevYawForBlur > 2.2 && this.lastSharpness < 35 && elapsed < 2600;
    if (isBlurrySpin) return;

    // Crisp 512px JPEG upload (~24-34 KB) dramatically improves VLM accuracy on real rooms
    const vlmW = 512;
    const vlmH = Math.max(288, Math.min(640, Math.round(vlmW / Math.max(0.55, aspect))));
    const vlmCtx = this.ensureVlmCanvas(vlmW, vlmH);
    if (!vlmCtx || !this.vlmCanvas) return;
    vlmCtx.drawImage(source, 0, 0, vlmW, vlmH);
    const frameBase64 = this.vlmCanvas.toDataURL('image/jpeg', 0.78);

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = this.workCanvas.width;
    cropCanvas.height = this.workCanvas.height;
    const cropCtx = cropCanvas.getContext('2d');
    if (cropCtx) cropCtx.drawImage(this.workCanvas, 0, 0);

    const snapshot: VlmFrameSnapshot = {
      generation: this.generation,
      frameIdx: this.lastPose.frameIndex,
      pose: {
        ...this.lastPose,
        position: [...this.lastPose.position] as [number, number, number],
      },
      depthMap: new Float32Array(this.lastDepthMap),
      depthWidth: this.lastDepthW,
      depthHeight: this.lastDepthH,
      rgba: new Uint8ClampedArray(flowRgba),
      rgbW: flowW,
      rgbH: flowH,
      aspect,
      frameBase64,
      cropCanvas,
      sentAtMs: now,
    };

    this.vlmInFlight = true;
    this.lastVlmTriggerAt = now;
    this.lastVlmYaw = this.yaw;
    this.vlmStatus = 'analyzing';
    this.vlmLastError = undefined;

    void this.dispatchLiveVlmRequest(snapshot);
  }

  private promoteOrStoreProvisional(candidate: FittedObject3D, now: number): boolean {
    // Expire stale unconfirmed hallucinations older than 18s
    this.provisional = this.provisional.filter((p) => now - p.lastSeenAt < 18000);

    // High-confidence detections confirm immediately; medium-confidence require 2 consistent views
    if (candidate.confidence >= 0.76) {
      candidate.confirmed = true;
      return true;
    }

    // Check if matches an existing confirmed object (reinforces it!)
    const matchesConfirmed = this.objects.some(
      (o) =>
        (o.category === candidate.category || o.name === candidate.name) &&
        Math.hypot(o.position[0] - candidate.position[0], o.position[2] - candidate.position[2]) < 1.35
    );
    if (matchesConfirmed) {
      candidate.confirmed = true;
      return true;
    }

    // Check provisional buffer for 2nd sighting
    const idx = this.provisional.findIndex(
      (p) =>
        (p.obj.category === candidate.category || p.obj.name === candidate.name) &&
        Math.hypot(p.obj.position[0] - candidate.position[0], p.obj.position[2] - candidate.position[2]) < 1.35
    );
    if (idx >= 0) {
      const prev = this.provisional[idx];
      prev.seenCount++;
      prev.lastSeenAt = now;
      if (prev.seenCount >= 2) {
        this.provisional.splice(idx, 1);
        candidate.observations = prev.seenCount;
        candidate.confidence = Number(Math.min(0.95, Math.max(prev.obj.confidence, candidate.confidence) + 0.08).toFixed(2));
        candidate.confirmed = true;
        return true;
      }
      return false;
    }

    this.provisional.push({ obj: candidate, seenCount: 1, lastSeenAt: now });
    return false;
  }

  private async dispatchLiveVlmRequest(snap: VlmFrameSnapshot): Promise<void> {
    try {
      const knownObjects = this.objects
        .filter((o) => o.rawLabel !== 'dfm_fallback')
        .map((o) => o.name)
        .slice(0, 16);

      const resp = await fetch('/api/vlm-identify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'live',
          provider: this.settings.vlm.provider,
          apiKey: this.settings.vlm.apiKey.trim(),
          baseUrl: this.settings.vlm.baseUrl,
          model: this.settings.vlm.model,
          frameBase64: snap.frameBase64,
          knownObjects,
        }),
      });

      if (snap.generation !== this.generation) return;

      const latency = Math.round(nowMs() - snap.sentAtMs);
      this.vlmLatencyMs = latency;

      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        const msg =
          typeof errBody?.error === 'string' && errBody.error.trim()
            ? errBody.error.trim()
            : `识别服务返回 HTTP ${resp.status}`;
        this.vlmStatus = 'error';
        this.vlmLastError = msg;
        this.emitUpdate(false);
        return;
      }

      const data = await resp.json();
      if (snap.generation !== this.generation) return;

      if (data?.quotaExceeded) {
        this.vlmQuotaExhausted = true;
        this.vlmStatus = 'ready';
        this.vlmLastError = undefined;
        if (typeof data.warning === 'string' && data.warning.trim()) {
          this.summary = data.warning.trim();
        }
        void ensureLiveDetectModel(this.settings);
        this.emitUpdate(false);
        return;
      }

      if (typeof data?.roomType === 'string' && data.roomType.trim()) {
        this.roomType = data.roomType.trim();
      }
      if (typeof data?.summary === 'string' && data.summary.trim()) {
        this.summary = data.summary.trim();
      }

      const rw = Number(data?.estRoomWidthM);
      const rd = Number(data?.estRoomDepthM);
      if (Number.isFinite(rw) && rw >= 2.0 && rw <= 9.0) {
        this.vlmRoomHint.width = this.vlmRoomHint.width
          ? this.vlmRoomHint.width * 0.6 + rw * 0.4
          : rw;
      }
      if (Number.isFinite(rd) && rd >= 2.0 && rd <= 9.0) {
        this.vlmRoomHint.depth = this.vlmRoomHint.depth
          ? this.vlmRoomHint.depth * 0.6 + rd * 0.4
          : rd;
      }
      if (this.vlmRoomHint.width || this.vlmRoomHint.depth) {
        this.refitLiveStructure();
      }

      const rawItems = Array.isArray(data?.objects) ? data.objects : [];
      const nextRawOverlays: LiveVlmOverlayItem[] = [];

      const fovRad = (snap.pose.fovDeg * Math.PI) / 180;
      const tanHalfY = Math.tan(fovRad / 2);
      const tanHalfX = tanHalfY * snap.aspect;
      const now = nowMs();

      for (let i = 0; i < rawItems.length && i < 8; i++) {
        const item = rawItems[i];
        if (!item || typeof item !== 'object') continue;
        const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
        if (!name || isIgnoredArchitecturalFeature(name, String(item.category || ''))) continue;

        const sp = parseVlmSpatialHints(item as Record<string, unknown>);
        const conf = sp.confidence ?? 0.8;
        if (conf < 0.58) continue;

        const category: ObjectCategory = isValidObjectCategory(item.category)
          ? item.category
          : 'small_item';
        const cx = clamp(Number(item.relativeX) || 0.5, 0.04, 0.96);
        const cy = clamp(Number(item.relativeY) || 0.5, 0.04, 0.96);
        const bw = clamp(Number(item.relativeW) || 0.22, 0.05, 0.9);
        const bh = clamp(Number(item.relativeH) || 0.22, 0.05, 0.9);
        const bx = clamp(cx - bw / 2, 0.01, Math.max(0.01, 0.99 - bw));
        const by = clamp(cy - bh / 2, 0.01, Math.max(0.01, 0.99 - bh));
        const note = typeof item.note === 'string' && item.note.trim() ? item.note.trim() : undefined;

        const box: BoundingBox2D = { x: bx, y: by, w: bw, h: bh };

        // Foreground-clustered RGB-D object sampling (true object distance, real color & local 3D voxels!)
        const fgSample = sampleObjectForegroundStats(
          snap.depthMap,
          snap.depthWidth,
          snap.depthHeight,
          snap.rgba,
          snap.rgbW,
          snap.rgbH,
          box,
          snap.pose,
          snap.aspect
        );

        const mapD = fgSample.depthM;
        const mapValid = Number.isFinite(mapD) && mapD >= 0.45 && mapD <= 5.5;
        const vlmValid = typeof sp.distanceM === 'number';
        const fusedD =
          mapValid && vlmValid
            ? 0.52 * mapD + 0.48 * (sp.distanceM as number)
            : vlmValid
              ? (sp.distanceM as number)
              : mapD;

        const [ox, , oz] = unprojectPoint(cx, cy, fusedD, snap.pose, snap.aspect);

        const def = DEFAULT_DIMS[category];
        const boxW = clamp(bw * 2 * tanHalfX * fusedD, def[0] * 0.62, def[0] * 1.4);
        const boxH = clamp(bh * 2 * tanHalfY * fusedD, def[1] * 0.62, def[1] * 1.35);
        const measW = fgSample.measuredWidthM ? 0.5 * fgSample.measuredWidthM + 0.5 * boxW : boxW;
        const measH = fgSample.measuredHeightM ? 0.5 * fgSample.measuredHeightM + 0.5 * boxH : boxH;
        const finalW = sp.estWidthM ? 0.52 * sp.estWidthM + 0.48 * measW : 0.55 * def[0] + 0.45 * measW;
        const finalH = sp.estHeightM ? 0.52 * sp.estHeightM + 0.48 * measH : 0.6 * def[1] + 0.4 * measH;
        const finalD = sp.estDepthM
          ? 0.55 * sp.estDepthM + 0.45 * (fgSample.measuredDepthM ?? def[2])
          : fgSample.measuredDepthM
            ? 0.65 * def[2] + 0.35 * fgSample.measuredDepthM
            : def[2];

        const isFloorLamp = /落地灯/.test(name);
        const wallMounted = isWallMountedObject(category, name) || sp.placement === 'on_wall';
        const tabletop = !wallMounted && !isFloorLamp && (isTabletopCategory(category) || sp.placement === 'on_surface');
        const snappedYaw = Math.round((snap.pose.yaw + Math.PI) / (Math.PI / 2)) * (Math.PI / 2);

        let thumbnailUrl: string | undefined;
        try {
          thumbnailUrl = cropBoxFromCanvas(snap.cropCanvas, box);
        } catch {
          thumbnailUrl = undefined;
        }

        const primaryColor = fgSample.primaryColor || sp.color;
        const accentColor =
          fgSample.accentColor ||
          (fgSample.primaryColor && sp.color && sp.color !== fgSample.primaryColor ? sp.color : undefined);

        const fitted = normalizeObjectCategoryAndSize({
          id: `vlm-${this.vlmCalls + 1}-${i + 1}`,
          name,
          rawLabel: 'vlm_live',
          category,
          confidence: conf,
          position: [Number(ox.toFixed(2)), tabletop ? 0.75 : 0, Number(oz.toFixed(2))],
          size: [
            Number(clamp(finalW, 0.14, 3.0).toFixed(2)),
            Number(clamp(finalH, 0.14, 2.5).toFixed(2)),
            Number(clamp(finalD, 0.08, 2.5).toFixed(2)),
          ],
          rotationY: snappedYaw,
          frameFirstSeen: snap.frameIdx,
          thumbnailUrl,
          note,
          supportSurface: wallMounted ? 'wall' : tabletop ? 'tabletop' : 'floor',
          placement: sp.placement,
          distanceM: Number(clamp(fusedD, 0.4, 6.5).toFixed(2)),
          primaryColor,
          accentColor,
          observations: 1,
          confirmed: conf >= 0.76,
          voxelPoints: fgSample.voxelPoints.length >= 6 ? fgSample.voxelPoints : undefined,
        });

        const confirmed = this.promoteOrStoreProvisional(fitted, now);

        nextRawOverlays.push({
          id: fitted.id,
          name,
          category,
          x: bx,
          y: by,
          w: bw,
          h: bh,
          confidence: conf,
          distanceM: Number(fusedD.toFixed(1)),
          confirmed,
          tracked: false,
          note,
        });

        if (confirmed) {
          this.objects = this.objects.filter((existing) => {
            if (existing.rawLabel !== 'dfm_fallback') return true;
            const dist = Math.hypot(existing.position[0] - ox, existing.position[2] - oz);
            return dist > 0.95;
          });
          this.objects = mergeFittedObjectIncremental(this.objects, fitted, this.structure, 26);
        }
      }

      if (Math.abs(wrapAngle(this.yaw - snap.pose.yaw)) <= STALE_OVERLAY_YAW_RAD) {
        this.rawVlmOverlays = nextRawOverlays;
        this.lastOverlayYaw = snap.pose.yaw;
        this.lastOverlayAt = now;
      } else {
        this.rawVlmOverlays = [];
      }

      this.vlmCalls++;
      this.vlmStatus = 'ready';
      this.vlmLastError = undefined;
      this.emitUpdate(true);
    } catch (err) {
      if (snap.generation !== this.generation) return;
      this.vlmStatus = 'error';
      this.vlmLastError = err instanceof Error ? err.message : '云端识别请求失败';
      this.emitUpdate(false);
    } finally {
      if (snap.generation === this.generation) {
        this.vlmInFlight = false;
      }
    }
  }

  private getStats(): LiveMapperStats {
    const yawDeg = Math.round(((this.yaw * 180) / Math.PI + 360) % 360);
    const pitchDeg = Math.round((this.pitch * 180) / Math.PI);
    const coveragePct = Math.min(100, Math.round((this.visitedBins.size / COVERAGE_BINS) * 100));

    return {
      frameCount: this.acceptedFrames,
      pointCount: this.cachedPointCloud.count || this.voxelCloud.size,
      objectCount: this.objects.length,
      vlmCalls: this.vlmCalls,
      vlmStatus: this.vlmStatus,
      vlmLastError: this.vlmLastError,
      vlmLatencyMs: this.vlmLatencyMs,
      yawDeg,
      pitchDeg,
      coveragePct,
      fps: Number(this.fps.toFixed(1)),
      depthEngine: this.depthEngine,
    };
  }

  private emitUpdate(refreshPointCloud: boolean): void {
    const scan = this.getCurrentScan(refreshPointCloud);
    this.onUpdate({
      scan,
      stats: this.getStats(),
      overlays: this.buildLiveTrackedOverlays(),
    });
  }
}
