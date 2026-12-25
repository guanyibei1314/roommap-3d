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
  | 'small_item';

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
}

export interface CameraPose {
  frameIndex: number;
  timestamp: number;
  position: [number, number, number]; // world meters [x, y, z]
  yaw: number; // radians, 0 looks along -Z
  pitch: number; // radians
  fovDeg: number;
}

export interface RawKeyframe {
  index: number;
  timestamp: number;
  width: number;
  height: number;
  dataUrl: string;
  gyroYaw?: number;
  gyroPitch?: number;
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
}

export type ObjectPlacement = 'against_wall' | 'corner' | 'center' | 'on_surface' | 'on_wall';

/**
 * Compact scanned 3D local voxel cell belonging to an object,
 * stored relative to the object's bottom-center local frame (`[dx, dy, dz, r, g, b]`).
 */
export type ObjectVoxelPoint = [number, number, number, number, number, number];

export interface FittedObject3D {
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
  observations?: number; // number of independent frames confirming this object
  confirmed?: boolean; // true once multi-frame or high-confidence verified
  voxelPoints?: ObjectVoxelPoint[]; // real scanned 3D shape voxels in local object frame
}

export interface ScanKeyframeSummary {
  index: number;
  dataUrl: string;
  detections: Detection2D[];
  depthPreviewUrl?: string;
}

export interface RoomScanResult {
  id: string;
  title: string;
  createdAt: number;
  isDemo?: boolean;
  roomType: string;
  summary: string;
  pipelineMode: string;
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
  mode: 'ai_hybrid' | 'dfm_fast';
  scanMotion: 'pan360' | 'walk';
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
  id?: string;
  name: string;
  category: ObjectCategory;
  x: number; // 0..1 left
  y: number; // 0..1 top
  w: number; // 0..1 width
  h: number; // 0..1 height
  confidence?: number;
  distanceM?: number;
  confirmed?: boolean;
  tracked?: boolean; // true when projected live at high FPS from 3D map
  note?: string;
}

export interface LiveMapperStats {
  frameCount: number;
  pointCount: number;
  objectCount: number;
  vlmCalls: number;
  vlmStatus: 'idle' | 'analyzing' | 'ready' | 'error';
  vlmLastError?: string;
  vlmLatencyMs?: number;
  yawDeg: number;
  pitchDeg: number;
  coveragePct: number; // 0..100 estimated horizontal angular coverage
  fps: number;
  depthEngine?: 'ai_depth' | 'dfm_planar';
}

export interface LiveMapperUpdate {
  scan: RoomScanResult;
  stats: LiveMapperStats;
  overlays: LiveVlmOverlayItem[];
}
