import React, { useState } from 'react';
import { Ruler } from 'lucide-react';
import {
  MAX_ROOM_HEIGHT_M,
  MAX_ROOM_SIDE_M,
  MIN_ROOM_HEIGHT_M,
  MIN_ROOM_SIDE_M,
  describeRoomSize,
  parseRoomDimension,
} from '../engine/roomSize';
import type { RoomScanResult } from '../types';

interface RoomSizeEditorProps {
  scan: RoomScanResult;
  onCalibrate: (size: { width: number; depth: number; height: number }) => void;
}

/** Shows where the room size comes from and lets the user replace it with tape-measured values. */
export function RoomSizeEditor({ scan, onCalibrate }: RoomSizeEditorProps) {
  const { structure } = scan;
  const status = describeRoomSize(structure, scan.isDemo);
  const [draft, setDraft] = useState<{ width: string; depth: string; height: string } | null>(null);
  if (!status) return null;

  const width = draft && parseRoomDimension(draft.width, MIN_ROOM_SIDE_M, MAX_ROOM_SIDE_M);
  const depth = draft && parseRoomDimension(draft.depth, MIN_ROOM_SIDE_M, MAX_ROOM_SIDE_M);
  const height = draft && parseRoomDimension(draft.height, MIN_ROOM_HEIGHT_M, MAX_ROOM_HEIGHT_M);
  const valid = Boolean(width && depth && height);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!width || !depth || !height) return;
    onCalibrate({ width, depth, height });
    setDraft(null);
  };

  return (
    <div className="room-size">
      <div className={`room-size-status ${status.warn ? 'warn' : ''}`}>
        <span>{status.label}</span>
        {!draft && (
          <button
            type="button"
            className="btn-export"
            onClick={() =>
              setDraft({
                width: String(structure.width),
                depth: String(structure.depth),
                height: String(structure.height),
              })
            }
          >
            <Ruler size={12} /> 校准尺寸
          </button>
        )}
      </div>
      {draft && (
        <form className="room-size-form" onSubmit={submit}>
          {(
            [
              ['width', '宽'],
              ['depth', '深'],
              ['height', '高'],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                type="text"
                inputMode="decimal"
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
              m
            </label>
          ))}
          <div className="room-size-actions">
            <button type="submit" className="btn-export" disabled={!valid}>
              应用
            </button>
            <button type="button" className="btn-export" onClick={() => setDraft(null)}>
              取消
            </button>
          </div>
          {!valid && (
            <div className="room-size-hint">
              宽和深需在 {MIN_ROOM_SIDE_M}–{MAX_ROOM_SIDE_M} m，高需在 {MIN_ROOM_HEIGHT_M}–
              {MAX_ROOM_HEIGHT_M} m
            </div>
          )}
        </form>
      )}
    </div>
  );
}
