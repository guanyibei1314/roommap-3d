import React, { useState, useRef } from 'react';
import {
  Box,
  Boxes,
  Folder,
  Download,
  Trash2,
  Check,
  SlidersHorizontal,
  FileBox,
  Camera,
  FileJson,
  Braces,
  ScanLine,
  BoxSelect,
  Component,
} from 'lucide-react';
import { type Project } from '../engine/storage';
import type { FittedObject3D, RoomScanResult } from '../types';
import {
  exportFittedRoomGLB,
  exportRoomJSON,
  exportPointCloudPLY,
  exportSolidSTL,
} from '../engine/exporters';
import { runExport } from '../experience';
export type Tab = 'info' | 'tree' | 'projects' | 'export';
const tabs = [
  ['info', '参数', SlidersHorizontal],
  ['tree', '模型', Boxes],
  ['projects', '项目', Folder],
  ['export', '导出', Download],
] as const;
export function PanelTabs({
  tab,
  select,
  count,
  large,
  grow,
}: {
  tab: Tab;
  select: (t: Tab) => void;
  count: number;
  large: boolean;
  grow: (v: boolean) => void;
}) {
  const start = useRef<number | null>(null);
  return (
    <div className="panel-head">
      <button
        className="swipe-grip"
        aria-label={large ? '收起面板' : '展开面板'}
        aria-expanded={large}
        onPointerDown={(e) => {
          start.current = e.clientY;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerCancel={() => (start.current = null)}
        onPointerUp={(e) => {
          if (start.current != null && Math.abs(e.clientY - start.current) > 14) {
            grow(e.clientY < start.current);
            start.current = null;
          }
        }}
        onClick={(e) => {
          if (!e.detail || start.current != null) grow(!large);
        }}
      >
        <i />
      </button>
      <nav
        className="panel-tabs"
        aria-label="工作面板"
        style={{ '--pos': tabs.findIndex((t) => t[0] === tab) } as React.CSSProperties}
      >
        {tabs.map(([id, label, Icon]) => (
          <button key={id} aria-pressed={id === tab} onClick={() => select(id)}>
            <Icon size={15} />
            {label}
            {id === 'tree' && !!count && <small>{count}</small>}
          </button>
        ))}
      </nav>
    </div>
  );
}
export function Projects({
  demo,
  items,
  current,
  open,
  remove,
}: {
  demo: Project;
  items: Project[];
  current: string;
  open: (id: string) => void;
  remove: (id: string) => void;
}) {
  return (
    <div className="projects">
      <div className="section-title">
        <strong>本机项目</strong>
        <small>{items.length} 条记录</small>
      </div>
      {[...items, demo].map((s, i) => (
        <div
          key={s.id}
          className={'project-row history-chip' + (s.id === current ? ' active' : '')}
          style={{ '--order': Math.min(i, 5) } as React.CSSProperties}
        >
          <button className="open-file" onClick={() => open(s.id)}>
            <span className="tile-icon">{s.roomType === '参数零件' ? <Component /> : <Box />}</span>
            <span>
              <strong>{s.title}</strong>
              <small>
                {s === demo ? '内置示例' : new Date(s.createdAt).toLocaleDateString('zh-CN')} · {s.count}{' '}
                个物体
              </small>
            </span>
            {s.id === current && <Check size={16} />}
          </button>
          {s !== demo && (
            <button
              className="chip-del"
              aria-label={'删除 ' + s.title}
              title="删除项目"
              onClick={() => remove(s.id)}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
export function Exports({ scan, selected }: { scan: RoomScanResult; selected: FittedObject3D | null }) {
  const part = selected?.part;
  const [busy, setBusy] = useState('');
  const row = (
    key: string,
    label: string,
    description: string,
    Icon: typeof Box,
    job: () => unknown,
    privateData = false,
  ) => (
    <button
      className={'export-choice' + (privateData ? ' sensitive' : '')}
      key={key}
      disabled={!!busy}
      onClick={async () => {
        setBusy(key);
        await runExport(key, job);
        setBusy('');
      }}
    >
      <span className="tile-icon">
        <Icon size={20} />
      </span>
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <Download size={16} />
    </button>
  );
  return (
    <div className="export-library">
      {selected && !selected.manualPoint && (
        <>
          <div className="section-title">
            <strong>{selected.name}</strong>
            <small>选中实体</small>
          </div>
          {part && (
            <>
              {row('STEP', 'STEP', '实体交换 · 解析曲面', FileBox, async () =>
                (await import('./PartStudio')).downloadPart(part, 'step'),
              )}
              {row('SCAD', 'OpenSCAD', '可编辑的参数源码', Braces, async () =>
                (await import('./PartStudio')).downloadPart(part, 'scad'),
              )}
              {row('FreeCAD', 'FreeCAD 参数宏', '在 FreeCAD 中运行后生成特征树', Component, async () =>
                (await import('./PartStudio')).downloadPart(part, 'FCMacro'),
              )}
            </>
          )}
          {row('STL', 'STL', '三角网格 · 毫米 · Z 轴向上', BoxSelect, () => exportSolidSTL(selected))}
        </>
      )}
      <div className="section-title">
        <strong>完整项目</strong>
        <small>模型与数据</small>
      </div>
      {row('GLB', 'GLB', '实体模型 · 颜色与空间位置', Box, () => exportFittedRoomGLB(scan, false))}
      {scan.surfaces?.length
        ? row(
            '实拍 GLB',
            '实拍表面 GLB',
            scan.surfaces.some((s) => s.texture) ? '含原始拍摄贴图，分享前请检查' : '带顶点色的场景表面',
            Camera,
            () => exportFittedRoomGLB(scan, true),
            scan.surfaces.some((s) => !!s.texture),
          )
        : null}
      {row(
        'PLY',
        'PLY',
        '彩色点云 · ' + scan.pointCloud.count.toLocaleString('zh-CN') + ' 点',
        ScanLine,
        () => exportPointCloudPLY(scan),
      )}
      {row('JSON', 'JSON', '几何与参数 · 不含拍摄画面', FileJson, () => exportRoomJSON(scan))}
      {!!scan.keyframes.length &&
        !scan.isDemo &&
        row(
          '完整 JSON',
          '完整 JSON',
          '包含拍摄画面，分享前请检查',
          Camera,
          () => exportRoomJSON(scan, true),
          true,
        )}
    </div>
  );
}
