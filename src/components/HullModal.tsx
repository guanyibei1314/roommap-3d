import React, { useRef, useState, useEffect } from 'react';
import { X } from 'lucide-react';
import type { FittedObject3D, RoomScanResult } from '../types';
import {
  angles,
  bottleView,
  headings,
  paintMask,
  separate,
  takeMask,
  validMask,
} from '../spatial/hull.js';
import { attachHull, hullScan, normalizeHull } from '../spatial/geometry';

type Shot = ReturnType<typeof takeMask>;
type Props = {
  scan: RoomScanResult;
  target: FittedObject3D | null;
  onClose: () => void;
  onProfile: () => void;
  onPart:(camera:boolean)=>void;
  onComplete: (scan: RoomScanResult) => void;
};

export default function HullModal({ scan, target, onClose, onComplete, onProfile, onPart }: Props) {
  const [shots, setShots] = useState<(Shot | null)[]>(() => headings.map(() => null));
  const [edit, setEdit] = useState<number | null>(null);
  const [title, setTitle] = useState('我的物体');
  const [height, setHeight] = useState('');
  const [round, setRound] = useState(false);
  const [fine,setFine]=useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [brush, setBrush] = useState(0);
  const pick = useRef<HTMLInputElement>(null);
  const slot = useRef(0);
  const worker = useRef<Worker | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<number[] | null>(null);
  const shot = edit === null ? null : shots[edit];
  const count = shots.filter(Boolean).length;
  const demo = shots.some((a) => a?.c.dataset.demo);
  useEffect(() => () => worker.current?.terminate(), []);
  useEffect(() => {
    if (shot && canvas.current) paintMask(shot, canvas.current);
  }, [shot]);
  function choose(i: number) {
    slot.current = i;
    if (pick.current) {
      pick.current.value = '';
      pick.current.click();
    }
  }
  function replace(i: number, s: Shot | null) {
    if(demo && !s?.c.dataset.demo && !shots.some((a,k)=>k!==i&&a?.c.dataset.demo))setHeight('');
    setShots((prev) => prev.map((a, k) => (k === i ? s : a)));
    setError('');
  }
  async function load(file: File) {
    setBusy(true);
    try {
      const image = await createImageBitmap(file);
      const k = Math.min(1, 640 / Math.max(image.width, image.height));
      const c = document.createElement('canvas');
      c.width = Math.round(k * image.width);
      c.height = Math.round(k * image.height);
      c.getContext('2d')!.drawImage(image, 0, 0, c.width, c.height);
      image.close();
      replace(slot.current, takeMask(c));
      setEdit(slot.current);
    } catch {
      setError('读取照片失败，请选用 JPEG 或 PNG。');
    } finally {
      setBusy(false);
    }
  }
  function draw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!shot || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const { w, h, mask } = shot;
    const x = ((e.clientX - rect.left) * w) / rect.width,
      y = ((e.clientY - rect.top) * h) / rect.height;
    const r = Math.max(2, Math.round((w * 9) / rect.width)),
      [a, b] = last.current || [x, y];
    const steps = Math.max(1, Math.ceil((Math.hypot(x - a, y - b) / r) * 2));
    for (let i = 1; i <= steps; i++) {
      const u = Math.round(a + ((x - a) * i) / steps),
        v = Math.round(b + ((y - b) * i) / steps);
      for (let j = Math.max(v - r, 0); j <= Math.min(h - 1, v + r); j++)
        for (let k = Math.max(u - r, 0); k <= Math.min(w - 1, u + r); k++)
          if ((k - u) ** 2 + (j - v) ** 2 <= r * r) mask[j * w + k] = brush;
    }
    last.current = [x, y];
    paintMask(shot, e.currentTarget);
  }
  function build() {
    if ((!target || target.manualPoint) && !(+height >= 1 && +height <= 1000)) {
      setError('请输入 1 到 1000 厘米之间的高度');
      return;
    }
    if (!shots[0] || !shots[1] || shots.some((a) => a && !validMask(a))) {
      setError('请检查正面、右侧和已添加的轮廓');
      return;
    }
    setBusy(true);
    setError('');
    function finish() {
      worker.current?.terminate();
      worker.current = null;
      setBusy(false);
    }
    try {
      const w = new Worker(new URL('../spatial/hullWorker.ts', import.meta.url), { type: 'module' });
      worker.current = w;
      w.onerror = () => {
        finish();
        setError('建模组件加载失败，请刷新重试');
      };
      w.onmessage = ({ data }) => {
        finish();
        if (data.error) {
          setError(data.error);
          return;
        }
        try {
          if (target) {
            const { surface, extent } = normalizeHull(data.hull, count);
            const size = target.manualPoint
              ? (extent.map((v) => +((v * Number(height)) / 100 / extent[1]).toFixed(4)) as [
                  number,
                  number,
                  number,
                ])
              : undefined;
            onComplete(attachHull(scan, target.id, surface, size));
          } else onComplete(hullScan(data.hull, count, +height / 100, title.trim() || '我的物体', demo));
        } catch (e) {
          setError(String(e));
        }
      };
      w.postMessage({
        shots: shots.map((s) => s && { w: s.w, h: s.h, mask: s.mask, rgba: s.rgba }),
        round, fine,
      });
    } catch (e) {
      finish();
      setError(String(e));
    }
  }
  return (
    <div className="modal-backdrop">
      <section className="modal-card hull" role="dialog" aria-modal="true" aria-label="多角度物体建模">
        <header className="modal-header">
          <div>
            <h2>
              {shot
                ? headings[edit!] + ' · 修整轮廓'
                : target
                  ? '精修 ' + target.name
                  : '多角度物体建模'}
            </h2>
            <p className="modal-sub">
              {shot ? '亮区将保留。调整分离强度会重置笔刷。' : 'SpatialLab · 照片只在本机处理'}
            </p>
          </div>
          <button className="icon-btn" aria-label="关闭建模" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <input
          hidden
          ref={pick}
          type="file"
          accept="image/*"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void load(f);
          }}
        />
        {shot ? (
          <>
            <canvas
              className="mask-editor"
              ref={canvas}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                last.current = null;
                draw(e);
              }}
              onPointerMove={draw}
            />
            <div className="hull-tools">
              <label>
                分离强度{' '}
                <input
                  type="range"
                  min="4"
                  max="180"
                  value={shot.tol}
                  onChange={(e) => {
                    shot.tol = Number(e.target.value);
                    separate(shot);
                    replace(edit!, { ...shot });
                  }}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={shot.fill}
                  onChange={(e) => {
                    shot.fill = e.target.checked;
                    separate(shot);
                    replace(edit!, { ...shot });
                  }}
                />{' '}
                填孔
              </label>
            </div>
            <div className="hull-tools">
              {['擦除', '补回'].map((s, i) => (
                <button
                  key={i}
                  className={brush === i ? 'btn-primary' : 'btn-ghost'}
                  onClick={() => setBrush(i)}
                >
                  {s}
                </button>
              ))}
              <button
                className="btn-ghost"
                onClick={() => {
                  separate(shot);
                  replace(edit!, { ...shot });
                }}
              >
                重置
              </button>
              <button
                className="btn-ghost"
                onClick={() => {
                  replace(edit!, null);
                  setEdit(null);
                }}
              >
                移除
              </button>
            </div>
            <div className="hull-tools">
              <button className="btn-ghost" onClick={() => choose(edit!)}>
                重新选图
              </button>
              <button
                className="btn-primary"
                onClick={() => {
                  if (!validMask(shot)) {
                    setError('请保留完整主体并清除四周背景');
                    return;
                  }
                  setEdit(null);
                  setError('');
                }}
              >
                确认轮廓
              </button>
            </div>
          </>
        ) : (
          <>
            {!target&&!count&&<div className="met-launch">
              <button disabled={busy} onClick={()=>onPart(true)}>纸面标定<small>拍照识别尺寸和孔距</small></button>
              <button disabled={busy} onClick={()=>onPart(false)}>参数零件<small>安装板 · 轴套 · STEP</small></button>
            </div>}
            {!target&&!count&&<button className="take-profile" disabled={busy} onClick={onProfile}>
              <strong>实时取形</strong><span>相机直接生成旋转体或拉伸体 →</span>
            </button>}
            <p>
              用纯色背景，镜头正对物体中部，保持直立并拍全。正面、右侧必填，建议补拍四个斜角。顶部照片的下边朝向正面。
            </p>
            <div className="hull-grid">
              {shots.map((a, i) => (
                <button key={i} disabled={busy} onClick={() => (a ? setEdit(i) : choose(i))}>
                  {a ? (
                    <canvas
                      ref={(c) => {
                        if (c) paintMask(a, c);
                      }}
                    />
                  ) : (
                    <strong>＋</strong>
                  )}
                  <span>
                    {headings[i]}
                    {i < 2 ? ' *' : ''}
                  </span>
                </button>
              ))}
            </div>
            {target && !target.manualPoint ? (
              <p>保留原位置、朝向和尺寸，另存精修副本。原始点云不变。</p>
            ) : (
              <div className="hull-tools">
                {target ? (
                  <span>标记点作为底部中心</span>
                ) : (
                  <input
                    type="text"
                    aria-label="名称"
                    maxLength={30}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                )}
                <label>
                  高{' '}
                  <input
                    type="number"
                    aria-label="高度厘米" placeholder="实测" inputMode="decimal"
                    value={height}
                    onChange={(e) => setHeight(e.target.value)}
                  />{' '}
                  cm
                </label>
              </div>
            )}
            <div className="hull-tools">
              <label>
                <input type="checkbox" checked={round} onChange={(e) => setRound(e.target.checked)} />{' '}
                圆形截面约束
              </label>
              {!target &&
                (demo ? (
                  <button
                    className="btn-ghost"
                    onClick={() => {
                      setShots(headings.map(() => null));
                      setRound(false);
                      setTitle('我的物体');setHeight('');
                    }}
                  >
                    清除示例
                  </button>
                ) : (
                  !count && (
                    <button
                      className="btn-ghost"
                      onClick={() => {
                        setShots(angles.map((ang, i) => (i < 8 ? takeMask(bottleView(ang)) : null)));
                        setRound(true);
                        setTitle('示例瓶');setHeight('25');
                      }}
                    >
                      试用示例
                    </button>
                  )
                ))}
            </div>
            <div className="hull-tools">
              <label><input type="checkbox" checked={fine} disabled={busy} onChange={e=>setFine(e.target.checked)}/> 精细网格</label>
              <span>{fine?'112 格 · 占用更多内存':'82 格 · 适合手机快速预览'}</span>
            </div>
            <p>
              轮廓交集估算外形，无法还原隐藏凹面和内腔。{demo ? '当前含合成图，不写入历史记录。' : ''}
            </p>
            <button
              className="btn-primary hull-submit"
              disabled={busy || !shots[0] || !shots[1]}
              onClick={build}
            >
              {busy ? '处理中…' : target ? '替换外形并另存' : '生成模型 · ' + count + ' 张'}
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </div>
  );
}
