import { hasUnknownBounds } from '../engine/roomSize';
import React, { useState } from 'react';
import { Box, SquarePen, X } from 'lucide-react';
import { sourceLabel, mm, roomBounds, solidLitres } from '../spatial/solid';
import type { RoomScanResult, FittedObject3D } from '../types';

type Props = {
  scan: RoomScanResult;
  item: FittedObject3D | null;
  live?: boolean;
  onClear?: () => void;
  onApply?: (values: number[]) => void;
};
export function SolidData({ scan, item, live, onClear, onApply }: Props) {
  const [edit, setEdit] = useState<string[] | null>(null);
  const [w, h, d] = (item ?? roomBounds(scan)).size;
  const fields = [w, d, h];
  const kind = scan.structure.kind === 'object';
  const unknown = !item && hasUnknownBounds(scan);
  const geometry = item?.rawLabel === 'geometry';
  const actual = item?.edited || (!item && scan.structure.sizeSource === 'user');
  const confidence =
    item &&
    !item.part &&
    !geometry &&
    !item.surface &&
    !item.manualPoint &&
    !scan.isDemo &&
    item.confidence > 0;
  const volume = React.useMemo(() => (item ? solidLitres(item) : undefined), [item]);
  const valid = edit?.every((v) => Number(v) >= 1 && Number(v) <= 200000);
  return (
    <section className={'solid-data' + (live ? ' compact' : '')}>
      <div className="data-heading">
        <Box size={16} />
        <strong>
          {item?.name ??
            (kind
              ? '目标外形'
              : scan.structure.sizeSource === 'tracking' ||
                  (scan.structure.sizeSource === 'reference' && !scan.structure.walls.length)
                ? '扫描范围'
                : unknown ? '局部建图' : '房间尺寸')}
        </strong>
        <span>
          {item
            ? sourceLabel(item, scan)
            : scan.isDemo
              ? '演示数据'
              : actual
                ? '已校准'
                : scan.structure.sizeSource === 'assumed'
                  ? unknown ? '边界未定' : '默认值'
                  : scan.structure.sizeSource === 'reference'
                    ? '已标定'
                    : '估算'}
        </span>
        {item && onApply && !item.manualPoint && (
          <button
            title="编辑实体尺寸"
            onClick={() => setEdit(edit ? null : fields.map((n) => String(+(n * 1000).toFixed(2))))}
          >
            <SquarePen size={13} /> 改尺寸
          </button>
        )}
        {item && onClear && !kind && (
          <button aria-label="取消选择" onClick={onClear}>
            <X size={16} />
          </button>
        )}
      </div>
      {!unknown && !item?.manualPoint && (
        <div className="data-measures">
          {fields.map((n, i) => (
            <label key={i}>
              <span>
                {['宽度', '深度', '高度'][i]} <small>mm</small>
              </span>
              {edit ? (
                <input
                  type="number"
                  min="1"
                  max="200000"
                  inputMode="decimal"
                  value={edit[i]}
                  onChange={(e) => setEdit(edit.map((s, j) => (i === j ? e.target.value : s)))}
                />
              ) : (
                <b>{item?.boxReading ? Math.round(n*1000) : mm(n)}</b>
              )}
            </label>
          ))}
        </div>
      )}
      {edit ? (
        <div className="data-details">
          <span>{valid ? '更新实体与 GLB，保留原图' : '请输入 1–200000 mm'}</span>
          <button onClick={() => setEdit(null)}>取消</button>
          <button
            className="apply"
            disabled={!valid}
            onClick={() => {
              onApply?.(edit.map(Number));
              setEdit(null);
            }}
          >
            应用
          </button>
        </div>
      ) : (
        <div className="data-details">
          {item ? (
            <>
              {!kind && <span className="xyz">XYZ {item.position.map(mm).join(' / ')} mm</span>}
              {item.boxReading && <span>双面测量 · {item.boxReading.check ? '复核偏差 '+item.boxReading.check.deviationPct.toFixed(1)+'%' : '未独立复核'}</span>}
              {confidence && <span>识别分 {Math.round(item.confidence * 100)}%</span>}
              {!!item.observations && <span>{item.observations} 次观测</span>}
              {!live && !item.manualPoint && (
                <span>朝向 {Math.round((item.rotationY * 180) / Math.PI)}°</span>
              )}
              {item.surface && <span>{item.surface.indices.length / 3} 面</span>}
              {kind && volume !== undefined && (
                <span title={item.part ? '按参数扣除孔体积' : '按封闭网格计算，未扣除空腔'}>
                  {item.part ? '净体积 ≈' : '模型体积 ≈'}
                  {volume < 1 ? +(volume * 1000).toPrecision(3) + ' cm³' : +volume.toPrecision(3) + ' L'}
                </span>
              )}
              {geometry && !actual && <span>比例待核实</span>}
            </>
          ) : (
            <>
              <span>
                {unknown ? '尚未确定墙间距' : scan.structure.sizeSource === 'assumed'
                  ? '未标定'
                  : (scan.isDemo ? '示例面积 ' : '投影面积 ') + (w * d).toFixed(2) + ' m²'}
              </span>
              <span>{scan.objects.filter((o) => !o.manualPoint).length} 件实体</span>
              {!live && <span>点选模型查看参数</span>}
            </>
          )}
        </div>
      )}
    </section>
  );
}
