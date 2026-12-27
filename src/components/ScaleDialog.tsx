import { hasUnknownBounds } from '../engine/roomSize';
import { useState } from 'react';
import { X, Ruler } from 'lucide-react';
import type { RoomScanResult } from '../types';
import { solveScale, applyScale } from '../spatial/geometry';

export function ScaleDialog({
  scan,
  onDismiss,
  onDone,
}: {
  scan: RoomScanResult;
  onDismiss: () => void;
  onDone: (r: RoomScanResult) => void;
}) {
  const s = scan.structure,
    scope = s.kind === 'object' ? '单件' : s.walls.length ? '房间' : '扫描范围';
  const partial = hasUnknownBounds(scan);
  const axes = ['宽', '深', '高'];
  const sizes = (title: string, mm: number[]) =>
    axes.map((a, i) => ({ name: title + ' · ' + a, observed: mm[i] * 1000 }));
  const options = [
    ...(partial ? [] : sizes(scope, [s.width, s.depth, s.height])),
    ...(s.kind === 'object'
      ? []
      : scan.objects
          .filter((o) => !o.manualPoint)
          .flatMap((o) => sizes(o.name, [o.size[0], o.size[2], o.size[1]]))),
  ];
  const [rows, set] = useState([{ index: 0, raw: '', verify: false }]);
  const update = (i: number, d: Partial<(typeof rows)[number]>) =>
    set(rows.map((r, j) => (i === j ? { ...r, ...d } : r)));
  const samples = rows.map((r) => ({ ...options[r.index], known: Number(r.raw), verify: r.verify }));
  let report: ReturnType<typeof solveScale> | undefined,
    warning = '';
  try {
    if (!options.length) throw Error('没有可标定的实体，请先完成识别或在参数页填写房间实测尺寸');
    if (rows.some((r) => !r.raw)) throw Error('填写实测值后预览缩放结果');
    if (new Set(rows.map((r) => r.index)).size !== rows.length) throw Error('请选择不同的参考尺寸');
    report = solveScale(samples);
    if (report.samples.some((r) => Math.abs(r.error) > r.known * 0.05 + 1e-7))
      warning = '偏差超过 5%，请复核输入或重新扫描。等比缩放无法修复局部变形。';
  } catch (e) {
    warning = (e as Error).message;
  }
  const previewStart = partial ? Math.floor(rows[0].index / 3) * 3 : 0;
  const next = options.findIndex((_, i) => !rows.some((r) => r.index === i));
  return (
    <div className="met-back">
      <section className="met-modal scale-dialog" role="dialog" aria-label="比例标定">
        <header>
          <Ruler size={19} />
          比例标定<span>mm</span>
          <button aria-label="关闭标定" onClick={onDismiss}>
            <X size={19} />
          </button>
        </header>
        <div className="met-scroll">
          <p>用卷尺或卡尺测一段已在模型中还原的长度，再选另一段独立复核。优先选择清晰的长边。</p>
          {scan.isDemo && <p className="met-alert">当前为演示模型，标定只用于试算。</p>}
          {((!s.walls.length && s.kind !== 'object') || s.sizeSource === 'assumed') && (
            <p className="met-alert">默认空间或扫描范围可能不等于墙间距。请只选择在实物上能对应的尺寸。</p>
          )}
          {options.length > 0 &&
            rows.map((r, i) => (
              <div className="scale-entry" key={i}>
                <div className="met-row">
                  <select
                    aria-label={'参考边' + (i + 1)}
                    value={r.index}
                    onChange={(e) => update(i, { index: +e.target.value, raw: '' })}
                  >
                    {options.map((o, j) => (
                      <option key={j} value={j}>
                        {o.name} · {+o.observed.toFixed(2)}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={'实测毫米' + (i + 1)}
                    placeholder="实测 mm"
                    type="number"
                    inputMode="decimal"
                    value={r.raw}
                    onChange={(e) => update(i, { raw: e.target.value })}
                  />
                  {!!i && (
                    <button aria-label="移除" onClick={() => set(rows.filter((_, j) => i !== j))}>
                      <X size={15} />
                    </button>
                  )}
                </div>
                <div className="met-row">
                  <button disabled={!i} className="met-link" onClick={() => update(i, { verify: !r.verify })}>
                    {r.verify ? '独立复核 ⇄' : '参与标定' + (i ? ' ⇄' : '')}
                  </button>
                  {report && (
                    <span>
                      {r.verify ? '复核' : '拟合'}差 {+report.samples[i].error.toFixed(2)} mm ·{' '}
                      {+((100 * report.samples[i].error) / samples[i].known).toFixed(2)}%
                    </span>
                  )}
                </div>
              </div>
            ))}
          {rows.length < 5 && next >= 0 && (
            <button
              className="met-link"
              onClick={() => set([...rows, { index: next, raw: '', verify: true }])}
            >
              ＋ 添加复核尺寸
            </button>
          )}
          {report && (
            <div className="met-results">
              <strong>统一比例 × {+report.factor.toFixed(6)}</strong>
              <p>{partial ? options[rows[0].index].name.split(' · ')[0] : scope}宽 × 深 × 高</p>
              {options
                .slice(previewStart, previewStart + 3)
                .map((o) => +(o.observed * report!.factor).toFixed(2))
                .join(' × ')}{' '}
              mm
            </div>
          )}
          <p className={warning ? 'met-alert' : ''}>
            {warning ||
              (rows.some((r) => r.verify)
                ? '复核通过 5% 检查，此差值仅代表所选参考边。'
                : '尚无独立复核。标定边的拟合差不代表实际精度。')}
          </p>
          <p>整体缩放位置、已编辑物体、墙体、轨迹与点云。只需修正单个物体时请用「改尺寸」。</p>
        </div>
        <footer>
          <button onClick={onDismiss}>取消</button>
          <button
            className="met-primary"
            disabled={!!warning || !report}
            onClick={() => onDone(applyScale(scan, samples))}
          >
            {scan.isDemo ? '应用试算' : '另存标定副本'}
          </button>
        </footer>
      </section>
    </div>
  );
}
