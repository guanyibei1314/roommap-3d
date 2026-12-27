import type { RoomScanResult, RoomStructure } from '../types';

export const MIN_ROOM_SIDE_M = 1;
export const MAX_ROOM_SIDE_M = 20;
export const MIN_ROOM_HEIGHT_M = 1.8;
export const MAX_ROOM_HEIGHT_M = 8;

export interface RoomSizeStatus {
  label: string;
  /** Nothing about this size comes from the actual room. */
  unmeasured: boolean;
  /** The user should check the size before relying on it. */
  warn: boolean;
}

const UNRELIABLE_ERROR_PCT = 35;

/** An internal fallback box is useful for the solver, never as measured architecture. */
export function hasUnknownBounds({structure, isDemo}: Pick<RoomScanResult, 'structure' | 'isDemo'>) {
  return !isDemo && structure.kind !== 'object' &&
    (structure.sizeSource === 'assumed' || structure.boundsUnknown === true);
}

/** Tells the user where the displayed room size comes from. `null` for the built-in demo. */
export function describeRoomSize(
  structure: RoomStructure,
  isDemo: boolean | undefined
): RoomSizeStatus | null {
  if (isDemo||structure.sizeSource==='design') return null;
  if (hasUnknownBounds({structure, isDemo})) return {
    label: structure.sizeSource === 'reference' ? '比例已标定，房间边界仍未知' : '未测出房间边界，可填写实测尺寸',
    unmeasured: true, warn: true,
  };
  if(structure.sizeSource==='reference')return {label:'已按参考长度等比缩放',unmeasured:false,warn:false};
  if (structure.kind === 'object' && structure.sizeSource !== 'user') {
    if (structure.sizeSource === 'silhouette' && structure.depthObserved===false) return {label:'单面拟合 · 高度取输入值，背面未测量', unmeasured:true, warn:true};
    if (structure.sizeSource === 'silhouette') return { label:'高度由用户输入，宽深按轮廓推算', unmeasured:true, warn:true };
    if (structure.sizeSource !== 'depth') {
      return { label: '还没有测出目标的尺寸', unmeasured: true, warn: true };
    }
    const errorPct = structure.sizeErrorPct ?? 25;
    return {
      label:
        `按地面和拍摄角度估算，误差约 ±${errorPct}%` +
        (structure.depthObserved ? '' : '；只拍到一面，深度是猜的，绕着走才能测出'),
      unmeasured: false,
      warn: errorPct >= 25 || !structure.depthObserved,
    };
  }
  switch (structure.sizeSource) {
    case 'tracking':
      return {label:'跟踪范围 · 初始深度按 2 m 估算，需标定',unmeasured:true,warn:true};
    case 'user':
      return { label: '已按你输入的实际尺寸校准', unmeasured: false, warn: false };
    case 'depth': {
      const errorPct = structure.sizeErrorPct ?? 15;
      const warn = errorPct >= UNRELIABLE_ERROR_PCT;
      return {
        label:
          (warn
            ? 'AI 深度估算，但画面信息不足、结果不可靠，建议校准'
            : `AI 深度估算，长宽误差约 ±${errorPct}%`) +
          (structure.heightMeasured ? '' : '；层高未测到，为默认值'),
        unmeasured: false,
        warn,
      };
    }
    case 'vlm':
      return { label: '尺寸由云端模型目测，并非测量结果', unmeasured: true, warn: true };
    case 'assumed':
      return { label: '未能测量尺寸，当前为默认值', unmeasured: true, warn: true };
    default:
      return { label: '旧版本记录，尺寸未经核实', unmeasured: true, warn: true };
  }
}

export function parseRoomDimension(text: string, min: number, max: number): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}

/** Sizes the user may enter: rooms have a sensible range, other things can be of any size. */
export function sizeLimits(structure: RoomStructure): { side: [number, number]; height: [number, number] } {
  return structure.kind === 'object'
    ? { side: [0.01, 200], height: [0.01, 200] }
    : { side: [MIN_ROOM_SIDE_M, MAX_ROOM_SIDE_M], height: [MIN_ROOM_HEIGHT_M, MAX_ROOM_HEIGHT_M] };
}

export type ResizableScan = Pick<
  RoomScanResult,
  'structure' | 'pointCloud' | 'trajectory' | 'objects' | 'surfaces'
>;
