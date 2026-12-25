import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Columns2,
  Compass,
  Layers,
  Palette,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  DualViewport3D,
  type ModelRenderMode,
  type PointColorMode,
  type ViewLayoutMode,
} from './DualViewport3D';
import { SimRoomRenderer } from './simRoomRenderer';
import { LiveRoomMapper } from '../engine/liveMapper';
import type {
  LiveMapperStats,
  LiveVlmOverlayItem,
  RoomScanResult,
  ScanSettings,
} from '../types';

type ExtendedLiveStats = LiveMapperStats & {
  depthEngine?: 'ai_depth' | 'dfm_planar';
};

interface LiveScanViewProps {
  open: boolean;
  onClose: () => void;
  settings: ScanSettings;
  onComplete: (result: RoomScanResult) => void;
  onSwitchToUpload?: () => void;
}

const INITIAL_STATS: ExtendedLiveStats = {
  frameCount: 0,
  pointCount: 0,
  objectCount: 0,
  vlmCalls: 0,
  vlmStatus: 'idle',
  yawDeg: 0,
  pitchDeg: 0,
  coveragePct: 0,
  fps: 0,
};

function formatCompactCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export const LiveScanView: React.FC<LiveScanViewProps> = ({
  open,
  onClose,
  settings,
  onComplete,
  onSwitchToUpload,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const simCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const simRendererRef = useRef<SimRoomRenderer | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mapperRef = useRef<LiveRoomMapper | null>(null);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(false);
  const baseAlphaRef = useRef<number | null>(null);
  const lastMotionTsRef = useRef<number>(0);
  const simYawRef = useRef<number>(0);

  const [cameraState, setCameraState] = useState<'starting' | 'ready' | 'error' | 'sim'>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>('split');
  const [pointColorMode, setPointColorMode] = useState<PointColorMode>('rgb');
  const [modelRenderMode, setModelRenderMode] = useState<ModelRenderMode>('realistic');
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [liveScan, setLiveScan] = useState<RoomScanResult | null>(null);
  const [stats, setStats] = useState<ExtendedLiveStats>(INITIAL_STATS);
  const [overlays, setOverlays] = useState<LiveVlmOverlayItem[]>([]);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopIngestionLoop = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    inFlightRef.current = false;
  }, []);

  const requestSensorPermissions = useCallback(async () => {
    try {
      const doe = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
      if (typeof doe?.requestPermission === 'function') {
        await doe.requestPermission();
      }
    } catch {
      // ignore iOS denial or unsupported platform
    }
    try {
      const dme = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> };
      if (typeof dme?.requestPermission === 'function') {
        await dme.requestPermission();
      }
    } catch {
      // ignore
    }
  }, []);

  const startCamera = useCallback(async () => {
    stopCameraStream();
    setCameraState('starting');
    setCameraError(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraState('error');
      setCameraError('当前浏览器环境不支持摄像头调用（需要 HTTPS 或设备支持），可切换「模拟演示流」或上传视频。');
      setIsScanning(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 960 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });

      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      setCameraState('ready');
      setIsScanning(true);

      requestAnimationFrame(() => {
        const video = videoRef.current;
        if (video && streamRef.current) {
          video.srcObject = streamRef.current;
          video.play().catch(() => {});
        }
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const reason =
        err instanceof Error && err.message
          ? err.message
          : '未检测到摄像头或权限未开启';
      setCameraState('error');
      setCameraError(`无法打开后置摄像头（${reason}）。请允许相机权限，或使用下方「模拟演示流」/「上传视频」。`);
      setIsScanning(false);
    }
  }, [stopCameraStream]);

  useEffect(() => {
    if (!open) {
      mountedRef.current = false;
      stopIngestionLoop();
      stopCameraStream();
      mapperRef.current = null;
      return;
    }

    mountedRef.current = true;
    baseAlphaRef.current = null;
    lastMotionTsRef.current = 0;
    simYawRef.current = 0;
    setSelectedObjectId(null);
    setOverlays([]);
    setStats(INITIAL_STATS);

    const mapper = new LiveRoomMapper(settings, (update) => {
      if (!mountedRef.current) return;
      setLiveScan(update.scan);
      setStats(update.stats);
      setOverlays(update.overlays);
    });
    mapperRef.current = mapper;
    setLiveScan(mapper.getCurrentScan());

    startCamera();

    return () => {
      mountedRef.current = false;
      stopIngestionLoop();
      stopCameraStream();
      mapperRef.current = null;
    };
  }, [open, settings, startCamera, stopCameraStream, stopIngestionLoop]);

  useEffect(() => {
    if (!open || cameraState === 'sim') return;

    const onOrientation = (ev: DeviceOrientationEvent) => {
      const mapper = mapperRef.current;
      if (!mapper) return;
      const alpha = typeof ev.alpha === 'number' ? ev.alpha : null;
      const beta = typeof ev.beta === 'number' ? ev.beta : null;
      if (alpha === null && beta === null) return;

      let yawRad = 0;
      if (alpha !== null) {
        if (baseAlphaRef.current === null) {
          baseAlphaRef.current = alpha;
        }
        let delta = alpha - baseAlphaRef.current;
        if (delta > 180) delta -= 360;
        if (delta < -180) delta += 360;
        yawRad = (delta * Math.PI) / 180;
      }

      let pitchRad = 0;
      if (beta !== null) {
        const clamped = Math.max(-60, Math.min(60, beta - 90));
        pitchRad = (clamped * Math.PI) / 180;
      }

      mapper.updateOrientation(yawRad, pitchRad);
    };

    const onMotion = (ev: DeviceMotionEvent) => {
      const mapper = mapperRef.current;
      if (!mapper) return;
      const acc = ev.acceleration;
      if (!acc) return;
      const ax = typeof acc.x === 'number' ? acc.x : 0;
      const ay = typeof acc.y === 'number' ? acc.y : 0;
      const az = typeof acc.z === 'number' ? acc.z : 0;
      const now = performance.now();
      const dtSec = lastMotionTsRef.current > 0 ? Math.min(0.12, (now - lastMotionTsRef.current) / 1000) : 0.02;
      lastMotionTsRef.current = now;
      mapper.updateMotion(ax, ay, az, dtSec);
    };

    window.addEventListener('deviceorientation', onOrientation);
    window.addEventListener('devicemotion', onMotion);
    return () => {
      window.removeEventListener('deviceorientation', onOrientation);
      window.removeEventListener('devicemotion', onMotion);
    };
  }, [open, cameraState]);

  useEffect(() => {
    if (!open || cameraState !== 'sim') {
      if (simRendererRef.current) {
        simRendererRef.current.dispose();
        simRendererRef.current = null;
      }
      return;
    }

    const canvas = simCanvasRef.current;
    if (!canvas) return;
    const renderer = new SimRoomRenderer(canvas);
    simRendererRef.current = renderer;
    renderer.renderFrame(simYawRef.current, -0.09);

    return () => {
      renderer.dispose();
      if (simRendererRef.current === renderer) {
        simRendererRef.current = null;
      }
    };
  }, [open, cameraState]);

  // High-FPS (~9 FPS / 110ms) frame ingestion & AR tracking loop
  useEffect(() => {
    stopIngestionLoop();
    if (!open || !isScanning) return;
    if (cameraState !== 'ready' && cameraState !== 'sim') return;

    const tick = async () => {
      if (!mountedRef.current || inFlightRef.current) return;
      const mapper = mapperRef.current;
      if (!mapper) return;

      let source: HTMLVideoElement | HTMLCanvasElement | null = null;

      if (cameraState === 'sim') {
        const canvas = simCanvasRef.current;
        if (!canvas) return;
        if (!simRendererRef.current) {
          simRendererRef.current = new SimRoomRenderer(canvas);
        }
        simYawRef.current += 0.068;
        const pitch = -0.09 + Math.sin(simYawRef.current * 1.4) * 0.03;
        simRendererRef.current.renderFrame(simYawRef.current, pitch);
        mapper.updateOrientation(simYawRef.current, pitch);
        mapper.updateMotion(
          Math.cos(simYawRef.current * 0.6) * 0.14,
          0,
          -Math.sin(simYawRef.current * 0.6) * 0.11,
          0.11
        );
        source = canvas;
      } else {
        const video = videoRef.current;
        if (!video || video.readyState < 2 || video.videoWidth === 0) return;
        source = video;
      }

      inFlightRef.current = true;
      try {
        await mapper.ingestFrame(source);
      } catch {
        // swallow single frame error so live stream stays resilient
      } finally {
        inFlightRef.current = false;
      }
    };

    timerRef.current = window.setInterval(tick, 110);
    return () => stopIngestionLoop();
  }, [open, isScanning, cameraState, stopIngestionLoop]);

  if (!open) return null;

  const handleToggleScan = async () => {
    if (!isScanning) {
      await requestSensorPermissions();
      if (cameraState === 'error') {
        await startCamera();
        return;
      }
      setIsScanning(true);
    } else {
      setIsScanning(false);
    }
  };

  const handleStartSim = () => {
    stopCameraStream();
    setCameraError(null);
    simYawRef.current = 0;
    setCameraState('sim');
    setIsScanning(true);
  };

  const handleReset = () => {
    baseAlphaRef.current = null;
    simYawRef.current = 0;
    setOverlays([]);
    setSelectedObjectId(null);
    const mapper = mapperRef.current;
    if (mapper) {
      mapper.reset();
      setLiveScan(mapper.getCurrentScan());
    }
    setStats(INITIAL_STATS);
    if (simRendererRef.current) {
      simRendererRef.current.renderFrame(0, -0.09);
    }
  };

  const handleFinishAndSave = () => {
    const mapper = mapperRef.current;
    stopIngestionLoop();
    stopCameraStream();
    setIsScanning(false);
    if (mapper) {
      const now = new Date();
      const timeTag = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const result = mapper.finalize(`实时扫描房间 ${timeTag}`);
      onComplete(result);
    }
    onClose();
  };

  const handleClose = () => {
    stopIngestionLoop();
    stopCameraStream();
    setIsScanning(false);
    onClose();
  };

  const vlmBadge = (() => {
    if (!settings.vlm.enabled) {
      return { text: '仅本地建图', cls: 'vlm-idle' };
    }
    if (stats.vlmStatus === 'analyzing') {
      return { text: '云端识别中', cls: 'vlm-busy' };
    }
    if (stats.vlmStatus === 'ready') {
      const lat = stats.vlmLatencyMs ? ` ${(stats.vlmLatencyMs / 1000).toFixed(1)}s` : '';
      return {
        text: stats.vlmCalls > 0 ? `已识别 ${stats.vlmCalls}次${lat}` : '云端就绪',
        cls: 'vlm-ok',
      };
    }
    if (stats.vlmStatus === 'error') {
      return { text: '云端重试中', cls: 'vlm-err' };
    }
    return { text: '云端待命', cls: 'vlm-idle' };
  })();

  const depthEngineLabel = stats.depthEngine === 'ai_depth' ? 'AI深度' : '平面光流';
  const nextModelMode = (): ModelRenderMode =>
    modelRenderMode === 'realistic' ? 'hybrid' : modelRenderMode === 'hybrid' ? 'clay' : 'realistic';
  const modelModeLabel =
    modelRenderMode === 'realistic' ? '实景材质' : modelRenderMode === 'hybrid' ? '虚实融合' : '建筑白模';

  return (
    <div className="live-studio-overlay">
      {/* TOP COMPACT HUD BAR */}
      <header className="live-hud-bar">
        <div className="live-hud-left">
          <button className="icon-btn" onClick={handleClose} aria-label="返回" title="关闭实时建图">
            <X size={18} />
          </button>
          <div className={`live-status-pill ${isScanning ? 'recording' : 'paused'}`}>
            <span className="live-dot" />
            <span>{isScanning ? (cameraState === 'sim' ? '模拟建图' : '实时建图') : '已暂停'}</span>
          </div>
        </div>

        <div className="live-stats-strip">
          <span className="stat-pill">{stats.fps > 0 ? `${stats.fps.toFixed(0)} FPS` : `${stats.frameCount} 帧`}</span>
          <span className="stat-pill">{formatCompactCount(stats.pointCount)} 点</span>
          <span className="stat-pill">{stats.objectCount} 物体</span>
          <span className="stat-pill">覆盖 {Math.round(stats.coveragePct)}%</span>
          <span
            className={`stat-pill depth-pill ${stats.depthEngine === 'ai_depth' ? 'is-ai' : ''}`}
            title="当前深度估计引擎"
          >
            {depthEngineLabel}
          </span>
          <span
            className={`stat-pill vlm-pill ${vlmBadge.cls}`}
            title={stats.vlmLastError || '内置云端视觉识别状态'}
          >
            <Cloud size={11} />
            <span>{vlmBadge.text}</span>
          </span>
        </div>

        <div className="live-view-toggle">
          <button
            className={layoutMode === 'split' ? 'active' : ''}
            onClick={() => setLayoutMode('split')}
            title="双 3D 视图"
          >
            <Columns2 size={13} />
            <span>双3D</span>
          </button>
          <button
            className={layoutMode === 'pointcloud' ? 'active' : ''}
            onClick={() => setLayoutMode('pointcloud')}
            title="仅点云"
          >
            <Sparkles size={13} />
            <span>点云</span>
          </button>
          <button
            className={layoutMode === 'whitemodel' ? 'active' : ''}
            onClick={() => setLayoutMode('whitemodel')}
            title="仅 3D 模型"
          >
            <Layers size={13} />
            <span>模型</span>
          </button>
        </div>
      </header>

      {/* MAIN SPLIT WORKSPACE */}
      <div className="live-split-body">
        {/* CAMERA + 2D VLM OVERLAY PANE */}
        <section className="live-camera-pane">
          {cameraState === 'sim' ? (
            <canvas ref={simCanvasRef} width={480} height={360} className="live-video-el" />
          ) : (
            <video ref={videoRef} playsInline muted autoPlay className="live-video-el" />
          )}

          {/* 2D BOUNDING BOXES + RETICLE OVERLAY */}
          {(cameraState === 'ready' || cameraState === 'sim') && (
            <div className="live-overlay-layer">
              {/* Subtle center scanning reticle */}
              <div className={`scan-reticle ${isScanning ? 'active' : ''}`}>
                <span className="reticle-corner tl" />
                <span className="reticle-corner tr" />
                <span className="reticle-corner bl" />
                <span className="reticle-corner br" />
              </div>

              {/* Live AR 3D-tracked & Cloud VLM 2D object bounding boxes */}
              {overlays.map((item, idx) => {
                const topPct = Math.max(0, Math.min(95, item.y * 100));
                const leftPct = Math.max(0, Math.min(95, item.x * 100));
                const widthPct = Math.max(4, Math.min(100 - leftPct, item.w * 100));
                const heightPct = Math.max(4, Math.min(100 - topPct, item.h * 100));
                const labelInside = topPct < 9;
                const isConfirmed = item.confirmed !== false;
                const distTag =
                  typeof item.distanceM === 'number' ? ` ${item.distanceM.toFixed(1)}m` : '';

                return (
                  <div
                    key={`${item.id || item.name}-${idx}`}
                    className={`live-det-box ${isConfirmed ? (item.tracked ? 'tracked' : 'confirmed') : 'provisional'}`}
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`,
                    }}
                  >
                    <span className={`live-det-label ${labelInside ? 'inside' : ''}`}>
                      {item.name}
                      {distTag}
                      {!isConfirmed ? ' · 确认中' : ''}
                    </span>
                  </div>
                );
              })}

              {/* Compass & Orientation HUD */}
              <div className="live-compass-badge">
                <Compass size={12} />
                <span>
                  朝向 {Math.round(stats.yawDeg)}° · 俯仰 {Math.round(stats.pitchDeg)}°
                </span>
              </div>

              {/* Coverage mini bar */}
              <div className="live-coverage-bar">
                <div
                  className="live-coverage-fill"
                  style={{ width: `${Math.max(4, Math.min(100, stats.coveragePct))}%` }}
                />
              </div>

              {/* Bottom guidance hint */}
              <div className="live-camera-hint">
                {cameraState === 'sim'
                  ? '模拟演示流运行中 · AR 实时追踪 + 3D 体素与实景重建'
                  : '缓慢环转或平移手机，确认后的物体自动锁定 3D 位置与颜色'}
              </div>
            </div>
          )}

          {/* CAMERA STARTING / ERROR FALLBACK */}
          {cameraState === 'starting' && (
            <div className="live-camera-fallback">
              <Radio size={26} className="pulse-icon" />
              <p>正在启动后置摄像头与陀螺仪...</p>
            </div>
          )}

          {cameraState === 'error' && (
            <div className="live-camera-fallback">
              <AlertCircle size={26} className="warn-icon" />
              <p className="fallback-msg">{cameraError || '无法访问摄像头'}</p>
              <div className="fallback-actions">
                <button className="btn-secondary" onClick={startCamera}>
                  <RefreshCw size={14} /> 重试摄像头
                </button>
                <button className="btn-primary" onClick={handleStartSim}>
                  <Play size={14} /> 模拟演示流
                </button>
                {onSwitchToUpload && (
                  <button
                    className="btn-ghost"
                    onClick={() => {
                      handleClose();
                      onSwitchToUpload();
                    }}
                  >
                    <Upload size={14} /> 上传视频/照片
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* LIVE 3D DUAL VIEWPORT PANE */}
        <section className="live-3d-pane">
          {liveScan && (
            <DualViewport3D
              scan={liveScan}
              layoutMode={layoutMode}
              pointColorMode={pointColorMode}
              modelRenderMode={modelRenderMode}
              syncCameras={true}
              showThumbnails={true}
              replayFrame={-1}
              selectedObjectId={selectedObjectId}
              onSelectObject={setSelectedObjectId}
              measureMode={false}
              isLive={true}
            />
          )}

          <div className="live-floating-toggles">
            <button
              className="live-color-toggle"
              onClick={() => setModelRenderMode(nextModelMode())}
              title="切换 3D 建模风格（实景材质 / 虚实融合 / 建筑白模）"
            >
              <Layers size={13} />
              <span>{modelModeLabel}</span>
            </button>
            <button
              className="live-color-toggle"
              onClick={() => setPointColorMode((m) => (m === 'height' ? 'rgb' : 'height'))}
              title="切换点云配色"
            >
              <Palette size={13} />
              <span>{pointColorMode === 'height' ? '高度彩虹' : '真实色彩'}</span>
            </button>
          </div>

          {stats.frameCount === 0 && (
            <div className="live-empty-banner">
              缓慢移动或环转镜头，3D 点云与实景房间模型将在此实时生长
            </div>
          )}
        </section>
      </div>

      {/* BOTTOM ACTION BAR */}
      <footer className="live-action-bar">
        <button
          className={`live-ctrl-btn ${isScanning ? 'is-active' : ''}`}
          onClick={handleToggleScan}
        >
          {isScanning ? <Pause size={16} /> : <Play size={16} />}
          <span>{isScanning ? '暂停' : '开始实时建图'}</span>
        </button>

        <button className="live-ctrl-btn" onClick={handleReset} title="清空当前扫描重新开始">
          <RotateCcw size={15} />
          <span>重置</span>
        </button>

        {cameraState !== 'ready' && cameraState !== 'sim' && (
          <button className="live-ctrl-btn" onClick={handleStartSim} title="无摄像头时用模拟画面测试">
            <Radio size={15} />
            <span>模拟演示</span>
          </button>
        )}

        <button
          className="btn-primary live-finish-btn"
          disabled={stats.frameCount < 1}
          onClick={handleFinishAndSave}
        >
          <CheckCircle2 size={16} />
          <span>完成并保存</span>
        </button>
      </footer>
    </div>
  );
};
