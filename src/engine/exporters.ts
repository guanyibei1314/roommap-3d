import * as THREE from 'three';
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
    lines[i] = `${positions[p].toFixed(4)} ${positions[p + 1].toFixed(4)} ${positions[p + 2].toFixed(4)} ${r} ${g} ${b}`;
  }

  const blob = new Blob([header + '\n' + lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  triggerDownload(blob, `${scan.id}-pointcloud.ply`);
}

/**
 * Exports the fitted 3D room (floor, walls, colored furniture models) as binary GLB.
 * Lazily imports GLTFExporter only on demand to keep initial page load fast.
 */
export async function exportFittedRoomGLB(scan: RoomScanResult): Promise<void> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const scene = new THREE.Scene();
  scene.name = scan.title;

  const { width, depth, walls } = scan.structure;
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

  for (const obj of scan.objects) {
    const [sx, sy, sz] = obj.size;
    const mat = new THREE.MeshStandardMaterial({
      color: obj.primaryColor || 0xfaf9f5,
      roughness: 0.68,
    });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    mesh.name = obj.name;
    mesh.position.set(obj.position[0], obj.position[1] + sy / 2, obj.position[2]);
    mesh.rotation.y = obj.rotationY;
    scene.add(mesh);
  }

  const exporter = new GLTFExporter();
  const glb = await exporter.parseAsync(scene, { binary: true });
  const blob = new Blob([glb as ArrayBuffer], { type: 'model/gltf-binary' });
  triggerDownload(blob, `${scan.id}-room.glb`);
}

/**
 * Exports full semantic room map JSON (structure + objects + trajectory) for re-importing.
 */
export function exportRoomJSON(scan: RoomScanResult) {
  const payload = {
    ...scan,
    pointCloud: {
      count: scan.pointCloud.count,
      positions: Array.from(scan.pointCloud.positions).map((v) => Number(v.toFixed(3))),
      colors: Array.from(scan.pointCloud.colors).map((v) => Number(v.toFixed(3))),
      frameIndices: Array.from(scan.pointCloud.frameIndices),
    },
    keyframes: [],
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  triggerDownload(blob, `${scan.id}-roommap.json`);
}
