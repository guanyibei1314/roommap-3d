import * as THREE from 'three';
import { buildParametricFurniture, type ModelRenderMode } from '../components/furnitureModels';
import type { FittedObject3D, Surface } from '../types';

export function surfaceMesh(
  surface: Surface,
  mode: ModelRenderMode = 'realistic',
  invalidate?: () => void
) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(surface.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(surface.indices, 1));
  geo.computeVertexNormals();
  const clay = mode === 'clay';
  // Camera textures already include scene lighting. Re-lighting them darkens
  // back-facing fragments and exaggerates seams between neighbouring patches.
  const mat = !clay
    ? new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped:false })
    : new THREE.MeshStandardMaterial({
        roughness: 0.86, color: clay ? 0xd8e1e8 : 0xffffff, side: THREE.DoubleSide,
      });
  const mesh = new THREE.Mesh(geo, mat);
  if (!clay) {
    const linear = surface.colors.map((value) =>
      THREE.ColorManagement.enabled
        ? value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4
        : value
    );
    geo.setAttribute('color', new THREE.BufferAttribute(linear, 3));
    mat.vertexColors = true;
    if (surface.uv && surface.texture) {
      geo.setAttribute('uv', new THREE.BufferAttribute(surface.uv, 2));
      const image = surface.texture;
      const ready = new THREE.TextureLoader()
        .loadAsync(image)
        .then((texture) => {
          if (mesh.userData._disposed) {
            texture.dispose();
            return;
          }
          texture.colorSpace = THREE.SRGBColorSpace;
          mat.map = texture;
          mat.vertexColors = false;
          geo.deleteAttribute('color');
          mat.needsUpdate = true;
          invalidate?.();
        })
        .catch(() => {
          /* Keep the vertex colours if a device cannot decode the texture. */
        });
      Object.defineProperty(mesh, 'textureReady', { value: ready });
    }
  }
  mesh.userData.source = surface.source;
  return mesh;
}

export function objectGroup(
  o: FittedObject3D,
  selected: boolean,
  shadow: THREE.CanvasTexture | null,
  mode: ModelRenderMode
) {
  if (!o.surface) {
    const group = buildParametricFurniture(o, selected, shadow, mode);
    group.name = o.name;
    group.userData.source = 'parametric';
    return group;
  }
  const group = new THREE.Group(),
    mesh = surfaceMesh(o.surface, mode);
  group.position.fromArray(o.position);
  group.rotation.y = o.rotationY;
  mesh.scale.fromArray(o.size);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  if (selected) {
    if (mesh.material instanceof THREE.MeshStandardMaterial) mesh.material.emissive.setHex(0x123849);
    else mesh.material.color.setHex(0xb5ecff);
  }
  group.add(mesh);
  group.name = o.name;
  group.userData.objectId = mesh.userData.objectId = o.id;
  return group;
}
