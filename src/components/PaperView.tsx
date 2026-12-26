import { useRef, useState, useEffect } from 'react';
import { Camera, FileImage, RefreshCw, X } from 'lucide-react';
import { findPaper, measurePaper, checkLength, sheetMapping, type PaperReading } from '../spatial/paper';
import { type XY, type Part, checkPart } from '../spatial/part';

type ImageSource = { pixels: ImageData; preview: string; example: boolean };
export function samplePaper() {
  const c = document.createElement('canvas');
  c.width = 760;
  c.height = 970;
  const g = c.getContext('2d')!,
    d = g.createImageData(c.width, c.height);
  const map = sheetMapping([
    [89, 105],
    [645, 37],
    [722, 885],
    [46, 922],
  ]);
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      const [u, v] = map.uv([x + 0.5, y + 0.5]),
        xx = Math.abs(210 * (u - 0.5)),
        yy = Math.abs(297 * (v - 0.5));
      const dark = xx < 70 && yy < 45 && Math.hypot(xx - 54, yy - 30) > 5;
      const col = xx > 105 || yy > 148.5 ? [37, 50, 68] : dark ? [43, 93, 154] : [239, 242, 249];
      d.data.set([...col, 255], 4 * (x + y * c.width));
    }
  g.putImageData(d, 0, 0);
  return c;
}
type Props = { close: () => void; apply: (p: Part, info: PaperReading) => void };
export function PaperView({ close, apply }: Props) {
  const [source, setSource] = useState<ImageSource | null>(null);
  const [quad, setQuad] = useState<XY[]>([]),
    [auto, setAuto] = useState(false),
    [active, setActive] = useState(0);
  const [dims, setDims] = useState(['210', '297']),
    [thick, setThick] = useState(''),
    [threshold, setThreshold] = useState(48);
  const [ruler, setRuler] = useState(false),
    [marks, setMarks] = useState<XY[]>([]),
    [known, setKnown] = useState('');
  const [read, setRead] = useState<ReturnType<typeof measurePaper> | null>(null),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const box = useRef<SVGSVGElement>(null),
    drag = useRef(-1);
  const sheet = dims.map(Number) as XY;
  const photo = useRef<HTMLInputElement>(null),
    file = useRef<HTMLInputElement>(null);
  function load(c: HTMLCanvasElement, example = false) {
    const pixels = c.getContext('2d')!.getImageData(0, 0, c.width, c.height),
      det = findPaper(pixels);
    const w = c.width,
      h = c.height;
    setQuad(
      det ?? [
        [0.1 * w, 0.1 * h],
        [0.9 * w, 0.1 * h],
        [0.9 * w, 0.9 * h],
        [0.1 * w, 0.9 * h],
      ],
    );
    setAuto(!!det);
    setSource({ pixels, preview: c.toDataURL('image/jpeg', 0.94), example });
    setActive(0);
    setRuler(false);
    setMarks([]);
    setKnown('');
    setRead(null);
    setError('');
    setDims(
      det &&
        Math.hypot(det[0][0] - det[1][0], det[0][1] - det[1][1]) >
          Math.hypot(det[0][0] - det[3][0], det[0][1] - det[3][1])
        ? ['297', '210']
        : ['210', '297'],
    );
    setThick(example ? '6' : '');
    setThreshold(48);
  }
  async function choose(input: HTMLInputElement) {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    if (!/^image\/(jpeg|png|webp|avif|heic|heif|bmp)$/.test(f.type)) {
      setError('请选用 JPG、PNG 或 WebP 照片');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const img = await createImageBitmap(f, { imageOrientation: 'from-image' });
      try {
        const c = document.createElement('canvas'),
          k = Math.min(1, 1800 / Math.max(img.width, img.height));
        c.width = Math.round(img.width * k);
        c.height = Math.round(img.height * k);
        if (Math.min(c.width, c.height) < 160) throw Error('too small');
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
        load(c);
      } finally {
        img.close();
      }
    } catch {
      setError('无法读取或照片过小，请重新拍摄或选择 JPG 照片');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (!source) return;
    setRead(null);
    setError('');
    const timer = window.setTimeout(() => {
      try {
        setRead(measurePaper(source.pixels, quad, sheet, threshold));
      } catch (e) {
        setError((e as Error).message);
      }
    }, 145);
    return () => window.clearTimeout(timer);
  }, [source, quad, dims, threshold]);
  const w = source?.pixels.width ?? 1,
    h = source?.pixels.height ?? 1;
  function xy(e: React.PointerEvent): XY {
    const r = box.current!.getBoundingClientRect();
    return [
      Math.min(w, Math.max(0, ((e.clientX - r.left) * w) / r.width)),
      Math.min(h, Math.max(0, ((e.clientY - r.top) * h) / r.height)),
    ];
  }
  function move(i: number, p: XY) {
    setQuad(quad.map((q, j) => (i === j ? p : q)));
    setAuto(false);
  }
  let warning = '',
    check: PaperReading['check'],
    model: Part | undefined;
  if (read) {
    model =
      read.part.kind === 'plate'
        ? { ...read.part, thickness: Number(thick) }
        : { ...read.part, length: Number(thick) };
    try {
      checkPart(model);
      if (ruler) {
        if (marks.length !== 2 || !(Number(known) > 0)) throw Error('点取两个端点并填写已知距离，或退出复核');
        const length = checkLength(quad, sheet, marks);
        check = { read: length, known: +known };
        if (Math.abs(length - Number(known)) > Number(known) * 0.05)
          throw Error('复核偏差超过 5%，请检查纸张方向、角点或重新拍摄');
      }
    } catch (e) {
      warning = !Number(thick) ? '厚度无法从俯拍获得，请填写实测厚度。' : (e as Error).message;
    }
  }
  const pt = quad[active],
    scale = Math.max(w, h) / 460;
  return (
    <section className="met-modal paper-view" role="dialog" aria-label="纸面标定">
      <header>
        <Camera size={18} /> 纸面标定<span>本机处理 · mm</span>
        <button onClick={close} aria-label="关闭纸面标定">
          <X size={19} />
        </button>
      </header>
      <div className="met-scroll">
        <input
          hidden
          type="file"
          accept="image/*"
          capture="environment"
          ref={photo}
          onChange={(e) => choose(e.target)}
        />
        <input hidden type="file" accept="image/*" ref={file} onChange={(e) => choose(e.target)} />
        {!source ? (
          <>
            <h2>用一张白纸还原平面尺寸</h2>
            <p>在深色桌面上平放一张 A4 白纸。将一件深色薄板或垫圈放在中间，四周留白，拍全纸张四角。</p>
            <p>
              用主摄正上方拍摄，避免超广角和明显阴影。纸面与测量面有高度差时会有视差，厚件请改用实测尺寸。
            </p>
          </>
        ) : null}
        <div className="met-row photo-actions">
          <button disabled={loading} onClick={() => photo.current?.click()}>
            <Camera size={16} /> 拍照
          </button>
          <button disabled={loading} onClick={() => file.current?.click()}>
            <FileImage size={16} /> 相册
          </button>
          <button disabled={loading} onClick={() => load(samplePaper(), true)}>
            倾斜示例
          </button>
        </div>
        {source && (
          <>
            <div className="met-row paper-dim">
              <span>纸宽 × 高</span>
              {dims.map((v, i) => (
                <input
                  type="number"
                  inputMode="decimal"
                  aria-label={i ? '纸高' : '纸宽'}
                  key={i}
                  value={v}
                  onChange={(e) => setDims(dims.map((d, j) => (j === i ? e.target.value : d)))}
                />
              ))}
              <button onClick={() => setDims([...dims].reverse())}>
                <RefreshCw size={13} /> 横竖互换
              </button>
            </div>
            <p>
              {source.example ? '合成样张 · ' : ''}
              {ruler
                ? '点选已知长度的两端，靠近孔心自动吸附。第三次点选可重置。'
                : (auto ? '已定位四角' : '手动对齐') + ' · 拖动 1–4 至纸角，1→2 为纸宽。'}
            </p>
            <div className="paper-photo">
              <svg
                ref={box}
                viewBox={'0 0 ' + w + ' ' + h}
                style={{ aspectRatio: w + '/' + h, width: 'min(100%, ' + (w / h) * 38 + 'dvh)' }}
                onPointerDown={(e) => {
                  const a = xy(e);
                  if (ruler) {
                    let snap = a;
                    let distance = (10 * w) / e.currentTarget.getBoundingClientRect().width;
                    for (const { point } of read?.holes ?? []) {
                      const d = Math.hypot(point[0] - a[0], point[1] - a[1]);
                      if (d < distance) {
                        distance = d;
                        snap = point;
                      }
                    }
                    setMarks(marks.length === 2 ? [snap] : [...marks, snap]);
                    return;
                  }
                  const ds = quad.map((q) => Math.hypot(q[0] - a[0], q[1] - a[1])),
                    i = ds.indexOf(Math.min(...ds));
                  if (ds[i] > (42 * w) / e.currentTarget.getBoundingClientRect().width) return;
                  setActive(i);
                  drag.current = i;
                  box.current?.setPointerCapture(e.pointerId);
                  move(i, a);
                }}
                onPointerMove={(e) => {
                  if (drag.current >= 0) move(drag.current, xy(e));
                }}
                onPointerUp={() => (drag.current = -1)}
                onPointerCancel={() => (drag.current = -1)}
                onLostPointerCapture={() => (drag.current = -1)}
              >
                <image href={source.preview} width={w} height={h} />
                <polygon points={quad.join(' ')} stroke="#1384ff" strokeWidth={scale * 2} fill="none" />
                {read && (
                  <>
                    <polygon
                      points={read.boundary.join(' ')}
                      stroke="#00c292"
                      fill="none"
                      strokeWidth={2 * scale}
                    />
                    {read.holes.map((g, i) => (
                      <circle key={i} cx={g.point[0]} cy={g.point[1]} r={4 * scale} fill="#00c292" />
                    ))}
                  </>
                )}
                {quad.map(([x, y], i) => (
                  <g key={i}>
                    <circle
                      cx={x}
                      cy={y}
                      r={12 * scale}
                      stroke="white"
                      strokeWidth={1.6 * scale}
                      fill={active === i ? '#d25609' : '#1262dc'}
                    />
                    <text
                      x={x}
                      y={y + 5 * scale}
                      textAnchor="middle"
                      fontWeight={700}
                      fontSize={14 * scale}
                      fill="white"
                    >
                      {i + 1}
                    </text>
                  </g>
                ))}
                {ruler && (
                  <>
                    <polyline points={marks.join(' ')} stroke="#f54a10" strokeWidth={2 * scale} fill="none" />
                    {marks.map(([x, y], i) => (
                      <circle cx={x} cy={y} r={5 * scale} fill="#e04a11" key={i} />
                    ))}
                  </>
                )}
              </svg>
            </div>
            {ruler ? (
              <div className="met-row">
                <input
                  type="number"
                  placeholder="复核距离 mm"
                  aria-label="复核距离"
                  value={known}
                  onChange={(e) => setKnown(e.target.value)}
                />
                <span>
                  {check
                    ? '读数 ' +
                      check.read.toFixed(2) +
                      ' mm · 差 ' +
                      ((check.read / check.known - 1) * 100).toFixed(1) +
                      '%'
                    : '已选 ' + marks.length + '/2'}
                </span>
              </div>
            ) : (
              <div className="met-row nudge">
                <span>角 {active + 1} 微调</span>
                {['←', '↑', '↓', '→'].map((s, i) => (
                  <button
                    key={s}
                    onClick={() =>
                      move(active, [
                        Math.min(w, Math.max(0, pt[0] + [-1, 0, 0, 1][i])),
                        Math.min(h, Math.max(0, pt[1] + [0, -1, 1, 0][i])),
                      ])
                    }
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
            <div className="met-row">
              <label>明暗阈值</label>
              <input
                type="range"
                min={18}
                max={150}
                value={threshold}
                onChange={(e) => setThreshold(+e.target.value)}
              />
              <button
                className="met-link"
                onClick={() => {
                  setRuler(!ruler);
                  setMarks([]);
                  setKnown('');
                }}
              >
                {ruler ? '退出复核' : '独立复核'}
              </button>
            </div>
            {read && (
              <div className="met-results">
                <strong>
                  {read.part.kind === 'plate'
                    ? read.info.size.join(' × ') + ' mm'
                    : '外径 Ø' + read.part.diameter + ' mm'}{' '}
                  · {read.holes.length} 个疑似圆孔
                </strong>
                <p>
                  {read.part.kind === 'plate' && read.part.diameter > 0
                    ? 'Ø' +
                      read.part.diameter +
                      ' · X/Y 孔距 ' +
                      read.part.px +
                      ' / ' +
                      read.part.py +
                      ' mm · '
                    : ''}
                  约 {read.info.resolution} mm/像素，非测量精度
                </p>
                {read.warnings.map((s) => (
                  <p className="met-alert" key={s}>
                    {s}
                  </p>
                ))}
              </div>
            )}
            <div className="met-row">
              <span>实测厚度 mm</span>
              <input
                aria-label="实测厚度"
                type="number"
                inputMode="decimal"
                placeholder="必填"
                value={thick}
                onChange={(e) => setThick(e.target.value)}
              />
            </div>
          </>
        )}
        {(error || warning) && <p className="met-alert">{error || warning}</p>}
        {!source && <p>支持矩形板、圆片、同心内孔、同径等距孔阵列。照片只在当前页面处理。</p>}
      </div>
      <footer>
        <button onClick={close}>返回</button>
        <button
          className="met-primary"
          disabled={loading || !model || !!warning || !!error}
          onClick={() => {
            if (read && model) apply(model, { ...read.info, example: source?.example, check });
          }}
        >
          检查参数与三维
        </button>
      </footer>
    </section>
  );
}
