import React, { useCallback, useEffect, useRef } from 'react';
import {
  ArrowRight,
  Box,
  ChevronRight,
  History,
  ScanLine,
  ShieldCheck,
  Upload,
  RotateCw,
} from 'lucide-react';
import { quiet } from '../experience';
import { ThemeButton, Emblem } from './Experience';
import type { Project } from '../engine/storage';

const scene = new URL('../atelier.webp', import.meta.url).href;
const ease = (n: number) => 1 - (1 - n) ** 3;

// A bounded scan pass. No WebGL context is allocated on the entry screen.
function RoomReveal() {
  const photo = useRef<HTMLImageElement>(null),
    screen = useRef<HTMLCanvasElement>(null);
  const frame = useRef(0);
  const play = useCallback(() => {
    const img = photo.current,
      canvas = screen.current;
    cancelAnimationFrame(frame.current);
    if (!img || !canvas || !img.naturalWidth || !img.parentElement) return;
    const stage = img.parentElement;
    const rest = () => {
      stage.classList.remove('scanning');
      img.style.clipPath = '';
      canvas.hidden = true;
    };
    if (quiet()) {
      rest();
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      rest();
      return;
    }
    const thumb = document.createElement('canvas');
    thumb.width = 125;
    thumb.height = 108;
    const small = thumb.getContext('2d');
    if (!small) return;
    small.drawImage(img, 0, 0, 125, 108);
    const source = small.getImageData(0, 0, 125, 108).data;
    const pts: { x: number; y: number; f: number; dark: boolean }[] = [];
    for (let j = 0; j < 108; j += 1)
      for (let i = 0; i < 125; i++) {
        const k = 4 * (j * 125 + i);
        if (source[k + 3] > 135 && Math.random() < 0.58)
          pts.push({ x: i * 6, y: j * 6, f: Math.random(), dark: source[k + 1] < 145 });
      }
    const start = performance.now();
    canvas.hidden = false;
    stage.classList.add('scanning');
    let last = -100;
    function paint(now: number) {
      if (!img || !canvas || !ctx) return;
      const t = Math.max(0, (now - start) / 1430);
      if (t >= 1 || document.hidden || quiet()) {
        rest();
        return;
      }
      frame.current = requestAnimationFrame(paint);
      if (now - last < 28) return;
      last = now;
      const y = 660 * ease(t * 0.85) * 1.03;
      img.style.clipPath = 'inset(' + (100 - y / 6.48) + '% 0 0 0)';
      ctx.clearRect(0, 0, 750, 648);
      const front = 648 - y;
      for (const p of pts) {
        const dy = front - p.y;
        if (dy < -7) continue;
        ctx.fillStyle = dy < 20 ? '#eeffff' : p.dark ? '#5398fc' : '#94e3ff';
        ctx.globalAlpha = (0.42 + 0.55 * p.f) * Math.min(1, t * 8 + 0.3);
        const d = dy < 20 ? 3 : 2;
        const drift = Math.max(0, 1 - t * 5) * (1 + p.f) * 36;
        ctx.fillRect(p.x + (p.f - 0.5) * 2 * drift, p.y - drift, d, d);
      }
      const bright = ctx.createLinearGradient(0, front - 30, 0, front + 15);
      bright.addColorStop(0, '#399eff00');
      bright.addColorStop(0.7, '#5cdcff44');
      bright.addColorStop(1, '#399eff00');
      ctx.globalAlpha = Math.min(1, (1 - t) * 5);
      ctx.fillStyle = bright;
      ctx.fillRect(0, front - 30, 750, 45);
      const beam = ctx.createLinearGradient(0, 0, 750, 0);
      beam.addColorStop(0, '#9bffff00');
      beam.addColorStop(0.5, '#dcffff');
      beam.addColorStop(1, '#9bffff00');
      ctx.fillStyle = beam;
      ctx.fillRect(0, front, 750, 2);
    }
    paint(start);
  }, []);
  useEffect(() => {
    if (photo.current?.complete) play();
    return () => cancelAnimationFrame(frame.current);
  }, [play]);
  return (
    <div className="art-bay">
      <div className="orbit-floor">
        <i />
        <i />
        <i />
      </div>
      <div className="room-pass">
        <img
          src={scene}
          alt="客厅空间的三维剖切示意"
          ref={photo}
          fetchPriority="high"
          onLoad={play}
          draggable={false}
        />
        <canvas width={750} height={648} ref={screen} aria-hidden="true" />
      </div>
      <div className="art-reticle">
        <i />
        <i />
        <i />
        <i />
      </div>
      <button type="button" className="replay-art" onClick={play} aria-label="重播扫描动效">
        <RotateCw size={13} /> 重播
      </button>
    </div>
  );
}
export type Intent = 'enter' | 'import' | 'model' | 'live' | 'recent';
export function Welcome({
  recent,
  enter,
  back,
}: {
  recent?: Project;
  enter: (to: Intent) => void;
  back: boolean;
}) {
  return (
    <main className="lobby">
      <div className="lobby-shell">
        <header className="lobby-head">
          <div className="wordmark">
            <Emblem />
            RoomMap <span>3D</span>
          </div>
          <ThemeButton />
        </header>
        <section className="launch">
          <RoomReveal />
          <div className="launch-copy">
            <div className="launch-kicker">
              <i /> SPATIAL STUDIO
            </div>
            <h1>空间工作台</h1>
            <p>用相机记录空间，测量尺寸，构建三维模型。</p>
            <button className="open-studio gleam" onClick={() => enter('enter')}>
              <span>{back ? '返回工作台' : '进入工作台'}</span>
              <ArrowRight size={20} />
            </button>
            {recent && (
              <button className="resume-card" onClick={() => enter('recent')}>
                <History size={16} />
                <span>继续 · {recent.title}</span>
                <ChevronRight size={15} />
              </button>
            )}
            <div className="launch-grid">
              <button onClick={() => enter('live')}>
                <ScanLine size={23} />
                <span>实时建图</span>
              </button>
              <button onClick={() => enter('model')}>
                <Box size={23} />
                <span>物体建模</span>
              </button>
              <button onClick={() => enter('import')}>
                <Upload size={22} />
                <span>导入素材</span>
              </button>
            </div>
          </div>
        </section>
        <footer>
          <ShieldCheck size={15} /> 项目保存在当前浏览器
          <span>{recent ? '最近项目可继续编辑' : '免登录使用'}</span>
        </footer>
      </div>
    </main>
  );
}
