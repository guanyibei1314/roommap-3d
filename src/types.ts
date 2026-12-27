export type ObjectCategory =
  | 'bed'
  | 'desk'
  | 'table'
  | 'nightstand'
  | 'chair'
  | 'sofa'
  | 'wardrobe'
  | 'cabinet'
  | 'shelf'
  | 'tv'
  | 'monitor'
  | 'laptop'
  | 'lamp'
  | 'plant'
  | 'ac'
  | 'fridge'
  | 'washer'
  | 'appliance'
  | 'trash_bin'
  | 'luggage'
  | 'fan'
  | 'door'
  | 'window'
  | 'small_item'
  // Outdoor scans of a single thing
  | 'building'
  | 'vehicle'
  | 'object';

export interface BoundingBox2D {
  x: number; // normalized [0, 1] left
  y: number; // normalized [0, 1] top
  w: number; // normalized [0, 1] width
  h: number; // normalized [0, 1] height
}

export interface Detection2D {
  id: string;
  label: string;
  zhName: string;
  category: ObjectCategory;
  score: number;
  box: BoundingBox2D;
  cropDataUrl?: string;
  primaryColor?: string;
  accentColor?: string;
}

export interface CameraPose {
  rotation?: number[]; // OpenCV world-to-camera when visual tracking is available
  frameIndex: number;
  timestamp: number;
  position: [number, number, number]; // world meters [x, y, z]
  yaw: number; // radians, 0 looks along -Z
  pitch: number; // radians
  fovDeg: number;
}

export interface Surface {
  positions: Float32Array;
  colors: Float32Array; // RGB in sRGB, 0..1
  indices: Uint32Array;
  source: 'feature' | 'silhouette' | 'depth' | 'multiview';
  views: number;
  uv?: Float32Array;
  texture?: string; // local JPEG data URL
}

export interface TrackedView {
  position: [number, number, number];
  yaw: number;
  pitch: number;
  rotation: number[];
  samples: number[][]; // u, v, depth in the current camera
  landmarks?: number[][]; // x, y, z in CV world space and sRGB, transient during capture
}

export interface RawKeyframe {
  tracked?: TrackedView;
  index: number;
  timestamp: number;
  width: number;
  height: number;
  dataUrl: string;
  gyroYaw?: number;
  gyroPitch?: number;
  panDirection?: 1 | -1; // measured sweep direction, +1 = turning left (counter-clockwise)
}

export interface PointCloudData {
  positions: Float32Array; // [x, y, z, ...]
  colors: Float32Array; // [r, g, b, ...] in [0, 1]
  frameIndices: Uint16Array; // frame index per point for replay
  count: number;
}

export interface RoomWall {
  id: string;
  start: [number, number]; // [x, z]
  end: [number, number]; // [x, z]
  height: number;
  thickness: number;
}

export interface RoomStructure {
  width: number; // meters along X
  depth: number; // meters along Z
  height: number; // meters along Y
  floorY: number;
  center: [number, number];
  rotationY: number;
  walls: RoomWall[];
  /** 'object' = the size is that of a single thing scanned from outside, not of a room. */
  kind?: 'room' | 'object';
  /** Where width/depth come from. Missing on scans saved by older versions. */
  sizeSource?: 'design' | 'silhouette' | 'tracking' | 'reference' | 'depth' | 'vlm' | 'assumed' | 'user';
  /** A reference length can scale furniture without establishing a room perimeter. */
  boundsUnknown?: boolean;
  sizeErrorPct?: number; // expected width/depth error for sizeSource 'depth'
  heightMeasured?: boolean;
  /** False if an object was only seen from one side, so that its depth is a guess. */
  depthObserved?: boolean;
}

export type ObjectPlacement = 'against_wall' | 'corner' | 'center' | 'on_surface' | 'on_wall';

export interface FittedObject3D {
  part?: import('./spatial/part').Part;
  observations?: number;
  edited?: boolean;
  boxReading?: import('./engine/boxMeasure').Reading;
  manualPoint?:boolean; // User-selected contact point, no inferred dimensions
  surface?: Surface; // normalized object coordinates, bottom centre at the origin
  id: string;
  name: string;
  rawLabel: string;
  category: ObjectCategory;
  confidence: number;
  position: [number, number, number]; // bottom-center [x, y, z]
  size: [number, number, number]; // [width, height, depth]
  rotationY: number;
  frameFirstSeen: number;
  thumbnailUrl?: string;
  note?: string;
  supportSurface: 'floor' | 'tabletop' | 'wall';
  placement?: ObjectPlacement;
  distanceM?: number;
  primaryColor?: string; // sampled real dominant surface hex color e.g. "#8b6946"
  accentColor?: string; // sampled secondary surface hex color
}

export interface ScanKeyframeSummary {
  index: number;
  dataUrl: string;
  detections: Detection2D[];
  depthPreviewUrl?: string;
}

export interface RoomScanResult {
  paper?: import('./spatial/paper').PaperReading;
  scaleReport?: {factor:number; samples:{name:string;observed:number;known:number;verify:boolean;error:number}[]};
  surfaces?: Surface[]; // in the same world frame as the point cloud
  id: string;
  title: string;
  createdAt: number;
  isDemo?: boolean;
  roomType: string;
  summary: string;
  pipelineMode: string;
  vlmError?: string; // set when cloud recognition was requested but never succeeded
  pointCloud: PointCloudData;
  trajectory: CameraPose[];
  structure: RoomStructure;
  objects: FittedObject3D[];
  keyframes: ScanKeyframeSummary[];
}

export interface VlmConfig {
  enabled: boolean;
  provider: 'builtin' | 'gemini' | 'openai';
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface ScanSettings {
  /** Actual lens centre above the floor during a stationary sweep, in mm. */
  lensHeightMm?: number;
  mode: 'ai_hybrid' | 'dfm_fast';
  scanMotion: 'pan360' | 'walk';
  /** What a live scan is about: the room around the user, or one thing outdoors. */
  liveTarget: 'room' | 'object';
  keyframeCount: number;
  mirror: 'auto' | 'hf-mirror' | 'huggingface';
  vlm: VlmConfig;
}

export interface PipelineProgress {
  stage:
    | 'extracting'
    | 'loading_models'
    | 'depth_and_detect'
    | 'vlm_refine'
    | 'fitting'
    | 'done';
  percent: number;
  message: string;
  currentFrameUrl?: string;
  currentDepthUrl?: string;
  currentDetections?: Detection2D[];
}

export interface LiveVlmOverlayItem {
  objectId?:string;
  confidence?:number;
  name: string;
  category: ObjectCategory;
  x: number; // 0..1 left
  y: number; // 0..1 top
  w: number; // 0..1 width
  h: number; // 0..1 height
  note?: string;
}

export interface LiveMapperStats {
  detector?: {state:"idle"|"loading"|"ready"|"failed";progress:number};
  trackingHint?:string;
  frameCount: number;
  pointCount: number;
  objectCount: number;
  vlmCalls: number;
  /** `used_up`: no cloud allowance left today, objects are recognised on the phone. */
  vlmStatus: 'idle' | 'analyzing' | 'ready' | 'error' | 'used_up';
  vlmLastError?: string;
  yawDeg: number;
  pitchDeg: number;
  coveredSectors?:number[];
  coveragePct: number; // 0..100 estimated horizontal angular coverage
  fps: number;
  depthEngine?: 'ai_depth' | 'dfm_planar';
  depthModel: { state: 'idle' | 'loading' | 'ready' | 'failed'; progress: number };
  /** Directions sent for recognition so far, and how many of them still await an answer. */
  viewCount: number;
  pendingViews: number;
  /** Object scans: whether the target fits into the picture. */
  targetFrame?: 'whole' | 'cut' | 'missing';
  /** Too fast for sharp pictures. */
  turningTooFast: boolean;
}

export interface LiveMapperUpdate {
  scan: RoomScanResult;
  stats: LiveMapperStats;
  overlays: LiveVlmOverlayItem[];
}
