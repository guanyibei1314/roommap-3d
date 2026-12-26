import {ask} from '../experience';
import {CadViewport} from './CadViewport';
import {ProfileStudio} from './ProfileStudio';
import {SolidData} from './SolidData';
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
import { cameraAnglesFromOrientation } from '../engine/deviceOrientation';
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
  onUpdateSettings: (next: ScanSettings) => void;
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
  depthModel: { state: 'idle', progress: 0 },
  viewCount: 0,
  pendingViews: 0,
  turningTooFast: false,
};

const FRAME_INTERVAL_MS = 300;
/** Assumed where the browser does not tell when a picture was taken. */
const TYPICAL_CAMERA_DELAY_MS = 100;

function formatCompactCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function LiveScanView(props:LiveScanViewProps){
  const [profile,setProfile]=useState(false);
  return profile?<ProfileStudio onBack={()=>setProfile(false)} onClose={props.onClose} onComplete={props.onComplete}/>:
    <LiveCapture {...props} onProfile={()=>setProfile(true)}/>;
}
const LiveCapture: React.FC<LiveScanViewProps & {onProfile:()=>void}> = ({
  onProfile,
  open,
  onClose,
  settings,
  onComplete,
  onSwitchToUpload,
  onUpdateSettings,
}) => {
  const isTargetScan = settings.liveTarget === 'object';
  const walking=!isTargetScan&&settings.scanMotion==='walk';
  const activeMode=walking?'walk':isTargetScan?'object':'room';
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const simCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const simRendererRef = useRef<SimRoomRenderer | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mapperRef = useRef<LiveRoomMapper | null>(null);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(false);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const skipFinishRef = useRef<AbortController | null>(null);
  const simYawRef = useRef<number>(0);

  const [cameraState, setCameraState] = useState<'starting' | 'ready' | 'error' | 'sim'>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode|'cad'>('cad');
  const [pointColorMode, setPointColorMode] = useState<PointColorMode>('rgb');
  const [modelRenderMode, setModelRenderMode] = useState<ModelRenderMode>('realistic');
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [liveScan, setLiveScan] = useState<RoomScanResult | null>(null);
  const [stats, setStats] = useState<ExtendedLiveStats>(INITIAL_STATS);
  const [overlays, setOverlays] = useState<LiveVlmOverlayItem[]>([]);
  const [frameAspect, setFrameAspect] = useState(3 / 4);
  const [finishing, setFinishing] = useState<{ done: number; total: number } | null>(null);

  const cameraRequest = useRef(0);
  const stopCameraStream = useCallback(() => {
    ++cameraRequest.current;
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
  }, []);

  const startCamera = useCallback(async () => {
    stopCameraStream();
    const ticket = cameraRequest.current;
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
          // 4:3 uses the whole sensor; 16:9 would crop the field of view
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });

      if (!mountedRef.current || ticket !== cameraRequest.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      setCameraState('ready');
      setIsScanning(true);

      requestAnimationFrame(() => {
        const video = videoRef.current;
        if (video && streamRef.current === stream) {
          video.srcObject = streamRef.current;
          video.play().catch(() => {});
        }
      });
    } catch (err) {
      if (!mountedRef.current || ticket !== cameraRequest.current) return;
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
    simYawRef.current = 0;
    setSelectedObjectId(null);
    setOverlays([]);
    setStats(INITIAL_STATS);
    setFinishing(null);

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
      skipFinishRef.current?.abort();
      stopIngestionLoop();
      stopCameraStream();
      mapper.dispose();
      mapperRef.current = null;
    };
  }, [open, settings, startCamera, stopCameraStream, stopIngestionLoop]);

  // Keep the screen on: during a slow turn nobody touches it, and a sleeping phone stops the camera
  useEffect(() => {
    if (!open || !('wakeLock' in navigator)) return;
    let closed = false;
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (closed) void lock.release();
        else wakeLockRef.current = lock;
      } catch {
        // Refused, e.g. in battery saver mode
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', acquire);
      void wakeLockRef.current?.release();
      wakeLockRef.current = null;
    };
  }, [open]);

  // Bind DeviceOrientationEvent while open (when using real camera)
  useEffect(() => {
    if (!open || cameraState === 'sim') return;

    const onOrientation = (ev: DeviceOrientationEvent) => {
      const mapper = mapperRef.current;
      if (!mapper) return;
      const angles = cameraAnglesFromOrientation(ev.alpha, ev.beta, ev.gamma);
      if (angles) mapper.updateOrientation(angles.yaw, angles.pitch, ev.timeStamp);
    };

    window.addEventListener('deviceorientation', onOrientation);
    return () => {
      window.removeEventListener('deviceorientation', onOrientation);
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

  // Frame ingestion loop
  useEffect(() => {
    stopIngestionLoop();
    if (!open || !isScanning) return;
    if (cameraState !== 'ready' && cameraState !== 'sim') return;

    const tick = async (capturedAt?: number) => {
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
        simYawRef.current += 0.14;
        const pitch = -0.09 + Math.sin(simYawRef.current * 1.4) * 0.03;
        simRendererRef.current.renderFrame(simYawRef.current, pitch);
        mapper.updateOrientation(simYawRef.current, pitch);
        source = canvas;
        setFrameAspect(canvas.width / canvas.height);
      } else {
        const video = videoRef.current;
        if (!video || video.readyState < 2 || video.videoWidth === 0) return;
        source = video;
        setFrameAspect(video.videoWidth / video.videoHeight);
      }

      inFlightRef.current = true;
      try {
        await mapper.ingestFrame(source, capturedAt);
      } catch {
        // swallow single frame error so live stream stays resilient
      } finally {
        inFlightRef.current = false;
      }
    };

    const video = videoRef.current;
    if (cameraState === 'ready' && video?.requestVideoFrameCallback) {
      // Inside this callback the video shows exactly the picture the timestamp belongs to
      let handle = 0;
      let lastAt = -Infinity;
      const onFrame: VideoFrameRequestCallback = (now, metadata) => {
        handle = video.requestVideoFrameCallback(onFrame);
        if (now - lastAt < FRAME_INTERVAL_MS) return;
        lastAt = now;
        void tick(metadata.captureTime ?? metadata.presentationTime - TYPICAL_CAMERA_DELAY_MS);
      };
      handle = video.requestVideoFrameCallback(onFrame);
      return () => video.cancelVideoFrameCallback(handle);
    }
    timerRef.current = window.setInterval(
      () => void tick(cameraState === 'ready' ? performance.now() - TYPICAL_CAMERA_DELAY_MS : undefined),
      FRAME_INTERVAL_MS
    );
    return () => stopIngestionLoop();
  }, [open, isScanning, cameraState, stopIngestionLoop]);

  const latestId=liveScan?.objects.reduce((prev,o)=>!prev||o.frameFirstSeen>prev.frameFirstSeen?o:prev,liveScan.objects[0])?.id;
  const activeItem=liveScan?.objects.find(o=>o.id===selectedObjectId)??liveScan?.objects.find(o=>o.id===latestId)??null;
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
    // Frames from the real camera do not belong in the simulated room
    handleReset();
    setCameraState('sim');
    setIsScanning(true);
  };

  const handleReset = () => {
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

  const handleFinishAndSave = async () => {
    const mapper = mapperRef.current;
    if (!mapper || finishing) return;
    stopIngestionLoop();
    stopCameraStream();
    setIsScanning(false);
    setFinishing({ done: 0, total: 0 });
    const skip = new AbortController();
    skipFinishRef.current = skip;

    const now = new Date();
    const timeTag = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    try {
      const result = await mapper.finish(`${isTargetScan ? '室外物体' : '实时扫描房间'} ${timeTag}`, setFinishing, skip.signal);
      // Closed in the meantime
      if (mapperRef.current !== mapper) return;
      onComplete(cameraState==='sim'?{...result,isDemo:true,title:'模拟扫描 · '+timeTag}:result);
      onClose();
    } finally {
      setFinishing(null);
    }
  };

  const discard = async (title:string,action:string,resume=false)=>{
    if(!stats.frameCount)return true;
    const mapper=mapperRef.current;
    stopIngestionLoop();
    setIsScanning(false);
    const ok=await ask({title,note:'本次未保存的扫描将被清空。',action,danger:true});
    if(!mountedRef.current||mapperRef.current!==mapper)return false;
    if(!ok || resume)setIsScanning(isScanning);
    return !!ok;
  };
  const handleClose = async () => {
    if(finishing||!await discard('退出实时建图？','退出'))return;
    stopIngestionLoop();
    stopCameraStream();
    setIsScanning(false);
    onClose();
  };

  const vlmBadge = (() => {
    if (!settings.vlm.enabled||(settings.vlm.provider!=='builtin'&&!settings.vlm.apiKey.trim())) {
      return { text: '仅本地建图', cls: 'vlm-idle' };
    }
    if (stats.vlmStatus === 'analyzing') {
      return { text: '云端识别中', cls: 'vlm-busy' };
    }
    if (stats.vlmStatus === 'ready') {
      return {
        text: stats.vlmCalls > 0 ? `云端已识别 ${stats.vlmCalls}次` : '云端就绪',
        cls: 'vlm-ok',
      };
    }
    if (stats.vlmStatus === 'used_up') {
      return { text: '云端额度用完，改用本机识别', cls: 'vlm-err' };
    }
    if (stats.vlmStatus === 'error') {
      return { text: '云端重试中', cls: 'vlm-err' };
    }
    return { text: '云端待命', cls: 'vlm-idle' };
  })();

  const depthEngineLabel = (() => {
    if(walking)return '视觉跟踪';
    if (stats.depthEngine === 'ai_depth') return 'AI深度';
    if (stats.depthModel.state === 'loading') {
      return stats.depthModel.progress > 0 ? `深度模型 ${stats.depthModel.progress}%` : '深度模型加载中';
    }
    if (stats.depthModel.state === 'failed') return '深度模型加载失败';
    return stats.depthModel.state === 'ready' ? 'AI深度就绪' : '平面光流';
  })();

  const cameraHint = (() => {
    if(activeItem?.rawLabel==='geometry' && activeItem.surface)return '尺寸未标定 · 可在单件取形输入实测高度';
    if(walking)return cameraState==='sim'?'模拟画面仅旋转，请切换原地环拍':stats.trackingHint||'保持朝向，缓慢侧移 · 相对尺度';
    if (cameraState === 'sim') return '模拟画面 · 仅用于体验识别与实体拟合';
    if (isTargetScan) {
      if (stats.depthModel.state !== 'ready' && stats.objectCount === 0) return '正在准备深度模型，请对准完整目标';
      if (stats.targetFrame === 'missing') {
        return stats.objectCount > 0 ? '没认出是什么，先按画面中央的东西建模，继续绕着走' : '没找到目标，请把它放在画面中央，脚下地面也拍到';
      }
      if (stats.targetFrame === 'cut') return '目标没拍全，站远一点，脚下的地面也要拍到';
      if (stats.turningTooFast) return '走慢一点，画面糊了会测不准';
      if (stats.coveragePct >= 95) return '已经看到各个面，可以点「完成并保存」';
      return stats.objectCount > 0
        ? '继续绕着它走，始终对准中心；走不过去也可以直接保存'
        : '整个目标和脚下地面都拍进画面，对准它慢慢绕着走';
    }
    if (stats.turningTooFast) return '转慢一点，画面糊了会认不准家具';
    if (stats.frameCount > 6 && stats.pitchDeg > -8 && stats.coveragePct < 95) return '手机稍微朝下，让墙脚和地面入镜，尺寸更准';
    if (stats.coveragePct >= 95) {
      return stats.pendingViews > 0 ? '已转满一圈，可以点「完成并保存」，剩余画面会自动补认' : '已转满一圈，可以点「完成并保存」';
    }
    return '竖屏握持手机，站在原地缓慢转一整圈';
  })();
  const nextModelMode = (): ModelRenderMode =>
    modelRenderMode === 'realistic' ? 'hybrid' : modelRenderMode === 'hybrid' ? 'clay' : 'realistic';
  const modelModeLabel =
    modelRenderMode === 'realistic' ? '实景材质' : modelRenderMode === 'hybrid' ? '虚实融合' : '建筑白模';

  const engineStatus=stats.detector?.state==='loading'?'本地识别加载中 '+Math.round(stats.detector.progress)+'%':
    stats.detector?.state==='failed'?'模型未加载 · 几何推测':
    settings.vlm.enabled?vlmBadge.text:settings.mode==='dfm_fast'?'本机几何推测':'本机识别';
  return (
    <div className="live-studio-overlay">
      {/* TOP COMPACT HUD BAR */}
      <header className="live-hud-bar">
        <div className="live-hud-left">
          <button className="icon-btn" onClick={handleClose} aria-label="返回" title="关闭实时建图">
            <X size={18} />
          </button>
          <div key={isScanning?"record":"pause"} className={`live-status-pill ${isScanning ? 'recording' : 'paused'}`}>
            <span className="live-dot" />
            <span>{isScanning ? (cameraState === 'sim' ? '模拟建图' : '实时建图') : '已暂停'}</span>
          </div>
        </div>

        <div className="live-stats-strip">
          <span>{stats.frameCount} 帧</span><span>{stats.objectCount} 件</span>
          <span title={stats.vlmLastError||depthEngineLabel}>{engineStatus}</span>
          {!walking&&<span>覆盖 {Math.round(stats.coveragePct)}%</span>}
        </div>
        <div className="live-view-toggle">
          <button className={layoutMode==='cad'?'active':''} onClick={()=>setLayoutMode('cad')}>CAD 实体</button>
          <button
            className={layoutMode === 'split' ? 'active' : ''}
            onClick={() => setLayoutMode('split')}
            title="双 3D 视图"
          >
            <Columns2 size={13} />
            <span>对照</span>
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

          <div className="live-target-switch" role="group" aria-label="扫描对象">
            {(
              [
                ['room', '原地环拍'],
                ['walk', '移动跟踪'],
                ['object', '室外物体'],['profile','单件取形'],
              ] as const
            ).map(([target, label]) => (
              <button
                key={target}
                className={activeMode === target ? 'active' : ''}
                disabled={finishing !== null}
                onClick={async () => {
                  if(activeMode===target||!await discard('切换至'+label+'？','切换'))return;
                  if(target==='profile'){onProfile();return}
                  onUpdateSettings({...settings,liveTarget:target==='object'?'object':'room',scanMotion:target==='walk'?'walk':'pan360'});
                }}
              >
                {label}
              </button>
            ))}
          </div>
      {/* MAIN SPLIT WORKSPACE */}
      <div className="live-split-body">
        {/* CAMERA + 2D VLM OVERLAY PANE */}
        <section className="live-camera-pane">
          {/* Sized like the camera picture, so boxes given in picture coordinates line up */}
          <div className="live-picture" style={{ '--picture-aspect': frameAspect } as React.CSSProperties}>
          {cameraState === 'sim' ? (
            <canvas ref={simCanvasRef} width={480} height={360} className="live-video-el" />
          ) : (
            <video ref={videoRef} playsInline muted autoPlay className="live-video-el" />
          )}
            {(cameraState === 'ready' || cameraState === 'sim') && (
              <div className="live-overlay-layer">
              {/* Subtle center scanning reticle */}
              <div className={`scan-reticle ${isScanning ? 'active' : ''}`}>
                <span className="reticle-corner tl" />
                <span className="reticle-corner tr" />
                <span className="reticle-corner bl" />
                <span className="reticle-corner br" />
              </div>

              {/* Cloud VLM 2D object bounding boxes */}
              {overlays.map((item, idx) => {
                const topPct = Math.max(0, Math.min(95, item.y * 100));
                const leftPct = Math.max(0, Math.min(95, item.x * 100));
                const widthPct = Math.max(4, Math.min(100 - leftPct, item.w * 100));
                const heightPct = Math.max(4, Math.min(100 - topPct, item.h * 100));
                const labelInside = topPct < 9;

                return (
                  <button
                    type="button" key={`${item.name}-${idx}`}
                    disabled={!item.objectId||!liveScan?.objects.some(o=>o.id===item.objectId)}
                    onClick={()=>{setSelectedObjectId(item.objectId??null);setLayoutMode('cad')}}
                    aria-label={'定位'+item.name}
                    className="live-det-box"
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`,
                    }}
                  >
                    <span className={`live-det-label ${labelInside ? 'inside' : ''}`}>
                      {item.name}{item.confidence!==undefined?' '+Math.round(item.confidence*100)+'%':''}
                    </span>
                  </button>
                );
              })}
              </div>
            )}
          </div>

          {(cameraState === 'ready' || cameraState === 'sim') && (
            <div className="live-overlay-layer">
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
              <div className={`live-camera-hint ${stats.turningTooFast ? 'is-warning' : ''}`}>
                {cameraHint}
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
                    onClick={async () => {
                      if(await discard('切换到素材导入？','切换'))onSwitchToUpload();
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
          {liveScan&&layoutMode==='cad'&&<>
            {stats.frameCount===0&&!activeItem?<div className="cad-empty">
              <strong>{isTargetScan?'对准目标':'等待画面'}</strong>
              <span>{walking?'侧移手机，保持画面重叠':'识别到物体后会显示尺寸与位置'}</span>
              <button onClick={async()=>{if(await discard('切换到实时取形？','切换'))onProfile()}}>试用单件实时取形</button></div>:
            <CadViewport scan={liveScan} selected={activeItem} onSelect={setSelectedObjectId} live/>}
            {liveScan.objects.length>0&&<div className="live-parts">
              <button aria-pressed={!selectedObjectId} onClick={()=>setSelectedObjectId(null)}>跟随最新</button>
              {liveScan.objects.map(o=><button key={o.id} aria-pressed={o.id===selectedObjectId} onClick={()=>setSelectedObjectId(o.id)}>{o.name}</button>)}
            </div>}
            {stats.frameCount>0&&<SolidData live item={activeItem} scan={liveScan}/>}
          </>}
          {liveScan && layoutMode!=='cad' && (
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

          {layoutMode!=='cad'&&<div className="live-floating-toggles">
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
          </div>}

          {layoutMode!=='cad'&&stats.frameCount === 0 && (
            <div className="live-empty-banner">
              {isTargetScan
                ? '对准一个物体或建筑，绕着它走，这里会显示它的模型和尺寸'
                : '竖屏原地缓慢转一整圈，3D 点云与房间模型将在此实时生长'}
            </div>
          )}
        </section>
      </div>

      {finishing && (
        <div className="live-finishing" role="status">
          <Radio size={26} className="pulse-icon" />
          <p>
            {finishing.total > 0
              ? `正在补认剩余画面并测量尺寸 ${finishing.done}/${finishing.total}`
              : '正在测量尺寸...'}
          </p>
          <button className="btn-secondary" onClick={() => skipFinishRef.current?.abort()}>
            跳过，直接保存
          </button>
        </div>
      )}

      {/* BOTTOM ACTION BAR */}
      <footer className="live-action-bar">
        <button
          className={`live-ctrl-btn ${isScanning ? 'is-active' : ''}`}
          disabled={cameraState==='starting'||!!finishing} onClick={handleToggleScan}
        >
          {isScanning ? <Pause size={16} /> : <Play size={16} />}
          <span>{isScanning ? '暂停' : '继续'}</span>
        </button>

        <button className="live-ctrl-btn" disabled={!!finishing} onClick={async()=>{if(await discard('重新开始扫描？','重新开始',true))handleReset()}} title="清空当前扫描重新开始" >
          <RotateCcw size={15} />
          <span>重置</span>
        </button>

        {cameraState !== 'ready' && cameraState !== 'sim' && (
          <button className="live-ctrl-btn" onClick={handleStartSim} title="无摄像头时用模拟画面测试">
            <Radio size={15} />
            <span>演示</span>
          </button>
        )}

        <button
          className="btn-primary live-finish-btn"
          disabled={stats.frameCount < 1 || (walking && stats.pointCount===0) || finishing !== null}
          onClick={handleFinishAndSave}
        >
          <CheckCircle2 size={16} />
          <span>{cameraState==='sim'?'查看模拟结果':'完成并保存'}</span>
        </button>
      </footer>
    </div>
  );
};
