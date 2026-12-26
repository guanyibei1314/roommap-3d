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
import {CadViewport} from './components/CadViewport';
import {SolidData} from './components/SolidData';
import {setDimensions} from './spatial/solid';
import { RoomSizeEditor } from './components/RoomSizeEditor';
import { createDemoRoomScan } from './engine/demoRoom';
import { exportSolidSTL, exportFittedRoomGLB, exportPointCloudPLY, exportRoomJSON } from './engine/exporters';
import {calibrateReference} from './spatial/geometry';
import { resizeScan } from './engine/roomFitter';
import { deleteSavedScan, listSavedScans, saveScanToLocal } from './engine/storage';
import type { FittedObject3D, RoomScanResult, ScanSettings } from './types';

const LiveScanView = lazy(() =>
  import('./components/LiveScanView').then((m) => ({ default: m.LiveScanView }))
);
const ScanModal = lazy(() =>
  import('./components/ScanModal').then((m) => ({ default: m.ScanModal }))
);
const VlmSettingsModal = lazy(() =>
  import('./components/VlmSettingsModal').then((m) => ({ default: m.VlmSettingsModal }))
);

const ProfileStudio=lazy(()=>import('./components/ProfileStudio').then(m=>({default:m.ProfileStudio})));
const HullModal = lazy(() => import('./components/HullModal'));

const PartStudio=lazy(()=>import('./components/PartStudio'));
const ScaleDialog=lazy(()=>import('./components/ScaleDialog').then(m=>({default:m.ScaleDialog})));
import './metric.css';

const SETTINGS_KEY = 'roommap3d_settings_v2';

const DEFAULT_SETTINGS: ScanSettings = {
  mode: 'ai_hybrid',
  scanMotion: 'pan360',
  liveTarget: 'room',
  keyframeCount: 12,
  mirror: 'auto',
  vlm: {
    enabled: false,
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
    if(parsed.vlm?.apiKey){
      parsed.vlm.apiKey='';
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed));
    }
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

  const [hullTarget,setHullTarget] = useState<FittedObject3D|null|undefined>(undefined);
  const [partMode,setPartMode]=useState<'new'|'camera'|'item'|null>(null);
  const [scaleOpen,setScaleOpen]=useState(false);
  const [viewSurface,setViewSurface] = useState(true);
  const [cad,setCad]=useState(true);
  const useSurface = Boolean(!cad && activeScan.surfaces?.length && viewSurface);
  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>('split');
  const [pointColorMode, setPointColorMode] = useState<PointColorMode>('rgb');
  const [modelRenderMode, setModelRenderMode] = useState<ModelRenderMode>('realistic');
  const [syncCameras, setSyncCameras] = useState(true);
  const [showThumbnails, setShowThumbnails] = useState(true);
  const [locating,setLocating]=useState(false);
  useEffect(()=>{setLocating(false);setMeasureMode(false);setReference(null)},[activeScan.id]);
  const [measureMode, setMeasureMode] = useState(false);
  const [reference,setReference]=useState<number|null>(null);
  const tracked=activeScan.structure.sizeSource==='tracking'||(activeScan.structure.sizeSource==='reference'&&!!activeScan.surfaces?.length&&!activeScan.structure.walls.length);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const inspector=React.useRef<HTMLElement>(null);
  useEffect(()=>{inspector.current?.scrollTo(0,0)},[activeScan.id]);

  const [replayFrame, setReplayFrame] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);

  const [profileOpen,setProfileOpen]=useState(false);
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
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({...next,vlm:{...next.vlm,apiKey:""}}));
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
    setCad(result.objects.some(o=>!o.manualPoint)||!result.surfaces?.length);setActiveScan(result);setMeasureMode(false);setReference(null);
    setViewSurface(!result.id.startsWith('detail-'));
    if(result.surfaces?.length) setLayoutMode('whitemodel');
    setSearchQuery('');
    setShowThumbnails(!result.surfaces?.length&&!result.objects.some(o=>o.surface));
    setSelectedObjectId(result.objects.length===1?result.objects[0].id:null);
    setReplayFrame(-1);
    setIsPlaying(false);
    try { await saveScanToLocal(result); }
    catch { window.alert('本地存储不足，结果仍在当前页面，请先导出。');return; }
    const updated = await listSavedScans();
    setSavedScans(updated);
  };

  const handleDeleteSaved = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteSavedScan(id);
    const updated = await listSavedScans();
    setSavedScans(updated);
    if (activeScan.id === id) {
      setCad(true);setActiveScan(demoScan);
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

  const markPoint=async(point:[number,number,number])=>{
    const name=window.prompt('输入物体名称')?.trim().slice(0,48);
    if(!name)return;
    setLocating(false);
    const item:FittedObject3D={name,manualPoint:true,id:'pin-'+Date.now(),supportSurface:'floor',rawLabel:'manual',
      category:'object',confidence:0,position:point,size:[0,0,0],rotationY:0,frameFirstSeen:0,note:'手动标记的表面位置'};
    const result={...activeScan,objects:[...activeScan.objects,item]};
    setActiveScan(result);setSelectedObjectId(item.id);setSearchQuery('');
    try{await saveScanToLocal(result);setSavedScans(await listSavedScans())}
    catch{window.alert('无法保存标记，请先导出当前 JSON')}
  };

  const handleCalibrateSize = async (size: { width: number; depth: number; height: number }) => {
    const nextScan = resizeScan(activeScan, size, 'user');
    setActiveScan(nextScan);
    try{await saveScanToLocal(nextScan);
    setSavedScans(await listSavedScans());}catch{window.alert('标定仅保留在当前页，请导出 JSON。')}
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

  const selected=activeScan.objects.find(o=>o.id===selectedObjectId)??(activeScan.structure.kind==='object'?activeScan.objects[0]:null)??null;
  const showLayout=(mode:ViewLayoutMode|'cad')=>{
    setCad(mode==='cad');setIsPlaying(false);setReplayFrame(-1);setMeasureMode(false);setLocating(false);
    if(mode!=='cad')setLayoutMode(mode);
  };
  const editSolid=async(values:number[])=>{
    if(!selected)return;
    const next=setDimensions(activeScan,selected.id,values);
    setActiveScan(next);
    if(!next.isDemo)try{
      await saveScanToLocal(next);setSavedScans(await listSavedScans());
    }catch{window.alert('修改仅保留在当前页，请先导出。')}
  };
  return (
    <div className={'app-shell studio'+(cad?' showing-cad':'')}>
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

        <nav className="layout-switcher" aria-label="视图模式">
          <button className={cad?'active':''} onClick={()=>showLayout('cad')}><Box size={15}/><span>CAD 实体</span></button>
          <button className={!cad&&layoutMode==='whitemodel'?'active':''} onClick={()=>{showLayout('whitemodel');setViewSurface(true)}}><Layers size={15}/><span>{activeScan.surfaces?.length?'实拍':'透视'}</span></button>
          <button className={!cad&&layoutMode==='pointcloud'?'active':''} onClick={()=>showLayout('pointcloud')}><Sparkles size={15}/><span>点云</span></button>
          <button className={!cad&&layoutMode==='split'?'active':''} onClick={()=>showLayout('split')}><Columns2 size={15}/><span>对照</span></button>
        </nav>

        <div className="top-actions">
          <button className="btn-ghost hull-launch" onClick={()=>setHullTarget(null)}>物体建模</button>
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
            aria-label="识别与扫描设置" title="识别与扫描设置"
          >
            <Settings size={17} />
          </button>
          <button
            className="btn-ghost upload-cta"
            onClick={() => setScanModalOpen(true)}
            aria-label="导入视频或照片" title="上传扫房视频或照片建图"
          >
            <Camera size={15} />
            <span>导入</span>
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
          {cad?<CadViewport key={activeScan.id} scan={activeScan} selected={selected} paused={liveScanOpen||profileOpen||!!partMode||hullTarget!==undefined}
            onSelect={id=>{setSelectedObjectId(id);setSidebarOpen(true);inspector.current?.scrollTo(0,0)}}/>:<>
          <DualViewport3D
            scan={activeScan}
            useSurface={useSurface}
            layoutMode={layoutMode}
            pointColorMode={pointColorMode}
            modelRenderMode={modelRenderMode}
            syncCameras={syncCameras}
            showThumbnails={showThumbnails}
            replayFrame={replayFrame}
            selectedObjectId={selectedObjectId}
            onSelectObject={(id) => setSelectedObjectId(id)}
            onLocate={locating?markPoint:undefined}
            measureMode={measureMode}
            onMeasureDistanceChange={setReference}
            paused={liveScanOpen||profileOpen}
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
              onClick={() => {setLocating(false);setMeasureMode((v) => !v)}}
              title="空间两点测距"
            >
              <Ruler size={15} />
              <span className="hide-xs">测距</span>
            </button>
          </div>
          </>}
        </div>

        {/* RIGHT INSPECTOR / SEMANTIC SEARCH SIDEBAR */}
        <aside ref={inspector} className={`inspector-panel ${sidebarOpen ? 'open' : 'closed'}`}>
          {cad&&<SolidData key={activeScan.id+'-'+selected?.id+'-'+activeScan.structure.sizeSource} scan={activeScan} item={selected} onClear={()=>setSelectedObjectId(null)} onApply={selected?.part?undefined:editSolid}/>}
          {cad&&<div className="current-tools metric-tools">
            {!selected?.part&&<button onClick={()=>setScaleOpen(true)}><Ruler size={14}/>比例标定</button>}
            {selected?.part?<><button onClick={()=>setPartMode('item')}>编辑特征</button>
              <button onClick={()=>import('./components/PartStudio').then(m=>m.downloadPart(selected.part!,'step'))}>导出 STEP</button></>:
              <button onClick={()=>setPartMode(selected&&!selected.manualPoint?'item':'new')}>{selected&&!selected.manualPoint?'转参数零件':'参数零件'}</button>}
          </div>}
          {cad&&selected&&<div className="current-tools">
            {activeScan.structure.kind!=='object'&&<button onClick={()=>setHullTarget(selected)}>用照片重建外形</button>}
            {!selected.manualPoint&&<button title="选中实体 · 毫米 · Z 轴向上 · 多部件不布尔合并" onClick={()=>exportSolidSTL(selected).catch(e=>window.alert(String(e)))}><Download size={14}/>导出 STL</button>}
          </div>}
          <div className="inspector-section summary-card">
            <div className="meta-line">
              <span>{activeScan.structure.width}m × {activeScan.structure.depth}m × {activeScan.structure.height}m</span>
              {!tracked && activeScan.structure.kind !== 'object' && (
                <span>{(activeScan.structure.width * activeScan.structure.depth).toFixed(1)} m²</span>
              )}
            </div>
            {activeScan.scaleReport&&<div className="met-report">比例 × {+activeScan.scaleReport.factor.toFixed(5)} · {activeScan.scaleReport.samples.some(x=>x.verify)?'复核差 '+activeScan.scaleReport.samples.filter(x=>x.verify).map(x=>x.error.toFixed(2)+' mm').join(' / '):'未独立复核'}</div>}
            {activeScan.paper&&<div className="met-report">{activeScan.paper.example?'合成示例':'纸面估算'} · 原始外框 {activeScan.paper.size.join(' × ')} mm · {activeScan.paper.check?'复核差 '+(activeScan.paper.check.read-activeScan.paper.check.known).toFixed(2)+' mm':'未独立复核'}</div>}
            {activeScan.structure.sizeSource==='design'?<div className="met-report">{activeScan.summary}</div>:tracked?<div className="room-size-status warn">
              <span>{activeScan.structure.sizeSource==='reference'?'已按已知间距缩放 · 扫描范围':'相对尺度 · 初始深度按 2 m 估算'}</span>
              <button className="btn-export" onClick={()=>{
                if(!measureMode||!reference||!useSurface){
                  setCad(false);setLocating(false);setViewSurface(true);setLayoutMode('whitemodel');setMeasureMode(true);return;
                }
                const value=window.prompt('请输入两点的实测间距（米）',reference.toFixed(3));
                if(!value)return;
                try{void handleScanComplete(calibrateReference(activeScan,reference,Number(value)))}
                catch(e){window.alert(String(e))}
              }}>{measureMode&&reference&&useSurface?'输入间距':'两点标定'}</button>
            </div>:<RoomSizeEditor
              key={activeScan.id}
              scan={activeScan}
              onCalibrate={handleCalibrateSize}
            />}
            {!!activeScan.surfaces?.length && <div className="hull-tools">
              <button className={useSurface?'btn-primary':'btn-ghost'} onClick={()=>{showLayout('whitemodel');setViewSurface(true)}}>实拍表面</button>
              <button className={cad?'btn-primary':'btn-ghost'} onClick={()=>{showLayout('cad');setViewSurface(false)}}>实体模型</button>
              <button className="btn-ghost" onClick={()=>{setCad(false);setLayoutMode('whitemodel');setViewSurface(true);setMeasureMode(false);setSelectedObjectId(null);setLocating(!locating)}}>{locating?'取消标记':'点选定位'}</button>
            </div>}
            {useSurface && <div className="surface-stats">
              <span>{activeScan.surfaces!.length} 个视角 · {activeScan.surfaces!.reduce((total,p)=>total+p.indices.length/3,0).toLocaleString('zh-CN')} 个三角面</span>
              <span>{activeScan.surfaces!.some(p=>p.texture)?'原图贴色':'顶点色'}</span>
            </div>}
            <p className="summary-text">{activeScan.summary}{activeScan.objects.some(o=>o.manualPoint)?' 手动标记 '+activeScan.objects.filter(o=>o.manualPoint).length+' 处。':''}</p>
            <div className="pipeline-tag">{activeScan.pipelineMode}</div>
            {activeScan.vlmError && (
              <div className="error-alert" role="alert">
                云端家具识别未全部成功，物体清单可能不完整：{activeScan.vlmError}
              </div>
            )}
          </div>

          <div className="tree-head"><span>模型树 · {activeScan.objects.length}</span><button className="btn-export" onClick={()=>exportFittedRoomGLB(activeScan,false).catch(e=>window.alert(String(e)))}><Download size={13}/> 实体 GLB</button></div>
          <div className="search-box">
            <Search size={15} />
            <input
              type="text"
              placeholder="搜索物体"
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
                    onClick={() => {setSelectedObjectId(isSelected ? null : obj.id);if(cad&&!isSelected)inspector.current?.scrollTo(0,0)}}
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
                      {obj.manualPoint?<div className="obj-meta">XYZ · {obj.position.map(n=>n.toFixed(3)).join(', ')} m</div>:<div className="obj-meta">
                        <span>
                          {typeof obj.distanceM === 'number' && obj.rawLabel!=='geometry'
                            ? `距离 ${obj.distanceM.toFixed(1)}m · ${Math.round(obj.confidence * 100)}%`
                            : `坐标 (${obj.position[0]}m, ${obj.position[2]}m)`}
                        </span>
                        <span>
                          {[obj.size[0],obj.size[2],obj.size[1]].map(n=>+n.toFixed(4)).join('×')}m
                        </span>
                      </div>}
                      {isSelected && !cad && <div className="hull-tools">
                        <span>{obj.manualPoint?'手动定位':obj.surface?(obj.surface.views>1?'多视角轮廓':'单面拟合'):obj.category==='object'?'尺寸拟合':'参数模型'}</span>
                        <button className="btn-ghost" onClick={e=>{e.stopPropagation();setHullTarget(obj)}}>用照片重建外形</button>
                      </div>}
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
              <button className="btn-export" title="带贴图的 GLB 内含原始拍摄画面，分享前请先确认隐私" onClick={() => exportFittedRoomGLB(activeScan,useSurface).catch(e=>window.alert(String(e)))}>
                <Download size={13} /> {useSurface&&activeScan.surfaces?.some(p=>p.texture)?'含贴图 ':''}GLB
              </button>
              <button className="btn-export" onClick={() => exportPointCloudPLY(activeScan)}>
                <Download size={13} /> 导出 .PLY
              </button>
              <button className="btn-export" onClick={() => exportRoomJSON(activeScan)}>
                <Download size={13} /> JSON
              </button>
            </div>

            {activeScan.keyframes.length>0 && !activeScan.isDemo && <button className="btn-export" onClick={()=>exportRoomJSON(activeScan,true)}>完整 JSON（包含拍摄画面）</button>}
            <div className="history-block">
              <div className="history-title">房间记录（本地存储）</div>
              <div className="history-chips">
                <button
                  className={`history-chip ${activeScan.id === demoScan.id ? 'active' : ''}`}
                  onClick={() => {
                    setCad(true);setActiveScan(demoScan);setViewSurface(false);setSearchQuery('');setShowThumbnails(true);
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
                      setCad(s.objects.some(o=>!o.manualPoint)||!s.surfaces?.length);setSearchQuery('');setActiveScan(s);setViewSurface(!s.id.startsWith('detail-'));setShowThumbnails(!s.surfaces?.length&&!s.objects.some(o=>o.surface));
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

        {partMode&&<PartStudio item={partMode==='item'?selected??undefined:undefined} paper={partMode==='item'?activeScan.paper:undefined} startPaper={partMode==='camera'}
          close={()=>setPartMode(null)} done={r=>{setPartMode(null);void handleScanComplete(r)}}/>}
        {scaleOpen&&<ScaleDialog scan={activeScan} onDismiss={()=>setScaleOpen(false)} onDone={r=>{setScaleOpen(false);void handleScanComplete(r)}}/>}
        {profileOpen&&<ProfileStudio onClose={()=>setProfileOpen(false)}
          onBack={()=>{setProfileOpen(false);setHullTarget(null)}} onComplete={handleScanComplete}/>}
        {hullTarget!==undefined && <HullModal scan={activeScan} target={hullTarget}
          onPart={camera=>{setHullTarget(undefined);setPartMode(camera?'camera':'new')}}
          onProfile={()=>{setHullTarget(undefined);setProfileOpen(true)}}
          onClose={()=>setHullTarget(undefined)} onComplete={result=>{
            setHullTarget(undefined);setShowThumbnails(false);setModelRenderMode('realistic');
            setLayoutMode('whitemodel');void handleScanComplete(result);
          }}/>}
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
