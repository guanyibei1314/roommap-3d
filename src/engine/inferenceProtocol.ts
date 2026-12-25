import type { DepthFrame, RoomSolution, ViewScaleHint } from './roomSolver';
import type { TargetSolution, TargetView } from './targetSolver';

export interface ImagePayload {
  /** RGBA, row-major. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface DepthOutput {
  /** One over the distance in metres (higher = closer), up to a factor the room solver finds. */
  data: Float32Array;
  width: number;
  height: number;
}

export interface RawDetection {
  label: string;
  score: number;
  /** Normalised to the image size. */
  box: { xmin: number; ymin: number; xmax: number; ymax: number };
}

export type ModelKind = 'depth' | 'detector';

/** Short side of the depth network input. 308 measures rooms as well as 518 at a quarter of the cost. */
export const DEPTH_INPUT_SHORT_SIDE = 308;
/** The network works on 14-pixel patches. */
export const DEPTH_PATCH = 14;

export interface InferenceTasks {
  load: { request: { kind: ModelKind; hosts: string[] }; response: null };
  depth: { request: { image: ImagePayload }; response: DepthOutput };
  detect: { request: { image: ImagePayload; threshold: number }; response: RawDetection[] };
  solveTarget: { request: { views: TargetView[]; camera: ViewScaleHint }; response: TargetSolution | null };
  solve: { request: { frames: DepthFrame[]; camera?: ViewScaleHint }; response: RoomSolution | null };
}

export type InferenceTask = keyof InferenceTasks;

export type InferenceRequest = {
  [T in InferenceTask]: { id: number; task: T; payload: InferenceTasks[T]['request'] };
}[InferenceTask];

export type InferenceReply =
  | { id: number; result: unknown }
  | { id: number; error: string }
  | { id: number; progress: number };
