import {runExport} from '../experience';
import React, { useMemo, useState } from 'react';
import { X, Undo2, Box, Camera } from 'lucide-react';
import type { RoomScanResult, FittedObject3D } from '../types';
import { CadViewport } from './CadViewport';
import { PaperView } from './PaperView';
import { plate, shaft, partScan, partTitle, partVolume, holes, type Part } from '../spatial/part';
import type { PaperReading } from '../spatial/paper';
import { freeCadMacro } from '../spatial/freecad';
import { stepFile, scadFile } from '../spatial/interchange';

type Props = {
  item?: FittedObject3D;
  paper?: PaperReading;
  startPaper?: boolean;
  close: () => void;
  done: (scan: RoomScanResult) => void;
};
type Draft = { kind: Part['kind']; values: Record<string, string>; paper?: PaperReading };
const draft = (p: Part, paper?: PaperReading): Draft => ({
  kind: p.kind,
  values: Object.fromEntries(
    Object.entries(p)
      .filter(([k]) => k !== 'kind')
      .map(([k, v]) => [k, String(v)]),
  ),
  paper,
});
function seed(item?: FittedObject3D) {
  if (item?.part) return item.part;
  if (!item) return plate;
  const [w, h, d] = item.size.map((v) => +(v * 1000).toFixed(2));
  if (item.rawLabel === 'revolve' || (Math.abs(w - d) < w * 0.05 && item.surface))
    return { ...shaft, diameter: w, length: h, bore: 0, step: 0 };
  const [width, length, thickness] = [w, h, d].sort((a, b) => b - a);
  return { ...plate, width, length, thickness, radius: 0, diameter: 0 };
}
export function downloadPart(p: Part, format: 'step' | 'scad' | 'FCMacro') {
  const blob = new Blob(
    [format === 'step' ? stepFile(p) : format === 'FCMacro' ? freeCadMacro(p) : scadFile(p)],
    { type: format === 'step' ? 'model/step' : 'text/plain' },
  );
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = 'RoomMap-' + p.kind + '.' + format;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 8000);
}
export default function PartStudio({ item, close, done, startPaper, paper }: Props) {
  const [photo, setPhoto] = useState(!!startPaper),
    [form, setForm] = useState(() => draft(seed(item), paper));
  const [undo, setUndo] = useState<Draft[]>([]);
  const [saved, setSaved] = useState(false);
  function update(d: Draft) {
    setUndo((h) => [...h.slice(-39), form]);
    setForm(d);
  }
  const v = form.values;
  const result = useMemo(() => {
    try {
      if (Object.values(v).some((s) => !s.trim())) throw Error('请补全参数，不启用的特征可填 0');
      const p = {
        kind: form.kind,
        ...Object.fromEntries(Object.entries(v).map(([k, v]) => [k, Number(v)])),
      } as Part;
      const scan = partScan(p);
      return { scan, p };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [form]);
  const field = (key: string, title: string, disable = false) => (
    <label key={key}>
      {title}
      <input
        aria-label={title}
        disabled={disable}
        type="number"
        inputMode="decimal"
        step={['nx', 'ny'].includes(key) ? 1 : 'any'}
        value={v[key]}
        onChange={(e) => update({ ...form, values: { ...v, [key]: e.target.value } })}
      />
    </label>
  );
  if (photo)
    return (
      <div className="met-back">
        <PaperView
          close={() => setPhoto(false)}
          apply={(p, r) => {
            update(draft(p, r));
            setPhoto(false);
          }}
        />
      </div>
    );
  const { scan, p } = result;
  const flat = form.kind === 'plate',
    dia = +v.diameter > 0;
  return (
    <div className="met-back">
      <section className="met-modal feature-editor" role="dialog" aria-label="参数零件">
        <header>
          <Box size={18} /> 参数零件<span>mm · {flat ? '安装板' : '轴 / 套'}</span>
          <button
            aria-label="撤销参数"
            disabled={!undo.length}
            onClick={() => {
              setForm(undo.at(-1)!);
              setUndo(undo.slice(0, -1));
            }}
          >
            <Undo2 size={18} />
          </button>
          <button aria-label="关闭零件" onClick={close}>
            <X size={19} />
          </button>
        </header>
        <div className="met-part-stage">
          {scan ? (
            <CadViewport scan={scan} selected={scan.objects[0]} onSelect={() => {}} />
          ) : (
            <div className="met-reject">{result.error}</div>
          )}
        </div>
        <div className="met-scroll">
          <div className="met-row switch-part">
            <button
              aria-pressed={flat}
              onClick={() => {
                if (!flat) update(draft(plate));
              }}
            >
              安装板
            </button>
            <button
              aria-pressed={!flat}
              onClick={() => {
                if (flat) update(draft(shaft));
              }}
            >
              轴 / 套
            </button>
            <button onClick={() => setPhoto(true)}>
              <Camera size={15} /> 纸面标定
            </button>
          </div>
          {form.paper ? (
            <p className="met-note">
              {form.paper.example ? '合成示例' : '纸面估算'} · 原始外框 {form.paper.size.join(' × ')} mm ·{' '}
              {form.paper.check
                ? '独立复核差 ' + (form.paper.check.read - form.paper.check.known).toFixed(2) + ' mm'
                : '未独立复核'}
              。请核对孔位与厚度。
            </p>
          ) : item && !item.part ? (
            <p className="met-note">按所选物体外框初始化，另存规则零件。孔和台阶需手动核实。</p>
          ) : null}
          {flat ? (
            <>
              <h3>01　矩形草图与拉伸</h3>
              <div className="met-grid">
                {field('width', '板宽 X')}
                {field('length', '板长 Y')}
                {field('thickness', '厚度')}
                {field('radius', '圆角 R')}
              </div>
              <h3>
                02　贯通孔与阵列<small>孔径设为 0 可关闭</small>
              </h3>
              <div className="met-grid">
                {field('diameter', '孔径 Ø')}
                {field('nx', '列数', !dia)}
                {field('ny', '行数', !dia)}
                {field('px', '横向孔距', !dia || +v.nx === 1)}
                {field('py', '纵向孔距', !dia || +v.ny === 1)}
                {field('cx', '中心偏移 X', !dia)}
                {field('cy', '中心偏移 Y', !dia)}
              </div>
              <p>偏移以板中心为原点。设计坐标 Z 向上，对应画面中的竖直轴 Y。</p>
            </>
          ) : (
            <>
              <h3>01　旋转与内孔</h3>
              <div className="met-grid">
                {field('diameter', '外径 Ø')}
                {field('length', '总长')}
                {field('bore', '内孔 Ø')}
              </div>
              <h3>
                02　端部台阶<small>段长设为 0 可关闭</small>
              </h3>
              <div className="met-grid">
                {field('step', '台阶段长')}
                {field('end', '端部外径', !+v.step)}
              </div>
            </>
          )}
          {p && (
            <div className="met-results">
              {p.kind === 'plate' ? holes(p).length + ' 个通孔' : partTitle(p)} · 净体积{' '}
              {+(partVolume(p) / 1000).toFixed(4)} cm³
            </div>
          )}
          <button className="freecad-button" disabled={!p} onClick={() => p && runExport('FreeCAD 参数宏', () => downloadPart(p, 'FCMacro'))}>
            下载 FreeCAD 参数宏
          </button>
          <p>
            在 FreeCAD 中运行导出的 .FCMacro，新文档的 Parameters
            可修改尺寸。孔数等结构变化请在此调整后重新导出。
          </p>
          <p>STEP 保留解析曲面，SCAD 可以继续改参数。每次保存都在本机保留新副本。</p>
        </div>
        <footer>
          <button disabled={!p} onClick={() => p && runExport('STEP', () => downloadPart(p, 'step'))}>
            STEP
          </button>
          <button disabled={!p} onClick={() => p && runExport('SCAD', () => downloadPart(p, 'scad'))}>
            SCAD
          </button>
          <button
            className="met-primary"
            disabled={!scan || saved}
            onClick={() => {
              if (!scan) return;
              setSaved(true);
              const now = Date.now();
              done({
                ...scan,
                createdAt: now,
                id: 'part-' + now,
                paper: form.paper,
                title:
                  (form.paper?.example ? '示例 · ' : '') +
                  scan.title +
                  ' ' +
                  new Date(now).toLocaleTimeString('zh-CN'),
              });
            }}
          >
            保存零件
          </button>
        </footer>
      </section>
    </div>
  );
}
