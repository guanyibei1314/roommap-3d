import { boxPlacement, placeMeasured, type MeasuredBox, type BoxLock } from './boxMeasure';
import {visibleObservations, observedSectors} from './liveProjection';
import {takeMask} from '../spatial/hull.js';
import {extractProfile,profileScan} from '../spatial/profile';
import {SpatialTracker,trackedDepth,scaleNotice,withNeighbourSamples} from '../spatial/tracker';
import {walkBounds,buildSurfaces,type DepthView} from '../spatial/geometry';
import type {TrackedView} from '../types';
import type {
  CameraPose,
  FittedObject3D,
  LiveMapperStats,
  LiveMapperUpdate,
  LiveVlmOverlayItem,
  PointCloudData,
  RoomScanResult,
  RoomStructure,
  ScanKeyframeSummary,
  ScanSettings,
} from '../types';
import { loadModel, modelStatus, runDepth, solveRoomInBackground, scanTargetInBackground } from './inference';
import { furnitureInFrame, fuseSightings, type RecognizedView } from './objectFusion';
import { OrientationHistory } from './deviceOrientation';
import {
  lensHeight, validLensHeight,
  ViewAngleCalibrator,
  pickEvenIndices,
  recallViewScale,
  rememberViewScale,
  verticalFovDeg,
  yawDeltaFromFlow,
} from './panGeometry';
import { averageRoomHint, describeRecognitionFailure, mostCommon } from './reconstruct';
import {
  RECOGNITION_IMAGE_SIZE,
  recognizeImage,
  recognizeTarget,
  type RecognitionReply,
  type Sighting,
} from './recognition';
import {
  acceptRoomSolution,
  applyVlmRoomHint,
  createDefaultRoomStructure,
  fuseDepthFrame,
  visibleTopY,
  type MeasuredRoom,
  countFloorOverlaps,
} from './roomFitter';
import {
  ASSUMED_ROOM,
  MAX_YAW_GAP,
  UNKNOWN_CAMERA,
  correctedPose,
  largestYawGap,
  partialDepth,
  metricDepthFromRoom,
  type DepthFrame,
  type RoomSolution,
} from './roomSolver';
import { createTargetStructure, findTargetByDepth, type TargetPicture, type TargetScan } from './targetScan';
import {
  buildPlanarDfmMetricDepth,
  cropBoxFromCanvas,
  detectForegroundClustersFromDepth,
  detectFurniture,
  estimateHorizontalShift,
  estimateOpticalFlowBetweenFrames,
  toDepthResult,
  toGrayscale,
} from './visionAI';
import { errorText, logEvent } from './log';
import { isCloudVlmConfigured, QuotaUsedUpError } from './vlmRequest';
import { sampleObjectColors } from './objectColor';
import { VoxelPointCloud } from './voxelCloud';

const DEG = Math.PI / 180;
const VOXEL_SIZE_M = 0.03;
const MAX_VOXELS = 110000;
/** Columns kept of each depth map; the network itself puts out about 300. */
const DEPTH_FRAME_WIDTH = 192;
const MAX_KEYFRAMES = 24;
const MAX_TRAJECTORY = 240;
const COVERAGE_BINS = 24; // 15° per bin across 360°
const AI_FRAME_BINS = 48; // one stored depth frame per 7.5 deg of yaw

const CLOUD_REFRESH_MS = 480;

/** One picture per 22.5 deg of heading (and per up/down band) is kept for recognition. */
const VIEW_SECTORS = 16;
const LOOKING_DOWN_RAD = -24 * DEG;
/** Furniture is not above this. */
const LOOKING_UP_RAD = 22 * DEG;
const MAX_VIEWS = 32;
/** The top of a house is well above that. */
const TARGET_LOOKING_UP_RAD = 50 * DEG;
const MAX_TARGET_VIEWS = 12;
/** Time to wait for a sharper picture while the camera stays in a sector. */
const VIEW_SETTLE_MS = 700;
/** A walking camera sees new things in directions it already covered. */
const WALK_VIEW_LIFETIME_MS = 8000;
const FAST_TURN_DPS = 28;

// Keeps a scan below the server's per-IP limit of 60 requests per minute
const RECOGNITION_INTERVAL_MS = 1100;
/** One answer takes about five seconds, in which a slow turn reaches three or four new sectors. */
const RECOGNITION_CONCURRENCY = 5;
const RECOGNITION_ATTEMPTS = 2;
const MAX_CONSECUTIVE_FAILURES = 3;
const FAILURE_PAUSE_MS = 12000;
const FINISH_TIMEOUT_MS = 45000;

const MIN_FRAMES_TO_SOLVE = 8;
const NEW_FRAMES_TO_RESOLVE = 8;

const GYRO_HEADING_TOLERANCE = 4 * DEG;
const FLOW_HEADING_TOLERANCE = 10 * DEG;

const START_SUMMARY = '正在实时扫描并重建房间三维结构...';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

function yawBin(yaw: number, bins: number): number {
  const turn = Math.PI * 2;
  return Math.floor(((((yaw % turn) + turn) % turn) / turn) * bins) % bins;
}

function nowMs(): number {
  return performance.now();
}

interface StoredAiFrame extends DepthFrame {
  rgba: Uint8ClampedArray;
  frameIdx: number;
}

/** The best picture of one direction, on its way through recognition and depth estimation. */
interface ViewSlot {
  key: string;
  createdAt: number;
  score: number;
  canvas: HTMLCanvasElement;
  frameIdx: number;
  pose: CameraPose;
  aspect: number;
  /** Depth guessed from the assumed room shape, used until the network has looked at the picture. */
  planarDepth: { map: Float32Array; width: number; height: number };
  aiFrame: StoredAiFrame | null;
  depthState: 'waiting' | 'running' | 'done' | 'failed';
  state: 'waiting' | 'running' | 'done' | 'failed';
  attempts: number;
  retryAt: number;
  reply: RecognitionReply | null;
  /** Object scans: what stands in the middle of the picture by its depth. */
  byDepth?: Sighting;
}

/** Reusable 2D canvas that is resized on demand. */
class ScratchCanvas {
  private ctx: CanvasRenderingContext2D | null = null;

  public draw(source: CanvasImageSource, w: number, h: number): CanvasRenderingContext2D {
    this.ctx ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const { canvas } = this.ctx;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    this.ctx.drawImage(source, 0, 0, w, h);
    return this.ctx;
  }
}

/**
 * Real-time incremental room mapper. Tracks where the camera points, fuses depth into a voxel
 * cloud, measures the room as soon as it has been seen all around, and recognises furniture on
 * the sharpest picture of every direction.
 */
export class LiveRoomMapper {
  private readonly settings: ScanSettings;
  private readonly onUpdate: (update: LiveMapperUpdate) => void;
  private useCloud: boolean;
  /** The cloud allowance ran out during this scan, so the phone recognises the rest itself. */
  private cloudUsedUp = false;

  private sessionId = '';
  /** Bumped on reset and finish so that late replies are ignored. */
  private generation = 0;
  private ingesting = false;
  private finishing = false;
  private finishSignal: (() => void) | null = null;

  private voxelCloud = new VoxelPointCloud(VOXEL_SIZE_M, MAX_VOXELS);
  private cloudDirty = false;
  private cloudExportedAt = 0;
  private cloudSnapshot: PointCloudData | null = null;

  private depthInFlight = false;
  private aiFrames = new Map<number, StoredAiFrame>();
  private aiFrameCount = 0;

  /** The room all shown geometry refers to: a default-sized one until it has been measured. */
  private measured: MeasuredRoom | null = null;
  private structure: RoomStructure = createDefaultRoomStructure();
  private solving = false;
  /** Set in object scans once the target has been measured. */
  private target: TargetScan | null = null;
  private targetPictures = 0;
  private framesAtLastSolve = 0;

  private views: ViewSlot[] = [];
  private objects: FittedObject3D[] = [];
  private boxLocks = new Map<string, BoxLock & {sources:Sighting[]}>();
  private preview?: {pose: CameraPose;aspect:number};
  private previewScale = 1;
  private exportedPath?: CameraPose[];
  private lastBox?: RoomSolution['box'];
  private links=new WeakMap<Sighting,string>();
  private outlines=new WeakMap<Sighting,FittedObject3D>();
  private recognitionInFlight = 0;
  private lastRecognitionAt = -Infinity;
  private consecutiveFailures = 0;
  private pausedUntil = 0;
  private lastError: string | undefined;

  private trajectory: CameraPose[] = [];
  private keyframes: ScanKeyframeSummary[] = [];
  private visitedBins = new Set<number>();

  private readonly work = new ScratchCanvas();
  private readonly flow = new ScratchCanvas();
  private readonly detail = new ScratchCanvas();
  private readonly rgb = new ScratchCanvas();

  private prevGray: Float32Array | null = null;
  private prevGraySize = '';
  private viewAngle = new ViewAngleCalibrator();
  private viewAnchor: { gray: Float32Array; yaw: number } | null = null;
  private acceptedFrames = 0;
  private lastAccepted = { yaw: 0, pitch: 0, x: 0, z: 0 };
  private lastKeyframeYaw = 0;
  private lastFrameAt = 0;
  private fps = 0;
  private turnRateDps = 0;

  private yaw = 0;
  private pitch = -0.09;
  private posX = 0;
  private posZ = 0;
  private orientation = new OrientationHistory();
  /** Sensor heading that counts as yaw 0, or null while there is no sensor heading. */
  private yawOrigin: number | null = null;
  private tracker?:SpatialTracker;
  private trackingHint='';
  private walkFrames:DepthView[]=[];
  private recentViews:TrackedView[]=[];
  private trackedBox?:RoomSolution["box"];

  public dispose():void{
    this.generation++;
    this.tracker?.dispose();
    this.tracker=undefined;
    this.walkFrames=[];this.trackedBox=undefined;this.recentViews=[];
  }

  constructor(settings: ScanSettings, onUpdate: (update: LiveMapperUpdate) => void) {
    this.settings = settings;
    this.onUpdate = onUpdate;
    this.useCloud = isCloudVlmConfigured(settings.vlm);
    this.reset();
  }

  private get usesModels(): boolean {
    return this.settings.mode === 'ai_hybrid';
  }

  private get isPan(): boolean {
    return this.isTargetScan || this.settings.scanMotion === 'pan360';
  }

  /** Scanning one thing from the outside instead of a room from the inside. */
  private get isTargetScan(): boolean {
    return this.settings.liveTarget === 'object';
  }

  /** Room solution all stored frames are converted to metres with. */
  private get solution(): RoomSolution {
    if(this.trackedBox)return {...ASSUMED_ROOM,box:this.trackedBox};
    return this.measured?.solution ?? ASSUMED_ROOM;
  }

  private loadModels(): void {
    if (!this.usesModels) return;
    if(this.isPan) void loadModel('depth', this.settings);
    if (!this.useCloud) void loadModel('detector', this.settings);
  }

  /**
   * Ingests the direction of the rear camera in radians (yaw 0 looks along -Z, positive = left).
   * `yawRad` is null on phones without a gyroscope, whose heading then comes from the images.
   */
  public updateOrientation(yawRad: number | null, pitchRad: number, at = nowMs()): void {
    this.orientation.add(at, yawRad, clamp(pitchRad, -1.1, 0.9));
  }

  /**
   * Processes one camera frame. Everything slow (depth, recognition) continues in the background.
   * `capturedAt` is when the camera took the picture, which is some time before it arrives here.
   */
  public async ingestFrame(source: HTMLVideoElement | HTMLCanvasElement, capturedAt?: number): Promise<void> {
    if (this.ingesting || this.finishing) return;
    const isVideo = source instanceof HTMLVideoElement;
    if (isVideo && source.readyState < 2) return;
    const srcW = isVideo ? source.videoWidth : source.width;
    const srcH = isVideo ? source.videoHeight : source.height;
    if (!srcW || !srcH) return;

    this.ingesting = true;
    try {
      const now = nowMs();
      const dtMs = this.lastFrameAt > 0 ? Math.max(16, now - this.lastFrameAt) : 0;
      if (dtMs > 0) this.fps = this.fps === 0 ? 1000 / dtMs : this.fps * 0.75 + 250 / dtMs;
      this.lastFrameAt = now;

      const aspect = srcW / srcH;
      const fovDeg = verticalFovDeg(aspect);
      const workW = !this.isPan ? Math.min(640,Math.round(640*aspect)) : aspect >= 1 ? 240 : Math.max(135, Math.round(240 * aspect));
      const workH = !this.isPan ? Math.round(workW/aspect) : aspect >= 1 ? Math.max(135, Math.round(240 / aspect)) : 240;
      const flowW = aspect >= 1 ? 160 : 120;
      const flowH = aspect >= 1 ? 120 : 160;

      const workCanvas = this.work.draw(source, workW, workH).canvas;
      const flowRgba = this.flow.draw(workCanvas, flowW, flowH).getImageData(0, 0, flowW, flowH).data;
      const gray = toGrayscale(flowRgba, flowW, flowH);

      const graySize = `${flowW}x${flowH}`;
      // Moving capture already runs pyramidal flow in the worker. Avoid a second
      // blocking block-match and horizontal shift search on the main thread.
      const prevGray = this.isPan && this.prevGraySize === graySize ? this.prevGray : null;
      const flow = prevGray
        ? estimateOpticalFlowBetweenFrames(prevGray, gray, flowW, flowH)
        : { medianDx: 0, medianDy: 0, flowMagMap: new Float32Array(flowW * flowH) };
      const sensor = this.orientation.at(capturedAt ?? now);
      const shiftX =
        prevGray && (sensor?.yaw ?? null) === null
          ? estimateHorizontalShift(prevGray, gray, flowW, flowH)
          : flow.medianDx;
      this.prevGray = gray;
      this.prevGraySize = graySize;

      const yawBefore = this.yaw;
      let tracked:TrackedView|undefined;
      if(!this.isPan){
        const gen=this.generation;
        const tracker=this.tracker??=new SpatialTracker();
        if(!this.trackingHint){this.trackingHint=tracker.hint;this.emitUpdate()}
        try{
          tracked=await tracker.step(workCanvas);
          if(gen!==this.generation||this.finishing)return;
          this.trackingHint=tracker.hint;
        }catch(e){
          if(gen!==this.generation||this.finishing)return;
          this.trackingHint=String(e);
          logEvent('warn','tracking_failed',{message:errorText(e)});
          this.emitUpdate();return;
        }
        if(!tracked){this.emitUpdate();return}
        this.posX=tracked.position[0];this.posZ=tracked.position[2];
        this.yaw=tracked.yaw;this.pitch=tracked.pitch;
      }else this.trackPose({ ...flow, shiftX }, sensor, flowW, flowH, fovDeg, aspect);
      if (this.isPan && sensor && sensor.yaw !== null && !this.isTargetScan) this.calibrateViewAngle(gray, flowW, flowH, fovDeg, aspect);
      if (dtMs > 0) {
        const rate = (Math.abs(wrapAngle(this.yaw - yawBefore)) / DEG) * (1000 / dtMs);
        this.turnRateDps = this.turnRateDps * 0.5 + rate * 0.5;
      }

      const pose: CameraPose = {
        frameIndex: this.acceptedFrames,
        timestamp: now / 1000,
        position: tracked?.position??[this.posX, lensHeight(this.settings.lensHeightMm), this.posZ],
        rotation:tracked?.rotation,
        yaw: this.yaw,
        pitch: this.pitch,
        fovDeg,
      };
      this.preview={pose,aspect};
      this.previewScale=this.measured?.solution.viewScale??this.viewAngle.result()?.scale??this.previewScale;
      const flowMag = Math.hypot(flow.medianDx, flow.medianDy);
      const supported = tracked && withNeighbourSamples(tracked,this.recentViews,aspect,flowRgba,flowW,flowH);
      if(tracked){
        this.recentViews.push(tracked);
        if(this.recentViews.length>3)this.recentViews.shift();
      }
      const planarDepth = {
        map: supported?trackedDepth(supported,flowW,flowH):buildPlanarDfmMetricDepth(gray, flow.flowMagMap, flowMag, flowW, flowH, pose, aspect),
        width: flowW,
        height: flowH,
      };

      const last = this.lastAccepted;
      const isStatic =
        this.acceptedFrames >= 2 &&
        Math.abs(wrapAngle(this.yaw - last.yaw)) < 0.032 &&
        Math.abs(this.pitch - last.pitch) < 0.032 &&
        Math.hypot(this.posX - last.x, this.posZ - last.z,
          tracked ? tracked.position[1] - (this.trajectory.at(-1)?.position[1] ?? tracked.position[1]) : 0) < 0.045 &&
        flowMag < 1.4;

      if(tracked)this.offerView(workCanvas, workW, workH, pose, aspect, planarDepth, now);
      else this.offerView(source, srcW, srcH, pose, aspect, planarDepth, now);

      if (!isStatic) {
        this.acceptedFrames++;
        this.lastAccepted = { yaw: this.yaw, pitch: this.pitch, x: this.posX, z: this.posZ };
        this.markYawCoverage(pose,aspect);
        this.appendTrajectoryPose(pose);
        this.maybeCaptureKeyframe(workCanvas, pose.frameIndex);
        if(tracked){
          const previous=this.walkFrames.at(-1)?.pose;
          if(!previous || Math.hypot(this.posX-previous.position[0],this.posZ-previous.position[2],tracked.position[1]-previous.position[1])>.08
            || Math.abs(wrapAngle(pose.yaw-previous.yaw))>.12){
            if(this.walkFrames.length>=24)this.walkFrames=this.walkFrames.filter((_,i)=>i%2===0);
            this.walkFrames.push({depthMap:planarDepth.map,rgba:flowRgba,width:flowW,height:flowH,
              pose,aspect,tracked:true,image:workCanvas.toDataURL('image/jpeg',.82)});
            const bounds=walkBounds(this.walkFrames);
            this.structure=bounds.structure;
            this.trackedBox=bounds.box;
            this.rebuildObjects();
          }
        }
        if (this.aiFrameCount === 0 && !this.isTargetScan) {
          fuseDepthFrame(
            this.voxelCloud,
            { depthMap: planarDepth.map, rgba: flowRgba, width: flowW, height: flowH, pose, aspect, frameIdx: pose.frameIndex },
            { stride: 2, weight: 1, topY: tracked?8:this.topY() }
          );
          this.cloudDirty = true;
        }
      }

      this.pumpRecognition();
      this.pumpDepth(isStatic || this.isTargetScan ? undefined : { source, pose, aspect });
      this.loadModels();
      this.emitUpdate();
    } finally {
      this.ingesting = false;
    }
  }

  private trackPose(
    flow: { medianDx: number; medianDy: number; shiftX: number },
    sensor: { yaw: number | null; pitch: number } | null,
    flowW: number,
    flowH: number,
    fovDeg: number,
    aspect: number
  ): void {
    const sensorYaw = sensor?.yaw ?? null;
    if (sensorYaw !== null) {
      // Continue from the current heading when the sensor starts late or comes back
      this.yawOrigin ??= sensorYaw - this.yaw;
      this.yaw = wrapAngle(sensorYaw - this.yawOrigin);
    } else if (this.acceptedFrames > 0) {
      const dx = Math.abs(flow.shiftX) >= 1 ? flow.shiftX : 0;
      this.yaw = wrapAngle(this.yaw + yawDeltaFromFlow(dx, flowW, fovDeg, aspect));
      this.yawOrigin = null;
    }
    if (sensor) {
      this.pitch = sensor.pitch;
    } else if (this.acceptedFrames > 0) {
      const dy = Math.abs(flow.medianDy) >= 1 ? flow.medianDy : 0;
      this.pitch = clamp(this.pitch * 0.88 + (dy / flowH) * fovDeg * DEG * 0.42, -0.5, 0.4);
    }

    // Where the camera stands around a target only comes out when the target is measured
    if (this.isTargetScan) return;
    if (this.isPan) {
      // Phone is held at arm's length, so it sits ahead of the pivot along the view direction
      this.posX = -Math.sin(this.yaw) * 0.16;
      this.posZ = -Math.cos(this.yaw) * 0.16;
      return;
    }

  }

  /** Compares the turn measured by the gyroscope with how far the picture moved. */
  private calibrateViewAngle(gray: Float32Array, w: number, h: number, fovDeg: number, aspect: number): void {
    const anchor = this.viewAnchor;
    const turn = anchor && anchor.gray.length === gray.length ? wrapAngle(this.yaw - anchor.yaw) : Infinity;
    if (this.viewAngle.wants(turn)) {
      const shift = estimateHorizontalShift(anchor!.gray, gray, w, h);
      this.viewAngle.add(turn, yawDeltaFromFlow(shift, w, fovDeg, aspect));
    } else if (Math.abs(turn) < 0.3) {
      return;
    }
    this.viewAnchor = { gray, yaw: this.yaw };
  }

  /** Keeps this frame if it is the best picture so far of the direction the camera looks in. */
  private offerView(
    source: HTMLVideoElement | HTMLCanvasElement,
    srcW: number,
    srcH: number,
    pose: CameraPose,
    aspect: number,
    planarDepth: ViewSlot['planarDepth'],
    now: number
  ): void {
    if (pose.pitch > (this.isTargetScan ? TARGET_LOOKING_UP_RAD : LOOKING_UP_RAD)) return;
    const key = this.viewKey(pose);
    let slot = this.views.findLast((v) => v.key === key);
    if (slot && !this.isPan && slot.state === 'done' && now - slot.createdAt > WALK_VIEW_LIFETIME_MS) {
      slot = undefined;
    }
    if (slot && (slot.state !== 'waiting' || slot.attempts > 0 || slot.depthState !== 'waiting')) return;
    if (!slot && this.views.length >= MAX_VIEWS) return;

    const score = this.pictureScore(source, srcW, srcH, pose);
    if (slot && score < slot.score * 1.1) return;

    const scale = Math.min(1, RECOGNITION_IMAGE_SIZE / Math.max(srcW, srcH));
    const canvas = slot?.canvas ?? document.createElement('canvas');
    canvas.width = Math.round(srcW * scale);
    canvas.height = Math.round(srcH * scale);
    canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
    const picture = { score, canvas, frameIdx: pose.frameIndex, pose, aspect, planarDepth };
    if (slot) {
      Object.assign(slot, picture);
      return;
    }
    this.views.push({
      ...picture,
      key,
      createdAt: now,
      aiFrame: null,
      depthState: 'waiting',
      state: 'waiting',
      attempts: 0,
      retryAt: 0,
      reply: null,
    });
  }

  private viewKey(pose: CameraPose): string {
    if(!this.isPan)return [yawBin(pose.yaw,VIEW_SECTORS),Math.round(pose.position[0]*2),Math.round(pose.position[2]*2)].join('/');
    return `${yawBin(pose.yaw, VIEW_SECTORS)}${pose.pitch < LOOKING_DOWN_RAD ? 'down' : ''}`;
  }

  /** Sharpness at full resolution, discounted for fast turns and for views off the sector centre. */
  private pictureScore(
    source: HTMLVideoElement | HTMLCanvasElement,
    srcW: number,
    srcH: number,
    pose: CameraPose
  ): number {
    const n = Math.min(192, srcW, srcH);
    const ctx = this.detail.draw(source, n, n);
    ctx.drawImage(source, (srcW - n) / 2, (srcH - n) / 2, n, n, 0, 0, n, n);
    const gray = toGrayscale(ctx.getImageData(0, 0, n, n).data, n, n);
    let sum = 0;
    for (let y = 1; y < n - 1; y++) {
      for (let x = 1; x < n - 1; x++) {
        const i = y * n + x;
        sum += Math.abs(4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - n] - gray[i + n]);
      }
    }
    const sharpness = 1 + sum / (n * n);
    const sector = (Math.PI * 2) / VIEW_SECTORS;
    const turn = ((pose.yaw % sector) + sector) % sector;
    const offCentre = Math.abs(turn / sector - 0.5) * 2;
    return (sharpness * (1 - 0.3 * offCentre)) / (1 + (this.turnRateDps / 25) ** 2);
  }

  /** A sector is ready once the camera has left it or had time for a good picture. */
  private isSettled(v: ViewSlot, now: number): boolean {
    return this.finishing || v.key !== this.viewKey(this.currentPose()) || now - v.createdAt > VIEW_SETTLE_MS;
  }

  private currentPose(): CameraPose {
    return {
      frameIndex: 0,
      timestamp: 0,
      position: [this.posX, lensHeight(this.settings.lensHeightMm), this.posZ],
      yaw: this.yaw,
      pitch: this.pitch,
      fovDeg: 66,
    };
  }

  private pumpRecognition(): void {
    const now = nowMs();
    const limit = this.finishing ? RECOGNITION_CONCURRENCY + 1 : RECOGNITION_CONCURRENCY;
    while (this.recognitionInFlight < limit) {
      if (now < this.pausedUntil && !this.finishing) return;
      if (!this.finishing && this.useCloud && now - this.lastRecognitionAt < RECOGNITION_INTERVAL_MS) return;
      const ready = this.views.filter(
        (v) => v.state === 'waiting' && now >= v.retryAt && this.isSettled(v, now) && this.canRecognize(v)
      );
      if (ready.length === 0) return;
      // Directions far from everything asked about so far come first: that way the whole room is
      // known early, and the pictures in between only confirm it
      const asked = this.views.filter((v) => v.state === 'running' || v.state === 'done');
      const news = (v: ViewSlot) =>
        Math.min(
          Math.PI,
          ...asked.map((o) => Math.abs(wrapAngle(o.pose.yaw - v.pose.yaw)) + Math.abs(o.pose.pitch - v.pose.pitch))
        );
      const next = ready.reduce((a, b) => (news(b) > news(a) ? b : a));
      this.lastRecognitionAt = now;
      void this.recognize(next);
    }
  }

  /** Full pictures take 5 MB each, too much for a phone to keep for a whole scan. */
  private releasePicture(v: ViewSlot): void {
    const isOver = (state: string) => state === 'done' || state === 'failed';
    if (isOver(v.state) && (!this.isPan || !this.usesModels || isOver(v.depthState))) v.canvas.width = v.canvas.height = 0;
  }

  private canRecognize(v: ViewSlot): boolean {
    if (this.useCloud || !this.usesModels) return true;
    const { state } = modelStatus('detector');
    return (state === 'ready' || state === 'failed') && v.depthState !== 'running';
  }

  /** Without a cloud model: the on-device detector, or in zero-download mode a depth heuristic. */
  private async recognizeLocally(v: ViewSlot): Promise<RecognitionReply> {
    const { map, width, height } = v.planarDepth;
    const geometry = !this.usesModels || modelStatus('detector').state !== 'ready';
    let detections=geometry?[]:await detectFurniture(v.canvas,v.frameIdx);
    // A centred object on a plain background can be modelled even when the
    // semantic detector has no category for it. Keep it labelled as an estimate.
    if(!detections.length && !this.isTargetScan){
      const small=document.createElement('canvas');
      small.width=Math.round(144*Math.min(1,v.aspect));
      small.height=Math.round(small.width/v.aspect);
      small.getContext('2d')!.drawImage(v.canvas,0,0,small.width,small.height);
      const profile=extractProfile(takeMask(small));
      if(profile){
        const {x,y,w,h}=profile.box;
        if(w*h>.055 && Math.abs(x+w/2-.5)<.2 && Math.abs(y+h/2-.5)<.2){
          const spin=w*v.aspect<h*.9;
          const shape=profileScan(profile,spin?'revolve':'extrude',250,60).objects[0];
          const item:Sighting={
            name:spin?'旋转体估算':'拉伸体估算',category:'object',rawLabel:'geometry',confidence:.6,
            box:profile.box,note:spin?'单面轮廓，按圆截面拟合，尺寸待校准':'单面轮廓，厚度假设为高度的 24%，尺寸待校准'
          };
          this.outlines.set(item,shape);
          return {sightings:[item],roomType:'',summary:'',roomHint:{}};
        }
      }
      if(geometry) detections=detectForegroundClustersFromDepth(v.canvas,map,width,height,v.frameIdx).slice(0,2);
    }
    const sightings: Sighting[] = detections.map((d) => ({
      name: d.zhName,
      category: d.category,
      rawLabel: geometry?'geometry':d.label,
      confidence: d.score,
      box: d.box,
    }));
    return { sightings, roomType: '', summary: '', roomHint: {} };
  }

  private askForContents(v: ViewSlot): Promise<RecognitionReply> {
    if (!this.useCloud) {
      if (this.isTargetScan) throw new Error('扫描室外物体需要云端识别，请在设置里打开');
      return this.recognizeLocally(v);
    }
    const picture = v.canvas.toDataURL('image/jpeg', 0.85);
    return this.isTargetScan
      ? recognizeTarget(this.settings.vlm, picture, this.replies().find((r) => r.sightings.length)?.sightings[0].name)
      : recognizeImage(this.settings.vlm, picture, this.knownNames());
  }

  private async recognize(v: ViewSlot): Promise<void> {
    const gen = this.generation;
    v.state = 'running';
    v.attempts++;
    this.recognitionInFlight++;
    const startedAt = nowMs();
    const by = this.useCloud ? 'cloud' : 'phone';
    try {
      const reply = await this.askForContents(v);
      if (gen !== this.generation) return;
      for (const s of reply.sightings) {
        s.thumbnailUrl = cropBoxFromCanvas(v.canvas, s.box);
        Object.assign(s, sampleObjectColors(v.canvas, s.box, s.category));
      }
      v.reply = reply;
      if(v.aiFrame) v.aiFrame.furniture=reply.sightings.map(s=>s.box);
      v.state = 'done';
      this.consecutiveFailures = 0;
      this.rebuildObjects();
      logEvent('info', 'recognized', {
        by,
        frame: v.frameIdx,
        ms: Math.round(nowMs() - startedAt),
        found: reply.sightings.length,
        guessed: reply.sightings.filter((s) => s.rawLabel === 'geometry').length || undefined,
      });
    } catch (err) {
      if (gen !== this.generation) return;
      this.lastError = err instanceof Error ? err.message : '识别请求失败';
      logEvent('warn', err instanceof QuotaUsedUpError ? 'cloud_used_up' : 'recognition_failed', {
        by,
        frame: v.frameIdx,
        attempt: v.attempts,
        ms: Math.round(nowMs() - startedAt),
        message: errorText(err),
      });
      if (err instanceof QuotaUsedUpError && this.usesModels && !this.isTargetScan) {
        this.cloudUsedUp = true;
        this.useCloud = false;
        this.loadModels();
        v.state = 'waiting';
        v.attempts = 0;
        return;
      }
      v.state = v.attempts < RECOGNITION_ATTEMPTS ? 'waiting' : 'failed';
      v.retryAt = nowMs() + 3000;
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        // The service is down: wait before asking again instead of using up every view
        this.pausedUntil = nowMs() + FAILURE_PAUSE_MS;
        v.state = 'waiting';
        v.attempts = 1;
      }
    } finally {
      if (gen === this.generation) this.recognitionInFlight--;
    }
    this.releasePicture(v);
    this.afterBackgroundStep();
  }

  private knownNames(): string[] {
    return [...new Set(this.objects.map((o) => o.name))].slice(0, 16);
  }

  /** Runs the depth network on a kept view if one is waiting, otherwise on the current frame. */
  private pumpDepth(current?: {
    source: HTMLVideoElement | HTMLCanvasElement;
    pose: CameraPose;
    aspect: number;
  }): void {
    if (!this.isPan || !this.usesModels || this.depthInFlight || modelStatus('depth').state !== 'ready') return;
    const now = nowMs();
    const slot = this.views.find((v) => v.depthState === 'waiting' && this.isSettled(v, now));
    if (slot) {
      slot.depthState = 'running';
      void this.estimateDepth(slot.canvas, slot.pose, slot.aspect, slot.frameIdx, slot);
    } else if (current) {
      void this.estimateDepth(current.source, current.pose, current.aspect, current.pose.frameIndex);
    }
  }

  private async estimateDepth(
    source: HTMLVideoElement | HTMLCanvasElement,
    pose: CameraPose,
    aspect: number,
    frameIdx: number,
    slot?: ViewSlot
  ): Promise<void> {
    const gen = this.generation;
    this.depthInFlight = true;
    try {
      const w = DEPTH_FRAME_WIDTH;
      const h = Math.max(72, Math.round(w / Math.max(0.45, aspect)));
      const rgba = this.rgb.draw(source, w, h).getImageData(0, 0, w, h).data;
      const result = toDepthResult(await runDepth(source, aspect), pose, aspect, w);
      if (gen !== this.generation) return;
      if (!result) throw new Error('深度结果无效');
      const frame: StoredAiFrame = { pose, aspect, inverseDepth: result.inverseDepth, width: w, height: h, rgba, frameIdx };
      if(slot?.reply) frame.furniture=slot.reply.sightings.map(s=>s.box);
      if (this.isTargetScan) this.aiFrameCount++;
      else this.addAiFrame(frame);
      if (slot) {
        slot.aiFrame = frame;
        slot.depthState = 'done';
        if (slot.reply) this.rebuildObjects();
      }
    } catch (err) {
      if (gen !== this.generation) return;
      logEvent('warn', 'depth_failed', { frame: frameIdx, message: errorText(err) });
      if (slot) slot.depthState = 'failed';
    } finally {
      if (gen === this.generation) this.depthInFlight = false;
    }
    if (slot) this.releasePicture(slot);
    this.maybeSolveRoom();
    this.afterBackgroundStep();
  }

  private addAiFrame(frame: StoredAiFrame): void {
    // From here on the cloud holds only what the network measured
    if (this.aiFrameCount++ === 0) this.voxelCloud.clear();
    if (Math.abs(frame.pose.pitch) < 0.45) {
      this.aiFrames.set(yawBin(frame.pose.yaw, AI_FRAME_BINS), frame);
    }
    this.fuseAiFrame(this.voxelCloud, frame, 2);
    this.cloudDirty = true;
  }

  private topY(): number {
    return visibleTopY(Math.min(this.solution.box.height, this.structure.height));
  }

  private fuseAiFrame(cloud: VoxelPointCloud, frame: StoredAiFrame, stride: number): void {
    const metric = this.measured ? metricDepthFromRoom(frame, this.solution) : partialDepth(frame,this.previewScale);
    if (!metric) return;
    fuseDepthFrame(
      cloud,
      { ...frame, depthMap: metric.depth, pose: metric.pose },
      { stride, weight: 1, topY: this.topY() }
    );
  }

  private sortedAiFrames(): StoredAiFrame[] {
    return [...this.aiFrames.values()].sort((a, b) => a.frameIdx - b.frameIdx);
  }

  /** Measures the room while scanning, as soon as the camera has looked all the way around. */
  private maybeSolveRoom(): void {
    if (this.isTargetScan) return;
    const frames = this.sortedAiFrames();
    if (this.solving || this.finishing || !this.isPan) return;
    if (frames.length < MIN_FRAMES_TO_SOLVE || frames.length < this.framesAtLastSolve + NEW_FRAMES_TO_RESOLVE) return;
    if (largestYawGap(frames.map((f) => f.pose.yaw)) > MAX_YAW_GAP) return;
    const gen = this.generation;
    this.solving = true;
    this.framesAtLastSolve = frames.length;
    void this.solveRoom(frames).then((room) => {
      if (gen !== this.generation) return;
      this.solving = false;
      if (!room) return;
      this.applyRoom(room, 2);
      this.afterBackgroundStep();
    });
  }

  private async solveRoom(frames: StoredAiFrame[]): Promise<MeasuredRoom | null> {
    if (!this.isPan || frames.length === 0) return null;
    try {
      const recognized = this.views.flatMap((v) => (v.reply ? [{ ...v, sightings: v.reply.sightings }] : []));
      const input = frames.map((f) => ({ ...f, furniture: furnitureInFrame(f, recognized) }));
      return acceptRoomSolution(await solveRoomInBackground(input, this.viewAngle.result() ?? recallViewScale()));
    } catch (err) {
      logEvent('warn', 'room_failed', { message: errorText(err) });
      return null;
    }
  }

  private applyRoom(room: MeasuredRoom, stride: number): void {
    this.measured = room;
    this.structure = room.structure;
    const cloud = new VoxelPointCloud(VOXEL_SIZE_M, MAX_VOXELS);
    for (const frame of this.sortedAiFrames()) this.fuseAiFrame(cloud, frame, stride);
    this.voxelCloud = cloud;
    this.cloudDirty = true;
    this.cloudExportedAt = 0;
    this.rebuildObjects();
  }

  private toRecognizedView(v: ViewSlot): RecognizedView {
    const base = {
      frameIdx: v.frameIdx, aspect: v.aspect, sightings: v.reply?.sightings ?? [],
      knownLensHeight: this.isPan && validLensHeight(this.settings.lensHeightMm),
    };
    if(!this.isPan)return {...base,pose:v.pose,depth:{...v.planarDepth,isMeasured:true}};
    const metric = v.aiFrame && (this.measured ? metricDepthFromRoom(v.aiFrame, this.solution) : partialDepth(v.aiFrame, this.previewScale));
    if (metric) {
      const { width, height } = v.aiFrame!;
      return { ...base, pose: metric.pose, depth: { map: metric.depth, width, height, isMeasured: true } };
    }
    const pose = correctedPose(v.pose, this.measured ? this.solution : {...this.solution,viewScale:this.previewScale});
    // Planar depth describes the default room only
    return { ...base, pose, depth: this.measured ? null : { ...v.planarDepth, isMeasured: false } };
  }

  private targetViews(): TargetPicture[] {
    const viewScale = (recallViewScale() ?? UNKNOWN_CAMERA).scale;
    const recognized = this.views.some((v) => v.reply?.sightings.length);
    const found = this.views.flatMap((v) => {
      const { frameIdx, pose, aspect, aiFrame: depth } = v;
      const sighting = recognized
        ? v.reply?.sightings[0]
        : depth && (v.byDepth ??= findTargetByDepth(depth, pose, aspect, viewScale) ?? undefined);
      return sighting ? [{ frameIdx, pose, aspect, sighting, depth }] : [];
    });
    return pickEvenIndices(found.length, MAX_TARGET_VIEWS).map((i) => found[i]);
  }

  /** Measures the target again whenever another picture of it is ready. */
  private maybeSolveTarget(): void {
    if (!this.isTargetScan || this.solving || this.finishing) return;
    // Depth and recognition of a view come at different times, and each adds something
    const ready = this.views.reduce((n, v) => n + (v.aiFrame ? 1 : 0) + (v.reply?.sightings.length ? 100 : 0), 0);
    if (ready === this.targetPictures) return;
    const gen = this.generation;
    this.solving = true;
    this.targetPictures = ready;
    void this.solveTargetNow().then(() => {
      if (gen !== this.generation) return;
      this.solving = false;
      this.afterBackgroundStep();
    });
  }

  private async solveTargetNow(): Promise<void> {
    const session = this.sessionId;
    const pictures = this.targetViews();
    if (pictures.length === 0) return;
    try {
      const target = await scanTargetInBackground(pictures, recallViewScale() ?? UNKNOWN_CAMERA);
      if (!target || session !== this.sessionId) return;
      this.target = target;
      this.structure = this.target.structure;
      this.objects = [this.target.object];
      this.cloudDirty = true;
    } catch (err) {
      logEvent('warn', 'target_failed', { message: errorText(err) });
    }
  }

  /** Capture the orientation belonging to a frozen picture, never the pose after annotation. */
  public boxPose(timestamp:number):CameraPose | undefined {
    if(!this.isPan || this.isTargetScan || !this.preview)return;
    const pose=this.preview.pose;
    const sensor=this.orientation.at(timestamp);
    if(sensor?.yaw==null || this.yawOrigin===null) return pose;
    const yaw=wrapAngle(sensor.yaw-this.yawOrigin);
    return {...pose,yaw,pitch:sensor.pitch,position:[-.16*Math.sin(yaw),pose.position[1],-.16*Math.cos(yaw)]};
  }

  public storeBox(m:MeasuredBox,pose:CameraPose,item?:FittedObject3D) {
    if(!this.isPan||this.isTargetScan||this.finishing)throw Error('请在原地环拍中测量');
    if(m.reading.check&&Math.abs(m.reading.check.deviationPct)>5)throw Error('复核偏差超过 5%，请重新标点');
    const id=item?.id??('box-'+this.boxLocks.size+'-'+Date.now());
    const sources=this.views.flatMap(v=>(v.reply?.sightings??[]).filter(s=>this.links.get(s)===id));
    const object:FittedObject3D={
      id, name:item?.name??('方体 '+(this.boxLocks.size+1)),category:item?.category??'object',
      rawLabel:'box-measurement',frameFirstSeen:item?.frameFirstSeen??pose.frameIndex,
      confidence:0,position:[0,0,0],rotationY:0,size:m.size,supportSurface:'floor',
      distanceM:Math.hypot(...m.horizontal),observations:item?.observations??1,
      thumbnailUrl:item?.thumbnailUrl,primaryColor:item?.primaryColor,accentColor:item?.accentColor,
      boxReading:m.reading,
    };
    this.boxLocks.set(id,{object,anchor:boxPlacement(m,pose),sources});
    this.rebuildObjects();
    this.emitUpdate();
    return id;
  }

  private rebuildObjects(): void {
    if (this.isTargetScan) return;
    const views = this.views.filter((v) => v.reply).map((v) => this.toRecognizedView(v));
    this.links=new WeakMap();
    this.objects = fuseSightings(views, {
      provisional: this.isPan && !this.measured,
      room: this.solution.box,
      structure: this.structure,
      headingTolerance:
        this.yawOrigin === null ? FLOW_HEADING_TOLERANCE : GYRO_HEADING_TOLERANCE,
      matchBy: this.isPan ? 'bearing' : 'position',
      beforeLayout: (objects) => this.withOwnShapes(objects, views),
    },this.links);
  }

  /** Traced outlines and measured boxes replace what was recognised, so the layout reckons with them. */
  private withOwnShapes(objects: FittedObject3D[], views: RecognizedView[]): FittedObject3D[] {
    for(const view of views)for(const s of view.sightings){
      const shape=this.outlines.get(s);
      if(!shape)continue;
      const obj=objects.find(o=>o.id===this.links.get(s)&&o.rawLabel==='geometry');
      if(!obj||obj.surface)continue;
      obj.surface=shape.surface;
      const k=obj.size[1]/shape.size[1];
      obj.size=[shape.size[0]*k,obj.size[1],shape.size[2]*k];
      obj.rotationY=view.pose.yaw-this.solution.box.rotation;
    }
    // Re-run the room transform, not the dimension fit, when a depth result or
    // late recognition changes the room frame or cluster identifiers.
    for(const [id,lock] of this.boxLocks){
      const aliases=new Set([id,...lock.sources.map(s=>this.links.get(s)).filter((v):v is string=>!!v)]);
      objects=objects.filter(o=>!aliases.has(o.id));
      for(const v of views)for(const s of v.sightings)if(aliases.has(this.links.get(s)??''))this.links.set(s,id);
      objects.push(placeMeasured(lock,this.solution.box));
    }
    return objects;
  }

  /** Continues whatever is left to do after a background result came in. */
  private afterBackgroundStep(): void {
    this.maybeSolveTarget();
    this.pumpRecognition();
    this.pumpDepth();
    this.emitUpdate();
    this.finishSignal?.();
  }

  // The preview can follow the timestamp of each video frame without re-running
  // object recognition or rebuilding the point cloud at the display rate.
  public previewOverlays(captureTime?:number): LiveVlmOverlayItem[] {
    const frame=this.preview;
    if(!frame || !this.objects.length)return [];
    let current=frame;
    if(captureTime!==undefined && this.isPan && this.yawOrigin!==null){
      const sensor=this.orientation.at(captureTime);
      if(sensor?.yaw!=null){
        const yaw=wrapAngle(sensor.yaw-this.yawOrigin);
        current={...frame,pose:{...frame.pose,yaw,pitch:sensor.pitch}};
      }
    }
    return visibleObservations({
      current,views:this.views,objects:this.objects,links:this.links,
      scale:this.isPan?this.previewScale:1,target:this.isTargetScan
    });
  }

  private markYawCoverage(pose:CameraPose,aspect:number):void{
    for(const bin of observedSectors(pose.yaw,pose.fovDeg,aspect,this.previewScale,COVERAGE_BINS))
      this.visitedBins.add(bin);
  }

  private appendTrajectoryPose(pose: CameraPose): void {
    if (this.trajectory.length >= MAX_TRAJECTORY) {
      this.trajectory = this.trajectory.filter((_, i) => i % 2 === 0);
    }
    this.trajectory.push(pose);
    this.exportedPath=undefined;
  }

  private maybeCaptureKeyframe(canvas: HTMLCanvasElement, frameIdx: number): void {
    const turned = Math.abs(wrapAngle(this.yaw - this.lastKeyframeYaw));
    if (this.keyframes.length > 0 && turned < 0.26 && (this.isPan||frameIdx%6!==0)) return;
    this.lastKeyframeYaw = this.yaw;
    if (this.keyframes.length >= MAX_KEYFRAMES) this.keyframes.splice(1, 1);
    this.keyframes.push({ index: frameIdx, dataUrl: canvas.toDataURL('image/jpeg', 0.68), detections: [] });
  }

  private exportCloud(): PointCloudData {
    if (this.target) return this.target.pointCloud;
    const { box } = this.solution;
    const { width, depth } = this.structure;
    return this.voxelCloud.exportTransformed(
      Math.cos(box.rotation),
      Math.sin(box.rotation),
      (box.minX + box.maxX) / 2,
      (box.minZ + box.maxZ) / 2,
      0,
      1,
      this.structure.sizeSource === 'assumed'
        ? { maxHalfW: 9, maxHalfD: 9, maxY: this.topY() }
        : { maxHalfW: width / 2 + 0.25, maxHalfD: depth / 2 + 0.25, maxY: this.topY() }
    );
  }

  private exportTrajectory(): CameraPose[] {
    if (this.isTargetScan) return this.target?.trajectory ?? [];
    const { box } = this.solution;
    if (this.exportedPath && this.lastBox===box)return this.exportedPath;
    this.lastBox=box;
    const cos = Math.cos(box.rotation);
    const sin = Math.sin(box.rotation);
    const limX = this.structure.width / 2 - 0.35;
    const limZ = this.structure.depth / 2 - 0.35;
    return this.exportedPath = this.trajectory.map((p) => {
      const [x, y, z] = p.position;
      return {
        ...p,
        position: [
          clamp(x * cos - z * sin - (box.minX + box.maxX) / 2, -limX, limX),
          y,
          clamp(x * sin + z * cos - (box.minZ + box.maxZ) / 2, -limZ, limZ),
        ],
        yaw: p.yaw - box.rotation,
      };
    });
  }

  private replies(): RecognitionReply[] {
    return this.views.flatMap((v) => (v.reply ? [v.reply] : []));
  }

  private roomType(): string {
    if (this.isTargetScan) return this.target?.object.name ?? '室外物体';
    return mostCommon(this.replies().map((r) => r.roomType)) || '室内房间';
  }

  private depthEngine(): 'ai_depth' | 'dfm_planar' {
    return this.aiFrameCount > 0 ? 'ai_depth' : 'dfm_planar';
  }

  private pipelineLabel(): string {
    if(!this.isPan)return 'SpatialLab · 移动跟踪 · '+scaleNotice;
    if (this.isTargetScan) return '室外物体测量 · 地面与拍摄角度 + AI深度 + 云端识别';
    const depth =
      this.depthEngine() === 'dfm_planar' ? '平面光流DfM' : this.measured ? 'AI深度' : 'AI深度(未能测出尺寸)';
    const cloud = this.settings.vlm.provider === 'builtin' ? '内置云端视觉模型' : '云端 VLM';
    return (this.useCloud || this.cloudUsedUp) && this.replies().length > 0
      ? `实时 ${depth} + 3D体素 + ${cloud}`
      : `实时纯本地 ${depth} + 3D体素建图`;
  }

  /**
   * Snapshot of the scan in progress. Parts that did not change keep their identity, so the
   * viewport only rebuilds what is new.
   */
  public getCurrentScan(): RoomScanResult {
    const now = nowMs();
    if (!this.cloudSnapshot || (this.cloudDirty && now - this.cloudExportedAt >= CLOUD_REFRESH_MS)) {
      this.cloudSnapshot = this.exportCloud();
      this.cloudExportedAt = now;
      this.cloudDirty = false;
    }
    const roomType = this.roomType();
    return {
      id: this.sessionId,
      title: `实时建图 · ${roomType}`,
      createdAt: Date.now(),
      roomType,
      summary: START_SUMMARY,
      pipelineMode: this.pipelineLabel(),
      pointCloud: this.cloudSnapshot,
      trajectory: this.exportTrajectory(),
      structure: this.structure,
      objects: this.objects,
      keyframes: this.keyframes,
    };
  }

  private openWork(): { done: number; total: number } {
    const modelUsable = this.isPan && this.usesModels && !['failed', 'idle'].includes(modelStatus('depth').state);
    const givenUp = this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
    let open = this.depthInFlight ? 1 : 0;
    let total = 0;
    for (const v of this.views) {
      const recognitionOpen = v.state === 'running' || (v.state === 'waiting' && !givenUp && this.canStillRecognize());
      const depthOpen = v.depthState === 'waiting' && modelUsable;
      total++;
      if (recognitionOpen || depthOpen || v.depthState === 'running') open++;
    }
    return { done: Math.max(0, total - open), total: Math.max(total, open) };
  }

  private canStillRecognize(): boolean {
    return this.useCloud || !this.usesModels || !['failed', 'idle'].includes(modelStatus('detector').state);
  }

  /**
   * Ends the scan: works off the pictures that have not been recognised or measured yet (unless
   * `skip` aborts), measures the room with everything collected, and returns the result.
   */
  public async finish(
    title: string,
    onProgress: (p: { done: number; total: number }) => void,
    skip: AbortSignal
  ): Promise<RoomScanResult> {
    const gen = this.generation;
    const startedAt = nowMs();
    this.finishing = true;
    for (const v of this.views) v.retryAt = 0;
    const deadline = nowMs() + FINISH_TIMEOUT_MS;
    while (!skip.aborted && nowMs() < deadline) {
      this.pumpRecognition();
      this.pumpDepth();
      const work = this.openWork();
      if (work.done >= work.total) break;
      onProgress(work);
      // Woken by the next result; the timer covers model loading and retry delays
      await new Promise<void>((resolve) => {
        this.finishSignal = resolve;
        const timer = setTimeout(resolve, 400);
        skip.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
      });
    }
    this.finishSignal = null;
    // A depth result still in the worker would only delay the measurement behind it
    this.generation = gen + 1;

    if (this.isTargetScan) {
      await this.solveTargetNow();
      return this.logFinish(this.buildResult(title), startedAt, skip.aborted);
    }
    const viewScale = this.viewAngle.result();
    if (viewScale) rememberViewScale(viewScale);
    const room = await this.solveRoom(this.sortedAiFrames());
    if (room ?? this.measured) this.applyRoom((room ?? this.measured)!, 1);
    else this.rebuildObjects();
    return this.logFinish(this.buildResult(title), startedAt, skip.aborted);
  }

  private logFinish(result: RoomScanResult, startedAt: number, skipped: boolean): RoomScanResult {
    const { structure, objects, pointCloud } = result;
    // A walk gives a relative scale at best
    const measured = this.isTargetScan ? Boolean(this.target) : this.isPan ? Boolean(this.measured) : undefined;
    const { coveragePct, pendingViews, viewCount } = this.getStats();
    logEvent(measured === false ? 'warn' : 'info', 'scan_finished', {
      ms: Math.round(nowMs() - startedAt),
      skipped,
      frames: this.acceptedFrames,
      views: viewCount,
      unrecognized: pendingViews,
      coverage: coveragePct,
      measured,
      // Otherwise these are only the assumed room
      ...(measured && { width: structure.width, depth: structure.depth, height: structure.height }),
      objects: objects.length,
      overlaps: countFloorOverlaps(objects),
      points: pointCloud.count,
    });
    return result;
  }

  private buildResult(title: string): RoomScanResult {
    const replies = this.replies();
    const pointCloud = this.exportCloud();
    const asked = this.views.length;
    const missing = this.useCloud && replies.length < asked;
    const result: RoomScanResult = {
      id: `scan-${Date.now()}`,
      title,
      createdAt: Date.now(),
      roomType: this.roomType(),
      summary: this.isTargetScan
        ? this.targetSummary()
        : `实时采集 ${this.acceptedFrames} 帧，拟合 ${this.objects.length} 件物体。`,
      pipelineMode: this.pipelineLabel(),
      vlmError: this.cloudUsedUp
        ? `${this.lastError}。${modelStatus('detector').state === 'ready' ? '其余画面由手机本机识别，准确度较低' : '其余画面没有识别'}`
        : missing
        ? describeRecognitionFailure(replies.length, asked, this.lastError ?? '扫描结束时识别结果尚未返回')
        : undefined,
      pointCloud,
      trajectory: this.exportTrajectory(),
      structure: this.structure,
      objects: this.objects,
      keyframes: this.keyframes,
    };
    if (this.isTargetScan) return result;
    const {box}=this.solution;
    const patches=this.isPan ? this.sortedAiFrames().flatMap(frame=>{
      const metric=this.measured ? metricDepthFromRoom(frame,this.solution) : partialDepth(frame,this.previewScale);
      return metric?[{...frame,pose:metric.pose,depthMap:metric.depth}]:[];
    }):this.walkFrames;
    result.surfaces=buildSurfaces(patches,this.structure,box.rotation,(box.minX+box.maxX)/2,(box.minZ+box.maxZ)/2);
    // Saving a partial sweep must not bring back walls via a model's size guess.
    if (this.boxLocks.size || this.aiFrameCount || this.visitedBins.size < COVERAGE_BINS) return result;
    return applyVlmRoomHint(result, averageRoomHint(replies.map((r) => r.roomHint)));
  }

  private targetSummary(): string {
    if (!this.target) return '没有在画面里认出目标。请站远一点，让整个目标和它脚下的地面都拍进画面再试。';
    const { name, size } = this.target.object;
    const seen = this.targetViews().length;
    return `${name}：约宽 ${size[0]} m、深 ${size[2]} m、高 ${size[1]} m，由 ${seen} 个角度的照片算出。`;
  }

  /** Drops everything collected and starts over. */
  public reset(): void {
    this.dispose();
    this.sessionId = `live-${Date.now()}`;
    this.finishing = false;
    this.finishSignal = null;

    this.voxelCloud = new VoxelPointCloud(VOXEL_SIZE_M, MAX_VOXELS);
    this.cloudDirty = false;
    this.cloudSnapshot = null;
    this.depthInFlight = false;
    this.aiFrames.clear();
    this.aiFrameCount = 0;
    this.measured = null;
    this.structure = this.isTargetScan ? createTargetStructure() : createDefaultRoomStructure();
    this.target = null;
    this.targetPictures = 0;
    this.solving = false;
    this.framesAtLastSolve = 0;

    this.views = [];
    this.objects = [];
    this.preview=undefined;
    this.boxLocks.clear();
    this.exportedPath=undefined;
    this.previewScale=recallViewScale()?.scale??1;
    this.recognitionInFlight = 0;
    this.lastRecognitionAt = -Infinity;
    this.consecutiveFailures = 0;
    this.pausedUntil = 0;
    this.lastError = undefined;

    this.trajectory = [];
    this.keyframes = [];
    this.visitedBins.clear();
    this.prevGray = null;
    this.viewAngle = new ViewAngleCalibrator();
    this.viewAnchor = null;
    this.acceptedFrames = 0;
    this.lastAccepted = { yaw: 0, pitch: 0, x: 0, z: 0 };
    this.lastKeyframeYaw = 0;
    this.lastFrameAt = 0;
    this.fps = 0;
    this.turnRateDps = 0;

    this.yaw = 0;
    this.pitch = -0.09;
    this.posX = 0;
    this.posZ = 0;
    this.orientation = new OrientationHistory();
    this.yawOrigin = null;
    this.trackingHint='';
    this.loadModels();
    this.emitUpdate();
  }

  /** How the target sat in the last picture it was looked for in. */
  private targetFrame(): LiveMapperStats['targetFrame'] {
    if (!this.isTargetScan) return undefined;
    const last = this.views.findLast((v) => v.reply);
    if (!last) return undefined;
    const box = last.reply!.sightings[0]?.box;
    if (!box) return 'missing';
    const cut = box.x < 0.02 || box.y < 0.02 || box.x + box.w > 0.98 || box.y + box.h > 0.98;
    return cut ? 'cut' : 'whole';
  }

  private vlmStatus(): LiveMapperStats['vlmStatus'] {
    if (this.cloudUsedUp) return 'used_up';
    if (this.recognitionInFlight > 0) return 'analyzing';
    if (this.consecutiveFailures > 0) return 'error';
    return this.replies().length > 0 ? 'ready' : 'idle';
  }

  private getStats(): LiveMapperStats {
    return {
      trackingHint:this.trackingHint,
      frameCount: this.acceptedFrames,
      pointCount: this.cloudSnapshot?.count ?? 0,
      objectCount: this.objects.length,
      vlmCalls: this.replies().length,
      vlmStatus: this.vlmStatus(),
      vlmLastError: this.lastError,
      yawDeg: Math.round((this.yaw / DEG + 360) % 360),
      pitchDeg: Math.round(this.pitch / DEG),
      coveredSectors: !this.isTargetScan&&this.isPan?[...this.visitedBins]:undefined,
      coveragePct: this.isTargetScan
        ? Math.min(100, Math.round(((this.target?.orbit ?? 0) / (Math.PI * 1.7)) * 100))
        : Math.min(100, Math.round((this.visitedBins.size / COVERAGE_BINS) * 100)),
      targetFrame: this.targetFrame(),
      fps: Number(this.fps.toFixed(1)),
      depthEngine: this.depthEngine(),
      detector: !this.useCloud && this.usesModels ? modelStatus('detector') : undefined,
      depthModel: this.usesModels ? modelStatus('depth') : { state: 'idle', progress: 0 },
      viewCount: this.views.length,
      pendingViews: this.views.filter((v) => v.state === 'waiting' || v.state === 'running').length,
      turningTooFast: this.turnRateDps > FAST_TURN_DPS,
    };
  }

  private emitUpdate(): void {
    this.onUpdate({ scan: this.getCurrentScan(), stats: this.getStats(), overlays: this.previewOverlays() });
  }
}
