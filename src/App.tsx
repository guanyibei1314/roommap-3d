import { hasUnknownBounds } from './engine/roomSize';
import { ThemeButton, Emblem } from './components/Experience';
import type { Intent } from './components/Welcome';
import {PanelTabs,Projects,Exports,type Tab} from './components/Inspector';
import { ask, feedback, quiet, runExport } from './experience';
import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Box,
  Camera,
  Columns2,
  Download,
  Edit3,
  Eye,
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
import { exportSolidSTL, exportFittedRoomGLB } from './engine/exporters';
import {calibrateReference} from './spatial/geometry';
import { resizeScan } from './engine/roomFitter';
import { type Project, summaryOf, loadProject, deleteSavedScan, saveScanToLocal } from './engine/storage';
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
import { errorText, logEvent } from './engine/log';
import './metric.css';

const SETTINGS_KEY = 'roommap3d_settings_v2';

const DEFAULT_SETTINGS: ScanSettings = {
  mode: 'ai_hybrid',
  scanMotion: 'pan360',
  liveTarget: 'room',
  keyframeCount: 12,
  mirror: 'auto',
  // On by default: the cloud model recognises furniture far better than the one on the phone.
  // A browser where it was switched off keeps that choice.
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

type WorkspaceProps={
  lobby:boolean;
  command:{to:Intent;id?:string};
  onHome:()=>void;
  savedScans:Project[];
  setSavedScans:React.Dispatch<React.SetStateAction<Project[]>>;
};
export function App({lobby,command,onHome,savedScans,setSavedScans}:WorkspaceProps) {
  const [demoScan] = useState<RoomScanResult>(() => createDemoRoomScan());
  const [pane,setPane]=useState<Tab>('info');
  const [large,setLarge]=useState(false);
  const [pending,setPending]=useState(false);
  const switchPanel=(tab:Tab)=>{
    setPane(tab);
    if(tab==='info')resizeTray(false);
    inspector.current?.scrollTo(0,0);
  };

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
  const partial = hasUnknownBounds(activeScan);
  const tracked=!partial && (activeScan.structure.sizeSource==='tracking'||(activeScan.structure.sizeSource==='reference'&&!!activeScan.surfaces?.length&&!activeScan.structure.walls.length));

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedObjectId, setSelectedObjectId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const inspector=React.useRef<HTMLElement>(null);
  useEffect(()=>{inspector.current?.scrollTo(0,0)},[activeScan.id,pane]);
  // Animate only the tray layer. The WebGL drawing buffer is resized once.
  const trayTop=React.useRef<number|undefined>(undefined);
  function resizeTray(next:boolean){
    if(large===next)return;
    trayTop.current=inspector.current?.parentElement?.getBoundingClientRect().top;
    setLarge(next);
  }
  React.useLayoutEffect(()=>{
    const tray=inspector.current?.parentElement, top=trayTop.current;
    trayTop.current=undefined;
    if(tray&&top!==undefined&&!quiet()&&tray.animate){
      const dy=top-tray.getBoundingClientRect().top;
      if(!dy)return;
      const slide=tray.animate([{transform:'translateY('+dy+'px)'},{transform:'none'}],{
        duration:290,easing:'cubic-bezier(.21,.84,.19,1)'
      });
      return ()=>slide.cancel();
    }
  },[large]);

  const [replayFrame, setReplayFrame] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);

  const [profileOpen,setProfileOpen]=useState(false);
  const [liveScanOpen, setLiveScanOpen] = useState(false);
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settings, setSettings] = useState<ScanSettings>(loadInitialSettings);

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
    switchPanel('info');setCad(result.objects.some(o=>!o.manualPoint)||!result.surfaces?.length);setActiveScan(result);setMeasureMode(false);setReference(null);
    setViewSurface(!result.id.startsWith('detail-'));
    if(result.surfaces?.length) setLayoutMode('whitemodel');
    setSearchQuery('');
    setShowThumbnails(!result.surfaces?.length&&!result.objects.some(o=>o.surface));
    setSelectedObjectId(result.objects.length===1?result.objects[0].id:null);
    setReplayFrame(-1);
    setIsPlaying(false);
    if(result.isDemo){ feedback('示例已载入');return }
    feedback('保存到本机','wait');
    try { await saveScanToLocal(result);feedback('已保存到本机') }
    catch (e) { logEvent('error','save_failed',{message:errorText(e)});feedback('本地存储不足，结果仍在当前页面，请先导出。','error');return; }
    setSavedScans(list=>[summaryOf(result),...list.filter(r=>r.id!==result.id)]);
  };

  const openProject=async (id:string)=>{
    if(pending)return;
    setPending(true);
    try{
      const s=id===demoScan.id?demoScan:await loadProject(id);
      setIsPlaying(false);setReplayFrame(-1);setSearchQuery('');setActiveScan(s);
      setCad(s.objects.some(o=>!o.manualPoint)||!s.surfaces?.length);
      setLayoutMode(s.surfaces?.length?'whitemodel':'split');
      setViewSurface(!s.id.startsWith('detail-'));
      setShowThumbnails(!s.surfaces?.length&&!s.objects.some(o=>o.surface));
      setSelectedObjectId(s.objects.length===1?s.objects[0].id:null);
      switchPanel('info');feedback('已打开 '+s.title);
    }catch{feedback('没有找到该本机项目','error')}
    finally{setPending(false)}
  };
  // A return to the launcher leaves the current model and view intact.
  const handled=React.useRef<WorkspaceProps['command']|null>(null);
  React.useLayoutEffect(()=>{
    if(handled.current===command)return;
    handled.current=command;
    if(command.to==='recent'&&command.id)void openProject(command.id);
    if(command.to==='model')setHullTarget(null);
    if(command.to==='live')setLiveScanOpen(true);
    if(command.to==='import')setScanModalOpen(true);
  },[command]);
  const handleDeleteSaved=async(id:string)=>{
    const row=savedScans.find(p=>p.id===id);
    if(!row||!await ask({title:'删除本机项目？',note:'“'+row.title+'” 将从当前浏览器移除，删除后无法恢复。',action:'删除',danger:true}))return;
    try{
      await deleteSavedScan(id);
      setSavedScans(list=>list.filter(p=>p.id!==id));
      if(activeScan.id===id){setCad(true);setActiveScan(demoScan);setSelectedObjectId(null);setSearchQuery('');setReplayFrame(-1);setIsPlaying(false)}
      feedback('本机项目已删除');
    }catch{feedback('删除失败，请重试','error')}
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
      try {await saveScanToLocal(nextScan);feedback('名称已更新')}catch{feedback('更名仅保留在本页','error')}
    }
  };

  const markPoint=async(point:[number,number,number])=>{
    const name=(await ask({title:'输入物体名称',action:'标记定位',initial:''}))?.trim().slice(0,48);
    if(!name)return;
    setLocating(false);
    const item:FittedObject3D={name,manualPoint:true,id:'pin-'+Date.now(),supportSurface:'floor',rawLabel:'manual',
      category:'object',confidence:0,position:point,size:[0,0,0],rotationY:0,frameFirstSeen:0,note:'手动标记的表面位置'};
    const result={...activeScan,objects:[...activeScan.objects,item]};
    setActiveScan(result);setSelectedObjectId(item.id);setSearchQuery('');
    try{await saveScanToLocal(result);setSavedScans(list=>list.map(p=>p.id===result.id?summaryOf(result):p));feedback('位置已标记')}
    catch{feedback('无法保存标记，请先导出当前 JSON','error')}
  };

  const handleCalibrateSize = async (size: { width: number; depth: number; height: number }) => {
    const nextScan = resizeScan(activeScan, size, 'user');
    setActiveScan(nextScan);
    try{await saveScanToLocal(nextScan);
    feedback('尺寸已更新');}catch{feedback('标定仅保留在当前页，请导出 JSON。','error')}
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
    switchPanel('info');setCad(mode==='cad');setIsPlaying(false);setReplayFrame(-1);setMeasureMode(false);setLocating(false);
    if(mode!=='cad')setLayoutMode(mode);
  };
  const editSolid=async(values:number[])=>{
    if(!selected)return;
    const next=setDimensions(activeScan,selected.id,values);
    setActiveScan(next);if(next.isDemo)feedback('示例尺寸已更新');
    if(!next.isDemo)try{
      await saveScanToLocal(next);feedback('尺寸已更新');
    }catch{feedback('修改仅保留在当前页，请先导出。','error')}
  };
  const overlay=liveScanOpen||profileOpen||!!partMode||scaleOpen||scanModalOpen||settingsModalOpen||hullTarget!==undefined;
  const modeIndex=cad?0:layoutMode==='whitemodel'?1:layoutMode==='pointcloud'?2:3;
  useEffect(()=>{
    if(!overlay)return;
    const prev=document.activeElement;
    function key(e:KeyboardEvent){
     if(e.key!=='Escape'||document.querySelector('dialog[open]'))return;
     if(settingsModalOpen)setSettingsModalOpen(false);
     else if(scaleOpen)setScaleOpen(false);
     else if(scanModalOpen)document.querySelector<HTMLButtonElement>('.scan-modal .modal-header button')?.click();
     else if(hullTarget!==undefined)document.querySelector<HTMLButtonElement>('.hull .modal-header button')?.click();
     else if(partMode)document.querySelector<HTMLButtonElement>('.met-modal header button:last-child')?.click();
    }
    window.addEventListener('keydown',key);
    return ()=>{window.removeEventListener('keydown',key);if(prev instanceof HTMLElement&&prev.isConnected)prev.focus({preventScroll:true})}
  },[overlay,settingsModalOpen,scaleOpen,scanModalOpen,partMode,hullTarget]);
  return (
    <>
      <div className={'desk'+(cad?' showing-cad':'')+(large?' expanded':'')} inert={overlay||lobby||pending} aria-busy={pending}>
      {/* TOP BAR */}
      <header className="top-bar">
        <button className="brand-block" title="欢迎页" aria-label="返回欢迎页" onClick={()=>{onHome();setIsPlaying(false)}}>
          <div className="brand-mark"><Emblem/></div>
          <div>
            <div className="brand-title">
              RoomMap 3D
              <span className="pill-badge">{activeScan.isDemo ? '演示样例' : activeScan.roomType}</span>
            </div>
            <div className="brand-sub">{activeScan.title}</div>
          </div>
        </button>

        <nav className="layout-switcher" style={{'--pos':modeIndex} as React.CSSProperties} aria-label="视图模式">
          <button aria-pressed={cad} className={cad?'active':''} onClick={()=>showLayout('cad')}><Box size={15}/><span>CAD 实体</span></button>
          <button aria-pressed={!cad&&layoutMode==='whitemodel'} className={!cad&&layoutMode==='whitemodel'?'active':''} onClick={()=>{showLayout('whitemodel');setViewSurface(true)}}><Layers size={15}/><span>{activeScan.surfaces?.length?'实拍':'透视'}</span></button>
          <button aria-pressed={!cad&&layoutMode==='pointcloud'} className={!cad&&layoutMode==='pointcloud'?'active':''} onClick={()=>showLayout('pointcloud')}><Sparkles size={15}/><span>点云</span></button>
          <button aria-pressed={!cad&&layoutMode==='split'} className={!cad&&layoutMode==='split'?'active':''} onClick={()=>showLayout('split')}><Columns2 size={15}/><span>对照</span></button>
        </nav>

        <div className="top-actions">
          <ThemeButton/>
          <button className="btn-ghost hull-launch" onClick={()=>setHullTarget(null)}>物体建模</button>
          <button
            className="icon-btn"
            onClick={() => setSettingsModalOpen(true)}
            aria-label="界面与扫描设置" title="界面与扫描设置"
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
          <button className="btn-primary scan-cta gleam" onClick={() => setLiveScanOpen(true)}>
            <Radio size={15} />
            <span>实时建图</span>
          </button>
        </div>
      </header>

      {/* MAIN WORKSPACE */}
      <main className="workspace-body">
        <div className="stage-area" data-mode={modeIndex}>
          {cad?<CadViewport key={activeScan.id} scan={activeScan} selected={selected} paused={overlay||lobby}
            onSelect={id=>{setSelectedObjectId(id);switchPanel('info')}}/>:<>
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
            onSelectObject={(id) => {setSelectedObjectId(id);if(id)switchPanel('tree')}}
            onLocate={locating?markPoint:undefined}
            measureMode={measureMode}
            onMeasureDistanceChange={setReference}
            paused={overlay||lobby}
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
        <aside className="inspector-panel open">
          <PanelTabs tab={pane} select={switchPanel} count={activeScan.objects.length} large={large} grow={resizeTray}/>
          <section ref={inspector} className="panel-content" key={pane} data-panel={pane}>
          {pane==='info'&&<>
          {cad&&<SolidData key={activeScan.id+'-'+selected?.id+'-'+activeScan.structure.sizeSource} scan={activeScan} item={selected} onClear={()=>setSelectedObjectId(null)} onApply={selected?.part?undefined:editSolid}/>}
          {cad&&<div className="current-tools metric-tools">
            {!selected?.part&&<button onClick={()=>setScaleOpen(true)}><Ruler size={14}/>比例标定</button>}
            {selected?.part?<><button onClick={()=>setPartMode('item')}>编辑特征</button>
              <button onClick={()=>runExport('STEP',async()=> (await import('./components/PartStudio')).downloadPart(selected.part!,'step'))}>导出 STEP</button></>:
              <button onClick={()=>setPartMode(selected&&!selected.manualPoint?'item':'new')}>{selected&&!selected.manualPoint?'转参数零件':'参数零件'}</button>}
          </div>}
          {cad&&selected&&<div className="current-tools">
            {activeScan.structure.kind!=='object'&&<button onClick={()=>setHullTarget(selected)}>用照片重建外形</button>}
            {!selected.manualPoint&&<button title="选中实体 · 毫米 · Z 轴向上 · 多部件不布尔合并" onClick={()=>runExport('STL',()=>exportSolidSTL(selected))}><Download size={14}/>导出 STL</button>}
          </div>}
          <div className="inspector-section summary-card">
            {partial ? <div className="meta-line"><span>局部建图 · 房间边界待确认</span></div> :
            <div className="meta-line">
              <span>{activeScan.structure.width}m × {activeScan.structure.depth}m × {activeScan.structure.height}m</span>
              {!tracked && activeScan.structure.kind !== 'object' && (
                <span>{(activeScan.structure.width * activeScan.structure.depth).toFixed(1)} m²</span>
              )}
            </div>}
            {activeScan.scaleReport&&<div className="met-report">比例 × {+activeScan.scaleReport.factor.toFixed(5)} · {activeScan.scaleReport.samples.some(x=>x.verify)?'复核差 '+activeScan.scaleReport.samples.filter(x=>x.verify).map(x=>x.error.toFixed(2)+' mm').join(' / '):'未独立复核'}</div>}
            {activeScan.paper&&<div className="met-report">{activeScan.paper.example?'合成示例':'纸面估算'} · 原始外框 {activeScan.paper.size.join(' × ')} mm · {activeScan.paper.check?'复核差 '+(activeScan.paper.check.read-activeScan.paper.check.known).toFixed(2)+' mm':'未独立复核'}</div>}
            {activeScan.structure.sizeSource==='design'?<div className="met-report">{activeScan.summary}</div>:tracked?<div className="room-size-status warn">
              <span>{activeScan.structure.sizeSource==='reference'?'已按已知间距缩放 · 扫描范围':'相对尺度 · 初始深度按 2 m 估算'}</span>
              <button className="btn-export" onClick={async()=>{
                if(!measureMode||!reference||!useSurface){
                  setCad(false);setLocating(false);setViewSurface(true);setLayoutMode('whitemodel');setMeasureMode(true);return;
                }
                const value=await ask({title:'输入两点实测间距（米）',initial:reference.toFixed(3),action:'另存标定副本'});
                if(!value)return;
                try{void handleScanComplete(calibrateReference(activeScan,reference,Number(value)))}
                catch(e){feedback(String(e),'error')}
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

          {!cad&&<button className="see-parts" onClick={()=>switchPanel('tree')}><Layers size={16}/>查看模型 · {activeScan.objects.length}</button>}
          </>}
          {pane==='tree'&&<>
          <div className="tree-head"><span>模型树 · {activeScan.objects.length}</span><button className="btn-export" onClick={()=>runExport('GLB',()=>exportFittedRoomGLB(activeScan,false))}><Download size={13}/> 实体 GLB</button></div>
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
                    tabIndex={0} role="button" onKeyDown={e=>{if(e.target===e.currentTarget&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.currentTarget.click()}}}
                    className={`obj-item ${isSelected ? 'selected' : ''}`}
                    onClick={() => {setSelectedObjectId(isSelected ? null : obj.id);if(cad&&!isSelected)switchPanel('info')}}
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
                      {isSelected && !cad && !obj.part && <div className="hull-tools">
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

          </>}
          {pane==='projects'&&<Projects items={savedScans} current={activeScan.id} demo={summaryOf(demoScan)} open={openProject} remove={handleDeleteSaved}/>}
          {pane==='export'&&<Exports scan={activeScan} selected={selected}/>}
          </section>
        </aside>
      </main>
      </div>
      <Suspense fallback={<div role="status" className="mini-loader">正在打开工具…</div>}>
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
    </>
  );
}

export default App;
