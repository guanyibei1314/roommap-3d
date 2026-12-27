import { errorText, logEvent } from '../engine/log';
import { isCloudVlmConfigured } from '../engine/vlmRequest';
import {TrackingBoxes,ViewGuide,EvidenceData} from './LiveEvidence';
import {coverageHint} from '../engine/liveProjection';
import {ask,feedback} from '../experience';
import { BoxMeter, type BoxCapture } from './BoxMeter';
import { validLensHeight } from '../engine/panGeometry';
import {CadViewport} from './CadViewport';
import {ProfileStudio} from './ProfileStudio';
import {SolidData} from './SolidData';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Columns2,
  Layers,
  Pause,
  Play,
  Radio,
  Ruler,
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

// Geometry sampling and video overlays have independent budgets. Retain the original
// simulation cadence, since that renderer advances by a fixed angle per frame.
const FRAME_INTERVAL_MS = 300;
/** Assumed where the browser does not tell when a picture was taken. */
const TYPICAL_CAMERA_DELAY_MS = 100;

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
  const [enlarged,setEnlarged]=useState(false);
  const [largeModel,setLargeModel]=useState(false);
  const [boxShot,setBoxShot]=useState<BoxCapture|null>(null);
  const measuredHeight = validLensHeight(settings.lensHeightMm) ? settings.lensHeightMm : undefined;
  const [boxes,setBoxes]=useState(true);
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
      const { width, height, frameRate } = stream.getVideoTracks()[0]?.getSettings() ?? {};
      logEvent('info', 'camera_ready', { width, height, frameRate: frameRate && Math.round(frameRate) });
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
      logEvent('error', 'camera_failed', { message: errorText(err) });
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
    setEnlarged(false);
    setLargeModel(false);
    setSelectedObjectId(null);
    setOverlays([]);
    setStats(INITIAL_STATS);
    setBoxShot(null);
    setFinishing(null);

    const mapper = new LiveRoomMapper(settings, (update) => {
      if (!mountedRef.current) return;
      setLiveScan(update.scan);
      setStats(update.stats);
      setOverlays(update.overlays);
    });
    mapperRef.current = mapper;
    logEvent('info', 'scan_opened', {
      target: settings.liveTarget,
      motion: settings.scanMotion,
      mode: settings.mode,
      cloud: isCloudVlmConfigured(settings.vlm),
    });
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

    let interval=cameraState==='sim'?FRAME_INTERVAL_MS:150;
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
        const start=performance.now();
        await mapper.ingestFrame(source, capturedAt);
        const budget=Math.min(360,Math.max(125,(performance.now()-start)*3.5));
        if(cameraState!=='sim')interval=interval*.75+budget*.25;
      } catch (err) {
        // One bad frame must not stop the scan
        logEvent('warn', 'frame_failed', { message: errorText(err) });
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
        if (now - lastAt < interval) return;
        lastAt = now;
        void tick(metadata.captureTime ?? metadata.presentationTime - TYPICAL_CAMERA_DELAY_MS);
      };
      handle = video.requestVideoFrameCallback(onFrame);
      return () => video.cancelVideoFrameCallback(handle);
    }
    let lastAt=-Infinity;
    timerRef.current = window.setInterval(()=>{
      const now=performance.now();
      if(now-lastAt<interval-3)return;
      lastAt=now;
      void tick(cameraState==='ready'?now-TYPICAL_CAMERA_DELAY_MS:undefined)
    },cameraState==='sim'?FRAME_INTERVAL_MS:50);
    return () => stopIngestionLoop();
  }, [open, isScanning, cameraState, stopIngestionLoop]);

  const latestId=liveScan?.objects.reduce((prev,o)=>!prev||o.frameFirstSeen>prev.frameFirstSeen?o:prev,liveScan.objects[0])?.id;
  const locked=liveScan?.objects.find(o=>o.id===selectedObjectId)??null;
  const inFrame=overlays.reduce<LiveVlmOverlayItem|undefined>((best,o)=>
   !best||Math.abs(o.x+o.w/2-.5)<Math.abs(best.x+best.w/2-.5)?o:best,undefined);
  const activeItem=locked??liveScan?.objects.find(o=>o.id===(inFrame?.objectId??latestId))??null;
  const aim=coverageHint(stats.coveredSectors??[],stats.yawDeg);
  if (!open) return null;

  const adjustHeight = async () => {
    const mapper=mapperRef.current;
    setIsScanning(false);
    const raw=await ask({title:'镜头离地高度（毫米）',
      note:'量后置镜头中心到地面的垂直高度，整圈尽量保持等高。输入 0 恢复默认。'+(stats.frameCount?'修改后会重新开始扫描，当前未保存画面会清空。':''),
      initial:measuredHeight?String(measuredHeight):'', action:stats.frameCount?'修改并重扫':'使用实测值'});
    if(!mountedRef.current||mapper!==mapperRef.current)return;
    const mm=Number(raw);
    if(!raw?.trim() || mm===(measuredHeight??0)){setIsScanning(isScanning);return}
    if(!validLensHeight(mm)){
      if(mm!==0){feedback('请输入 400 到 2200 的整数，单位为毫米','error');setIsScanning(isScanning);return}
    }
    onUpdateSettings({...settings,lensHeightMm:mm||undefined});
  };
  const openBox = () => {
    const mapper=mapperRef.current,source=videoRef.current;
    if(!mapper||!source?.videoWidth||!source.videoHeight||source.readyState<2)return;
    const time=performance.now()-TYPICAL_CAMERA_DELAY_MS;
    const pose=mapper.boxPose(time);
    if(!pose)return;
    const canvas=document.createElement('canvas');
    canvas.width=source.videoWidth;
    canvas.height=source.videoHeight;
    const ctx=canvas.getContext('2d');
    if(!ctx)return;
    ctx.drawImage(source,0,0);
    const visible=mapper.previewOverlays(time);
    const items=mapper.getCurrentScan().objects.filter(o=>!o.manualPoint && !o.part);
    // Never silently replace the last recognised item after the user has panned away.
    const selected=items.find(o=>o.id===locked?.id&&(o.boxReading||visible.some(b=>b.objectId===o.id)))?.id;
    setBoxShot({pose,items,selected,resume:isScanning,width:canvas.width,height:canvas.height,pixels:()=>ctx.getImageData(0,0,canvas.width,canvas.height),image:canvas.toDataURL('image/png')});
    setIsScanning(false);
  };
  const closeBox=()=>{setIsScanning(!!boxShot?.resume);setBoxShot(null)};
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
    setEnlarged(false);
    setLargeModel(false);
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
    } catch (err) {
      logEvent('error', 'finish_failed', { message: errorText(err) });
      if (mountedRef.current) feedback('保存失败，请再点一次「完成并保存」', 'error');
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
    if(activeItem?.boxReading)return '双面测量已锁定 · '+(activeItem.boxReading.check?'已用另一条边复核':'尚未独立复核');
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
    if(stats.frameCount>6&&stats.pitchDeg>0&&stats.coveragePct<95)return '镜头略向下，让墙脚入镜';
    if (stats.coveragePct >= 100) {
      return stats.pendingViews>0?'方向已覆盖，仍有画面待识别':'方向已覆盖，可保存并复核尺寸';
    }
    return stats.frameCount>4?aim+' · 保持原地':'原地缓慢转身，让地面和墙脚入镜';
  })();
  const nextModelMode = (): ModelRenderMode =>
    modelRenderMode === 'realistic' ? 'hybrid' : modelRenderMode === 'hybrid' ? 'clay' : 'realistic';
  const modelModeLabel =
    modelRenderMode === 'realistic' ? '实景材质' : modelRenderMode === 'hybrid' ? '虚实融合' : '建筑白模';

  const engineStatus=stats.detector?.state==='loading'?'本地识别加载中 '+Math.round(stats.detector.progress)+'%':
    stats.detector?.state==='failed'?'模型未加载 · 几何推测':
    settings.vlm.enabled?vlmBadge.text:settings.mode==='dfm_fast'?'本机几何推测':'本机识别';
  return (
    <div className="live-studio-overlay field-studio" data-enlarged={enlarged} data-large-model={largeModel}>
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
          <span>采纳 {stats.frameCount} 帧</span><span>{stats.objectCount} 件</span>
          <span title={stats.vlmLastError||depthEngineLabel}>{engineStatus}</span>
          {!walking&&<span>覆盖 {Math.round(stats.coveragePct)}%</span>}
          {activeMode==='room'&&cameraState==='ready'&&<button className="height-chip" onClick={adjustHeight} aria-label="设置镜头离地高度">{measuredHeight?'镜头高 '+measuredHeight+' mm':'设镜头高'}</button>}
          {activeMode==='room'&&<span className="range-state">{stats.depthModel.state==='loading'?'深度准备中':stats.depthEngine==='ai_depth'?'深度估算':walking||isTargetScan?'相对尺度':'平面估算'}</span>}
        </div>
        <div className="live-view-toggle" onClick={()=>{setEnlarged(false);setLargeModel(false)}}>
          <button className={layoutMode==='cad'?'active':''} onClick={()=>setLayoutMode('cad')}>CAD 实体</button>
          <button
            className={layoutMode === 'split' ? 'active' : ''}
            onClick={() => setLayoutMode('split')}
            title="拖动滑块对照点云与实体"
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
        <section className="live-camera-pane" aria-hidden={largeModel} inert={largeModel}>
          {/* Sized like the camera picture, so boxes given in picture coordinates line up */}
          <div className="live-picture" style={{ '--picture-aspect': frameAspect } as React.CSSProperties}>
          {cameraState === 'sim' ? (
            <canvas ref={simCanvasRef} width={480} height={360} className="live-video-el" />
          ) : (
            <video ref={videoRef} playsInline muted autoPlay className="live-video-el" />
          )}
            {(cameraState === 'ready' || cameraState === 'sim') && (
              <div className="live-overlay-layer">
              {(!overlays.length||!boxes)&&<div className={'scan-reticle'+(isScanning?' active':'')}>
                <span className="reticle-corner tl"/><span className="reticle-corner tr"/>
                <span className="reticle-corner bl"/><span className="reticle-corner br"/>
              </div>}
              {!largeModel&&boxes&&isScanning&&<TrackingBoxes key={liveScan?.id} mapper={mapperRef} stream={videoRef} items={overlays} selected={selectedObjectId}
                delay={TYPICAL_CAMERA_DELAY_MS} choose={id=>{setSelectedObjectId(id);setEnlarged(false);if(layoutMode==='pointcloud')setLayoutMode('cad')}}/>}
              </div>
            )}
          </div>
          {(cameraState==='ready'||cameraState==='sim')&&<ViewGuide aspect={frameAspect} stats={stats} room={activeMode==='room'} enlarged={enlarged} toggle={()=>setEnlarged(!enlarged)}
           boxes={boxes} showBoxes={()=>setBoxes(!boxes)}/>}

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

        {(cameraState==='ready'||cameraState==='sim')&&<div className={'capture-guidance'+(stats.turningTooFast?' caution':'')}>
         <i/>{!isScanning?'已暂停采集 · 点击继续恢复建图':largeModel?'正在采集 · 点收起可返回取景':cameraHint}
        </div>}
        <section className="live-3d-pane" data-layout={layoutMode}>
          {liveScan && layoutMode!=='whitemodel'&&(
            stats.frameCount===0&&!activeItem?<div className="cad-empty">
              <strong>{isTargetScan?'对准目标':'等待画面'}</strong>
              <span>{walking?'侧移手机，保持画面重叠':'识别到物体后会显示尺寸与位置'}</span>
              <button onClick={async()=>{if(await discard('切换到实时取形？','切换'))onProfile()}}>试用单件实时取形</button>
            </div>:<CadViewport scan={liveScan} selected={layoutMode==='cad'?activeItem:locked} onSelect={setSelectedObjectId} live paused={enlarged}
              evidence={layoutMode==='cad'?(activeItem?undefined:'pointcloud'):layoutMode}
              expanded={largeModel} expand={()=>setLargeModel(!largeModel)}
              planar={!walking&&!isTargetScan&&stats.depthEngine!=='ai_depth'}
              pointColor={pointColorMode} toggleColor={()=>setPointColorMode(m=>m==='rgb'?'height':'rgb')}/>
          )}
          {liveScan&&layoutMode==='whitemodel'&&<>
            <DualViewport3D scan={liveScan} layoutMode={layoutMode} pointColorMode={pointColorMode}
              modelRenderMode={modelRenderMode} syncCameras showThumbnails={false}
              replayFrame={-1} selectedObjectId={selectedObjectId} onSelectObject={setSelectedObjectId}
              measureMode={false} isLive paused={enlarged}/>
            <div className="live-floating-toggles">
              <button className="live-color-toggle" onClick={()=>setModelRenderMode(nextModelMode())}
                title="切换 3D 建模风格"><Layers size={13}/><span>{modelModeLabel}</span></button>
            </div>
          </>}
          {liveScan&&liveScan.objects.length>0&&(
           <div className="live-parts">
             <button aria-pressed={!locked} onClick={()=>setSelectedObjectId(null)}>{layoutMode==='cad'?'跟随镜头':'全部'}</button>
             {liveScan.objects.map(o=><button key={o.id} aria-pressed={o.id===locked?.id}
               onClick={()=>setSelectedObjectId(o.id===locked?.id?null:o.id)}>{o.name}</button>)}
           </div>
          )}
          {liveScan&&stats.frameCount>0&&(
            layoutMode==='cad'&&activeItem?<SolidData live item={activeItem} scan={liveScan}/>:
             <EvidenceData item={activeItem} mode={layoutMode} inspect={()=>{
              setSelectedObjectId(activeItem?.id??null);setLayoutMode('cad')
             }}/>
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

      {boxShot&&<BoxMeter shot={boxShot} lensHeight={measuredHeight} cancel={closeBox} apply={(m,o)=>{
        const mapper=mapperRef.current;
        if(!mapper)return;
        const id=mapper.storeBox(m,boxShot.pose,o);
        setSelectedObjectId(id);
        setLayoutMode('cad');setEnlarged(false);setLargeModel(false);
        closeBox();
      }}/>}
      {/* BOTTOM ACTION BAR */}
      <footer className="live-action-bar">
        <button
          className={`live-ctrl-btn ${isScanning ? 'is-active' : ''}`}
          disabled={cameraState==='starting'||!!finishing} onClick={handleToggleScan}
        >
          {isScanning ? <Pause size={16} /> : <Play size={16} />}
          <span>{isScanning ? '暂停' : '继续'}</span>
        </button>

        {activeMode==='room' && cameraState==='ready'&&
         <button className="live-ctrl-btn open-meter" title="用两个面测量落地方体" disabled={!stats.frameCount||!!finishing} onClick={openBox}><Ruler size={15}/><span>量方体</span></button>}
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
