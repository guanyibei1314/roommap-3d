import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Maximize, Minimize, ArrowUpRight, Scan, ScanEye } from 'lucide-react';
import type { LiveMapperStats, LiveVlmOverlayItem, FittedObject3D } from '../types';
import type { LiveRoomMapper } from '../engine/liveMapper';

// Keep high-rate camera tracking out of the WebGL and inspector render paths.
type Props = {
  stream: React.RefObject<HTMLVideoElement | null>;
  mapper: React.RefObject<LiveRoomMapper | null>;
  items: LiveVlmOverlayItem[];
  selected: string | null;
  choose: (id: string) => void;
  delay: number;
};
export function TrackingBoxes({ stream, mapper, items, selected, choose, delay }: Props) {
  const [projected, setProjected] = useState<LiveVlmOverlayItem[] | null>(null);
  useEffect(() => {
    const el = stream.current;
    if (!el?.requestVideoFrameCallback) return;
    let frame = 0,
      then = -Infinity,
      previous = '';
    const follow: VideoFrameRequestCallback = (now, meta) => {
      frame = el.requestVideoFrameCallback(follow);
      if (now - then < 37 || document.hidden) return;
      then = now;
      const boxes = mapper.current?.previewOverlays(meta.captureTime ?? meta.presentationTime - delay) ?? [];
      const signature = boxes
        .map((b) =>
          [b.objectId, b.name, b.confidence, ...[b.x, b.y, b.w, b.h].map((t) => Math.round(t * 650))].join(
            '/',
          ),
        )
        .join(',');
      if (previous !== (signature || 'empty')) {
        previous = signature || 'empty';
        setProjected(boxes);
      }
    };
    frame = el.requestVideoFrameCallback(follow);
    return () => el.cancelVideoFrameCallback(frame);
  }, [stream, mapper, delay]);
  // Large regions go underneath smaller ones so a small object on a desk remains selectable.
  const boxes = [...(projected ?? items)].sort((a, b) => b.w * b.h - a.w * a.h);
  const used: { x: number; y: number }[] = [];
  const labels = new Map<string, boolean>();
  for (const b of [...boxes].sort(
    (a, b) => Number(b.objectId === selected) - Number(a.objectId === selected),
  )) {
    const x = b.x > 0.66 ? Math.max(0, b.x + b.w - 0.28) : b.x,
      y = b.y;
    if (!used.some((r) => Math.abs(r.x - x) < 0.34 && Math.abs(r.y - y) < 0.11)) {
      used.push({ x, y });
      labels.set(b.objectId!, true);
    }
  }
  return (
    <>
      {boxes.map((b) => (
        <button
          key={b.objectId}
          type="button"
          aria-label={'定位' + b.name}
          aria-pressed={selected === b.objectId}
          onClick={() => choose(b.objectId!)}
          className="live-det-box tracking-box"
          style={{
            left: b.x * 100 + '%',
            top: b.y * 100 + '%',
            width: b.w * 100 + '%',
            height: b.h * 100 + '%',
          }}
        >
          {labels.get(b.objectId!) && (
            <span className={'box-tag' + (b.x > 0.66 ? ' at-edge' : '')}>{b.name}</span>
          )}
        </button>
      ))}
    </>
  );
}

export function ViewGuide({
  stats,
  enlarged,
  toggle,
  boxes,
  showBoxes,
  room,
  aspect,
}: {
  aspect: number;
  stats: LiveMapperStats;
  enlarged: boolean;
  toggle: () => void;
  boxes: boolean;
  showBoxes: () => void;
  room: boolean;
}) {
  const guide = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const pane = guide.current?.parentElement;
    if (!pane) return;
    // Put controls in a separate strip when there is no letterbox to hold them.
    const resize = () =>
      pane.toggleAttribute('data-docked', pane.clientWidth - pane.clientHeight * aspect < 150);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(pane);
    return () => {
      observer.disconnect();
      pane.removeAttribute('data-docked');
    };
  }, [aspect]);
  const visited = new Set(stats.coveredSectors);
  const zoom = enlarged ? '还原取景' : '放大取景';
  const mark = boxes ? '隐藏识别框' : '显示识别框';
  return (
    <div ref={guide} className="view-guide">
      <div className="live-compass-badge">
        {room && (
          <svg
            className="sector-dial"
            viewBox="-32 -32 64 64"
            role="img"
            aria-label={'方向覆盖 ' + stats.coveragePct + '%'}
          >
            {Array.from({ length: 24 }, (_, i) => (
              <path
                key={i}
                d="M0 -29v5"
                transform={'rotate(' + -(i + 0.5) * 15 + ')'}
                stroke={visited.has(i) ? '#51efd0' : '#52627c'}
                strokeWidth="4"
                strokeLinecap="round"
              />
            ))}
            <path d="M0 -21L-5 -14L0 -16L5 -14Z" fill="#fff" transform={'rotate(' + -stats.yawDeg + ')'} />
            <text textAnchor="middle" fill="#effaff" y={4} fontSize="11" fontWeight="650">
              {stats.coveragePct}%
            </text>
          </svg>
        )}
        <span>朝向 {stats.yawDeg}°</span>
        <span>俯仰 {stats.pitchDeg}°</span>
      </div>
      <div className="camera-controls">
        <button onClick={toggle} aria-label={zoom} title={zoom} aria-pressed={enlarged}>
          {enlarged ? <Minimize size={17} /> : <Maximize size={17} />}
        </button>
        <button onClick={showBoxes} aria-label={mark} title={mark} aria-pressed={boxes}>
          {boxes ? <ScanEye size={18} /> : <Scan size={18} />}
        </button>
      </div>
    </div>
  );
}

export function EvidenceData({
  item,
  mode,
  inspect,
}: {
  item: FittedObject3D | null;
  mode: string;
  inspect: () => void;
}) {
  if (!item)
    return (
      <div className="evidence-data pending">
        {mode === 'split' ? '拖动分界线，对照点云与实体' : '正在建图 · 等待物体识别'}
      </div>
    );
  const [w, h, d] = item.size;
  const size = [w, d, h].map((v) => Math.round(v * 1000)).join(' × ');
  return (
    <button className="evidence-data" onClick={inspect} aria-label={'查看' + item.name + '的 CAD 参数'}>
      {item.thumbnailUrl && <img src={item.thumbnailUrl} alt="" />}
      <span>
        <strong>{item.name}</strong>
        <small>{item.observations ?? 1} 次观测</small>
      </span>
      <span>
        <strong>{size}</strong>
        <small>{item.boxReading?'双面测量':'估算'}宽 × 深 × 高 · mm</small>
      </span>
      <ArrowUpRight size={15} />
    </button>
  );
}
