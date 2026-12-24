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

/** Tells the user where the displayed room size comes from. `null` for the built-in demo. */
export function describeRoomSize(
  structure: RoomStructure,
  isDemo: boolean | undefined
): RoomSizeStatus | null {
  if (isDemo) return null;
  switch (structure.sizeSource) {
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

export type ResizableScan = Pick<
  RoomScanResult,
  'structure' | 'pointCloud' | 'trajectory' | 'objects'
>;
