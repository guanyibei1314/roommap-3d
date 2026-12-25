import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Camera,
  Columns2,
  Download,
  Edit3,
  Eye,
  FolderOpen,
  Layers,
  Link2,
  Link2Off,
  Palette,
  Pause,
  Play,
  Radio,
  Ruler,
  Search,
  Settings,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DualViewport3D,
  type ModelRenderMode,
  type PointColorMode,
  type ViewLayoutMode,
} from './components/DualViewport3D';
import { RoomSizeEditor } from './components/RoomSizeEditor';
import { createDemoRoomScan } from './engine/demoRoom';
import { exportFittedRoomGLB, exportPointCloudPLY, exportRoomJSON } from './engine/exporters';
import { resizeScan } from './engine/roomFitter';
import { deleteSavedScan, listSavedScans, saveScanToLocal } from './engine/storage';
import type { RoomScanResult, ScanSettings } from './types';

const LiveScanView = lazy(() =>
  import('./components/LiveScanView').then((m) => ({ default: m.LiveScanView }))
);
const ScanModal = lazy(() =>
  import('./components/ScanModal').then((m) => ({ default: m.ScanModal }))
);
const VlmSettingsModal = lazy(() =>
  import('./components/VlmSettingsModal').then((m) => ({ default: m.VlmSettingsModal }))
);

const SETTINGS_KEY = 'roommap3d_settings_v2';

const DEFAULT_SETTINGS: ScanSettings = {
  mode: 'ai_hybrid',
  scanMotion: 'pan360',
  liveTarget: 'room',
  keyframeCount: 12,
  mirror: 'auto',
  vlm: {
    enabled: true,
    provider: 'builtin',
    apiKey: '',
    baseUrl: '',
    model: '',
  },
};

function loadInitialSettings(): ScanSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      vlm: {
        ...DEFAULT_SETTINGS.vlm,
        ...(parsed?.vlm || {}),
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function App() {
  const [demoScan] = useState<RoomScanResult>(() => createDemoRoomScan());
  const [savedScans, setSavedScans] = useState<RoomScanResult[]>([]);
  const [activeScan, setActiveScan] = useState<RoomScanResult>(demoScan);

  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>('split');
  const [pointColorMode, setPointColorMode] = useState<PointColorMode>('rgb');
  const [modelRenderMode, setModelRenderMode] = useState<ModelRenderMode>('realistic');
  const [syncCameras, setSyncCameras] = useState(true);
  const [showThumbnails, setShowThumbnails] = useState(true);
  const [measureMode, setMeasureMode] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [replayFrame, setReplayFrame] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);

  const [liveScanOpen, setLiveScanOpen] = useState(false);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settings, setSettings] = useState<ScanSettings>(loadInitialSettings);

  useEffect(() => {
    listSavedScans().then((list) => {
      setSavedScans(list);
    });
  }, []);

  const updateSettings = (next: ScanSettings) => {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
  };

  // Animated scan-replay loop
  useEffect(() => {
    if (!isPlaying) return;
    const total = activeScan.trajectory.length;
    if (total <= 1) {
      setIsPlaying(false);
      return;
    }
    const timer = setInterval(() => {
      setReplayFrame((prev) => {
        const next = prev < 0 ? 0 : prev + 1;
        if (next >= total) {
          setIsPlaying(false);
          return total - 1;
        }
        return next;
      });
    }, 360);
    return () => clearInterval(timer);
  }, [isPlaying, activeScan.trajectory.length]);

  const filteredObjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeScan.objects;
    return activeScan.objects.filter(
      (o) =>
        o.name.toLowerCase().includes(q) ||
        o.rawLabel.toLowerCase().includes(q) ||
        (o.note || '').toLowerCase().includes(q)
    );
  }, [activeScan.objects, searchQuery]);

  const handleScanComplete = async (result: RoomScanResult) => {
    setActiveScan(result);
    setSelectedObjectId(null);
    setReplayFrame(-1);
    setIsPlaying(false);
    await saveScanToLocal(result);
    const updated = await listSavedScans();
    setSavedScans(updated);
  };

  const handleDeleteSaved = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteSavedScan(id);
    const updated = await listSavedScans();
    setSavedScans(updated);
    if (activeScan.id === id) {
      setActiveScan(demoScan);
    }
  };

  const commitRename = async (objId: string) => {
    const trimmed = editingName.trim();
    setEditingId(null);
    if (!trimmed) return;
    const nextScan: RoomScanResult = {
      ...activeScan,
      objects: activeScan.objects.map((o) => (o.id === objId ? { ...o, name: trimmed } : o)),
    };
    setActiveScan(nextScan);
    if (!nextScan.isDemo) {
      await saveScanToLocal(nextScan);
      setSavedScans(await listSavedScans());
    }
  };

  const handleCalibrateSize = async (size: { width: number; depth: number; height: number }) => {
    const nextScan = resizeScan(activeScan, size, 'user');
    setActiveScan(nextScan);
    await saveScanToLocal(nextScan);
    setSavedScans(await listSavedScans());
  };

  const togglePlayReplay = () => {
    if (isPlaying) {
      setIsPlaying(false);
    } else {
      if (replayFrame < 0 || replayFrame >= activeScan.trajectory.length - 1) {
        setReplayFrame(0);
      }
      setIsPlaying(true);
    }
  };

  const totalFrames = Math.max(1, activeScan.trajectory.length);

  return (
    <div className="app-shell">
      {/* TOP BAR */}
      <header className="top-bar">
        <div className="brand-block">
          <div className="brand-mark">
            <Box size={18} />
          </div>
          <div>
            <div className="brand-title">
              RoomMap 3D
              <span className="pill-badge">{activeScan.isDemo ? '演示样例' : activeScan.roomType}</span>
            </div>
            <div className="brand-sub">{activeScan.title}</div>
          </div>
        </div>

        <div className="layout-switcher">
          <button
            className={layoutMode === 'split' ? 'active' : ''}
            onClick={() => setLayoutMode('split')}
            title="双视图对照"
          >
            <Columns2 size={15} />
            <span>双视图</span>
          </button>
          <button
            className={layoutMode === 'pointcloud' ? 'active' : ''}
            onClick={() => setLayoutMode('pointcloud')}
            title="原始点云"
          >
            <Sparkles size={15} />
            <span>点云</span>
          </button>
          <button
            className={layoutMode === 'whitemodel' ? 'active' : ''}
            onClick={() => setLayoutMode('whitemodel')}
            title="仅 3D 模型"
          >
            <Layers size={15} />
            <span>模型</span>
          </button>
        </div>

        <div className="top-actions">
          <button
            className="btn-ghost hide-sm"
            onClick={() => setSidebarOpen((v) => !v)}
            title="切换物体清单面板"
          >
            <FolderOpen size={16} />
            <span>物体 ({activeScan.objects.length})</span>
          </button>
          <button
            className="icon-btn"
            onClick={() => setSettingsModalOpen(true)}
            title="识别与扫描设置"
          >
            <Settings size={17} />
          </button>
          <button
            className="btn-ghost upload-cta"
            onClick={() => setScanModalOpen(true)}
            title="上传扫房视频或照片建图"
          >
            <Camera size={15} />
            <span>视频/拍照</span>
          </button>
          <button className="btn-primary scan-cta" onClick={() => setLiveScanOpen(true)}>
            <Radio size={15} />
            <span>实时建图</span>
          </button>
        </div>
      </header>

      {/* MAIN WORKSPACE */}
      <main className="workspace-body">
        <div className="stage-area">
          <DualViewport3D
            scan={activeScan}
            layoutMode={layoutMode}
            pointColorMode={pointColorMode}
            modelRenderMode={modelRenderMode}
            syncCameras={syncCameras}
            showThumbnails={showThumbnails}
            replayFrame={replayFrame}
            selectedObjectId={selectedObjectId}
            onSelectObject={(id) => setSelectedObjectId(id)}
            measureMode={measureMode}
            paused={liveScanOpen}
          />

          {/* FLOATING BOTTOM TOOL & REPLAY DOCK */}
          <div className="bottom-dock">
            <button
              className={`dock-btn ${isPlaying ? 'active' : ''}`}
              onClick={togglePlayReplay}
              title="回放扫描重建过程"
            >
              {isPlaying ? <Pause size={15} /> : <Play size={15} />}
              <span>{isPlaying ? '暂停' : '回放扫描'}</span>
            </button>

            <div className="scrubber-wrap">
              <input
                type="range"
                min={0}
                max={totalFrames - 1}
                value={replayFrame < 0 ? totalFrames - 1 : replayFrame}
                onChange={(e) => {
                  setIsPlaying(false);
                  setReplayFrame(Number(e.target.value));
                }}
              />
              <span className="frame-readout">
                {replayFrame < 0 ? `全部 ${totalFrames} 帧` : `帧 ${replayFrame + 1}/${totalFrames}`}
              </span>
            </div>

            <div className="dock-divider" />

            <button
              className={`dock-btn ${modelRenderMode !== 'clay' ? 'active' : ''}`}
              onClick={() =>
                setModelRenderMode((m) =>
                  m === 'realistic' ? 'hybrid' : m === 'hybrid' ? 'clay' : 'realistic'
                )
              }
              title="切换 3D 房间渲染模式（实景材质 / 虚实融合 / 建筑白模）"
            >
              <Layers size={15} />
              <span className="hide-xs">
                {modelRenderMode === 'realistic'
                  ? '实景材质'
                  : modelRenderMode === 'hybrid'
                    ? '虚实融合'
                    : '建筑白模'}
              </span>
            </button>

            <button
              className={`dock-btn ${syncCameras ? 'active' : ''}`}
              onClick={() => setSyncCameras((v) => !v)}
              title="双屏视角同步"
            >
              {syncCameras ? <Link2 size={15} /> : <Link2Off size={15} />}
              <span className="hide-xs">视角同步</span>
            </button>

            <button
              className={`dock-btn ${pointColorMode === 'rgb' ? 'active' : ''}`}
              onClick={() => setPointColorMode((m) => (m === 'height' ? 'rgb' : 'height'))}
              title="切换点云配色（彩虹高度色 / 真实像素色）"
            >
              <Palette size={15} />
              <span className="hide-xs">{pointColorMode === 'height' ? '高度彩虹' : '真实色彩'}</span>
            </button>

            <button
              className={`dock-btn ${showThumbnails ? 'active' : ''}`}
              onClick={() => setShowThumbnails((v) => !v)}
              title="显示/隐藏物品标签卡片"
            >
              <Eye size={15} />
              <span className="hide-xs">标签卡</span>
            </button>

            <button
              className={`dock-btn ${measureMode ? 'active danger' : ''}`}
              onClick={() => setMeasureMode((v) => !v)}
              title="空间两点测距"
            >
              <Ruler size={15} />
              <span className="hide-xs">测距</span>
            </button>
          </div>
        </div>

        {/* RIGHT INSPECTOR / SEMANTIC SEARCH SIDEBAR */}
        <aside className={`inspector-panel ${sidebarOpen ? 'open' : 'closed'}`}>
          <div className="inspector-section summary-card">
            <div className="meta-line">
              <span>{activeScan.structure.width}m × {activeScan.structure.depth}m × {activeScan.structure.height}m</span>
              {activeScan.structure.kind !== 'object' && (
                <span>{(activeScan.structure.width * activeScan.structure.depth).toFixed(1)} m²</span>
              )}
            </div>
            <RoomSizeEditor
              key={activeScan.id}
              scan={activeScan}
              onCalibrate={handleCalibrateSize}
            />
            <p className="summary-text">{activeScan.summary}</p>
            <div className="pipeline-tag">{activeScan.pipelineMode}</div>
            {activeScan.vlmError && (
              <div className="error-alert" role="alert">
                云端家具识别未全部成功，物体清单可能不完整：{activeScan.vlmError}
              </div>
            )}
          </div>

          <div className="search-box">
            <Search size={15} />
            <input
              type="text"
              placeholder="找东西：搜显示器、床、空调、窗户、衣柜..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="object-list">
            {filteredObjects.length === 0 ? (
              <div className="empty-hint">未找到匹配的房间物体</div>
            ) : (
              filteredObjects.map((obj) => {
                const isSelected = obj.id === selectedObjectId;
                return (
                  <div
                    key={obj.id}
                    className={`obj-item ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedObjectId(isSelected ? null : obj.id)}
                  >
                    {obj.thumbnailUrl ? (
                      <img src={obj.thumbnailUrl} alt={obj.name} className="obj-thumb" />
                    ) : (
                      <div className="obj-thumb placeholder">
                        <Box size={16} />
                      </div>
                    )}
                    <div className="obj-info">
                      {editingId === obj.id ? (
                        <input
                          className="rename-input"
                          value={editingName}
                          autoFocus
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingName(e.target.value)}
                          onBlur={() => commitRename(obj.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitRename(obj.id);
                          }}
                        />
                      ) : (
                        <div className="obj-name-row">
                          <span className="obj-name-wrap">
                            {obj.primaryColor && (
                              <span
                                className="color-dot"
                                style={{ background: obj.primaryColor }}
                                title={`实测主色 ${obj.primaryColor}`}
                              />
                            )}
                            <strong>{obj.name}</strong>
                          </span>
                          <button
                            className="tiny-icon"
                            title="重命名物体"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingId(obj.id);
                              setEditingName(obj.name);
                            }}
                          >
                            <Edit3 size={12} />
                          </button>
                        </div>
                      )}
                      <div className="obj-meta">
                        <span>
                          {typeof obj.distanceM === 'number'
                            ? `距离 ${obj.distanceM.toFixed(1)}m · ${Math.round(obj.confidence * 100)}%`
                            : `坐标 (${obj.position[0]}m, ${obj.position[2]}m)`}
                        </span>
                        <span>
                          {obj.size[0]}×{obj.size[2]}×{obj.size[1]}m
                        </span>
                      </div>
                      {obj.note && <div className="obj-note">{obj.note}</div>}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* SAVED SCANS & EXPORTS */}
          <div className="inspector-footer">
            <div className="export-row">
              <button className="btn-export" onClick={() => exportFittedRoomGLB(activeScan)}>
                <Download size={13} /> 导出 .GLB
              </button>
              <button className="btn-export" onClick={() => exportPointCloudPLY(activeScan)}>
                <Download size={13} /> 导出 .PLY
              </button>
              <button className="btn-export" onClick={() => exportRoomJSON(activeScan)}>
                <Download size={13} /> JSON
              </button>
            </div>

            <div className="history-block">
              <div className="history-title">房间记录（本地存储）</div>
              <div className="history-chips">
                <button
                  className={`history-chip ${activeScan.id === demoScan.id ? 'active' : ''}`}
                  onClick={() => {
                    setActiveScan(demoScan);
                    setReplayFrame(-1);
                    setSelectedObjectId(null);
                  }}
                >
                  示例卧室
                </button>
                {savedScans.map((s) => (
                  <div
                    key={s.id}
                    className={`history-chip ${activeScan.id === s.id ? 'active' : ''}`}
                    onClick={() => {
                      setActiveScan(s);
                      setReplayFrame(-1);
                      setSelectedObjectId(null);
                    }}
                  >
                    <span>{s.title}</span>
                    <button
                      className="chip-del"
                      title="删除"
                      onClick={(e) => handleDeleteSaved(s.id, e)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>
      </main>

      <Suspense fallback={null}>
        {liveScanOpen && (
          <LiveScanView
            open={liveScanOpen}
            onClose={() => setLiveScanOpen(false)}
            settings={settings}
            onUpdateSettings={updateSettings}
            onComplete={handleScanComplete}
            onSwitchToUpload={() => {
              setLiveScanOpen(false);
              setScanModalOpen(true);
            }}
          />
        )}

        {scanModalOpen && (
          <ScanModal
            open={scanModalOpen}
            onClose={() => setScanModalOpen(false)}
            settings={settings}
            onUpdateSettings={updateSettings}
            onScanComplete={handleScanComplete}
            onSwitchToLive={() => {
              setScanModalOpen(false);
              setLiveScanOpen(true);
            }}
          />
        )}

        {settingsModalOpen && (
          <VlmSettingsModal
            open={settingsModalOpen}
            onClose={() => setSettingsModalOpen(false)}
            settings={settings}
            onChange={updateSettings}
          />
        )}
      </Suspense>
    </div>
  );
}

export default App;
