import * as THREE from 'three';
import type { FittedObject3D, RoomScanResult } from '../types';
import { objectGroup } from './scene';
import { partVolume } from './part';
import { resizeScan } from '../engine/roomFitter';

export const mm = (n: number) => String(+(n * 1000).toFixed(2));
export function sourceLabel(obj: FittedObject3D, scan: RoomScanResult) {
  if (obj.part) return '参数设计';
  if (obj.manualPoint) return '手动定位';
  if (obj.boxReading) return '双面测量';
  if (obj.edited) return '手动设定';
  if (obj.rawLabel === 'revolve') return '旋转拟合';
  if (obj.rawLabel === 'extrude') return '轮廓拉伸';
  if (obj.surface) return obj.surface.views > 1 ? '多视角轮廓' : '单面拟合';
  if (scan.isDemo) return '示例参数';
  if (obj.rawLabel === 'geometry') return '几何推测';
  return '参数拟合';
}
export function setDimensions(scan: RoomScanResult, id: string, mmValues: number[]) {
  const obj = scan.objects.find((o) => o.id === id);
  if (
    !obj ||
    obj.part ||
    obj.manualPoint ||
    mmValues.length !== 3 ||
    !mmValues.every((n) => Number.isFinite(n) && n >= 1 && n <= 200000)
  )
    throw Error('请填写 1 到 200000 之间的毫米数');
  const [width, depth, height] = mmValues.map((n) => n / 1000);
  const single = scan.structure.kind === 'object' && scan.objects.length === 1;
  const next = single ? resizeScan(scan, { width, depth, height }, 'user') : scan;
  return {
    ...next,
    scaleReport: undefined,
    objects: next.objects.map((o) =>
      o.id === id ? { ...o, edited: true, boxReading:undefined, size: [width, height, depth] as [number, number, number] } : o,
    ),
  };
}

// Some templates contain a headboard or feet beyond their nominal box.
// Fit their actual mesh bounds before applying the world transform. Drawing
// helpers do not affect dimensions. The GLB exporter uses the same solids.
export function makeSolid(o: FittedObject3D) {
  const group = objectGroup(o, false, null, 'realistic');
  if (o.surface) return group;
  group.position.set(0, 0, 0);
  group.rotation.set(0, 0, 0);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3(),
    scratch = new THREE.Box3();
  group.traverse((m) => {
    if (!(m instanceof THREE.Mesh)) return;
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    box.union(scratch.copy(m.geometry.boundingBox!).applyMatrix4(m.matrixWorld));
  });
  const outer = group;
  outer.name = o.name;
  outer.userData = { objectId: o.id, source: o.boxReading?'measured-box':'parametric', boxReading:o.boxReading };
  outer.position.fromArray(o.position);
  outer.rotation.y = o.rotationY;
  if (!box.isEmpty()) {
    const span = box.getSize(new THREE.Vector3()),
      center = box.getCenter(new THREE.Vector3());
    for (const part of group.children) part.position.sub(new THREE.Vector3(center.x, box.min.y, center.z));
    outer.scale.set(...o.size).divide(span.max(new THREE.Vector3(0.000001, 0.000001, 0.000001)));
  }

  return outer;
}
export type Bounds = {
  size: [number, number, number];
  position: [number, number, number];
  rotationY: number;
};
export function roomBounds(scan: RoomScanResult): Bounds {
  const { width, depth, height, center, floorY } = scan.structure;
  return { size: [width, height, depth], position: [center[0], floorY, center[1]], rotationY: 0 };
}
export function cornersOf({ size: [w, h, d], position: [x, y, z], rotationY: r }: Bounds) {
  return Array.from({ length: 8 }, (_, i) => {
    const dx = (i & 1 ? w : -w) / 2,
      dz = (i & 4 ? d : -d) / 2;
    return new THREE.Vector3(
      x + Math.cos(r) * dx + Math.sin(r) * dz,
      y + (i & 2 ? h : 0),
      z + Math.cos(r) * dz - Math.sin(r) * dx,
    );
  });
}

// Signed tetrahedra of a closed triangulated surface in its normalised local
// coordinates. Convert the fitted model volume to litres, never to capacity.
export function solidLitres(o: FittedObject3D) {
  if (o.part) return partVolume(o.part) / 1e6;
  if (!o.surface || o.surface.source !== 'silhouette') return undefined;
  const { positions: p, indices: idx } = o.surface;
  let sixVolume = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = 3 * idx[i],
      b = 3 * idx[i + 1],
      c = 3 * idx[i + 2];
    sixVolume +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
      p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return (Math.abs(sixVolume) * o.size[0] * o.size[1] * o.size[2] * 1000) / 6;
}
