import * as T from 'three';
import type { RoomScanResult } from '../types';
import { cornersOf, roomBounds, type Bounds } from './solid';

/** Include all observed geometry, including material past the provisional floor boundary. */
export function evidenceBounds(scan: RoomScanResult): Bounds {
  const box = new T.Box3();
  const { positions, count } = scan.pointCloud;
  const pt = new T.Vector3();
  for (let i = 0; i < count; i++) box.expandByPoint(pt.fromArray(positions, i * 3));
  for (const o of scan.objects) for (const corner of cornersOf(o)) box.expandByPoint(corner);
  if (box.isEmpty() || !Number.isFinite(box.max.x)) return roomBounds(scan);
  const center = box.getCenter(pt);
  const size = box.getSize(new T.Vector3());
  return {
    position: [center.x, box.min.y, center.z],
    size: [Math.max(0.1, size.x), Math.max(0.1, size.y), Math.max(0.1, size.z)],
    rotationY: 0,
  };
}

/** The live wipe uses one camera, projection and OrbitControls for both passes.
 * Raw point buffers never need to be cloned when the user changes the cut or palette. */
export function createEvidence() {
  const scene = new T.Scene();
  scene.background = new T.Color(0x0b1627);
  const material = new T.ShaderMaterial({
    uniforms: { diameter: { value: 2 }, tint: { value: false }, roomHeight: { value: 2.7 } },
    vertexShader: `
    attribute vec3 rgb;
    uniform float diameter,roomHeight;
    uniform bool tint;
    varying vec3 painted;
    void main(){
      float h=clamp(position.y/max(.1,roomHeight),0.,1.);
      vec3 levels=mix(vec3(.18,.45,.99),vec3(.15,.93,.79),min(1.,2.*h));
      levels=mix(levels,vec3(1.,.63,.24),max(0.,h*2.-1.));
      painted=tint ? levels : min(vec3(1.),rgb*1.02+.05);
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      gl_PointSize=diameter;
    }`,
    fragmentShader: `
    varying vec3 painted;
    void main(){
      if(distance(gl_PointCoord,vec2(.5))>.5)discard;
      gl_FragColor=vec4(painted,1.);
    }`,
  });
  const points = new T.Points(new T.BufferGeometry(), material);
  points.frustumCulled = false;
  scene.add(points);
  let data: RoomScanResult['pointCloud'] | null = null;
  return {
    draw(
      renderer: T.WebGLRenderer,
      camera: T.OrthographicCamera,
      scan: RoomScanResult,
      mode: 'rgb' | 'height',
      cut: number,
      width: number,
      height: number,
    ) {
      if (data !== scan.pointCloud) {
        data = scan.pointCloud;
        points.geometry.dispose();
        points.geometry = new T.BufferGeometry();
        points.geometry.setAttribute('position', new T.BufferAttribute(data.positions, 3));
        points.geometry.setAttribute('rgb', new T.BufferAttribute(data.colors, 3));
        points.geometry.setDrawRange(0, data.count);
      }
      material.uniforms.tint.value = mode === 'height';
      material.uniforms.roomHeight.value = scan.structure.height;
      material.uniforms.diameter.value =
        renderer.getPixelRatio() * T.MathUtils.clamp(camera.zoom * 0.032, 1.8, 5);
      if (cut <= 0) return;
      renderer.setScissor(0, 0, Math.round(width * cut), height);
      renderer.setScissorTest(true);
      try {
        renderer.render(scene, camera);
      } finally {
        renderer.setScissorTest(false);
      }
    },
    dispose() {
      material.dispose();
      points.geometry.dispose();
    },
  };
}
