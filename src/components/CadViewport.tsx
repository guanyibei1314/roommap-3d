import { hasUnknownBounds } from '../engine/roomSize';
import { createEvidence, evidenceBounds } from '../spatial/liveEvidence';
import { quiet } from '../experience';
import React, { useEffect, useRef, useState } from 'react';
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Focus, Maximize, BoxSelect, Ruler, Expand, Shrink } from 'lucide-react';
import { disposeGroupChildren } from './furnitureModels';
import { drawSheet, sizeSheet } from '../spatial/drawing';
import { cornersOf, makeSolid, roomBounds } from '../spatial/solid';
import type { RoomScanResult, FittedObject3D } from '../types';

const views = { iso: '轴测', top: '俯视', front: '正视', right: '右视' };
type View = keyof typeof views;
type Props = {
  scan: RoomScanResult;
  selected: FittedObject3D | null;
  onSelect: (id: string | null) => void;
  live?: boolean;
  evidence?: 'split' | 'pointcloud';
  pointColor?: 'rgb' | 'height';
  toggleColor?: () => void;
  expanded?: boolean;
  expand?: () => void;
  planar?: boolean;
  paused?: boolean;
  unit?: string;
  unscaled?: boolean;
};
function outline(mesh: T.Mesh, opacity: number) {
  const lines = new T.LineSegments(
    new T.EdgesGeometry(mesh.geometry, 32),
    new T.LineBasicMaterial({ color: 0x344866, transparent: true, opacity }),
  );
  mesh.add(lines);
}
function prism(w: number, h: number, d: number, color: number) {
  const m = new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshStandardMaterial({ color, roughness: 0.86 }));
  m.receiveShadow = true;
  outline(m, 0.4);
  return m;
}
function cadObject(obj: FittedObject3D, picked: boolean) {
  if (obj.manualPoint) {
    const g = new T.Group();
    g.position.fromArray(obj.position);
    g.add(
      new T.Mesh(
        new T.SphereGeometry(0.048),
        new T.MeshBasicMaterial({ color: picked ? 0x0464fa : 0xed7700 }),
      ),
    );
    return g;
  }
  const g = makeSolid(obj);
  const meshes: T.Mesh[] = [];
  g.traverse((m) => {
    if (m instanceof T.Mesh) meshes.push(m);
    if (m instanceof T.LineSegments) {
      m.material.color?.set(picked ? 0x005aff : 0x304461);
      m.material.opacity = picked ? 0.94 : 0.54;
    }
  });
  for (const m of meshes) {
    if (obj.surface && obj.rawLabel !== 'silhouette' && m.material instanceof T.MeshBasicMaterial) {
      const prior = m.material;
      m.material = new T.MeshStandardMaterial({
        vertexColors: true,
        flatShading: !!obj.part,
        roughness: 0.56,
        side: T.DoubleSide,
      });
      if (obj.part) outline(m, 0.6);
      prior.dispose();
    }
    if (!obj.surface && !m.children.length && m.geometry.getAttribute('position').count < 1000)
      outline(m, picked ? 0.85 : 0.38);
    if (picked && m.material instanceof T.MeshStandardMaterial && !obj.surface) {
      m.material.emissive.setHex(0x0759de);
      m.material.emissiveIntensity = 0.2;
    }
    m.castShadow = m.receiveShadow = true;
  }
  return g;
}

function createSheet(host: HTMLDivElement, layer: HTMLCanvasElement, setView: (v: View | null) => void) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  host.prepend(renderer.domElement);
  renderer.domElement.className = 'cad-webgl';
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene(),
    camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 2500);
  camera.position.set(8, 7, 10);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.minZoom = 0.08;
  controls.maxZoom = 1e6;
  controls.enableDamping = false;
  controls.screenSpacePanning = true;
  const key = new T.DirectionalLight(0xfffaf1, 1.53);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.00035;
  const fill = new T.DirectionalLight(0xd0e0ff, 0.72);
  fill.position.set(-4, 4, -3);
  const room = new T.Group(),
    bodies = new T.Group();
  scene.add(room, bodies, new T.HemisphereLight(0xffffff, 0xd2e0f7, 1.57), key, key.target, fill);
  const parts = new Map<string, { group: T.Group; hash: string; surface?: FittedObject3D['surface'] }>();
  let walls: { mesh: T.Mesh; normal: T.Vector3 }[] = [];
  let props: Props,
    solo = false,
    dims = true,
    width = 1,
    height = 1,
    frame = 0;
  let view: View | null = 'iso',
    roomKey = '',
    lastFit = '',
    userMoved = false;
  const dir = new T.Vector3();
  let cut = 0.43;
  let evidence: ReturnType<typeof createEvidence> | undefined;
  let observed: ReturnType<typeof evidenceBounds> | undefined;
  const provisional = () => hasUnknownBounds(props.scan);
  const selectedBounds = () =>
    props.selected && !props.selected.manualPoint ? props.selected : roomBounds(props.scan);
  const activeBounds = () =>
    solo || props.scan.structure.kind === 'object' ? selectedBounds() : (observed ?? roomBounds(props.scan));
  // A short, interruptible orbit. The drawing always projects the same
  // camera as the mesh, even between orthographic presets.
  let glide: ((now: number) => void) | undefined;
  function jump(next: View | null) {
    glide = undefined;
    if (quiet() || props.paused || !width || !height) {
      fit(next);
      return;
    }
    const a = new T.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    const from = controls.target.clone(),
      startZoom = camera.zoom;
    fit(next);
    const target = controls.target.clone();
    const b = new T.Spherical().setFromVector3(camera.position.clone().sub(target));
    const zoom = camera.zoom,
      begin = performance.now();
    const angle = Math.atan2(Math.sin(b.theta - a.theta), Math.cos(b.theta - a.theta));
    const s = new T.Spherical();
    glide = (now) => {
      const time = quiet() ? 1 : Math.min(1, Math.max(0, (now - begin) / 330));
      const t = time * time * (3 - 2 * time);
      s.set(T.MathUtils.lerp(a.radius, b.radius, t), T.MathUtils.lerp(a.phi, b.phi, t), a.theta + t * angle);
      controls.target.lerpVectors(from, target, t);
      camera.position.setFromSpherical(s).add(controls.target);
      camera.zoom = Math.exp(T.MathUtils.lerp(Math.log(startZoom), Math.log(zoom), t));
      camera.updateProjectionMatrix();
      controls.update();
      if (time === 1) glide = undefined;
      else request();
    };
    glide(begin);
  }
  function update() {
    frame = 0;
    if (!props || props.paused || width < 2 || height < 2) return;
    glide?.(performance.now());
    camera.updateMatrixWorld();
    camera.getWorldDirection(dir);
    for (const w of walls) {
      const visible = dir.dot(w.normal) > 0.015;
      if (w.mesh.visible !== visible) renderer.shadowMap.needsUpdate = true;
      w.mesh.visible = visible;
    }
    const edge = props.evidence === 'pointcloud' ? 1 : props.evidence === 'split' ? cut : 0;
    if (edge < 1) renderer.render(scene, camera);
    if (edge > 0)
      (evidence ??= createEvidence()).draw(
        renderer,
        camera,
        props.scan,
        props.pointColor ?? 'rgb',
        edge,
        width,
        height,
      );
    drawSheet(
      layer,
      camera,
      width,
      height,
      props.evidence || props.selected?.manualPoint || (!props.selected && provisional())
        ? null
        : selectedBounds(),
      !!props.selected && !solo && props.scan.structure.kind !== 'object',
      dims,
      props.unit ?? 'mm',
    );
  }
  function request() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  function fit(next: View | null) {
    if (!props) return;
    const bounds = activeBounds();
    const [w, h, d] = bounds.size;
    const span = Math.max(w, h, d, 0.01);
    const center = new T.Vector3(...bounds.position);
    center.y += h / 2;
    if (next) {
      const basis = { iso: [0.94, 1.48, 1.28], top: [0, 1, 0.00001], front: [0, 0, 1], right: [1, 0, 0] }[
        next
      ];
      dir.fromArray(basis).normalize();
      if (solo) dir.applyAxisAngle(new T.Vector3(0, 1, 0), bounds.rotationY);
    } else dir.copy(camera.position).sub(controls.target).normalize();
    camera.position.copy(center).addScaledVector(dir, Math.max(30, span * 4));
    controls.target.copy(center);
    controls.update();
    camera.updateMatrixWorld();
    const projected = new T.Box3();
    // Fit the observed wedge, not all eight corners of a mostly empty room.
    if (observed && !solo && props.scan.pointCloud.count + props.scan.objects.length > 0) {
      const { positions, count } = props.scan.pointCloud;
      const pt = new T.Vector3();
      for (let i = 0; i < count; i++)
        projected.expandByPoint(pt.fromArray(positions, i * 3).applyMatrix4(camera.matrixWorldInverse));
      for (const obj of props.scan.objects)
        for (const corner of cornersOf(obj))
          projected.expandByPoint(corner.applyMatrix4(camera.matrixWorldInverse));
      const offset = projected.getCenter(pt);
      offset.z = 0;
      offset.applyQuaternion(camera.quaternion);
      camera.position.add(offset);
      controls.target.add(offset);
      camera.updateMatrixWorld();
    } else {
      for (const corner of cornersOf(bounds))
        projected.expandByPoint(corner.applyMatrix4(camera.matrixWorldInverse));
    }
    const ext = projected.getSize(new T.Vector3());
    const pad = props.evidence
      ? Math.min(46, Math.max(25, height * 0.12))
      : Math.max(36, Math.min(80, height * 0.24));
    camera.zoom = Math.min(
      Math.max(40, width - pad - 14) / Math.max(ext.x, 0.0001),
      Math.max(35, height - pad - 54) / Math.max(ext.y, 0.0001),
    );
    camera.updateProjectionMatrix();
    request();
  }
  function resize() {
    glide = undefined;
    width = host.clientWidth;
    height = host.clientHeight;
    if (width < 2 || height < 2) return;
    const scale = Math.min(window.devicePixelRatio || 1, props?.live ? 1.6 : 2);
    renderer.setPixelRatio(scale);
    renderer.setSize(width, height, false);
    layer.width = width * scale;
    layer.height = height * scale;
    sizeSheet(camera, width, height);
    if (props?.evidence) camera.clearViewOffset();
    fit(view);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  function sync(p: Props, isolated: boolean, dimensions: boolean) {
    if (
      props?.scan?.id === p.scan.id &&
      props?.scan.structure === p.scan.structure &&
      props?.scan.objects === p.scan.objects &&
      props?.evidence === p.evidence &&
      props?.pointColor === p.pointColor &&
      (!p.evidence || props?.scan.pointCloud === p.scan.pointCloud) &&
      props?.selected === p.selected &&
      isolated === solo &&
      props?.paused === p.paused &&
      props?.unscaled === p.unscaled &&
      props?.unit === p.unit &&
      dims === (dimensions && !p.unscaled)
    ) {
      props = p;
      return;
    }
    if (p.paused) glide = undefined;
    if (
      props?.scan.objects !== p.scan.objects ||
      props?.scan.structure !== p.scan.structure ||
      props?.selected !== p.selected ||
      isolated !== solo
    )
      renderer.shadowMap.needsUpdate = true;
    const changed = props?.scan.id !== p.scan.id;
    const compareChanged = !!props?.evidence !== !!p.evidence;
    if (compareChanged) {
      if (p.evidence) camera.clearViewOffset();
      else sizeSheet(camera, width, height);
    }
    const prev = props?.selected?.id;
    props = p;
    dims = dimensions && !p.unscaled;
    const single = p.scan.structure.kind === 'object',
      isolating = isolated && !!p.selected && !p.selected.manualPoint;
    const reset = changed || isolating !== solo || (isolating && prev !== p.selected?.id);
    solo = isolating;
    const s = p.scan.structure;
    observed = provisional() ? evidenceBounds(p.scan) : undefined;
    const k = JSON.stringify([s.width, s.depth, s.height, s.center, s.walls, single, provisional()]);
    if (k !== roomKey) {
      roomKey = k;
      disposeGroupChildren(room);
      walls = [];
      if (!single && provisional()) {
        const grid = new T.GridHelper(16, 32, 0x5789b9, 0x5e87a7);
        grid.material.transparent = true;
        grid.material.opacity = 0.24;
        grid.material.depthWrite = false;
        room.add(grid);
      } else if (!single) {
        const [x, z] = s.center;
        const floor = prism(s.width, 0.045, s.depth, 0xf0f3f7);
        floor.position.set(x, s.floorY - 0.0225, z);
        room.add(floor);
        for (const w of s.walls) {
          const [ax, az] = w.start,
            [bx, bz] = w.end;
          const wall = prism(Math.hypot(bx - ax, bz - az), w.height, w.thickness, 0xd6dee9);
          wall.position.set((ax + bx) / 2, s.floorY + w.height / 2, (az + bz) / 2);
          wall.rotation.y = -Math.atan2(bz - az, bx - ax);
          walls.push({
            mesh: wall,
            normal: new T.Vector3((ax + bx) / 2 - x, 0, (az + bz) / 2 - z).normalize(),
          });
          room.add(wall);
        }
      }
    }
    room.visible = !solo && !single;
    const current = new Set<string>();
    for (const o of p.scan.objects) {
      const picked = o.id === p.selected?.id;
      const hash = [
        o.category,
        o.rawLabel,
        o.name,
        ...o.size,
        o.primaryColor,
        o.accentColor,
        picked,
        o.manualPoint,
      ].join('|');
      let part = parts.get(o.id);
      if (!part || part.hash !== hash || part.surface !== o.surface) {
        if (part) {
          bodies.remove(part.group);
          disposeGroupChildren(part.group);
        }
        const group = cadObject(o, picked);
        group.userData.objectId = o.id;
        part = { group, hash, surface: o.surface };
        parts.set(o.id, part);
        bodies.add(group);
      }
      current.add(o.id);
      part.group.visible = !solo || picked;
      part.group.position.fromArray(o.position);
      part.group.rotation.y = o.rotationY;
    }
    for (const [id, part] of parts)
      if (!current.has(id)) {
        bodies.remove(part.group);
        disposeGroupChildren(part.group);
        parts.delete(id);
      }
    const bounds = activeBounds(),
      span = Math.max(...bounds.size, 0.01);
    key.target.position.fromArray(bounds.position);
    key.position.copy(key.target.position).add(new T.Vector3(1, 2, 1.5).multiplyScalar(span));
    Object.assign(key.shadow.camera, {
      left: -span * 1.4,
      right: span * 1.4,
      bottom: -span * 1.4,
      top: span * 1.4,
      near: span * 0.01,
      far: span * 6,
    });
    key.shadow.normalBias = 0.0015 * span;
    key.shadow.camera.updateProjectionMatrix();
    const fitKey =
      (isolating || observed
        ? bounds.position.map((t) => Math.round(t * (isolating ? 50 : 4))).join('/') + ':'
        : '') +
      bounds.size
        .map((n) => Math.round(Math.log(Math.max(n, 0.0001)) * (observed && !isolating ? 5 : 12)))
        .join(',');
    if (reset || (!userMoved && (lastFit !== fitKey || compareChanged))) {
      if (changed) {
        view = 'iso';
        setView(view);
      }
      userMoved = false;
      lastFit = fitKey;
      if (!reset && observed && !solo && p.live) jump(view);
      else {
        glide = undefined;
        fit(view);
      }
    }
    request();
  }
  const canvas = renderer.domElement;
  let x = 0,
    y = 0,
    start = 0,
    dragged = false;
  function down(e: PointerEvent) {
    glide = undefined;
    if (!e.isPrimary) {
      dragged = true;
      return;
    }
    x = e.clientX;
    y = e.clientY;
    start = performance.now();
    dragged = false;
  }
  function move(e: PointerEvent) {
    if (e.buttons && Math.hypot(x - e.clientX, y - e.clientY) > 5) {
      dragged = true;
      userMoved = true;
      view = null;
      setView(null);
    }
  }
  function up(e: PointerEvent) {
    if (
      dragged ||
      !e.isPrimary ||
      performance.now() - start > 650 ||
      Math.hypot(x - e.clientX, y - e.clientY) > 6 ||
      solo
    )
      return;
    const r = canvas.getBoundingClientRect(),
      ray = new T.Raycaster();
    if (props.evidence === 'pointcloud' || (props.evidence === 'split' && x - r.left < r.width * cut)) return;
    ray.setFromCamera(new T.Vector2((2 * (x - r.left)) / width - 1, 1 - (2 * (y - r.top)) / height), camera);
    const hit = ray.intersectObjects(bodies.children, true).find((item) => item.object instanceof T.Mesh);
    let obj: T.Object3D | undefined = hit?.object;
    while (obj && obj.parent !== bodies) obj = obj.parent ?? undefined;
    props.onSelect(obj?.userData.objectId ?? null);
  }
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('wheel', () => {
    glide = undefined;
    userMoved = true;
  });
  controls.addEventListener('change', request);
  window.addEventListener('roommap-skin', request);
  resize();
  return {
    sync,
    divide(value: number) {
      cut = value;
      request();
    },
    preset: (v: View | null) => {
      view = v;
      setView(v);
      userMoved = false;
      jump(v);
    },
    dispose: () => {
      observer.disconnect();
      window.removeEventListener('roommap-skin', request);
      cancelAnimationFrame(frame);
      controls.dispose();
      key.shadow.dispose();
      disposeGroupChildren(room);
      disposeGroupChildren(bodies);
      evidence?.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}

export function CadViewport(props: Props) {
  const host = useRef<HTMLDivElement>(null),
    layer = useRef<HTMLCanvasElement>(null);
  const ref = useRef<ReturnType<typeof createSheet> | null>(null);
  const [view, setView] = useState<View | null>('iso'),
    [isolate, setIsolate] = useState(!!props.live),
    [dims, setDims] = useState(true);
  const [failed, setFailed] = useState(false);
  const { scan, selected } = props;
  const [divide, setDivide] = useState(43);
  const solo =
    !props.evidence && isolate && selected && !selected.manualPoint && scan.structure.kind !== 'object';
  useEffect(() => {
    try {
      ref.current = createSheet(host.current!, layer.current!, setView);
    } catch {
      setFailed(true);
    }
    return () => {
      ref.current?.dispose();
      ref.current = null;
    };
  }, []);
  useEffect(() => {
    if (!selected) setIsolate(!!props.live);
  }, [selected?.id, scan.id]);
  useEffect(() => {
    ref.current?.sync(props, !!solo, dims);
  });
  return (
    <div className="cad-stage" data-evidence={props.evidence} ref={host}>
      <canvas className="cad-drawing" ref={layer} aria-hidden="true" />
      {props.evidence ? (
        <div className="evidence-caption">
          <button type="button" onClick={props.toggleColor} title="切换点云着色" aria-label="切换点云着色">
            {props.pointColor === 'height' ? '高度' : props.planar ? '平面点云' : '原色点云'} ·{' '}
            {scan.pointCloud.count.toLocaleString('zh-CN')} 点
          </button>
          <span>
            {props.evidence === 'split' ? '拟合实体 · ' : ''}
            {scan.structure.sizeSource === 'depth'
              ? '深度估算'
              : scan.structure.sizeSource === 'tracking'
                ? '相对尺度'
                : '未标定'}
          </span>
        </div>
      ) : (
        <div className="cad-caption">
          <strong>{selected?.name ?? (scan.id === 'demo-bedroom-01' ? '示例卧室' : scan.title)}</strong>
          <span>
            {props.unscaled
              ? '未标定'
              : scan.isDemo
                ? '演示数据'
                : selected?.part
                  ? '参数设计'
                  : selected?.boxReading
                  ? selected.boxReading.check ? '双面测量 · 已复核' : '双面测量 · 未复核'
                  : selected?.edited
                    ? '已设尺寸'
                    : scan.structure.sizeSource === 'assumed'
                      ? selected
                        ? '几何估算 · 未标定'
                        : '局部建图 · 未标定'
                      : scan.structure.sizeSource === 'user'
                        ? '已校准'
                        : scan.structure.sizeSource === 'reference'
                          ? '参考标定'
                          : '估算'}{' '}
            {!props.unscaled && ' · ' + (props.unit ?? 'mm')}
          </span>
        </div>
      )}
      {props.evidence === 'split' && (
        <div className="comparison" style={{ '--cut': divide + '%' } as React.CSSProperties}>
          <div className="cut-line" />
          <span className="cut-grip" aria-hidden="true">
            ‹ ›
          </span>
          <input
            type="range"
            min={0}
            max={100}
            value={divide}
            aria-label="拖动对照点云与拟合实体"
            aria-valuetext={'点云 ' + divide + '%，实体 ' + (100 - divide) + '%'}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              setDivide(value);
              ref.current?.divide(value / 100);
            }}
          />
        </div>
      )}
      {failed && <div className="cad-failure">无法启动三维视图，请使用支持 WebGL 2 的浏览器。</div>}
      <div className="cad-tools">
        {props.expand && (
          <button
            aria-label={props.expanded ? '收起三维' : '放大三维'}
            aria-pressed={props.expanded}
            onClick={props.expand}
          >
            {props.expanded ? <Shrink size={17} /> : <Expand size={17} />}
          </button>
        )}
        {!props.evidence && (
          <button title="尺寸标注" aria-label="尺寸标注" aria-pressed={dims} onClick={() => setDims(!dims)}>
            <Ruler size={17} />
          </button>
        )}
        {!props.evidence && selected && !selected.manualPoint && scan.structure.kind !== 'object' && (
          <button
            aria-label={solo ? '返回全景' : '单独查看'}
            title="隔离选中实体"
            aria-pressed={!!solo}
            onClick={() => setIsolate(!isolate)}
          >
            {solo ? <Maximize size={17} /> : <BoxSelect size={17} />}
            <span className="iso-label">{solo ? '全景' : '单件'}</span>
          </button>
        )}
        <button title="适应窗口" aria-label="适应窗口" onClick={() => ref.current?.preset(view ?? 'iso')}>
          <Focus size={17} />
        </button>
      </div>
      <div
        className="cad-views"
        data-custom={!view}
        style={{ '--pos': Math.max(0, Object.keys(views).indexOf(view ?? '')) } as React.CSSProperties}
      >
        {(Object.keys(views) as View[]).map((k) => (
          <button key={k} aria-pressed={view === k} onClick={() => ref.current?.preset(k)}>
            {views[k]}
          </button>
        ))}
      </div>
    </div>
  );
}
