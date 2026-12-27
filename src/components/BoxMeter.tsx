import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronUp, ChevronDown, Check, ScanLine, Undo2, X } from 'lucide-react';
import { fitBox, measureBox, type Pixel, type Basis, type MeasuredBox } from '../engine/boxMeasure';
import type { CameraPose, FittedObject3D } from '../types';
import { boxEdges as edges, snapBoxEdges } from '../engine/boxEdges';
import './boxMeter.css';

export type BoxCapture = {
  width: number;
  height: number;
  image: string;
  pixels: () => ImageData;
  pose: CameraPose;
  items: FittedObject3D[];
  selected?: string;
  resume: boolean;
};
type Props = {
  shot: BoxCapture;
  lensHeight?: number;
  cancel: () => void;
  apply: (m: MeasuredBox, item?: FittedObject3D) => void;
};
const labels = { camera: '镜头离地高', width: '物体宽度', depth: '物体深度', height: '物体高度' };
const steps = ['左下角', '中下近角', '右下角', '左上角', '中上近角', '右上角'];
const sketch: Pixel[] = [
  [11, 51],
  [52, 66],
  [85, 46],
  [11, 13],
  [52, 24],
  [85, 9],
];
const axes = Object.keys(labels) as Basis[];

const delta: Pixel[] = [
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, 0],
];

function Diagram({ step }: { step: number }) {
  return (
    <svg className="corner-guide" viewBox="0 0 97 78" aria-hidden="true">
      <path d="M11 51V13L52 24V66Z" fill="#3e83fd40" />
      <path d="M52 24L85 9V46L52 66Z" fill="#33e0cf12" />
      <path d="M11 51V13L52 24L85 9V46L52 66Z M52 24V66" stroke="#7bb1e6" strokeWidth="1.2" fill="none" />
      {sketch.map(([x, y], i) => (
        <g key={i}>
          <circle
            cx={x}
            cy={y}
            r={i === step ? 9 : 7}
            fill={i === step ? '#6dffda' : i < step ? '#4186ed' : '#203858'}
            stroke="#92b5dc"
          />
          <text
            x={x}
            y={y + 3.7}
            textAnchor="middle"
            fontWeight="700"
            fontSize={11}
            fill={i === step ? '#093e44' : 'white'}
          >
            {i + 1}
          </text>
        </g>
      ))}
    </svg>
  );
}

export function BoxMeter({ shot, lensHeight, cancel, apply }: Props) {
  const { width, height, image } = shot;
  const dialog = useRef<HTMLDialogElement>(null);
  const drag = useRef<{ index: number; id: number; dx: number; dy: number } | null>(null);
  const [moving, move] = useState(false);
  const [points, setPoints] = useState<Pixel[]>([]);
  const [index, focus] = useState(0);
  const [itemId, choose] = useState(shot.selected ?? '');
  const [left, setLeft] = useState(true);
  const [axis, basis] = useState<Basis>('camera');
  const [length, setLength] = useState(lensHeight ? String(lensHeight) : '');
  const [second, verify] = useState<Basis | ''>('');
  const [test, record] = useState('');
  const [stage, review] = useState(false);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const chosen = shot.items.find((o) => o.id === itemId);
  const result = useMemo(() => {
    if (points.length !== 6 || moving) return;
    try {
      return fitBox(points, shot);
    } catch (error) {
      return String((error as Error).message);
    }
  }, [points, moving, shot]);
  const fit = result && typeof result !== 'string' ? result : undefined;
  let measured: MeasuredBox | undefined,
    error = typeof result === 'string' ? result : '';
  if (fit && length)
    try {
      measured = measureBox(
        fit,
        left ? 'left' : 'right',
        { axis, mm: Number(length) },
        second ? { axis: second, mm: Number(test) } : undefined,
      );
      if (measured.reading.check && Math.abs(measured.reading.check.deviationPct) > 5)
        error = '复核偏差超过 5%，请检查基准、正面或角点';
    } catch (err) {
      error = (err as Error).message;
    }
  const [original, setOriginal] = useState<Pixel[]>();
  const [snapNote, note] = useState('');
  const resetSnap = () => {
    setOriginal(undefined);
    note('');
  };
  const snap = () => {
    if (original) {
      setPoints(original);
      resetSnap();
      return;
    }
    try {
      const refined = snapBoxEdges(points, shot.pixels());
      setOriginal(points);
      setPoints(refined);
      note('已沿图像边缘调整，请核对贴合情况');
    } catch (err) {
      note((err as Error).message);
    }
  };
  const place = (i: number, x: number, y: number) => {
    resetSnap();
    const next: Pixel = [Math.max(0, Math.min(x, width)), Math.max(0, Math.min(y, height))];
    setPoints((prev) => {
      const copy = prev.slice();
      copy[i] = next;
      return copy;
    });
  };
  const adjust = ([x, y]: Pixel) => {
    if (points[index]) place(index, points[index][0] + x, points[index][1] + y);
  };
  const input = (e: React.PointerEvent<HTMLDivElement>, start = false) => {
    if (!e.isPrimary || stage || (!start && drag.current?.id !== e.pointerId)) return;
    const el = e.currentTarget,
      b = el.getBoundingClientRect();
    const x = ((e.clientX - b.left) * width) / b.width,
      y = ((e.clientY - b.top) * height) / b.height;
    if (start) {
      el.setPointerCapture(e.pointerId);
      let nearest = -1,
        dist = 18;
      points.forEach(([u, v], i) => {
        const d = (Math.hypot(x - u, y - v) * b.width) / width;
        if (d < dist) {
          dist = d;
          nearest = i;
        }
      });
      const i = nearest !== -1 ? nearest : points.length === 6 ? index : points.length;
      const old = points[nearest];
      drag.current = { id: e.pointerId, index: i, dx: old ? old[0] - x : 0, dy: old ? old[1] - y : 0 };
      focus(i);
      move(true);
    }
    const touch = drag.current;
    if (touch) place(touch.index, x + touch.dx, y + touch.dy);
  };
  const finish = () => {
    drag.current = null;
    move(false);
  };
  const count = points.length;
  const selected = points[index];
  const step = count < 6 ? count : index;
  const [w, h, d] = measured?.size ?? [0, 0, 0];
  const handleKey = (e: React.KeyboardEvent) => {
    if (stage) return;
    const k = ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'].indexOf(e.key);
    if (k >= 0) {
      e.preventDefault();
      adjust(delta[k]);
    }
  };
  return (
    <dialog
      className="box-meter"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      aria-label="双面测量"
      onKeyDown={handleKey}
    >
      <div className="box-shell">
        <header>
          <button aria-label="退出测量" onClick={cancel}>
            <X size={18} />
          </button>
          <strong>
            <ScanLine size={18} />
            双面测量
          </strong>
          <span>{stage ? '02 / 02' : '01 / 02'}</span>
        </header>
        {!stage && (
          <div className="box-intro">
            <Diagram step={step} />
            <div>
              <b>{count < 6 ? step + 1 + ' / 6　点' + steps[step] : '已标六角 · 拖动可修正'}</b>
              <p>
                {count === 0
                  ? '适合落地柜、电器和纸箱。斜拍两个面，先下后上，每排从左到右。'
                  : count < 6
                    ? '中间的竖边离你最近。按住看放大镜，松手定位。'
                    : '可尝试贴边，或按方向键逐像素微调。'}
              </p>
            </div>
          </div>
        )}
        <section className="metric-view">
          <div
            className="box-photo"
            style={{
              width: 'min(100cqw, ' + (width / height) * 100 + 'cqh)',
              aspectRatio: width + '/' + height,
            }}
            onPointerDown={(e) => input(e, true)}
            onPointerMove={(e) => input(e)}
            onPointerUp={finish}
            onPointerCancel={finish}
            onLostPointerCapture={finish}
          >
            <img src={image} draggable={false} alt="测量画面" />
            <svg viewBox={'0 0 ' + width + ' ' + height} aria-hidden="true">
              {fit &&
                [0, 1].map((k) => (
                  <polygon
                    key={k}
                    fill={left === (k === 0) ? '#408bff3b' : '#39e9cc29'}
                    points={[k, k + 1, k + 4, k + 3].map((i) => fit.fitted[i].join(',')).join(' ')}
                  />
                ))}
              {edges.map(
                ([a, b]) =>
                  points[a] &&
                  points[b] && (
                    <line
                      key={a + '-' + b}
                      x1={points[a][0]}
                      y1={points[a][1]}
                      x2={points[b][0]}
                      y2={points[b][1]}
                      vectorEffect="non-scaling-stroke"
                      stroke={a === 1 && b === 4 ? '#fff' : '#79ffe4'}
                      strokeWidth="1.6"
                    />
                  ),
              )}
            </svg>
            {points.map(([x, y], i) => (
              <span
                key={i}
                className="box-mark"
                data-picked={i === index && !stage}
                style={{ left: (x / width) * 100 + '%', top: (y / height) * 100 + '%' }}
              >
                <i>{i + 1}</i>
              </span>
            ))}
          </div>
          {selected && !stage && moving && (
            <div
              className="lens-detail"
              style={{
                [selected[0] > width / 2 ? 'left' : 'right']: 10,
                backgroundImage: 'url(' + image + ')',
                backgroundSize: width * 3 + 'px ' + height * 3 + 'px',
                backgroundPosition: 55 - 3 * selected[0] + 'px ' + (55 - 3 * selected[1]) + 'px',
              }}
            />
          )}
        </section>
        {!stage ? (
          <section className="box-tools">
            <div className="box-nudge">
              <button
                disabled={!count}
                onClick={() => {
                  resetSnap();
                  setPoints(points.slice(0, -1));
                  focus(Math.max(0, count - 2));
                }}
              >
                <Undo2 size={16} />
                撤回
              </button>
              {[ChevronLeft, ChevronUp, ChevronDown, ChevronRight].map((Icon, i) => (
                <button
                  disabled={!count}
                  key={i}
                  aria-label={'向' + ['左', '上', '下', '右'][i] + '微调'}
                  onClick={() => adjust(delta[i])}
                >
                  <Icon size={17} />
                </button>
              ))}
              <button
                disabled={!count}
                onClick={() => {
                  resetSnap();
                  setPoints([]);
                  focus(0);
                }}
              >
                清空
              </button>
            </div>
            <div className="box-fit">
              {count === 6 && (
                <button disabled={moving} onClick={snap}>
                  {original ? '还原' : '贴边'}
                </button>
              )}
              <p role="status">
                {snapNote ||
                  (typeof result === 'string'
                    ? result
                    : fit
                      ? '拟合偏差 ' + fit.residualPx.toFixed(1) + ' px · 可点贴边微调'
                      : '双面需互相垂直，底面与地面齐平')}
              </p>
            </div>
          </section>
        ) : (
          <section className="box-refs">
            <div className="box-row">
              <select aria-label="测量对象" value={itemId} onChange={(e) => choose(e.target.value)}>
                <option value="">新增方体</option>
                {shot.items.map((o, i) => (
                  <option key={o.id} value={o.id}>
                    更新 {o.name} · {i + 1}
                  </option>
                ))}
              </select>
              <div className="box-switch">
                {['左面为正', '右面为正'].map((s, i) => (
                  <button key={s} aria-pressed={left === (i === 0)} onClick={() => setLeft(i === 0)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
            <div className="box-row">
              <select
                aria-label="尺寸基准"
                value={axis}
                onChange={(e) => {
                  const a = e.target.value as Basis;
                  basis(a);
                  setLength(a === 'camera' && lensHeight ? String(lensHeight) : '');
                  verify('');
                  record('');
                }}
              >
                {axes.map((a) => (
                  <option value={a} key={a}>
                    基准 · {labels[a]}
                  </option>
                ))}
              </select>
              <label>
                <input
                  type="number"
                  inputMode="decimal"
                  aria-label="基准毫米"
                  value={length}
                  placeholder="实测长度"
                  onChange={(e) => setLength(e.target.value)}
                />
                mm
              </label>
            </div>
            <div className="box-row">
              <select
                aria-label="复核尺寸"
                value={second}
                onChange={(e) => {
                  verify(e.target.value as Basis | '');
                  record('');
                }}
              >
                <option value="">独立复核（可选）</option>
                {axes
                  .filter((a) => a !== axis)
                  .map((a) => (
                    <option key={a} value={a}>
                      复核 · {labels[a]}
                    </option>
                  ))}
              </select>
              {second ? (
                <label>
                  <input
                    type="number"
                    inputMode="decimal"
                    aria-label="复核毫米"
                    value={test}
                    placeholder="另一条长度"
                    onChange={(e) => record(e.target.value)}
                  />
                  mm
                </label>
              ) : (
                <small>正面决定宽度</small>
              )}
            </div>
            {measured && (
              <div className="box-values">
                {[w, d, h].map((v, i) => (
                  <div key={i}>
                    <small>{['宽', '深', '高'][i]} · mm</small>
                    <b>{Math.round(v * 1000)}</b>
                  </div>
                ))}
              </div>
            )}
            {measured && (
              <p className={measured.reading.sensitivityPct > 5 ? 'box-warning' : ''}>
                点选敏感度 {measured.reading.sensitivityPct.toFixed(1)}% ·{' '}
                {measured.reading.check
                  ? '复核偏差 ' + measured.reading.check.deviationPct.toFixed(1) + '%'
                  : '未独立复核'}
                <br />
                {measured.reading.sensitivityPct > 5
                  ? '角点影响较大，建议贴边后用另一条边复核。'
                  : '敏感度只反映点选扰动，不代表实际精度。'}
              </p>
            )}
            <p role="status" className={error ? 'box-warning' : ''}>
              {error ||
                (!length
                  ? axis === 'camera'
                    ? '量地面到拍摄镜头中心的垂直高度。'
                    : '填写实测边长，边长仅用来确定比例。'
                  : chosen
                    ? '将更新该物体的尺寸、位置和朝向。'
                    : '将在当前房间中新增落地方体。')}
            </p>
          </section>
        )}
        <footer>
          <button onClick={() => (stage ? review(false) : cancel())}>
            {stage ? '调整角点' : '返回取景'}
          </button>
          <button
            className="apply-box"
            disabled={stage ? !measured || !!error : !fit}
            onClick={() => {
              if (!stage) review(true);
              else if (measured && !error) apply(measured, chosen);
            }}
          >
            {stage ? (
              <>
                <Check size={17} />
                {chosen ? '更新实体' : '加入模型'}
              </>
            ) : (
              <>
                设置比例
                <ChevronRight size={18} />
              </>
            )}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
