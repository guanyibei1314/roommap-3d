import type {
  BoundingBox2D,
  CameraPose,
  FittedObject3D,
  LiveMapperStats,
  LiveMapperUpdate,
  LiveVlmOverlayItem,
  ObjectCategory,
  RoomScanResult,
  RoomStructure,
  ScanKeyframeSummary,
  ScanSettings,
} from '../types';
import { VoxelPointCloud } from './voxelCloud';
import {
  buildPlanarDfmMetricDepth,
  computeDepthEdgeMask,
  cropBoxFromCanvas,
  detectForegroundClustersFromDepth,
  ensureLiveDepthModel,
  estimateAiDepthMap,
  estimateOpticalFlowBetweenFrames,
  isLiveDepthModelReady,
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
  mergeFittedObjectIncremental,
  normalizeObjectCategoryAndSize,
  parseVlmSpatialHints,
  refineRoomLayout,
  unprojectPoint,
} from './roomFitter';

const VOXEL_SIZE_M = 0.045;
const MAX_VOXELS = 52000;
const MAX_KEYFRAMES = 24;
const MAX_TRAJECTORY = 240;
const COVERAGE_BINS = 24; // 15° per bin across 360°
const VLM_INTERVAL_MS = 3000;
const AI_DEPTH_INTERVAL_MS = 280;
const CAMERA_FOV_DEG = 66;
const CAMERA_HEIGHT_M = 1.35;
const STALE_OVERLAY_YAW_RAD = (22 * Math.PI) / 180;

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
  aspect: number;
  frameBase64: string;
  cropCanvas: HTMLCanvasElement;
}

/**
 * Real-time incremental 3D room mapper with 3D voxel-grid fusion, flying-pixel edge rejection,
 * background Depth Anything V2 calibration (with planar DfM fallback), peak-histogram wall fitting,
 * and throttled Cloud VLM spatial/semantic recognition.
 */
export class LiveRoomMapper {
  private settings: ScanSettings;
  private onUpdate: (update: LiveMapperUpdate) => void;

  private sessionId = `live-${Date.now()}`;
  private generation = 0;
  private ingesting = false;

  // 3D spatial voxel fusion grid (replaces overlapping raw point piles)
  private voxelCloud = new VoxelPointCloud(VOXEL_SIZE_M, MAX_VOXELS);
  private lastExportedCount = 0;

  // Depth engine state (auto-upgrades from dfm_planar -> ai_depth cleanly without double-shell mixing)
  private depthEngine: 'ai_depth' | 'dfm_planar' = 'dfm_planar';
  private switchedToAiDepth = false;
  private aiDepthInFlight = false;
  private lastAiDepthAt = 0;

  // Live scene state
  private trajectory: CameraPose[] = [];
  private keyframes: ScanKeyframeSummary[] = [];
  private objects: FittedObject3D[] = [];
  private overlays: LiveVlmOverlayItem[] = [];
  private lastOverlayYaw = 0;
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

  // Pose & sensor fusion state
  private yaw = 0;
  private pitch = -0.09;
  private posX = 0;
  private posZ = 0;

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
  private lastVlmTriggerAt = 0;
  private lastDepthMap: Float32Array | null = null;
  private lastDepthW = 0;
  private lastDepthH = 0;
  private lastPose: CameraPose | null = null;

  constructor(settings: ScanSettings, onUpdate: (update: LiveMapperUpdate) => void) {
    this.settings = settings;
    this.onUpdate = onUpdate;
    if (this.settings.mode === 'ai_hybrid') {
      void ensureLiveDepthModel(this.settings);
    }
  }

  /**
   * Smoothly ingests gyroscope orientation in radians (yaw=0 looks along -Z).
   */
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
      this.gyroYaw = wrapAngle(this.gyroYaw + delta * 0.35);
      this.gyroPitch = this.gyroPitch * 0.65 + clampedPitch * 0.35;
    }

    this.hasGyro = true;
    this.lastGyroAt = nowMs();
  }

  /**
   * Optional gentle translation cue from linear accelerometer (heavily damped).
   */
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

  /**
   * Processes one live camera frame: tracks pose, computes planar DfM or calibrated AI depth,
   * rejects flying-pixel edges, fuses points into 3D voxel grid, fits walls, and dispatches VLM.
   */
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
      if (this.lastFrameTimestamp > 0) {
        const dtMs = Math.max(16, now - this.lastFrameTimestamp);
        const instFps = 1000 / dtMs;
        this.fps = this.fps === 0 ? instFps : this.fps * 0.75 + instFps * 0.25;
      }
      this.lastFrameTimestamp = now;

      const aspect = srcW / Math.max(1, srcH);
      const workW = aspect >= 1 ? 240 : Math.max(135, Math.round(240 * aspect));
      const workH = aspect >= 1 ? Math.max(135, Math.round(240 / aspect)) : 240;
      const flowW = aspect >= 1 ? 160 : 120;
      const flowH = aspect >= 1 ? 120 : 160;

      const workCtx = this.ensureWorkCanvas(workW, workH);
      const flowCtx = this.ensureFlowCanvas(flowW, flowH);
      if (!workCtx || !flowCtx || !this.workCanvas || !this.flowCanvas) return;

      workCtx.drawImage(source, 0, 0, workW, workH);
      flowCtx.drawImage(this.workCanvas, 0, 0, flowW, flowH);

      const flowRgba = flowCtx.getImageData(0, 0, flowW, flowH).data;
      const currGray = toGrayscale(flowRgba, flowW, flowH);

      if (this.prevFlowW !== flowW || this.prevFlowH !== flowH) {
        this.prevGray = null;
        this.prevFlowW = flowW;
        this.prevFlowH = flowH;
      }

      // 1. Optical flow between consecutive frames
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

      // Clear stale 2D VLM bounding boxes once camera pans > 22° away from that frame
      if (
        this.overlays.length > 0 &&
        Math.abs(wrapAngle(this.yaw - this.lastOverlayYaw)) > STALE_OVERLAY_YAW_RAD
      ) {
        this.overlays = [];
      }

      // 3. Static-frame check
      const dYaw = Math.abs(wrapAngle(this.yaw - this.lastAcceptedYaw));
      const dPitch = Math.abs(this.pitch - this.lastAcceptedPitch);
      const dPos = Math.hypot(this.posX - this.lastAcceptedPosX, this.posZ - this.lastAcceptedPosZ);
      const isStatic =
        this.acceptedFrames >= 2 && dYaw < 0.032 && dPitch < 0.032 && dPos < 0.045 && flowMag < 1.4;

      const pose: CameraPose = {
        frameIndex: this.acceptedFrames,
        timestamp: now / 1000,
        position: [this.posX, CAMERA_HEIGHT_M, this.posZ],
        yaw: this.yaw,
        pitch: this.pitch,
        fovDeg: CAMERA_FOV_DEG,
      };

      // Build planar-corrected metric depth aligned to the EXACT updated camera pose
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
        this.maybeTriggerVlm(now, source, aspect);
        this.emitUpdate();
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

      // Continuous scale-matched fusion: NEVER wipe voxels mid-scan or leave angular holes!
      // When Depth Anything V2 is ready, run dense AI keyframes (stride=1) AND keep filling
      // intermediate frames with planar DfM matched to the live fitted room structure.
      const aiReady = this.settings.mode === 'ai_hybrid' && isLiveDepthModelReady();
      if (aiReady) {
        this.depthEngine = 'ai_depth';
        if (!this.aiDepthInFlight && now - this.lastAiDepthAt >= AI_DEPTH_INTERVAL_MS) {
          this.triggerAsyncAiDepth(this.workCanvas, pose, aspect, frameIdx);
        } else {
          this.fuseDepthIntoVoxels(depthMap, flowRgba, flowW, flowH, pose, aspect, frameIdx, 0.85, 2);
        }
      } else {
        this.depthEngine = 'dfm_planar';
        this.fuseDepthIntoVoxels(depthMap, flowRgba, flowW, flowH, pose, aspect, frameIdx, 1.0, 2);
      }

      this.maybeCaptureKeyframe(frameIdx, this.yaw);

      // Incrementally adapt Manhattan room walls via upper-wall peak-histogram fitting
      if (this.acceptedFrames <= 10 || this.acceptedFrames % 2 === 0) {
        this.refitLiveStructure();
      }

      // 5. Fallback heuristic objects when Cloud VLM is disabled/offline or hasn't answered yet
      const canCallVlm = this.canCallCloudVlm();
      const shouldRunFallback =
        (!canCallVlm && this.acceptedFrames % 5 === 1) ||
        (this.vlmStatus === 'error' && this.objects.length < 4 && this.acceptedFrames % 6 === 0);

      if (shouldRunFallback && this.workCanvas) {
        this.runFallbackDepthDetections(this.workCanvas, depthMap, flowW, flowH, pose, aspect, frameIdx);
      }

      // 6. Throttled non-blocking Cloud VLM live semantic & spatial recognition
      this.maybeTriggerVlm(now, source, aspect);

      // 7. Emit fresh snapshot
      this.emitUpdate();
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

    this.aiDepthInFlight = true;
    this.lastAiDepthAt = nowMs();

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

        // Dense stride=1 & higher weight (2.2) so calibrated AI depth paints crisp solid surfaces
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
        this.emitUpdate();
      } finally {
        if (gen === this.generation) {
          this.aiDepthInFlight = false;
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
   * Returns a fresh snapshot of the current live scan (stable `id` per session so
   * DualViewport3D preserves the user's OrbitControls camera).
   */
  public getCurrentScan(): RoomScanResult {
    const pointCloud = this.voxelCloud.toPointCloudData(1);
    this.lastExportedCount = pointCloud.count;

    const depthLabel = this.depthEngine === 'ai_depth' ? 'AI深度(地平面标定)' : '平面光流DfM';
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
      pointCloud,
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

  /**
   * Runs a final full-room alignment pass (peak-histogram walls, Manhattan orientation,
   * outlier-denoised voxel cloud, wall-snapped & collision-free furniture layout)
   * and returns a clean `RoomScanResult` ready to save to IndexedDB.
   */
  public finalize(title?: string): RoomScanResult {
    this.generation++;
    this.vlmInFlight = false;
    this.aiDepthInFlight = false;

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
          o.supportSurface === 'tabletop' ? Math.max(0.55, oy) : 0,
          Number(rz.toFixed(2)),
        ],
        size: [...o.size] as [number, number, number],
        rotationY: o.rotationY - alignRot,
      };
    });

    const finalObjects = deduplicateFittedObjects(transformedObjects, structure, 24);

    // Ensure every finalized object carries a crisp metric distanceM from the camera reference pose
    const refPose = finalTrajectory[finalTrajectory.length - 1]?.position ?? [0, CAMERA_HEIGHT_M, 0];
    for (const obj of finalObjects) {
      if (typeof obj.distanceM !== 'number' || !Number.isFinite(obj.distanceM)) {
        const d = Math.hypot(obj.position[0] - refPose[0], obj.position[2] - refPose[2]);
        obj.distanceM = Number(clamp(d, 0.4, 6.5).toFixed(2));
      }
    }

    const finalTitle = title?.trim() || `实时建图 · ${this.roomType}`;
    const finalSummary =
      this.vlmCalls > 0 && this.summary && !this.summary.startsWith('正在实时扫描')
        ? this.summary
        : `估算空间约 ${structure.width}m × ${structure.depth}m × ${structure.height}m，实时采集 ${this.acceptedFrames} 帧、融合 ${pointCloud.count.toLocaleString()} 个体素点云，识别出 ${finalObjects.length} 个室内物体。`;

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

  /**
   * Resets all live voxel buffers, trajectory, objects, overlays, stats, and cancels stale requests.
   */
  public reset(): void {
    this.generation++;
    this.sessionId = `live-${Date.now()}`;
    this.ingesting = false;
    this.switchedToAiDepth = false;
    this.aiDepthInFlight = false;
    this.lastAiDepthAt = 0;

    this.voxelCloud.clear();
    this.lastExportedCount = 0;
    this.depthEngine = isLiveDepthModelReady() && this.settings.mode === 'ai_hybrid' ? 'ai_depth' : 'dfm_planar';
    this.trajectory = [];
    this.keyframes = [];
    this.objects = [];
    this.overlays = [];
    this.lastOverlayYaw = 0;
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
    this.lastVlmTriggerAt = 0;
    this.lastDepthMap = null;
    this.lastPose = null;

    if (this.settings.mode === 'ai_hybrid') {
      void ensureLiveDepthModel(this.settings);
    }

    this.emitUpdate();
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

  /**
   * Unprojects non-edge depth pixels into the 3D voxel hash grid, skipping top ceiling glare (`v < 0.08`)
   * and clamping point heights strictly to `[-0.02, 2.65]` so walls and floors stay crisp and clean.
   */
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
  }

  private maybeCaptureKeyframe(frameIdx: number, yawRad: number): void {
    if (!this.workCanvas) return;
    const yawDiff = Math.abs(wrapAngle(yawRad - this.lastKeyframeYaw));
    const shouldSave =
      this.keyframes.length === 0 || yawDiff >= 0.26 || frameIdx % 5 === 0;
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
      const d = getMedianDepthInBox(depthMap, dw, dh, det.box);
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
      };

      this.objects = mergeFittedObjectIncremental(this.objects, candidate, this.structure, 20);
    }
  }

  private maybeTriggerVlm(
    now: number,
    source: HTMLVideoElement | HTMLCanvasElement,
    aspect: number
  ): void {
    if (!this.canCallCloudVlm() || this.vlmInFlight) return;
    if (!this.lastDepthMap || !this.lastPose || !this.workCanvas) return;

    const readyForFirst = this.vlmCalls === 0 && this.lastVlmTriggerAt === 0 && this.acceptedFrames >= 1;
    const elapsed = now - this.lastVlmTriggerAt;
    if (!readyForFirst && elapsed < VLM_INTERVAL_MS) return;

    const vlmW = 384;
    const vlmH = Math.max(216, Math.min(512, Math.round(vlmW / Math.max(0.5, aspect))));
    const vlmCtx = this.ensureVlmCanvas(vlmW, vlmH);
    if (!vlmCtx || !this.vlmCanvas) return;
    vlmCtx.drawImage(source, 0, 0, vlmW, vlmH);
    const frameBase64 = this.vlmCanvas.toDataURL('image/jpeg', 0.72);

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
      aspect,
      frameBase64,
      cropCanvas,
    };

    this.vlmInFlight = true;
    this.lastVlmTriggerAt = now;
    this.vlmStatus = 'analyzing';
    this.vlmLastError = undefined;

    void this.dispatchLiveVlmRequest(snapshot);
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

      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        const msg =
          typeof errBody?.error === 'string' && errBody.error.trim()
            ? errBody.error.trim()
            : `识别服务返回 HTTP ${resp.status}`;
        this.vlmStatus = 'error';
        this.vlmLastError = msg;
        this.emitUpdate();
        return;
      }

      const data = await resp.json();
      if (snap.generation !== this.generation) return;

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
      const nextOverlays: LiveVlmOverlayItem[] = [];

      const fovRad = (snap.pose.fovDeg * Math.PI) / 180;
      const tanHalfY = Math.tan(fovRad / 2);
      const tanHalfX = tanHalfY * snap.aspect;

      for (let i = 0; i < rawItems.length && i < 8; i++) {
        const item = rawItems[i];
        if (!item || typeof item !== 'object') continue;
        const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
        if (!name || isIgnoredArchitecturalFeature(name, String(item.category || ''))) continue;

        const category: ObjectCategory = isValidObjectCategory(item.category)
          ? item.category
          : 'small_item';
        const cx = clamp(Number(item.relativeX) || 0.5, 0.04, 0.96);
        const cy = clamp(Number(item.relativeY) || 0.5, 0.04, 0.96);
        const bw = clamp(Number(item.relativeW) || 0.22, 0.06, 0.9);
        const bh = clamp(Number(item.relativeH) || 0.24, 0.06, 0.9);
        const bx = clamp(cx - bw / 2, 0.01, Math.max(0.01, 0.99 - bw));
        const by = clamp(cy - bh / 2, 0.01, Math.max(0.01, 0.99 - bh));
        const note = typeof item.note === 'string' && item.note.trim() ? item.note.trim() : undefined;

        const box: BoundingBox2D = { x: bx, y: by, w: bw, h: bh };
        nextOverlays.push({ name, category, x: bx, y: by, w: bw, h: bh, note });

        const sp = parseVlmSpatialHints(item as Record<string, unknown>);
        const mapD = getMedianDepthInBox(snap.depthMap, snap.depthWidth, snap.depthHeight, box);
        const mapValid = Number.isFinite(mapD) && mapD >= 0.5 && mapD <= 5.5;
        const vlmValid = typeof sp.distanceM === 'number';
        const fusedD =
          mapValid && vlmValid
            ? 0.55 * mapD + 0.45 * (sp.distanceM as number)
            : vlmValid
              ? (sp.distanceM as number)
              : mapD;

        const [ox, , oz] = unprojectPoint(cx, cy, fusedD, snap.pose, snap.aspect);

        const def = DEFAULT_DIMS[category];
        const boxW = clamp(bw * 2 * tanHalfX * fusedD, def[0] * 0.65, def[0] * 1.35);
        const boxH = clamp(bh * 2 * tanHalfY * fusedD, def[1] * 0.65, def[1] * 1.3);
        const finalW = sp.estWidthM ? 0.55 * sp.estWidthM + 0.45 * boxW : 0.58 * def[0] + 0.42 * boxW;
        const finalH = sp.estHeightM ? 0.55 * sp.estHeightM + 0.45 * boxH : 0.65 * def[1] + 0.35 * boxH;
        const finalD = sp.estDepthM ? 0.55 * sp.estDepthM + 0.45 * def[2] : def[2];

        const isFloorLamp = /落地灯/.test(name);
        const tabletop = !isFloorLamp && (isTabletopCategory(category) || sp.placement === 'on_surface');
        const snappedYaw = Math.round((snap.pose.yaw + Math.PI) / (Math.PI / 2)) * (Math.PI / 2);

        let thumbnailUrl: string | undefined;
        try {
          thumbnailUrl = cropBoxFromCanvas(snap.cropCanvas, box);
        } catch {
          thumbnailUrl = undefined;
        }

        this.objects = this.objects.filter((existing) => {
          if (existing.rawLabel !== 'dfm_fallback') return true;
          const dist = Math.hypot(existing.position[0] - ox, existing.position[2] - oz);
          return dist > 0.95;
        });

        const fitted = normalizeObjectCategoryAndSize({
          id: `vlm-${this.vlmCalls + 1}-${i + 1}`,
          name,
          rawLabel: 'vlm_live',
          category,
          confidence: 0.88,
          position: [Number(ox.toFixed(2)), tabletop ? 0.75 : 0, Number(oz.toFixed(2))],
          size: [
            Number(clamp(finalW, 0.14, 3.0).toFixed(2)),
            Number(clamp(finalH, 0.14, 2.5).toFixed(2)),
            Number(clamp(finalD, 0.12, 2.5).toFixed(2)),
          ],
          rotationY: snappedYaw,
          frameFirstSeen: snap.frameIdx,
          thumbnailUrl,
          note,
          supportSurface: tabletop ? 'tabletop' : 'floor',
          placement: sp.placement,
          distanceM: Number(clamp(fusedD, 0.4, 6.5).toFixed(2)),
        });

        this.objects = mergeFittedObjectIncremental(this.objects, fitted, this.structure, 24);
      }

      // Only show 2D overlays if camera hasn't already turned >22° past this snapshot!
      if (Math.abs(wrapAngle(this.yaw - snap.pose.yaw)) <= STALE_OVERLAY_YAW_RAD) {
        this.overlays = nextOverlays;
        this.lastOverlayYaw = snap.pose.yaw;
      } else {
        this.overlays = [];
      }

      this.vlmCalls++;
      this.vlmStatus = 'ready';
      this.vlmLastError = undefined;
      this.emitUpdate();
    } catch (err) {
      if (snap.generation !== this.generation) return;
      this.vlmStatus = 'error';
      this.vlmLastError = err instanceof Error ? err.message : '云端识别请求失败';
      this.emitUpdate();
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
      pointCount: this.lastExportedCount || this.voxelCloud.size,
      objectCount: this.objects.length,
      vlmCalls: this.vlmCalls,
      vlmStatus: this.vlmStatus,
      vlmLastError: this.vlmLastError,
      yawDeg,
      pitchDeg,
      coveragePct,
      fps: Number(this.fps.toFixed(1)),
      depthEngine: this.depthEngine,
    };
  }

  private emitUpdate(): void {
    const scan = this.getCurrentScan();
    this.onUpdate({
      scan,
      stats: this.getStats(),
      overlays: this.overlays,
    });
  }
}
