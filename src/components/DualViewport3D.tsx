import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { RoomScanResult } from '../types';
import {
  buildArchitecturalFloorGrid,
  buildDimensionRulers,
  buildFloorDistanceLine,
  buildLeaderPinLabel,
  buildParametricFurniture,
  buildRoomBoundsWireframe,
  buildScanFrustum,
  buildScannerAvatar,
  createContactShadowTexture,
  createPointDiscTexture,
  disposeGroupChildren,
  heightToTurbo,
  liftPointRgb,
  type ExtendedFittedObject,
} from './furnitureModels';
import { describeRoomSize } from '../engine/roomSize';

export type ViewLayoutMode = 'split' | 'pointcloud' | 'whitemodel';
export type PointColorMode = 'height' | 'rgb';
export type CameraPreset = 'iso' | 'top' | 'interior';

interface DualViewport3DProps {
  scan: RoomScanResult;
  layoutMode: ViewLayoutMode;
  pointColorMode: PointColorMode;
  syncCameras: boolean;
  showThumbnails: boolean;
  replayFrame: number; // 0 .. trajectory.length - 1, or -1 for all
  selectedObjectId: string | null;
  onSelectObject: (id: string | null) => void;
  measureMode: boolean;
  onMeasureDistanceChange?: (distMeters: number | null) => void;
  isLive?: boolean;
  /** Stops rendering while something else covers the view. */
  paused?: boolean;
}

interface DynamicWallEntry {
  normalX: number;
  normalZ: number;
  fullH: number;
  baseboardH: number;
  currentH: number;
  bodyMesh: THREE.Mesh;
  bodyMat: THREE.MeshStandardMaterial;
  capMesh: THREE.Mesh;
  edgeMat: THREE.LineBasicMaterial;
}

/** Grows by one with every 25 % in size. */
function sizeStep({ width, depth, height }: RoomScanResult['structure']): number {
  return Math.round(Math.log(Math.max(width, depth, height)) / Math.log(1.25));
}

export const DualViewport3D: React.FC<DualViewport3DProps> = ({
  scan,
  layoutMode,
  pointColorMode,
  syncCameras,
  showThumbnails,
  replayFrame,
  selectedObjectId,
  onSelectObject,
  measureMode,
  onMeasureDistanceChange,
  isLive = false,
  paused = false,
}) => {
  const pausedRef = useRef(paused);
  const activeUntilRef = useRef(0);
  const invalidateRef = useRef<() => void>(() => {});
  const pcContainerRef = useRef<HTMLDivElement>(null);
  const wmContainerRef = useRef<HTMLDivElement>(null);
  const prevScanIdRef = useRef<string | null>(null);
  const lastFocusedObjectIdRef = useRef<string | null>(null);

  const pcEngineRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    roomWireGroup: THREE.Group;
    cloudGroup: THREE.Group;
    dynamicGroup: THREE.Group;
    pointDiscTex: THREE.CanvasTexture;
    cutUniforms: {
      uCutActive: { value: number };
      uTopDown: { value: number };
      uRoomCenter: { value: THREE.Vector2 };
      uRoomHalf: { value: THREE.Vector2 };
      uCamDir: { value: THREE.Vector2 };
      uCutBand: { value: number };
      uCutHeight: { value: number };
    };
  } | null>(null);

  const wmEngineRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    keyLight: THREE.DirectionalLight;
    roomGroup: THREE.Group;
    furnitureGroup: THREE.Group;
    avatarGroup: THREE.Group;
    raysGroup: THREE.Group;
    measureGroup: THREE.Group;
    rulersGroup?: THREE.Group;
    heightRulerGroup?: THREE.Group;
    contactShadowTex: THREE.CanvasTexture;
    floorMesh?: THREE.Mesh;
    walls: DynamicWallEntry[];
    roomCenter: [number, number];
    roomHalf: [number, number];
    roomSpan: number;
    roomHeight: number;
    hasActivePose: boolean;
  } | null>(null);

  const syncingRef = useRef(false);
  const measurePointsRef = useRef<THREE.Vector3[]>([]);
  const [measureLabel, setMeasureLabel] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<CameraPreset>('iso');

  const computeAspectBoost = useCallback(() => {
    const el = wmContainerRef.current?.clientWidth
      ? wmContainerRef.current
      : pcContainerRef.current;
    if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return 1.15;
    const aspect = el.clientWidth / el.clientHeight;
    if (aspect < 1.05) {
      return Math.min(1.52, 1.14 / Math.max(0.62, aspect));
    }
    return 1.12;
  }, []);

  const applyCameraPreset = useCallback(
    (preset: CameraPreset) => {
      const pc = pcEngineRef.current;
      const wm = wmEngineRef.current;
      if (!pc || !wm) return;

      const [cx, cz] = scan.structure.center || [0, 0];
      const w = Math.max(2.6, scan.structure.width);
      const d = Math.max(2.4, scan.structure.depth);
      const h = Math.max(2.2, scan.structure.height);
      const isObject = scan.structure.kind === 'object';
      const span = isObject ? Math.max(1.6, scan.structure.width, scan.structure.depth, scan.structure.height * 1.2) * 1.2 : Math.max(w, d);
      const lookAt = isObject ? scan.structure.height * 0.42 : 0.72;
      const boost = computeAspectBoost();

      const pos = new THREE.Vector3();
      const target = new THREE.Vector3();

      if (preset === 'top') {
        pos.set(cx, (span * 1.48 + 1.1) * Math.min(1.3, boost * 0.96), cz + 0.14);
        target.set(cx, 0.0, cz + 0.12);
      } else if (preset === 'interior') {
        pos.set(cx + w * 0.25, Math.min(1.48, h * 0.55), cz + d * 0.34);
        target.set(cx - w * 0.22, 0.86, cz - d * 0.25);
      } else {
        const dist = (isLive ? span * 1.02 : span * 1.08) * boost;
        pos.set(cx + dist * 0.92, dist * 0.84 + 0.35, cz + dist * 1.02);
        target.set(cx, lookAt, cz);
      }

      syncingRef.current = true;
      pc.camera.position.copy(pos);
      pc.controls.target.copy(target);
      pc.controls.update();
      wm.camera.position.copy(pos);
      wm.controls.target.copy(target);
      wm.controls.update();
      syncingRef.current = false;
      setActivePreset(preset);
    },
    [scan.structure, isLive, computeAspectBoost]
  );

  // Initialize both Three.js canvases once
  useEffect(() => {
    const pcEl = pcContainerRef.current;
    const wmEl = wmContainerRef.current;
    if (!pcEl || !wmEl) return;

    // --- LEFT: Deep-Navy Architectural Point Cloud Scene ---
    const pcScene = new THREE.Scene();
    pcScene.background = new THREE.Color(0x0b1120);
    pcScene.fog = new THREE.FogExp2(0x0b1120, 0.036);

    const pcGrid = new THREE.GridHelper(16, 16, 0x263b59, 0x152236);
    pcScene.add(pcGrid);

    const pcCamera = new THREE.PerspectiveCamera(
      46,
      Math.max(1, pcEl.clientWidth) / Math.max(1, pcEl.clientHeight),
      0.05,
      80
    );
    pcCamera.position.set(5.2, 4.7, 5.7);

    // While scanning, the phone also runs the camera and the depth network
    const maxPixelRatio = isLive ? 1.25 : 2;
    const pcRenderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    pcRenderer.setPixelRatio(Math.min(window.devicePixelRatio, maxPixelRatio));
    pcRenderer.setSize(pcEl.clientWidth || 300, pcEl.clientHeight || 300, false);
    pcEl.innerHTML = '';
    pcEl.appendChild(pcRenderer.domElement);

    const pcControls = new OrbitControls(pcCamera, pcRenderer.domElement);
    pcControls.enableDamping = true;
    pcControls.dampingFactor = 0.08;
    pcControls.maxPolarAngle = Math.PI * 0.495;
    pcControls.target.set(0, 0.72, 0);

    const pcRoomWireGroup = new THREE.Group();
    const pcDynamicGroup = new THREE.Group();
    const pcCloudGroup = new THREE.Group();
    pcScene.add(pcRoomWireGroup, pcCloudGroup, pcDynamicGroup);
    const pointDiscTex = createPointDiscTexture();
    const cutUniforms = {
      uCutActive: { value: 1.0 },
      uTopDown: { value: 0.0 },
      uRoomCenter: { value: new THREE.Vector2(0, 0) },
      uRoomHalf: { value: new THREE.Vector2(2.3, 1.9) },
      uCamDir: { value: new THREE.Vector2(0.7, 0.7) },
      uCutBand: { value: 0.38 },
      uCutHeight: { value: 0.36 },
    };

    // --- RIGHT: Architectural Studio White-Model Scene ---
    const wmScene = new THREE.Scene();
    wmScene.background = new THREE.Color(0xdde4ee);
    wmScene.fog = new THREE.Fog(0xdde4ee, 13.0, 32);

    // 3-point architectural lighting
    const hemi = new THREE.HemisphereLight(0xf8fafc, 0x94a3b8, 0.94);
    wmScene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfffaf0, 1.38);
    keyLight.position.set(5.5, 9.6, 4.8);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(isLive ? 1024 : 2048, isLive ? 1024 : 2048);
    keyLight.shadow.camera.near = 1.5;
    keyLight.shadow.camera.far = 26;
    keyLight.shadow.camera.left = -5.5;
    keyLight.shadow.camera.right = 5.5;
    keyLight.shadow.camera.top = 5.5;
    keyLight.shadow.camera.bottom = -5.5;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.024;
    wmScene.add(keyLight);
    wmScene.add(keyLight.target);

    const rimLight = new THREE.DirectionalLight(0xbfd7ff, 0.44);
    rimLight.position.set(-6.0, 4.8, -5.2);
    wmScene.add(rimLight);

    const wmCamera = new THREE.PerspectiveCamera(
      46,
      Math.max(1, wmEl.clientWidth) / Math.max(1, wmEl.clientHeight),
      0.05,
      80
    );
    wmCamera.position.set(5.2, 4.7, 5.7);

    const wmRenderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    wmRenderer.setPixelRatio(Math.min(window.devicePixelRatio, maxPixelRatio));
    wmRenderer.setSize(wmEl.clientWidth || 300, wmEl.clientHeight || 300, false);
    wmRenderer.shadowMap.enabled = true;
    wmRenderer.shadowMap.type = THREE.PCFSoftShadowMap;
    wmRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    wmRenderer.toneMappingExposure = 1.06;
    wmEl.innerHTML = '';
    wmEl.appendChild(wmRenderer.domElement);

    const wmControls = new OrbitControls(wmCamera, wmRenderer.domElement);
    wmControls.enableDamping = true;
    wmControls.dampingFactor = 0.08;
    wmControls.maxPolarAngle = Math.PI * 0.495;
    wmControls.target.set(0, 0.72, 0);

    const roomGroup = new THREE.Group();
    const furnitureGroup = new THREE.Group();
    const avatarGroup = buildScannerAvatar();
    const raysGroup = new THREE.Group();
    const measureGroup = new THREE.Group();
    wmScene.add(roomGroup, furnitureGroup, avatarGroup, raysGroup, measureGroup);
    const contactShadowTex = createContactShadowTexture();

    pcEngineRef.current = {
      scene: pcScene,
      camera: pcCamera,
      renderer: pcRenderer,
      controls: pcControls,
      roomWireGroup: pcRoomWireGroup,
      cloudGroup: pcCloudGroup,
      dynamicGroup: pcDynamicGroup,
      pointDiscTex,
      cutUniforms,
    };
    wmEngineRef.current = {
      scene: wmScene,
      camera: wmCamera,
      renderer: wmRenderer,
      controls: wmControls,
      keyLight,
      roomGroup,
      furnitureGroup,
      avatarGroup,
      raysGroup,
      measureGroup,
      contactShadowTex,
      walls: [],
      roomCenter: [0, 0],
      roomHalf: [2.3, 1.9],
      roomSpan: 4.6,
      roomHeight: 2.75,
      hasActivePose: false,
    };

    // Rendering stops shortly after the last change (walls need a moment to fold away); a slow
    // heartbeat picks up anything that changes on its own, such as label images finishing to load
    const ACTIVE_MS = 700;
    const HEARTBEAT_MS = 1000;
    const minFrameMs = isLive ? 30 : 0;
    let lastRenderAt = -Infinity;
    invalidateRef.current = () => {
      activeUntilRef.current = performance.now() + ACTIVE_MS;
    };
    invalidateRef.current();
    pcControls.addEventListener('change', invalidateRef.current);
    wmControls.addEventListener('change', invalidateRef.current);

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      if (pausedRef.current) return;
      pcControls.update();
      wmControls.update();
      const now = performance.now();
      if (now - lastRenderAt < minFrameMs) return;
      if (now > activeUntilRef.current && now - lastRenderAt < HEARTBEAT_MS) return;
      lastRenderAt = now;

      const pcState = pcEngineRef.current;
      const wmState = wmEngineRef.current;

      // Update Point Cloud GPU dynamic front-wall cutaway uniforms
      if (pcState && wmState) {
        const [rcx, rcz] = wmState.roomCenter;
        const [rhw, rhd] = wmState.roomHalf;
        const pdx = pcCamera.position.x - rcx;
        const pdy = pcCamera.position.y;
        const pdz = pcCamera.position.z - rcz;
        const pHoriz = Math.hypot(pdx, pdz);
        const pTotal = Math.max(0.01, Math.hypot(pdx, pdy, pdz));
        const pcInside =
          Math.abs(pdx) < rhw - 0.12 &&
          Math.abs(pdz) < rhd - 0.12 &&
          pdy < wmState.roomHeight + 0.1;
        const pcTop = pdy / pTotal > 0.86 && pHoriz < wmState.roomSpan * 0.6;
        pcState.cutUniforms.uCutActive.value = pcInside ? 0.0 : 1.0;
        pcState.cutUniforms.uTopDown.value = pcTop ? 1.0 : 0.0;
        pcState.cutUniforms.uCamDir.value.set(
          pHoriz > 0.001 ? pdx / pHoriz : 0,
          pHoriz > 0.001 ? pdz / pHoriz : 1
        );
      }

      // Dynamic camera-facing wall cutaway + context-aware ruler/avatar visibility
      if (wmState && wmState.walls.length > 0) {
        const [rcx, rcz] = wmState.roomCenter;
        const [rhw, rhd] = wmState.roomHalf;
        const dx = wmCamera.position.x - rcx;
        const dy = wmCamera.position.y;
        const dz = wmCamera.position.z - rcz;
        const horizDist = Math.hypot(dx, dz);
        const totalDist = Math.max(0.01, Math.hypot(dx, dy, dz));
        const isInside =
          Math.abs(dx) < rhw - 0.12 &&
          Math.abs(dz) < rhd - 0.12 &&
          dy < wmState.roomHeight + 0.1;
        const isTopDown = !isInside && dy / totalDist > 0.86 && horizDist < wmState.roomSpan * 0.6;
        const camDirX = horizDist > 0.001 ? dx / horizDist : 0;
        const camDirZ = horizDist > 0.001 ? dz / horizDist : 1;

        if (wmState.rulersGroup) {
          wmState.rulersGroup.visible = !isInside;
        }
        if (wmState.heightRulerGroup) {
          wmState.heightRulerGroup.visible = !isTopDown && !isInside;
        }
        wmState.avatarGroup.visible = wmState.hasActivePose && !isInside;

        for (const w of wmState.walls) {
          const dot = w.normalX * camDirX + w.normalZ * camDirZ;
          const isBlocking = !isInside && dot < -0.14;
          const targetH = isTopDown ? 0.44 : isBlocking ? 0.28 : w.fullH;
          w.currentH += (targetH - w.currentH) * 0.18;

          const bodyH = Math.max(0.02, w.currentH - w.baseboardH);
          w.bodyMesh.scale.y = bodyH;
          w.capMesh.position.y = w.currentH + 0.012;

          const isLow = w.currentH < w.fullH * 0.45;
          const targetOpacity = isTopDown ? 0.92 : isBlocking ? 0.24 : 0.96;
          w.bodyMat.opacity += (targetOpacity - w.bodyMat.opacity) * 0.18;
          w.bodyMesh.castShadow = !isLow;
          w.edgeMat.opacity = isTopDown ? 0.7 : isLow ? 0.34 : 0.55;
        }
      }

      if (pcEl.clientWidth > 0) pcRenderer.render(pcScene, pcCamera);
      if (wmEl.clientWidth > 0) wmRenderer.render(wmScene, wmCamera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      invalidateRef.current();
      if (pcEl.clientWidth > 0 && pcEl.clientHeight > 0) {
        pcCamera.aspect = pcEl.clientWidth / pcEl.clientHeight;
        pcCamera.updateProjectionMatrix();
        pcRenderer.setSize(pcEl.clientWidth, pcEl.clientHeight, false);
      }
      if (wmEl.clientWidth > 0 && wmEl.clientHeight > 0) {
        wmCamera.aspect = wmEl.clientWidth / wmEl.clientHeight;
        wmCamera.updateProjectionMatrix();
        wmRenderer.setSize(wmEl.clientWidth, wmEl.clientHeight, false);
      }
    });
    ro.observe(pcEl);
    ro.observe(wmEl);

    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
      disposeGroupChildren(pcRoomWireGroup);
      disposeGroupChildren(pcCloudGroup);
      disposeGroupChildren(pcDynamicGroup);
      disposeGroupChildren(roomGroup);
      disposeGroupChildren(furnitureGroup);
      disposeGroupChildren(avatarGroup);
      disposeGroupChildren(raysGroup);
      disposeGroupChildren(measureGroup);
      pointDiscTex.dispose();
      contactShadowTex.dispose();
      pcGrid.geometry.dispose();
      (pcGrid.material as THREE.Material).dispose();
      pcControls.dispose();
      wmControls.dispose();
      pcRenderer.dispose();
      wmRenderer.dispose();
    };
  }, []);

  useEffect(() => {
    pausedRef.current = paused;
    invalidateRef.current();
  }, [paused]);

  // Bidirectional camera synchronization
  useEffect(() => {
    const pc = pcEngineRef.current;
    const wm = wmEngineRef.current;
    if (!pc || !wm) return;

    const onPcChange = () => {
      if (!syncCameras || syncingRef.current) return;
      syncingRef.current = true;
      wm.camera.position.copy(pc.camera.position);
      wm.controls.target.copy(pc.controls.target);
      wm.controls.update();
      syncingRef.current = false;
    };

    const onWmChange = () => {
      if (!syncCameras || syncingRef.current) return;
      syncingRef.current = true;
      pc.camera.position.copy(wm.camera.position);
      pc.controls.target.copy(wm.controls.target);
      pc.controls.update();
      syncingRef.current = false;
    };

    pc.controls.addEventListener('change', onPcChange);
    wm.controls.addEventListener('change', onWmChange);
    return () => {
      pc.controls.removeEventListener('change', onPcChange);
      wm.controls.removeEventListener('change', onWmChange);
    };
  }, [syncCameras]);

  // Trigger resize whenever layoutMode changes
  useEffect(() => {
    const syncSizes = () => {
      const pc = pcEngineRef.current;
      const wm = wmEngineRef.current;
      const pcEl = pcContainerRef.current;
      const wmEl = wmContainerRef.current;
      if (pc && pcEl && pcEl.clientWidth > 0 && pcEl.clientHeight > 0) {
        pc.camera.aspect = pcEl.clientWidth / pcEl.clientHeight;
        pc.camera.updateProjectionMatrix();
        pc.renderer.setSize(pcEl.clientWidth, pcEl.clientHeight, false);
      }
      if (wm && wmEl && wmEl.clientWidth > 0 && wmEl.clientHeight > 0) {
        wm.camera.aspect = wmEl.clientWidth / wmEl.clientHeight;
        wm.camera.updateProjectionMatrix();
        wm.renderer.setSize(wmEl.clientWidth, wmEl.clientHeight, false);
      }
    };
    const rafId = requestAnimationFrame(syncSizes);
    const timer = setTimeout(syncSizes, 40);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timer);
    };
  }, [layoutMode]);

  // Rebuild static room structure, floor slab, dynamic walls, dimension rulers & point-cloud wireframe
  useEffect(() => {
    const pc = pcEngineRef.current;
    const wm = wmEngineRef.current;
    if (!pc || !wm) return;

    // A target outdoors can be of any size, so the camera moves once its real size is known
    const { kind, sizeSource } = scan.structure;
    const scanKey = kind === 'object' ? `${scan.id}-${sizeSource === 'depth' ? sizeStep(scan.structure) : 0}` : scan.id;
    const scanChanged = prevScanIdRef.current !== scanKey;
    const hadPreviousScan = prevScanIdRef.current !== null;
    prevScanIdRef.current = scanKey;

    const { width, depth, height, walls } = scan.structure;
    const [cx, cz] = scan.structure.center || [0, 0];
    const span = Math.max(2.8, Math.max(width, depth));

    const far = Math.max(1, Math.max(span, height) / 7);
    (pc.scene.fog as THREE.FogExp2).density = 0.036 / far;
    Object.assign(wm.scene.fog as THREE.Fog, { near: 13 * far, far: 32 * far });
    wm.roomCenter = [cx, cz];
    wm.roomHalf = [width / 2, depth / 2];
    wm.roomSpan = span;
    wm.roomHeight = height;
    pc.cutUniforms.uRoomCenter.value.set(cx, cz);
    pc.cutUniforms.uRoomHalf.value.set(width / 2, depth / 2);

    // Recenter directional light shadow frustum on room center
    wm.keyLight.position.set(cx + span * 1.15, span * 1.85 + 2.2, cz + span * 1.0);
    wm.keyLight.target.position.set(cx, 0, cz);
    const sHalf = Math.max(4.5, span * 0.95);
    wm.keyLight.shadow.camera.left = -sHalf;
    wm.keyLight.shadow.camera.right = sHalf;
    wm.keyLight.shadow.camera.top = sHalf;
    wm.keyLight.shadow.camera.bottom = -sHalf;
    wm.keyLight.shadow.camera.updateProjectionMatrix();

    // Point-cloud room spatial frame wireframe
    disposeGroupChildren(pc.roomWireGroup);
    pc.roomWireGroup.add(buildRoomBoundsWireframe(cx, cz, width, depth, height));

    // White-model architectural diorama room shell
    disposeGroupChildren(wm.roomGroup);
    wm.walls = [];

    // Thick extruded architectural floor slab (warm alabaster top + darker slate plinth sides)
    const slabH = 0.14;
    const slabTopMat = new THREE.MeshStandardMaterial({
      color: 0xf6f5f1,
      roughness: 0.86,
      metalness: 0.02,
    });
    const slabSideMat = new THREE.MeshStandardMaterial({
      color: 0x7c8aa0,
      roughness: 0.72,
      metalness: 0.06,
    });
    const floorGeo = new THREE.BoxGeometry(width + 0.3, slabH, depth + 0.3);
    const floorMesh = new THREE.Mesh(floorGeo, [
      slabSideMat,
      slabSideMat,
      slabTopMat,
      slabSideMat,
      slabSideMat,
      slabSideMat,
    ]);
    floorMesh.position.set(cx, -slabH / 2, cz);
    floorMesh.receiveShadow = true;
    floorMesh.castShadow = true;
    wm.roomGroup.add(floorMesh);
    wm.floorMesh = floorMesh;

    // Crisp 0.5m / 1.0m metric architectural floor grid inside exact room bounds
    wm.roomGroup.add(buildArchitecturalFloorGrid(cx, cz, width, depth));

    // Architectural 3D dimension rulers (South width, East depth, toggleable NW height)
    const { group: rulersGroup, heightGroup } = buildDimensionRulers(cx, cz, width, depth, height);
    wm.rulersGroup = rulersGroup;
    wm.heightRulerGroup = heightGroup;
    wm.roomGroup.add(rulersGroup);

    // Dynamic camera-facing cutaway architectural walls with baseboard plinth + top cap
    const baseboardMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.68,
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.55,
      metalness: 0.08,
    });
    const baseboardH = 0.09;

    walls.forEach((w) => {
      const dx = w.end[0] - w.start[0];
      const dz = w.end[1] - w.start[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) return;

      const mx = (w.start[0] + w.end[0]) / 2;
      const mz = (w.start[1] + w.end[1]) / 2;
      let nx = -dz / len;
      let nz = dx / len;
      if (nx * (cx - mx) + nz * (cz - mz) < 0) {
        nx = -nx;
        nz = -nz;
      }

      const wallThick = Math.max(0.14, w.thickness || 0.14);
      const wallGroup = new THREE.Group();
      wallGroup.position.set(mx, 0, mz);
      wallGroup.rotation.y = -Math.atan2(dz, dx);

      // Baseboard trim strip (always visible at floor-wall junction)
      const baseGeo = new THREE.BoxGeometry(len + wallThick * 0.5, baseboardH, wallThick + 0.016);
      const baseMesh = new THREE.Mesh(baseGeo, baseboardMat);
      baseMesh.position.y = baseboardH / 2;
      baseMesh.receiveShadow = true;
      wallGroup.add(baseMesh);

      // Scalable upper wall body (unit height translated +0.5 so scale.y grows upward cleanly)
      const bodyGeo = new THREE.BoxGeometry(len + wallThick * 0.5, 1, wallThick);
      bodyGeo.translate(0, 0.5, 0);
      const bodyMat = new THREE.MeshStandardMaterial({
        color: 0xf4f6f9,
        roughness: 0.82,
        transparent: true,
        opacity: 0.96,
      });
      const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
      bodyMesh.position.y = baseboardH;
      bodyMesh.receiveShadow = true;
      bodyMesh.castShadow = true;

      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.5,
      });
      bodyMesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(bodyGeo), edgeMat));
      wallGroup.add(bodyMesh);

      // Crisp architectural wall cross-section top cap
      const capGeo = new THREE.BoxGeometry(len + wallThick * 0.52, 0.026, wallThick + 0.01);
      const capMesh = new THREE.Mesh(capGeo, capMat);
      capMesh.position.y = height + 0.012;
      wallGroup.add(capMesh);

      // Initialize height immediately based on current camera direction so first frame has zero pop
      const camDx = wm.camera.position.x - cx;
      const camDz = wm.camera.position.z - cz;
      const hd = Math.max(0.001, Math.hypot(camDx, camDz));
      const initialBlocking = nx * (camDx / hd) + nz * (camDz / hd) < -0.14;
      const initH = initialBlocking ? 0.28 : height;
      bodyMesh.scale.y = Math.max(0.02, initH - baseboardH);
      capMesh.position.y = initH + 0.012;
      bodyMat.opacity = initialBlocking ? 0.24 : 0.96;
      bodyMesh.castShadow = !initialBlocking;

      wm.roomGroup.add(wallGroup);
      wm.walls.push({
        normalX: nx,
        normalZ: nz,
        fullH: height,
        baseboardH,
        currentH: initH,
        bodyMesh,
        bodyMat,
        capMesh,
        edgeMat,
      });
    });

    invalidateRef.current();

    // Only reset OrbitControls camera & measurements when switching to a different scan ID
    if (scanChanged) {
      if (hadPreviousScan || kind === 'object') {
        applyCameraPreset('iso');
      } else {
        const boost = computeAspectBoost();
        const dist = (isLive ? span * 1.02 : span * 1.08) * boost;
        syncingRef.current = true;
        pc.camera.position.set(cx + dist * 0.92, dist * 0.84 + 0.35, cz + dist * 1.02);
        pc.controls.target.set(cx, 0.72, cz);
        pc.controls.update();
        wm.camera.position.set(cx + dist * 0.92, dist * 0.84 + 0.35, cz + dist * 1.02);
        wm.controls.target.set(cx, 0.72, cz);
        wm.controls.update();
        syncingRef.current = false;
      }

      measurePointsRef.current = [];
      disposeGroupChildren(wm.measureGroup);
      setMeasureLabel(null);
      onMeasureDistanceChange?.(null);
    }
  }, [scan.id, scan.structure, isLive, onMeasureDistanceChange, applyCameraPreset, computeAspectBoost]);

  const trajLen = scan.trajectory.length;
  const showAllFrames = isLive || replayFrame < 0;
  const poseIdx = showAllFrames ? Math.max(0, trajLen - 1) : Math.min(Math.max(0, trajLen - 1), replayFrame);
  const activePose = trajLen > 0 ? scan.trajectory[poseIdx] : undefined;
  // Long scans keep only some poses, so a position on the path is not a frame number
  const maxFrame = activePose?.frameIndex ?? 0;
  const cloudFrame = isLive ? -1 : maxFrame;

  // --- LEFT VIEW: Crisp Circular-Disc Point Cloud + rays to the points of the active frame ---
  useEffect(() => {
    const pc = pcEngineRef.current;
    if (!pc) return;
    const maxFrame = cloudFrame;
    disposeGroupChildren(pc.cloudGroup);

    const { positions, colors, frameIndices, count } = scan.pointCloud;
    const activeFramePoints: [number, number, number][] = [];
    const roomH = Math.max(2.2, scan.structure.height);

    if (count > 0) {
      let posArr: Float32Array;
      let colArr: Float32Array;

      if (showAllFrames) {
        posArr = positions.length === count * 3 ? positions : positions.subarray(0, count * 3);
        colArr = new Float32Array(count * 3);
        if (pointColorMode === 'height') {
          for (let i = 0; i < count; i++) {
            const p = i * 3;
            const y = posArr[p + 1];
            const [r, g, b] = heightToTurbo(y / roomH);
            colArr[p] = r;
            colArr[p + 1] = g;
            colArr[p + 2] = b;
            if (frameIndices[i] === maxFrame && activeFramePoints.length < 28 && i % 6 === 0) {
              activeFramePoints.push([posArr[p], y, posArr[p + 2]]);
            }
          }
        } else {
          for (let i = 0; i < count; i++) {
            const p = i * 3;
            const [r, g, b] = liftPointRgb(colors[p], colors[p + 1], colors[p + 2]);
            colArr[p] = r;
            colArr[p + 1] = g;
            colArr[p + 2] = b;
            if (frameIndices[i] === maxFrame && activeFramePoints.length < 28 && i % 6 === 0) {
              activeFramePoints.push([posArr[p], posArr[p + 1], posArr[p + 2]]);
            }
          }
        }
      } else {
        const visiblePos: number[] = [];
        const visibleCol: number[] = [];
        for (let i = 0; i < count; i++) {
          const fIdx = frameIndices[i];
          if (fIdx > maxFrame) continue;
          const p = i * 3;
          const x = positions[p];
          const y = positions[p + 1];
          const z = positions[p + 2];
          visiblePos.push(x, y, z);

          if (pointColorMode === 'height') {
            const [r, g, b] = heightToTurbo(y / roomH);
            visibleCol.push(r, g, b);
          } else {
            const [r, g, b] = liftPointRgb(colors[p], colors[p + 1], colors[p + 2]);
            visibleCol.push(r, g, b);
          }

          if (fIdx === maxFrame && activeFramePoints.length < 28 && i % 6 === 0) {
            activeFramePoints.push([x, y, z]);
          }
        }
        posArr = new Float32Array(visiblePos);
        colArr = new Float32Array(visibleCol);
      }

      if (posArr.length > 0) {
        const pcGeo = new THREE.BufferGeometry();
        pcGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
        pcGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
        const pcMat = new THREE.PointsMaterial({
          size: 0.055 * Math.max(1, Math.max(scan.structure.width, scan.structure.height) / 7),
          map: pc.pointDiscTex,
          alphaTest: 0.32,
          transparent: true,
          vertexColors: true,
          sizeAttenuation: true,
        });
        pcMat.customProgramCacheKey = () => 'roommap-pc-cutaway-v1';
        pcMat.onBeforeCompile = (shader) => {
          Object.assign(shader.uniforms, pc.cutUniforms);
          shader.vertexShader = shader.vertexShader
            .replace(
              '#include <common>',
              `#include <common>
uniform float uCutActive;
uniform float uTopDown;
uniform vec2 uRoomCenter;
uniform vec2 uRoomHalf;
uniform vec2 uCamDir;
uniform float uCutBand;
uniform float uCutHeight;`
            )
            .replace(
              '#include <fog_vertex>',
              `if (uCutActive > 0.5) {
  vec4 rmWp = modelMatrix * vec4(transformed, 1.0);
  if (uTopDown > 0.5) {
    if (rmWp.y > 2.15) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
    }
  } else if (rmWp.y > uCutHeight) {
    bool cE = uCamDir.x > 0.14 && rmWp.x > (uRoomCenter.x + uRoomHalf.x - uCutBand);
    bool cW = uCamDir.x < -0.14 && rmWp.x < (uRoomCenter.x - uRoomHalf.x + uCutBand);
    bool cS = uCamDir.y > 0.14 && rmWp.z > (uRoomCenter.y + uRoomHalf.y - uCutBand);
    bool cN = uCamDir.y < -0.14 && rmWp.z < (uRoomCenter.y - uRoomHalf.y + uCutBand);
    if (cE || cW || cS || cN) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
    }
  }
}
#include <fog_vertex>`
            );
        };
        pc.cloudGroup.add(new THREE.Points(pcGeo, pcMat));
      }
    }

    if (activePose && activeFramePoints.length > 0) {
      const rayVerts = new Float32Array(activeFramePoints.length * 6);
      activeFramePoints.forEach((pt, i) => rayVerts.set([...activePose.position, ...pt], i * 6));
      const rayGeo = new THREE.BufferGeometry();
      rayGeo.setAttribute('position', new THREE.BufferAttribute(rayVerts, 3));
      pc.cloudGroup.add(
        new THREE.LineSegments(
          rayGeo,
          new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.18 })
        )
      );
    }
    invalidateRef.current();
  }, [scan.pointCloud, scan.structure.height, pointColorMode, showAllFrames, cloudFrame, isLive]);

  // --- LEFT VIEW: Trajectory + Camera Frustum ---
  useEffect(() => {
    const pc = pcEngineRef.current;
    if (!pc) return;
    disposeGroupChildren(pc.dynamicGroup);

    // Trajectory line in dark point-cloud view
    const trajSlice = scan.trajectory.slice(0, poseIdx + 1);
    if (trajSlice.length > 1) {
      const tPts = trajSlice.map((p) => new THREE.Vector3(p.position[0], 0.05, p.position[2]));
      const tLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(tPts),
        new THREE.LineBasicMaterial({ color: isLive ? 0x38bdf8 : 0x7dd3fc, transparent: true, opacity: 0.72 })
      );
      pc.dynamicGroup.add(tLine);
    }

    // Active camera frustum + rays (left view)
    if (activePose) {
      const camPos = new THREE.Vector3(...activePose.position);
      const frustum = new THREE.Group();
      frustum.position.copy(camPos);
      frustum.rotation.order = 'YXZ';
      frustum.rotation.y = activePose.yaw;
      frustum.rotation.x = activePose.pitch;

      const bodyGeo = new THREE.BoxGeometry(0.22, 0.34, 0.04);
      const box = new THREE.LineSegments(
        new THREE.EdgesGeometry(bodyGeo),
        new THREE.LineBasicMaterial({ color: isLive ? 0x38bdf8 : 0xe2e8f0 })
      );
      bodyGeo.dispose();
      frustum.add(box);
      frustum.add(buildScanFrustum(isLive ? 0x38bdf8 : 0x93c5fd, isLive ? 1.15 : 0.8, isLive ? 0.82 : 0.45));
      pc.dynamicGroup.add(frustum);
    }
    invalidateRef.current();
  }, [scan.trajectory, poseIdx, isLive]);

  const visibleObjects = useMemo(
    () => scan.objects.filter((obj) => showAllFrames || obj.frameFirstSeen <= maxFrame) as ExtendedFittedObject[],
    // In live mode every object is visible, whatever the current frame
    [scan.objects, showAllFrames, cloudFrame]
  );

  const refX = activePose ? activePose.position[0] : (scan.structure.center?.[0] ?? 0);
  const refZ = activePose ? activePose.position[2] : (scan.structure.center?.[1] ?? 0);

  // --- RIGHT VIEW: Fitted Clay Furniture + Decluttered Leader-Line Labels ---
  useEffect(() => {
    const wm = wmEngineRef.current;
    if (!wm) return;
    disposeGroupChildren(wm.furnitureGroup);

    const placedLabelAnchors: [number, number, number][] = [];
    for (const obj of visibleObjects) {
      const isSelected = obj.id === selectedObjectId;
      const meshGroup = buildParametricFurniture(obj, isSelected, wm.contactShadowTex);
      wm.furnitureGroup.add(meshGroup);

      // Show floating pin labels for primary floor furniture, plus any tabletop item when selected
      const shouldLabel = isSelected || (showThumbnails && obj.supportSurface !== 'tabletop');
      if (shouldLabel) {
        const distVal =
          typeof obj.distanceM === 'number' && Number.isFinite(obj.distanceM)
            ? obj.distanceM
            : Math.hypot(obj.position[0] - refX, obj.position[2] - refZ);

        // Stagger stem height when another label is close in XZ to prevent overlap
        let stemH = isSelected ? 0.38 : 0.25;
        const baseTop = obj.position[1] + obj.size[1];
        for (const [px, py, pz] of placedLabelAnchors) {
          if (Math.hypot(obj.position[0] - px, obj.position[2] - pz) < 1.45 && Math.abs(baseTop + stemH - py) < 0.3) {
            stemH += 0.26;
          }
        }
        placedLabelAnchors.push([obj.position[0], baseTop + stemH, obj.position[2]]);

        const pin = buildLeaderPinLabel(
          obj,
          isSelected,
          showThumbnails,
          isSelected ? `${distVal.toFixed(1)}m` : undefined,
          stemH
        );
        wm.furnitureGroup.add(pin);
      }
    }

    invalidateRef.current();
  }, [visibleObjects, selectedObjectId, showThumbnails]);

  // --- RIGHT VIEW: Walking path, camera marker & distance lines ---
  useEffect(() => {
    const wm = wmEngineRef.current;
    if (!wm) return;
    disposeGroupChildren(wm.raysGroup);

    if (trajLen > 1) {
      const pts = scan.trajectory.map((p) => new THREE.Vector3(p.position[0], 0.024, p.position[2]));
      const pathLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineDashedMaterial({
          color: 0x64748b,
          dashSize: 0.14,
          gapSize: 0.09,
          transparent: true,
          opacity: 0.58,
        })
      );
      pathLine.computeLineDistances();
      wm.raysGroup.add(pathLine);
    }

    // Floor-level dashed distance line for selected object (or latest live object)
    const distTarget =
      visibleObjects.find((o) => o.id === selectedObjectId) ||
      (isLive && visibleObjects.length > 0 ? visibleObjects[visibleObjects.length - 1] : undefined);
    if (distTarget) {
      const dist =
        typeof distTarget.distanceM === 'number' && Number.isFinite(distTarget.distanceM)
          ? distTarget.distanceM
          : Math.hypot(distTarget.position[0] - refX, distTarget.position[2] - refZ);
      if (dist > 0.25) {
        wm.raysGroup.add(
          buildFloorDistanceLine(refX, refZ, distTarget.position[0], distTarget.position[2], dist)
        );
      }
    }

    // Update sleek floor scanner indicator & subtle live frustum
    wm.hasActivePose = Boolean(activePose);
    if (activePose) {
      wm.avatarGroup.visible = true;
      wm.avatarGroup.position.set(activePose.position[0], 0, activePose.position[2]);
      wm.avatarGroup.rotation.y = activePose.yaw;

      const markerOrigin = new THREE.Vector3(activePose.position[0], 0.12, activePose.position[2]);

      if (isLive) {
        const liveFrustum = buildScanFrustum(0x2563eb, 1.15, 0.58);
        liveFrustum.position.set(activePose.position[0], 0.24, activePose.position[2]);
        liveFrustum.rotation.order = 'YXZ';
        liveFrustum.rotation.y = activePose.yaw;
        liveFrustum.rotation.x = activePose.pitch * 0.5;
        wm.raysGroup.add(liveFrustum);
      }

      const targetObjs = isLive
        ? visibleObjects.slice(-2)
        : visibleObjects.filter((o) =>
            replayFrame < 0
              ? o.id === selectedObjectId
              : Math.abs(o.frameFirstSeen - maxFrame) <= 2
          );

      if (targetObjs.length > 0) {
        const blueRayVerts = new Float32Array(targetObjs.length * 6);
        for (let i = 0; i < targetObjs.length; i++) {
          const obj = targetObjs[i];
          const o = i * 6;
          blueRayVerts[o] = markerOrigin.x;
          blueRayVerts[o + 1] = markerOrigin.y;
          blueRayVerts[o + 2] = markerOrigin.z;
          blueRayVerts[o + 3] = obj.position[0];
          blueRayVerts[o + 4] = obj.position[1] + obj.size[1] * 0.55;
          blueRayVerts[o + 5] = obj.position[2];
        }
        const bGeo = new THREE.BufferGeometry();
        bGeo.setAttribute('position', new THREE.BufferAttribute(blueRayVerts, 3));
        wm.raysGroup.add(
          new THREE.LineSegments(
            bGeo,
            new THREE.LineBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.42 })
          )
        );
      }
    } else {
      wm.avatarGroup.visible = false;
    }
    invalidateRef.current();
  }, [scan.trajectory, poseIdx, visibleObjects, selectedObjectId, isLive]);

  // Smoothly focus camera target on selected object only when selection changes
  useEffect(() => {
    if (!selectedObjectId) {
      lastFocusedObjectIdRef.current = null;
      return;
    }
    if (lastFocusedObjectIdRef.current === selectedObjectId) return;
    const obj = scan.objects.find((o) => o.id === selectedObjectId);
    const wm = wmEngineRef.current;
    const pc = pcEngineRef.current;
    if (!obj || !wm || !pc) return;

    lastFocusedObjectIdRef.current = selectedObjectId;
    const target = new THREE.Vector3(
      obj.position[0],
      obj.position[1] + obj.size[1] * 0.5,
      obj.position[2]
    );
    wm.controls.target.copy(target);
    wm.controls.update();
    if (syncCameras) {
      pc.controls.target.copy(target);
      pc.controls.update();
    }
  }, [selectedObjectId, scan.objects, syncCameras]);

  // Click handling on right canvas: select object or drop measurement pins
  const handleRightCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const wm = wmEngineRef.current;
    const el = wmContainerRef.current;
    if (!wm || !el) return;

    const rect = el.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, wm.camera);

    if (measureMode) {
      const targets: THREE.Object3D[] = [wm.furnitureGroup];
      if (wm.floorMesh) targets.push(wm.floorMesh);
      const hits = raycaster.intersectObjects(targets, true);
      if (hits.length > 0) {
        const pt = hits[0].point.clone();
        pt.y = Math.max(0.03, pt.y);
        if (measurePointsRef.current.length >= 2) {
          measurePointsRef.current = [pt];
        } else {
          measurePointsRef.current.push(pt);
        }

        disposeGroupChildren(wm.measureGroup);
        const pinMat = new THREE.MeshBasicMaterial({ color: 0xe11d48 });
        for (const p of measurePointsRef.current) {
          const pin = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 16), pinMat);
          pin.position.copy(p);
          wm.measureGroup.add(pin);
        }

        if (measurePointsRef.current.length === 2) {
          const [a, b] = measurePointsRef.current;
          const dist = a.distanceTo(b);
          const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
          const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xe11d48 }));
          wm.measureGroup.add(line);
          const text = `${dist.toFixed(2)} m`;
          setMeasureLabel(text);
          onMeasureDistanceChange?.(dist);
        } else {
          setMeasureLabel('请点击第二个点完成测距');
          onMeasureDistanceChange?.(null);
        }
      }
      return;
    }

    const hits = raycaster.intersectObjects(wm.furnitureGroup.children, true);
    if (hits.length > 0) {
      let cur: THREE.Object3D | null = hits[0].object;
      while (cur && !cur.userData?.objectId) {
        cur = cur.parent;
      }
      if (cur?.userData?.objectId) {
        onSelectObject(cur.userData.objectId);
      }
    }
  };

  const sizeStatus = describeRoomSize(scan.structure, scan.isDemo);
  const isObjectScan = scan.structure.kind === 'object';

  return (
    <div className={`dual-viewport layout-${layoutMode} ${isLive ? 'is-live' : ''}`}>
      {/* LEFT PANEL: Raw 3D Point Cloud */}
      <div
        className={`viewport-pane pane-pointcloud ${layoutMode === 'whitemodel' ? 'hidden-pane' : ''}`}
      >
        <div className="pane-badge dark">
          <span className="dot dot-cyan" />
          {isLive
            ? `实时点云 · ${scan.pointCloud.count.toLocaleString()} 点`
            : `原始 3D 语义点云 · ${scan.pointCloud.count.toLocaleString()} 点`}
        </div>
        <div ref={pcContainerRef} className="canvas-host" />
      </div>

      {/* RIGHT PANEL: Fitted Parametric White-Model Room */}
      <div
        className={`viewport-pane pane-whitemodel ${layoutMode === 'pointcloud' ? 'hidden-pane' : ''}`}
        onClick={handleRightCanvasClick}
      >
        <div className="pane-badge light">
          <span className="dot dot-blue" />
          {isLive
            ? isObjectScan
              ? scan.structure.sizeSource === 'depth'
                ? `${scan.structure.width} × ${scan.structure.depth} × 高 ${scan.structure.height} m`
                : '认出目标后测算尺寸'
              : `实时白模 · ${scan.structure.sizeSource === 'depth' ? `${scan.structure.width}m × ${scan.structure.depth}m` : '转满一圈后测算尺寸'} · ${scan.objects.length} 物体`
            : `拟合 3D 参数化白模 · ${scan.structure.width}m × ${scan.structure.depth}m${isObjectScan ? ` × 高${scan.structure.height}m` : ''}${sizeStatus?.unmeasured ? '（未测量）' : ''} · ${scan.objects.length} 物体`}
        </div>
        {measureMode && (
          <div className="measure-banner">
            测距模式：{measureLabel || '点击白模房间任意两点估算距离'}
          </div>
        )}
        <div ref={wmContainerRef} className="canvas-host" />
      </div>

      {/* FLOATING CAMERA VIEW PRESET PILLS */}
      <div className="cam-preset-bar" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          data-camera-preset="iso"
          className={activePreset === 'iso' ? 'active' : ''}
          onClick={() => applyCameraPreset('iso')}
          title="3/4 轴测透视视角"
        >
          透视
        </button>
        <button
          type="button"
          data-camera-preset="top"
          className={activePreset === 'top' ? 'active' : ''}
          onClick={() => applyCameraPreset('top')}
          title="正俯视平面户型图视角"
        >
          俯视
        </button>
        <button
          type="button"
          data-camera-preset="interior"
          className={activePreset === 'interior' ? 'active' : ''}
          onClick={() => applyCameraPreset('interior')}
          title="室内低角度人眼视角"
        >
          内景
        </button>
      </div>
    </div>
  );
};
