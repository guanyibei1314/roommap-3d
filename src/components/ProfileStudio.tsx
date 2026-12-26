import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Pause, Play, X, RefreshCw } from 'lucide-react';
import { CadViewport } from './CadViewport';
import { SolidData } from './SolidData';
import { bottleView, takeMask } from '../spatial/hull.js';
import { profileScan, extractProfile, type Profile, type ProfileMode } from '../spatial/profile';
import type { RoomScanResult } from '../types';

type Props = { onClose: () => void; onBack: () => void; onComplete: (s: RoomScanResult) => void };

// Downsample before segmenting, never store or upload source frames.
export function ProfileStudio({ onClose, onBack, onComplete }: Props) {
  const video = useRef<HTMLVideoElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'starting' | 'error' | 'demo' | 'camera'>('starting');
  const [retry, setRetry] = useState(0),
    [demo, setDemo] = useState(false);
  const [mode, setMode] = useState<ProfileMode>('revolve');
  const [paused, setPaused] = useState(false);
  const [height, setHeight] = useState('250'),
    [depth, setDepth] = useState('60');
  const [given, confirmHeight] = useState(false),
    [deep, confirmDepth] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [frames, setFrames] = useState(0);
  const [aspect, setAspect] = useState(0.75);
  useEffect(() => {
    let stopped = false,
      stream: MediaStream | undefined;
    setProfile(null);
    setFrames(0);
    setPaused(false);
    if (demo) {
      setState('demo');
      return;
    }
    setState('starting');
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 960 } },
          audio: false,
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const el = video.current!;
        el.srcObject = stream;
        await el.play();
        if (!stopped) setState('camera');
      } catch {
        stream?.getTracks().forEach((t) => t.stop());
        if (!stopped) setState('error');
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [demo, retry]);
  useEffect(() => {
    if (paused || !['camera', 'demo'].includes(state)) return;
    const ctx = canvas.current!.getContext('2d', { willReadFrequently: true })!;
    const sample = state === 'demo' ? bottleView(0) : null;
    let missing = 0;
    const tick = () => {
      const v = video.current,
        c = canvas.current;
      if (!c || (!sample && (!v || !v.videoWidth || v.readyState < 2))) return;
      const ratio = sample ? sample.width / sample.height : v!.videoWidth / v!.videoHeight;
      c.width = Math.max(24, Math.round(216 * Math.min(1, ratio)));
      c.height = Math.max(24, Math.round(c.width / ratio));
      setAspect(ratio);
      ctx.drawImage(sample ?? v!, 0, 0, c.width, c.height);
      const outline = extractProfile(takeMask(c));
      if (outline) {
        setProfile(outline);
        missing = 0;
        setFrames((n) => n + 1);
      } else if (++missing >= 2) setProfile(null);
    };
    tick();
    const id = window.setInterval(tick, 180);
    return () => window.clearInterval(id);
  }, [paused, state]);
  const scan = useMemo(() => {
    if (!profile) return null;
    try {
      return profileScan(profile, mode, Number(height), Number(depth), demo);
    } catch {
      return null;
    }
  }, [profile, mode, height, depth, demo]);
  const ready = demo || (given && (mode === 'revolve' || deep));
  const box = profile?.box;
  return (
    <div className="live-studio-overlay profile-studio">
      <header className="live-hud-bar">
        <button className="icon-btn" onClick={onBack} aria-label="返回空间扫描">
          <ArrowLeft size={17} />
        </button>
        <strong>实时取形</strong>
        <span className="profile-status">
          {demo ? '合成示例' : paused ? '已冻结' : '仅本机'} · {frames} 帧
        </span>
        <button className="icon-btn" onClick={onClose} aria-label="关闭取形">
          <X size={17} />
        </button>
      </header>
      <div className="profile-form">
        <div className="profile-switch">
          {(['revolve', 'extrude'] as const).map((m) => (
            <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === 'revolve' ? '旋转体' : '拉伸体'}
            </button>
          ))}
        </div>
        <label>
          高{' '}
          <input
            type="number"
            inputMode="decimal"
            value={given || demo ? height : ''}
            placeholder="高"
            min={1}
            max={10000}
            onChange={(e) => {
              setHeight(e.target.value);
              confirmHeight(true);
            }}
          />
        </label>
        {mode === 'extrude' && (
          <label>
            厚{' '}
            <input
              type="number"
              min={1}
              max={10000}
              value={deep || demo ? depth : ''}
              placeholder="厚"
              inputMode="decimal"
              onChange={(e) => {
                setDepth(e.target.value);
                confirmDepth(true);
              }}
            />
          </label>
        )}
        <span>mm</span>
      </div>
      <div className="live-split-body">
        <section className="live-camera-pane">
          <div className="live-picture" style={{ '--picture-aspect': aspect } as React.CSSProperties}>
            <video muted autoPlay playsInline ref={video} className="live-video-el" hidden={paused || demo} />
            <canvas ref={canvas} className="live-video-el" hidden={!paused && !demo} />
            {box && (
              <div
                className="live-det-box"
                style={{
                  left: box.x * 100 + '%',
                  top: box.y * 100 + '%',
                  width: box.w * 100 + '%',
                  height: box.h * 100 + '%',
                }}
              />
            )}
          </div>
          {state === 'error' ? (
            <div className="live-camera-fallback">
              <span>无法开启相机，请检查浏览器权限</span>
              <div className="fallback-actions">
                <button className="btn-secondary" onClick={() => setRetry((n) => n + 1)}>
                  重试
                </button>
                <button className="btn-primary" onClick={() => setDemo(true)}>
                  示例瓶
                </button>
              </div>
            </div>
          ) : (
            <div className="live-camera-hint">
              {state === 'starting'
                ? '正在打开摄像头'
                : !profile
                  ? '使用纯色背景，拍全物品并在四周留白'
                  : !scan
                    ? '请输入 1–10000 mm 的尺寸'
                    : !ready
                      ? '预览比例 · 请填实测高度' + (mode === 'extrude' ? '和厚度' : '') + '后保存'
                      : mode === 'revolve'
                        ? '输入实测高度 · 假设截面为圆形'
                        : '输入实测高度和厚度 · 沿正面轮廓拉伸'}
            </div>
          )}
        </section>
        <section className="live-3d-pane">
          {scan ? (
            <>
              <CadViewport
                unscaled={!ready}
                scan={scan}
                selected={scan.objects[0]}
                onSelect={() => {}}
                live
              />
              {ready ? (
                <SolidData live scan={scan} item={scan.objects[0]} />
              ) : (
                <div className="met-report">未标定 · 仅预览外形，填写上方尺寸后可保存</div>
              )}
            </>
          ) : (
            <div className="cad-empty">
              <strong>等待完整轮廓</strong>
              <span>旋转体适合瓶罐，拉伸体适合等厚零件</span>
              <span>单面推算，无法看到背面或内部</span>
            </div>
          )}
        </section>
      </div>
      <footer className="live-action-bar">
        <button disabled={!profile} className="live-ctrl-btn" onClick={() => setPaused(!paused)}>
          {paused ? <Play size={16} /> : <Pause size={16} />}
          {paused ? '继续' : '冻结'}
        </button>
        <button
          className="live-ctrl-btn"
          onClick={() => {
            setHeight('250');
            confirmHeight(false);
            confirmDepth(false);
            setDepth('60');
            setPaused(false);
            if (demo) setDemo(false);
          }}
        >
          <RefreshCw size={15} />
          {demo ? '返回相机' : '重置'}
        </button>
        <button
          className="btn-primary live-finish-btn"
          disabled={!scan || !ready}
          onClick={() => {
            if (!scan) return;
            const now = Date.now();
            onComplete({
              ...scan,
              id: 'profile-' + now,
              title: (demo ? '示例 · ' : '') + scan.title + ' ' + new Date(now).toLocaleTimeString('zh-CN'),
              createdAt: now,
            });
            onClose();
          }}
        >
          <CheckCircle2 size={16} />
          {demo ? '查看示例' : '保存实体'}
        </button>
      </footer>
    </div>
  );
}
