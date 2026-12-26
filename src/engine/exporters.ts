import * as THREE from 'three';
import { objectGroup, surfaceMesh } from '../spatial/scene';
import { disposeGroupChildren } from '../components/furnitureModels';
import type { RoomScanResult } from '../types';

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Exports the reconstructed 3D colored point cloud as standard ASCII PLY
 * (directly importable into Blender, CloudCompare, MeshLab).
 */
export function exportPointCloudPLY(scan: RoomScanResult) {
  const { positions, colors, count } = scan.pointCloud;
  const header = [
    'ply',
    'format ascii 1.0',
    `element vertex ${count}`,
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'end_header',
  ].join('\n');

  const lines = new Array<string>(count);
  for (let i = 0; i < count; i++) {
    const p = i * 3;
    const r = Math.min(255, Math.max(0, Math.round(colors[p] * 255)));
    const g = Math.min(255, Math.max(0, Math.round(colors[p + 1] * 255)));
    const b = Math.min(255, Math.max(0, Math.round(colors[p + 2] * 255)));
    lines[i] =
      `${positions[p].toFixed(4)} ${positions[p + 1].toFixed(4)} ${positions[p + 2].toFixed(4)} ${r} ${g} ${b}`;
  }

  const blob = new Blob([header + '\n' + lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  triggerDownload(blob, `${scan.id}-pointcloud.ply`);
}

// Build physical geometry only. Labels, hover highlights, line overlays and fake shadows are UI.
export async function createExportRoot(scan: RoomScanResult, useSurface = false) {
  const scene = new THREE.Group();
  scene.name = scan.title;
  scene.userData = { units: 'm', sizeSource: scan.structure.sizeSource ?? 'unknown' };
  for (const o of scan.objects.filter((o) => o.manualPoint)) {
    const point = new THREE.Object3D();
    point.name = o.name;
    point.position.fromArray(o.position);
    point.userData.source = 'manual';
    scene.add(point);
  }
  if (useSurface && scan.surfaces?.length) {
    for (const patch of scan.surfaces) scene.add(surfaceMesh(patch));
    await Promise.all(
      scene.children.map((c) => (c as THREE.Mesh & { textureReady?: Promise<void> }).textureReady)
    );
    return scene;
  }

  const { width, depth, walls } = scan.structure;
  if (scan.structure.kind !== 'object') {
    const floorMat = new THREE.MeshStandardMaterial({ color: 0xe5e0d8, roughness: 0.9 });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xf4f6f9, roughness: 0.85 });

    const floor = new THREE.Mesh(new THREE.BoxGeometry(width, 0.04, depth), floorMat);
    floor.name = 'Floor';
    floor.position.set(0, -0.02, 0);
    scene.add(floor);

    for (const w of walls) {
      const dx = w.end[0] - w.start[0];
      const dz = w.end[1] - w.start[1];
      const len = Math.hypot(dx, dz);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(len, w.height, w.thickness), wallMat);
      mesh.name = w.id;
      mesh.position.set((w.start[0] + w.end[0]) / 2, w.height / 2, (w.start[1] + w.end[1]) / 2);
      mesh.rotation.y = -Math.atan2(dz, dx);
      scene.add(mesh);
    }
  }
  for (const obj of scan.objects) {
    if (obj.manualPoint) continue;
    const group = objectGroup(obj, false, null, 'realistic');
    const lines: THREE.Object3D[] = [];
    group.traverse((child) => {
      if (child instanceof THREE.Line) lines.push(child);
    });
    for (const line of lines) line.removeFromParent();
    scene.add(group);
  }
  return scene;
}

export async function exportFittedRoomGLB(scan: RoomScanResult, useSurface = false): Promise<void> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const root = await createExportRoot(scan, useSurface);
  try {
    const glb = await new GLTFExporter().parseAsync(root, { binary: true });
    triggerDownload(
      new Blob([glb as ArrayBuffer], { type: 'model/gltf-binary' }),
      scan.id + (useSurface ? '-surface.glb' : '-model.glb')
    );
  } finally {
    disposeGroupChildren(root);
  }
}

/** Image-free map by default. The full project explicitly includes camera pictures. */
export function serializeRoom(scan: RoomScanResult, includePhotos = false) {
  return JSON.stringify(scan, (key, value) => {
    if (!includePhotos) {
      if (key === 'keyframes') return [];
      if (['thumbnailUrl', 'texture', 'uv', 'cropDataUrl', 'depthPreviewUrl'].includes(key))
        return undefined;
    }
    return ArrayBuffer.isView(value) ? Array.from(value as unknown as ArrayLike<number>) : value;
  });
}

export function exportRoomJSON(scan: RoomScanResult, includePhotos = false) {
  const blob = new Blob([serializeRoom(scan, includePhotos)], { type: 'application/json' });
  triggerDownload(blob, scan.id + (includePhotos ? '-with-photos.json' : '-roommap.json'));
}
