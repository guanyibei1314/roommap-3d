import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  Compass,
  Film,
  Images,
  Loader2,
  Radio,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { PipelineProgress, RawKeyframe, RoomScanResult, ScanSettings } from '../types';
import { extractKeyframesFromPhotos, extractKeyframesFromVideo } from '../engine/videoExtractor';
import { processKeyframesVision } from '../engine/visionAI';
import { errorText, logEvent } from '../engine/log';
import { reconstructAndFitRoom } from '../engine/reconstruct';
import { countFloorOverlaps } from '../engine/roomFitter';
import { isCloudVlmConfigured } from '../engine/vlmRequest';
import { cameraAnglesFromOrientation } from '../engine/deviceOrientation';

interface ScanModalProps {
  open: boolean;
  onClose: () => void;
  settings: ScanSettings;
  onUpdateSettings: (next: ScanSettings) => void;
  onScanComplete: (result: RoomScanResult) => void;
  onSwitchToLive?: () => void;
}

type InputTab = 'video' | 'camera' | 'photos';

export const ScanModal: React.FC<ScanModalProps> = ({
  open,
  onClose,
  settings,
  onUpdateSettings,
  onScanComplete,
  onSwitchToLive,
}) => {
  const [tab, setTab] = useState<InputTab>('video');
  const [roomTitle, setRoomTitle] = useState('我的房间扫描');
  const extraction = useRef<AbortController|null>(null);
  useEffect(()=>()=>extraction.current?.abort(),[]);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState<PipelineProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Live Camera + Gyroscope state
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [capturedFrames, setCapturedFrames] = useState<RawKeyframe[]>([]);
  const [gyroHeading, setGyroHeading] = useState<number | null>(null);
  const [gyroBeta, setGyroBeta] = useState<number | null>(null);

  // Cleanup camera stream when modal closes or tab switches
  const pendingCamera = useRef(0);
  const [requesting,setRequesting]=useState(false);
  const stopCamera = () => {
    ++pendingCamera.current;
    setRequesting(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!open || tab !== 'camera') {
      stopCamera();
    }
    return () => stopCamera();
  }, [open, tab]);

  // Listen to smartphone gyroscope (DeviceOrientationEvent) when camera is active
  useEffect(() => {
    if (!cameraActive) return;
    const handler = (ev: DeviceOrientationEvent) => {
      const angles = cameraAnglesFromOrientation(ev.alpha, ev.beta, ev.gamma);
      if (!angles) return;
      if (angles.yaw !== null) setGyroHeading(Math.round(((angles.yaw * 180) / Math.PI + 360) % 360));
      setGyroBeta(Math.round((angles.pitch * 180) / Math.PI));
    };
    window.addEventListener('deviceorientation', handler);
    return () => window.removeEventListener('deviceorientation', handler);
  }, [cameraActive]);

  if (!open) return null;

  const startCamera = async () => {
    const ticket = ++pendingCamera.current;
    setRequesting(true);
    setError(null);
    try {
      // Request iOS orientation permission if present (Android Honor 200 Pro grants directly)
      const doe = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
      if (typeof doe?.requestPermission === 'function') {
        try {
          await doe.requestPermission();
        } catch {
          // ignore orientation permission denial
        }
      }
      if(ticket !== pendingCamera.current)return;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      if(ticket!==pendingCamera.current){
        stream.getTracks().forEach(t=>t.stop());
        return;
      }
      setRequesting(false);
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current && streamRef.current===stream) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch (e) {
      if(ticket!==pendingCamera.current)return;
      setRequesting(false);
      setError(
        e instanceof Error
          ? `无法打开手机摄像头（${e.message}）。请确认通过 HTTPS 打开网页，或直接使用「上传扫房视频」模式。`
          : '无法打开摄像头'
      );
    }
  };

  const captureCameraFrame = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const maxDim = 512;
    const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
    const width = Math.round(v.videoWidth * scale);
    const height = Math.round(v.videoHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(v, 0, 0, width, height);

    const frame: RawKeyframe = {
      index: capturedFrames.length,
      timestamp: capturedFrames.length * 1.0,
      width,
      height,
      dataUrl: canvas.toDataURL('image/jpeg', 0.86),
      gyroYaw: gyroHeading ?? undefined,
      gyroPitch: gyroBeta ?? undefined,
    };
    setCapturedFrames((prev) => [...prev, frame]);
  };

  const runFullPipeline = async (keyframes: RawKeyframe[]) => {
    if (keyframes.length < 3) {
      setError('至少需要 3 帧清晰画面才能重建房间 3D 结构');
      return;
    }
    setProcessing(true);
    setError(null);

    const startedAt = Date.now();
    logEvent('info', 'import_start', { pictures: keyframes.length, motion: settings.scanMotion, cloud: isCloudVlmConfigured(settings.vlm) });
    try {
      const { frames, pipelineMode } = await processKeyframesVision(
        keyframes,
        settings,
        (p) => setProgress(p)
      );

      const vlmActive =
        settings.vlm.enabled &&
        (settings.vlm.provider === 'builtin' || Boolean(settings.vlm.apiKey));

      setProgress({
        stage: vlmActive ? 'vlm_refine' : 'fitting',
        percent: 88,
        message: vlmActive
          ? '正在进行点云墙体拟合与云端视觉语义标注...'
          : '正在执行地面/墙面拟合与家具 3D 聚类...',
      });

      const result = await reconstructAndFitRoom(
        frames,
        pipelineMode,
        settings,
        roomTitle.trim() || '我的房间扫描',
        (p) => setProgress(p)
      );

      setProgress({
        stage: 'done',
        percent: 100,
        message: '3D 房间地图构建完成！',
      });

      logEvent(result.vlmError ? 'warn' : 'info', 'import_finished', {
        ms: Date.now() - startedAt,
        size: result.structure.sizeSource,
        objects: result.objects.length,
        overlaps: countFloorOverlaps(result.objects),
        points: result.pointCloud.count,
        message: result.vlmError,
      });
      stopCamera();
      setCapturedFrames([]);
      onScanComplete(result);
      onClose();
    } catch (e) {
      logEvent('error', 'import_failed', { step: 'reconstruct', message: errorText(e) });
      setError(e instanceof Error ? e.message : '重建失败，请重试');
    } finally {
      setProcessing(false);
    }
  };

  const handleVideoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProcessing(true);
    setError(null);
    e.target.value='';
    const controller=new AbortController();
    extraction.current=controller;
    setProgress({ stage: 'extracting', percent: 1, message: '正在读取手机视频...' });

    try {
      const keyframes = await extractKeyframesFromVideo(
        file,
        settings.keyframeCount,
        (pct, msg) =>
          setProgress({ stage: 'extracting', percent: 1+Math.round(pct * 0.14), message: msg }),
        settings.scanMotion==='walk',controller.signal
      );
      extraction.current=null;
      controller.signal.throwIfAborted();
      await runFullPipeline(keyframes);
    } catch (err) {
      extraction.current=null;
      if(!controller.signal.aborted)logEvent('error','import_failed',{step:'video',message:errorText(err)});
      setError(controller.signal.aborted?null:err instanceof Error ? err.message : '视频解析失败');
      setProcessing(false);
    }
  };

  const handlePhotosFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length < 3) {
      setError('请至少选择 3 张环拍房间照片（建议 8~12 张）');
      return;
    }
    setProcessing(true);
    setError(null);
    setProgress({ stage: 'extracting', percent: 5, message: '正在预处理照片...' });

    try {
      const keyframes = await extractKeyframesFromPhotos(files, (pct, msg) =>
        setProgress({ stage: 'extracting', percent: Math.round(pct * 0.14), message: msg })
      );
      await runFullPipeline(keyframes);
    } catch (err) {
      logEvent('error', 'import_failed', { step: 'photos', message: errorText(err) });
      setError(err instanceof Error ? err.message : '照片处理失败');
      setProcessing(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !processing && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="视频或拍照建图" className="modal-card scan-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>视频 / 拍照建图</h2>
            <p className="modal-sub">导入相册素材或使用后置相机拍摄。</p>
          </div>
          {!processing && (
            <button className="icon-btn" onClick={onClose} aria-label="关闭">
              <X size={18} />
            </button>
          )}
        </div>

        {processing && progress ? (
          <div className="pipeline-hud">
            <div className="hud-progress-row">
              <Loader2 className="spin" size={18} />
              <span className="hud-msg">{progress.message}</span>
              <span className="hud-pct">{progress.percent}%</span>
            </div>
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
            </div>

            {progress.stage==='extracting'&&extraction.current&&<button className="btn-ghost" onClick={()=>extraction.current?.abort()}>取消导入</button>}
            {progress.currentFrameUrl && (
              <div className="hud-previews">
                <div className="hud-frame-box">
                  <span className="hud-tag">关键帧与物体检测</span>
                  <div className="hud-frame-wrap">
                    <img src={progress.currentFrameUrl} alt="当前处理帧" />
                    {(progress.currentDetections || []).map((d) => (
                      <div
                        key={d.id}
                        className="det-box"
                        style={{
                          left: `${d.box.x * 100}%`,
                          top: `${d.box.y * 100}%`,
                          width: `${d.box.w * 100}%`,
                          height: `${d.box.h * 100}%`,
                        }}
                      >
                        <span>{d.zhName}</span>
                      </div>
                    ))}
                  </div>
                </div>
                {progress.currentDepthUrl && (
                  <div className="hud-frame-box">
                    <span className="hud-tag">单目深度估计预览</span>
                    <div className="hud-frame-wrap">
                      <img src={progress.currentDepthUrl} alt="深度图预览" />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            {onSwitchToLive && (
              <button
                type="button"
                className="live-shortcut-card"
                onClick={() => {
                  stopCamera();
                  onSwitchToLive();
                }}
              >
                <div className="live-shortcut-icon">
                  <Radio size={18} />
                </div>
                <div className="live-shortcut-text">
                  <strong>实时边走边建图（推荐）</strong>
                  <span>打开镜头移动手机，实时看到点云、墙面与云端识别家具生长</span>
                </div>
                <ArrowRight size={17} className="live-shortcut-arrow" />
              </button>
            )}

            <div className="field-row">
              <label>房间名称</label>
              <input
                type="text"
                value={roomTitle}
                onChange={(e) => setRoomTitle(e.target.value)}
                placeholder="例如：我的卧室、书房、客厅"
              />
            </div>

            <div className="mode-grid">
              <div className="mini-group">
                <label>深度重建方式</label>
                <div className="seg-control">
                  <button
                    className={settings.mode === 'ai_hybrid' ? 'active' : ''}
                    onClick={() => onUpdateSettings({ ...settings, mode: 'ai_hybrid' })}
                  >
                    <Sparkles size={14} /> AI 深度识别
                  </button>
                  <button
                    className={settings.mode === 'dfm_fast' ? 'active' : ''}
                    onClick={() => onUpdateSettings({ ...settings, mode: 'dfm_fast' })}
                  >
                    极速轻量
                  </button>
                </div>
              </div>

              <div className="mini-group">
                <label>拍摄轨迹方式</label>
                <div className="seg-control">
                  <button
                    className={settings.scanMotion === 'pan360' ? 'active' : ''}
                    onClick={() => onUpdateSettings({ ...settings, scanMotion: 'pan360' })}
                  >
                    原地 360° 环拍
                  </button>
                  <button
                    className={settings.scanMotion === 'walk' ? 'active' : ''}
                    onClick={() => onUpdateSettings({ ...settings, scanMotion: 'walk' })}
                  >
                    移动跟踪
                  </button>
                </div>
              </div>
            </div>

            <p className="modal-sub">{settings.scanMotion==='walk'?'先横移，再缓慢走动。推荐 5–30 秒连续视频，照片需高度重叠。按实测尺寸校准。':'请选择原地转满一圈的素材，局部扫拍会被展开成整圈。'}</p>
            <p className="modal-sub">{settings.vlm.enabled&&(settings.vlm.provider==='builtin'||settings.vlm.apiKey.trim())?'已开启云端识别，选中画面会发送至识别服务。':'仅在本机分析画面，可在设置中开启云端识别。'}</p>
            <div className="tab-bar">
              <button className={tab === 'video' ? 'active' : ''} onClick={() => setTab('video')}>
                <Film size={15} /> 导入视频
              </button>
              <button className={tab === 'camera' ? 'active' : ''} onClick={() => setTab('camera')}>
                <Camera size={15} /> 引导拍摄
              </button>
              <button className={tab === 'photos' ? 'active' : ''} onClick={() => setTab('photos')}>
                <Images size={15} /> 多张照片
              </button>
            </div>

            {tab === 'video' && (
              <div className="upload-panel">
                <label className="dropzone">
                  <Upload size={28} />
                  <strong>选择扫房视频</strong>
                  <span>MP4 / MOV / WebM · 建议使用 1× 主摄</span>
                  <input
                    type="file"
                    accept="video/*"
                    onChange={handleVideoFile}
                    style={{ display: 'none' }}
                  />
                </label>
                <div className="tips-box">
                  <strong>拍摄建议</strong>
                  <ul>
                    <li>{settings.scanMotion==='walk'?'先侧移再向前走，保持相邻画面重叠，避免只转动手机。':'站在房间中央缓慢转一整圈，让地板和天花板同时入镜。'}</li>
                    <li>尽量使用 1× 主摄，减少超广角畸变。</li>
                    <li>打开房间灯光，避免对着纯白空墙快速甩动镜头。</li>
                  </ul>
                </div>
              </div>
            )}

            {tab === 'camera' && (
              <div className="camera-panel">
                {!cameraActive ? (
                  <div className="camera-init">
                    <Compass size={32} />
                    <p>打开后置摄像头 + 手机陀螺仪，竖屏按顺时针方向每转动约 30° 点击一次快门（共拍 8~12 张），自动记录真实空间角度。</p>
                    <button className="btn-primary" disabled={requesting} onClick={startCamera}>
                      <Camera size={16} /> {requesting?'正在请求相机…':'启动后置摄像头'}
                    </button>
                  </div>
                ) : (
                  <div className="camera-live">
                    <div className="video-stage">
                      <video ref={videoRef} playsInline muted autoPlay />
                      <div className="gyro-hud">
                        <Compass size={14} />
                        <span>
                          朝向: {gyroHeading !== null ? `${gyroHeading}°` : '光流推定'} · 俯仰:{' '}
                          {gyroBeta !== null ? `${gyroBeta}°` : '0°'}
                        </span>
                      </div>
                      <div className="capture-count">已采 {capturedFrames.length} 帧</div>
                    </div>
                    <div className="camera-actions">
                      <button className="btn-secondary" onClick={captureCameraFrame}>
                        拍摄关键帧 (+1)
                      </button>
                      <button
                        className="btn-primary"
                        disabled={capturedFrames.length < 3}
                        onClick={() => runFullPipeline(capturedFrames)}
                      >
                        <CheckCircle2 size={16} /> 开始 3D 重建 ({capturedFrames.length})
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {tab === 'photos' && (
              <div className="upload-panel">
                <label className="dropzone">
                  <Images size={28} />
                  <strong>从相册批量选择 4~16 张房间照片</strong>
                  <span>请竖屏按顺时针环拍顺序拍摄房间四周，相邻照片保留 30% 以上重叠画面</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handlePhotosFiles}
                    style={{ display: 'none' }}
                  />
                </label>
              </div>
            )}

            {error && <div className="error-alert">{error}</div>}
          </>
        )}
      </div>
    </div>
  );
};
