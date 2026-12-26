import * as T from 'three';
import { cornersOf, mm, type Bounds } from './solid';

/** Leave space for the touch controls in screen pixels, independent of model scale. */
export function sizeSheet(camera: T.OrthographicCamera, width: number, height: number) {
  camera.left = -width / 2;
  camera.right = width / 2;
  camera.top = height / 2;
  camera.bottom = -height / 2;
  camera.setViewOffset(width, height, 0, height < 345 ? 17 : 7, width, height);
}

export function drawSheet(
  canvas: HTMLCanvasElement,
  camera: T.OrthographicCamera,
  width: number,
  height: number,
  bounds: Bounds | null,
  selected: boolean,
  showDimensions: boolean,
  unit: string,
) {
  const ink=typeof document!=='undefined'&&document.documentElement.dataset.skin!=='frost';
  const g = canvas.getContext('2d')!;
  g.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  g.clearRect(0, 0, width, height);
  const project = (v: T.Vector3) => {
    const p = v.project(camera);
    return new T.Vector2(((1 + p.x) * width) / 2, ((1 - p.y) * height) / 2);
  };
  function line(a: T.Vector2, b: T.Vector2) {
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.stroke();
  }
  // Camera-aligned triad. The map uses Y-up.
  const origin = project(new T.Vector3()),
    hub = new T.Vector2(width - 42, 42);
  g.font = 'bold 10px system-ui';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 1.7;
  ['X', 'Y', 'Z'].forEach((label, i) => {
    const dir = project(new T.Vector3().setComponent(i, 1)).sub(origin);
    if (dir.length() < 0.01) return;
    dir.normalize();
    g.strokeStyle = g.fillStyle = (ink?['#ff9288','#48e6b4','#82adff']:['#d94b49','#00895f','#2464d7'])[i];
    line(hub, hub.clone().addScaledVector(dir, 18));
    const p = hub.clone().addScaledVector(dir, 27);
    g.fillText(label, p.x, p.y);
  });
  if (!bounds || !showDimensions) return;
  const p = cornersOf(bounds).map(project),
    mid = p[0].clone().lerp(p[7], 0.5);
  g.lineWidth = 1;
  if (selected) {
    g.setLineDash([4, 4]);
    g.strokeStyle = ink?'#8bd4ffb0':'rgba(10,94,210,.48)';
    for (const bit of [1, 2, 4]) for (let i = 0; i < 8; i++) if (!(i & bit)) line(p[i], p[i + bit]);
    g.setLineDash([]);
  }
  const used: T.Vector2[] = [];
  for (const axis of [0, 2, 1]) {
    const bit = 1 << axis;
    const dir = p[bit].clone().sub(p[0]);
    if (dir.length() < 18) continue;
    dir.normalize();
    const n = new T.Vector2(-dir.y, dir.x);
    if (axis === 1 ? n.x > 0 : n.y < 0) n.negate();
    let first = 0;
    for (let i = 1; i < 8; i++) if (!(i & bit) && p[i].dot(n) > p[first].dot(n) + 0.1) first = i;
    const a = p[first],
      b = p[first + bit];
    if (a.clone().sub(mid).dot(n) < -0.01) n.negate();
    const offset = height < 320 ? 13 : 21;
    const l = a.clone().addScaledVector(n, offset),
      r = b.clone().addScaledVector(n, offset);
    const label = l.clone().lerp(r, 0.5);
    if (
      label.x < 16 ||
      label.x > width - 16 ||
      label.y < 12 ||
      label.y > height - 58 ||
      used.some((v) => v.distanceTo(label) < 42)
    )
      continue;
    used.push(label);
    g.strokeStyle = ink?'#81bde6bb':'rgba(22,83,161,.58)';
    line(a, l.clone().addScaledVector(n, 4));
    line(b, r.clone().addScaledVector(n, 4));
    line(l, r);
    g.fillStyle = '#19599a';
    for (const q of [l, r]) {
      line(
        q.clone().addScaledVector(n, -3).addScaledVector(dir, -3),
        q.clone().addScaledVector(n, 3).addScaledVector(dir, 3),
      );
    }
    const text = unit === 'mm' ? mm(bounds.size[axis]) : bounds.size[axis].toFixed(3);
    g.save();
    g.translate(label.x, label.y);
    g.rotate(Math.atan2(dir.y, dir.x) + (dir.x < 0 ? Math.PI : 0));
    g.font = '600 12px ui-monospace,monospace';
    const size = g.measureText(text).width + 12;
    g.fillStyle = ink?'#142944':'#f5f9ff';
    g.beginPath();
    g.roundRect(-size / 2, -9, size, 18, 4);
    g.fill();
    g.fillStyle = ink?'#afe2ff':'#1554a5';
    g.fillText(text, 0, 0.5);
    g.restore();
  }
}
