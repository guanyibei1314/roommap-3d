import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { RoomScanResult } from '../types';
import {
  CATEGORY_LABELS_ZH,
  buildArchitecturalFloorGrid,
  buildDimensionRulers,
  buildFloorDistanceLine,
  buildLeaderPinLabel,
  buildParametricFurniture,
  buildRoomBoundsWireframe,
  buildScanFrustum,
  buildScannerAvatar,
  createArchitecturalFloorTexture,
  createContactShadowTexture,
  createPointDiscTexture,
  createWallAoTexture,
  disposeGroupChildren,
  heightToTurbo,
  liftPointRgb,
  type ExtendedFittedObject,
  type ModelRenderMode,
} from './furnitureModels';

export type { ModelRenderMode };
export type ViewLayoutMode = 'split' | 'pointcloud' | 'whitemodel';
export type PointColorMode = 'height' | 'rgb';
export type CameraPreset = 'iso' | 'top' | 'interior' | 'eye';

const LIVE_PC_CAPACITY = 60000;

interface DualViewport3DProps {
  scan: RoomScanResult;
  layoutMode: ViewLayoutMode;
  pointColorMode: PointColorMode;
  modelRenderMode?: ModelRenderMode;
  syncCameras: boolean;
  showThumbnails: boolean;
  replayFrame: number;
  selectedObjectId: string | null;
  onSelectObject: (id: string | null) => void;
  measureMode: boolean;
  onMeasureDistanceChange?: (distMeters: number | null) => void;
  isLive?: boolean;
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

interface WallMountedEntry {
  normalX: number;
  normalZ: number;
  meshGroup: THREE.Group;
  pinGroup?: THREE.Group;
}

interface CameraGoal {
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

function attachCutawayShader(
  mat: THREE.PointsMaterial,
  cutUniforms: {
    uCutActive: { value: number };
    uTopDown: { value: number };
    uRoomCenter: { value: THREE.Vector2 };
    uRoomHalf: { value: THREE.Vector2 };
    uCamDir: { value: THREE.Vector2 };
    uCutBand: { value: number };
    uCutHeight: { value: number };
  }
) {
  mat.customProgramCacheKey = () => 'roommap-pc-cutaway-v2';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, cutUniforms);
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
}

export const DualViewport3D: React.FC<DualViewport3DProps> = ({
  scan,
  layoutMode,
  pointColorMode,
  modelRenderMode = 'realistic',
  syncCameras,
  showThumbnails,
  replayFrame,
  selectedObjectId,
  onSelectObject,
  measureMode,
  onMeasureDistanceChange,
  isLive = false,
}) => {
  const pcContainerRef = useRef<HTMLDivElement>(null);
  const wmContainerRef = useRef<HTMLDivElement>(null);
  const prevScanIdRef = useRef<string | null>(null);
  const lastFocusedObjectIdRef = useRef<string | null>(null);
  const camGoalRef = useRef<CameraGoal | null>(null);

  const pcEngineRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    roomWireGroup: THREE.Group;
    dynamicGroup: THREE.Group;
    livePoints: THREE.Points;
    livePosBuf: Float32Array;
    liveColBuf: Float32Array;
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
    hybridCloudGroup: THREE.Group;
    avatarGroup: THREE.Group;
    raysGroup: THREE.Group;
    measureGroup: THREE.Group;
    rulersGroup?: THREE.Group;
    heightRulerGroup?: THREE.Group;
    contactShadowTex: THREE.CanvasTexture;
    floorRealTex: THREE.CanvasTexture;
    floorClayTex: THREE.CanvasTexture;
    wallAoTex: THREE.CanvasTexture;
    pointDiscTex: THREE.CanvasTexture;
    floorMesh?: THREE.Mesh;
    walls: DynamicWallEntry[];
    wallMounted: WallMountedEntry[];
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
    (preset: CameraPreset, instant = false) => {
      const pc = pcEngineRef.current;
      const wm = wmEngineRef.current;
      if (!pc || !wm) return;

      const [cx, cz] = scan.structure.center || [0, 0];
      const w = Math.max(2.6, scan.structure.width);
      const d = Math.max(2.4, scan.structure.depth);
      const h = Math.max(2.2, scan.structure.height);
      const span = Math.max(w, d);
      const boost = computeAspectBoost();

      const pos = new THREE.Vector3();
      const target = new THREE.Vector3();

      if (preset === 'top') {
        pos.set(cx, (span * 1.48 + 1.1) * Math.min(1.3, boost * 0.96), cz + 0.14);
        target.set(cx, 0.0, cz + 0.12);
      } else if (preset === 'interior') {
        pos.set(cx + w * 0.28, Math.min(1.52, h * 0.56), cz + d * 0.36);
        target.set(cx - w * 0.22, 0.86, cz - d * 0.24);
      } else if (preset === 'eye') {
        // Human eye-level walkthrough viewpoint near room entrance corner looking across the whole space
        pos.set(cx - w * 0.34, 1.45, cz + d * 0.36);
        target.set(cx + w * 0.18, 0.95, cz - d * 0.28);
      } else {
        const dist = (isLive ? span * 1.02 : span * 1.08) * boost;
        pos.set(cx + dist * 0.92, dist * 0.84 + 0.35, cz + dist * 1.02);
        target.set(cx, 0.72, cz);
      }

      if (instant) {
        camGoalRef.current = null;
        syncingRef.current = true;
        pc.camera.position.copy(pos);
        pc.controls.target.copy(target);
        pc.controls.update();
        wm.camera.position.copy(pos);
        wm.controls.target.copy(target);
        wm.controls.update();
        syncingRef.current = false;
      } else {
        camGoalRef.current = { pos, target };
      }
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
    pcScene.fog = new THREE.FogExp2(0x0b1120, 0.032);

    const pcGrid = new THREE.GridHelper(16, 16, 0x263b59, 0x152236);
    pcScene.add(pcGrid);

    const pcCamera = new THREE.PerspectiveCamera(
      46,
      Math.max(1, pcEl.clientWidth) / Math.max(1, pcEl.clientHeight),
      0.05,
      80
    );
    pcCamera.position.set(5.2, 4.7, 5.7);

    const pcRenderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    pcRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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
    pcScene.add(pcRoomWireGroup, pcDynamicGroup);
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

    // Pre-allocated GPU point cloud buffer for zero-GC live scanning FPS!
    const livePosBuf = new Float32Array(LIVE_PC_CAPACITY * 3);
    const liveColBuf = new Float32Array(LIVE_PC_CAPACITY * 3);
    const liveGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(livePosBuf, 3);
    const colAttr = new THREE.BufferAttribute(liveColBuf, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    liveGeo.setAttribute('position', posAttr);
    liveGeo.setAttribute('color', colAttr);
    liveGeo.setDrawRange(0, 0);
    const liveMat = new THREE.PointsMaterial({
      size: 0.056,
      map: pointDiscTex,
      alphaTest: 0.3,
      transparent: true,
      vertexColors: true,
      sizeAttenuation: true,
    });
    attachCutawayShader(liveMat, cutUniforms);
    const livePoints = new THREE.Points(liveGeo, liveMat);
    livePoints.frustumCulled = false;
    pcScene.add(livePoints);

    // --- RIGHT: Architectural Studio 3D Room Scene ---
    const wmScene = new THREE.Scene();
    wmScene.background = new THREE.Color(0xdce3ee);
    wmScene.fog = new THREE.Fog(0xdce3ee, 14.0, 34);

    // Warm architectural 3-point studio lighting
    const hemi = new THREE.HemisphereLight(0xfdfcfb, 0x8a99ad, 0.96);
    wmScene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff9ee, 1.42);
    keyLight.position.set(5.5, 9.6, 4.8);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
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

    const rimLight = new THREE.DirectionalLight(0xbfd7ff, 0.48);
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
    wmRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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

    // Cancel camera glide if user grabs controls manually
    const cancelGoal = () => {
      camGoalRef.current = null;
    };
    pcControls.addEventListener('start', cancelGoal);
    wmControls.addEventListener('start', cancelGoal);

    const roomGroup = new THREE.Group();
    const furnitureGroup = new THREE.Group();
    const hybridCloudGroup = new THREE.Group();
    const avatarGroup = buildScannerAvatar();
    const raysGroup = new THREE.Group();
    const measureGroup = new THREE.Group();
    wmScene.add(roomGroup, furnitureGroup, hybridCloudGroup, avatarGroup, raysGroup, measureGroup);

    const contactShadowTex = createContactShadowTexture();
    const floorRealTex = createArchitecturalFloorTexture(true);
    const floorClayTex = createArchitecturalFloorTexture(false);
    const wallAoTex = createWallAoTexture();

    pcEngineRef.current = {
      scene: pcScene,
      camera: pcCamera,
      renderer: pcRenderer,
      controls: pcControls,
      roomWireGroup: pcRoomWireGroup,
      dynamicGroup: pcDynamicGroup,
      livePoints,
      livePosBuf,
      liveColBuf,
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
      hybridCloudGroup,
      avatarGroup,
      raysGroup,
      measureGroup,
      contactShadowTex,
      floorRealTex,
      floorClayTex,
      wallAoTex,
      pointDiscTex,
      walls: [],
      wallMounted: [],
      roomCenter: [0, 0],
      roomHalf: [2.3, 1.9],
      roomSpan: 4.6,
      roomHeight: 2.75,
      hasActivePose: false,
    };

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);

      // Smooth preset camera glide
      const goal = camGoalRef.current;
      if (goal) {
        syncingRef.current = true;
        pcCamera.position.lerp(goal.pos, 0.14);
        pcControls.target.lerp(goal.target, 0.14);
        wmCamera.position.lerp(goal.pos, 0.14);
        wmControls.target.lerp(goal.target, 0.14);
        if (
          wmCamera.position.distanceToSquared(goal.pos) < 0.0004 &&
          wmControls.target.distanceToSquared(goal.target) < 0.0004
        ) {
          pcCamera.position.copy(goal.pos);
          pcControls.target.copy(goal.target);
          wmCamera.position.copy(goal.pos);
          wmControls.target.copy(goal.target);
          camGoalRef.current = null;
        }
        syncingRef.current = false;
      }

      pcControls.update();
      wmControls.update();

      const pcState = pcEngineRef.current;
      const wmState = wmEngineRef.current;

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

      // Dynamic camera-facing wall cutaway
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
          const targetH = isTopDown ? 0.44 : isBlocking ? 0.26 : w.fullH;
          w.currentH += (targetH - w.currentH) * 0.18;

          const bodyH = Math.max(0.02, w.currentH - w.baseboardH);
          w.bodyMesh.scale.y = bodyH;
          w.capMesh.position.y = w.currentH + 0.012;

          const isLow = w.currentH < w.fullH * 0.45;
          const targetOpacity = isTopDown ? 0.92 : isBlocking ? 0.2 : 0.96;
          w.bodyMat.opacity += (targetOpacity - w.bodyMat.opacity) * 0.18;
          w.bodyMesh.castShadow = !isLow;
          w.edgeMat.opacity = isTopDown ? 0.7 : isLow ? 0.32 : 0.55;
        }

        // Sync wall-mounted openings (doors, windows, wall ACs) with their host wall cutaway
        for (const entry of wmState.wallMounted) {
          const dot = entry.normalX * camDirX + entry.normalZ * camDirZ;
          const hideEntry = !isInside && (isTopDown || dot < -0.14);
          for (const child of entry.meshGroup.children) {
            child.visible = !hideEntry || Boolean(child.userData?.keepOnCutaway);
          }
          if (entry.pinGroup) {
            entry.pinGroup.visible = !hideEntry;
          }
        }
      }

      pcRenderer.render(pcScene, pcCamera);
      wmRenderer.render(wmScene, wmCamera);
    };
    animate();

    const ro = new ResizeObserver(() => {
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
      pcControls.removeEventListener('start', cancelGoal);
      wmControls.removeEventListener('start', cancelGoal);
      disposeGroupChildren(pcRoomWireGroup);
      disposeGroupChildren(pcDynamicGroup);
      disposeGroupChildren(roomGroup);
      disposeGroupChildren(furnitureGroup);
      disposeGroupChildren(hybridCloudGroup);
      disposeGroupChildren(avatarGroup);
      disposeGroupChildren(raysGroup);
      disposeGroupChildren(measureGroup);
      liveGeo.dispose();
      liveMat.dispose();
      pointDiscTex.dispose();
      contactShadowTex.dispose();
      floorRealTex.dispose();
      floorClayTex.dispose();
      wallAoTex.dispose();
      pcGrid.geometry.dispose();
      (pcGrid.material as THREE.Material).dispose();
      pcControls.dispose();
      wmControls.dispose();
      pcRenderer.dispose();
      wmRenderer.dispose();
    };
  }, []);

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

  // Rebuild static room structure, textured AO floor slab, AO walls, rulers & wireframe
  useEffect(() => {
    const pc = pcEngineRef.current;
    const wm = wmEngineRef.current;
    if (!pc || !wm) return;

    const scanChanged = prevScanIdRef.current !== scan.id;
    const hadPreviousScan = prevScanIdRef.current !== null;
    prevScanIdRef.current = scan.id;

    const { width, depth, height, walls } = scan.structure;
    const [cx, cz] = scan.structure.center || [0, 0];
    const span = Math.max(2.8, Math.max(width, depth));

    wm.roomCenter = [cx, cz];
    wm.roomHalf = [width / 2, depth / 2];
    wm.roomSpan = span;
    wm.roomHeight = height;
    pc.cutUniforms.uRoomCenter.value.set(cx, cz);
    pc.cutUniforms.uRoomHalf.value.set(width / 2, depth / 2);

    wm.keyLight.position.set(cx + span * 1.15, span * 1.85 + 2.2, cz + span * 1.0);
    wm.keyLight.target.position.set(cx, 0, cz);
    const sHalf = Math.max(4.5, span * 0.95);
    wm.keyLight.shadow.camera.left = -sHalf;
    wm.keyLight.shadow.camera.right = sHalf;
    wm.keyLight.shadow.camera.top = sHalf;
    wm.keyLight.shadow.camera.bottom = -sHalf;
    wm.keyLight.shadow.camera.updateProjectionMatrix();

    disposeGroupChildren(pc.roomWireGroup);
    pc.roomWireGroup.add(buildRoomBoundsWireframe(cx, cz, width, depth, height));

    disposeGroupChildren(wm.roomGroup);
    wm.walls = [];

    // Thick extruded architectural floor slab with baked AO oak/clay surface
    const slabH = 0.14;
    const slabTopMat = new THREE.MeshStandardMaterial({
      map: modelRenderMode === 'clay' ? wm.floorClayTex : wm.floorRealTex,
      roughness: modelRenderMode === 'clay' ? 0.88 : 0.78,
      metalness: 0.02,
    });
    const slabSideMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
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

    wm.roomGroup.add(buildArchitecturalFloorGrid(cx, cz, width, depth));

    const { group: rulersGroup, heightGroup } = buildDimensionRulers(cx, cz, width, depth, height);
    wm.rulersGroup = rulersGroup;
    wm.heightRulerGroup = heightGroup;
    wm.roomGroup.add(rulersGroup);

    const baseboardMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.65,
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.55,
      metalness: 0.08,
    });
    const baseboardH = 0.095;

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

      const baseGeo = new THREE.BoxGeometry(len + wallThick * 0.5, baseboardH, wallThick + 0.016);
      const baseMesh = new THREE.Mesh(baseGeo, baseboardMat);
      baseMesh.position.y = baseboardH / 2;
      baseMesh.receiveShadow = true;
      wallGroup.add(baseMesh);

      const bodyGeo = new THREE.BoxGeometry(len + wallThick * 0.5, 1, wallThick);
      bodyGeo.translate(0, 0.5, 0);
      const bodyMat = new THREE.MeshStandardMaterial({
        map: wm.wallAoTex,
        color: 0xffffff,
        roughness: 0.84,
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

      const capGeo = new THREE.BoxGeometry(len + wallThick * 0.52, 0.026, wallThick + 0.01);
      const capMesh = new THREE.Mesh(capGeo, capMat);
      capMesh.position.y = height + 0.012;
      wallGroup.add(capMesh);

      const camDx = wm.camera.position.x - cx;
      const camDz = wm.camera.position.z - cz;
      const hd = Math.max(0.001, Math.hypot(camDx, camDz));
      const initialBlocking = nx * (camDx / hd) + nz * (camDz / hd) < -0.14;
      const initH = initialBlocking ? 0.26 : height;
      bodyMesh.scale.y = Math.max(0.02, initH - baseboardH);
      capMesh.position.y = initH + 0.012;
      bodyMat.opacity = initialBlocking ? 0.2 : 0.96;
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

    if (scan.trajectory.length > 1) {
      const pts = scan.trajectory.map((p) => new THREE.Vector3(p.position[0], 0.024, p.position[2]));
      const pathGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const pathMat = new THREE.LineDashedMaterial({
        color: 0x64748b,
        dashSize: 0.14,
        gapSize: 0.09,
        transparent: true,
        opacity: 0.58,
      });
      const pathLine = new THREE.Line(pathGeo, pathMat);
      pathLine.computeLineDistances();
      wm.roomGroup.add(pathLine);
    }

    if (scanChanged) {
      if (hadPreviousScan) {
        applyCameraPreset('iso', true);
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
  }, [scan.id, scan.structure, modelRenderMode, isLive, onMeasureDistanceChange, applyCameraPreset, computeAspectBoost]);

  // Rebuild dynamic point cloud, semantic wireframes, fitted models, hybrid overlay, labels & distance lines
  useEffect(() => {
    const pc = pcEngineRef.current;
    const wm = wmEngineRef.current;
    if (!pc || !wm) return;

    const trajLen = scan.trajectory.length;
    const showAllFrames = isLive || replayFrame < 0;
    const maxFrame = showAllFrames
      ? Math.max(0, trajLen - 1)
      : Math.min(Math.max(0, trajLen - 1), replayFrame);

    disposeGroupChildren(pc.dynamicGroup);
    disposeGroupChildren(wm.hybridCloudGroup);

    const { positions, colors, frameIndices, count } = scan.pointCloud;
    const activeFramePoints: [number, number, number][] = [];
    const roomH = Math.max(2.2, scan.structure.height);

    let outCount = 0;
    const maxCap = Math.min(count, LIVE_PC_CAPACITY);

    if (maxCap > 0) {
      if (showAllFrames) {
        outCount = maxCap;
        pc.livePosBuf.set(positions.subarray(0, maxCap * 3));
        if (pointColorMode === 'height') {
          for (let i = 0; i < maxCap; i++) {
            const p = i * 3;
            const y = pc.livePosBuf[p + 1];
            const [r, g, b] = heightToTurbo(y / roomH);
            pc.liveColBuf[p] = r;
            pc.liveColBuf[p + 1] = g;
            pc.liveColBuf[p + 2] = b;
            if (frameIndices[i] === maxFrame && activeFramePoints.length < 28 && i % 6 === 0) {
              activeFramePoints.push([pc.livePosBuf[p], y, pc.livePosBuf[p + 2]]);
            }
          }
        } else {
          for (let i = 0; i < maxCap; i++) {
            const p = i * 3;
            const [r, g, b] = liftPointRgb(colors[p], colors[p + 1], colors[p + 2]);
            pc.liveColBuf[p] = r;
            pc.liveColBuf[p + 1] = g;
            pc.liveColBuf[p + 2] = b;
            if (frameIndices[i] === maxFrame && activeFramePoints.length < 28 && i % 6 === 0) {
              activeFramePoints.push([pc.livePosBuf[p], pc.livePosBuf[p + 1], pc.livePosBuf[p + 2]]);
            }
          }
        }
      } else {
        for (let i = 0; i < count && outCount < LIVE_PC_CAPACITY; i++) {
          const fIdx = frameIndices[i];
          if (fIdx > maxFrame) continue;
          const s = i * 3;
          const d = outCount * 3;
          const x = positions[s];
          const y = positions[s + 1];
          const z = positions[s + 2];
          pc.livePosBuf[d] = x;
          pc.livePosBuf[d + 1] = y;
          pc.livePosBuf[d + 2] = z;
          if (pointColorMode === 'height') {
            const [r, g, b] = heightToTurbo(y / roomH);
            pc.liveColBuf[d] = r;
            pc.liveColBuf[d + 1] = g;
            pc.liveColBuf[d + 2] = b;
          } else {
            const [r, g, b] = liftPointRgb(colors[s], colors[s + 1], colors[s + 2]);
            pc.liveColBuf[d] = r;
            pc.liveColBuf[d + 1] = g;
            pc.liveColBuf[d + 2] = b;
          }
          if (fIdx === maxFrame && activeFramePoints.length < 28 && i % 6 === 0) {
            activeFramePoints.push([x, y, z]);
          }
          outCount++;
        }
      }
    }

    const posAttr = pc.livePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = pc.livePoints.geometry.getAttribute('color') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    pc.livePoints.geometry.setDrawRange(0, outCount);

    // HYBRID MODE: fuse real scanned RGB voxel point cloud directly inside the architectural room viewport!
    if (modelRenderMode === 'hybrid' && outCount > 0) {
      const hybridGeo = new THREE.BufferGeometry();
      hybridGeo.setAttribute('position', new THREE.BufferAttribute(pc.livePosBuf.slice(0, outCount * 3), 3));
      hybridGeo.setAttribute('color', new THREE.BufferAttribute(pc.liveColBuf.slice(0, outCount * 3), 3));
      const hybridMat = new THREE.PointsMaterial({
        size: 0.048,
        map: wm.pointDiscTex,
        alphaTest: 0.3,
        transparent: true,
        opacity: 0.88,
        vertexColors: true,
        sizeAttenuation: true,
      });
      attachCutawayShader(hybridMat, pc.cutUniforms);
      wm.hybridCloudGroup.add(new THREE.Points(hybridGeo, hybridMat));
    }

    // Trajectory line in dark point-cloud view
    const trajSlice = trajLen > 0 ? scan.trajectory.slice(0, maxFrame + 1) : [];
    if (trajSlice.length > 1) {
      const tPts = trajSlice.map((p) => new THREE.Vector3(p.position[0], 0.05, p.position[2]));
      const tLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(tPts),
        new THREE.LineBasicMaterial({ color: isLive ? 0x38bdf8 : 0x7dd3fc, transparent: true, opacity: 0.72 })
      );
      pc.dynamicGroup.add(tLine);
    }

    const activePose = trajLen > 0 ? scan.trajectory[isLive ? trajLen - 1 : maxFrame] : undefined;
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

      if (activeFramePoints.length > 0) {
        const rayVerts = new Float32Array(activeFramePoints.length * 6);
        for (let i = 0; i < activeFramePoints.length; i++) {
          const pt = activeFramePoints[i];
          const o = i * 6;
          rayVerts[o] = camPos.x;
          rayVerts[o + 1] = camPos.y;
          rayVerts[o + 2] = camPos.z;
          rayVerts[o + 3] = pt[0];
          rayVerts[o + 4] = pt[1];
          rayVerts[o + 5] = pt[2];
        }
        const rayGeo = new THREE.BufferGeometry();
        rayGeo.setAttribute('position', new THREE.BufferAttribute(rayVerts, 3));
        pc.dynamicGroup.add(
          new THREE.LineSegments(
            rayGeo,
            new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: isLive ? 0.28 : 0.18 })
          )
        );
      }
    }

    // --- RIGHT VIEW: Fitted Models + Semantic Point Cloud Wireframes + Labels + Distance Lines ---
    disposeGroupChildren(wm.furnitureGroup);
    disposeGroupChildren(wm.raysGroup);
    wm.wallMounted = [];

    const visibleObjects = scan.objects.filter(
      (obj) => showAllFrames || obj.frameFirstSeen <= maxFrame
    ) as ExtendedFittedObject[];

    const refX = activePose ? activePose.position[0] : (scan.structure.center?.[0] ?? 0);
    const refZ = activePose ? activePose.position[2] : (scan.structure.center?.[1] ?? 0);

    const placedLabelAnchors: [number, number, number][] = [];
    for (const obj of visibleObjects) {
      const isSelected = obj.id === selectedObjectId;
      const meshGroup = buildParametricFurniture(obj, isSelected, wm.contactShadowTex, modelRenderMode);
      wm.furnitureGroup.add(meshGroup);

      // Subtle semantic 3D bounding wireframe in left Point Cloud viewport so clusters are instantly identifiable!
      if (obj.supportSurface !== 'tabletop' || isSelected) {
        const [sw, sh, sd] = obj.size;
        const wfGeo = new THREE.BoxGeometry(sw, sh, sd);
        const wf = new THREE.LineSegments(
          new THREE.EdgesGeometry(wfGeo),
          new THREE.LineBasicMaterial({
            color: isSelected ? 0x38bdf8 : obj.supportSurface === 'wall' ? 0xfbbf24 : 0x60a5fa,
            transparent: true,
            opacity: isSelected ? 0.92 : 0.28,
          })
        );
        wfGeo.dispose();
        wf.position.set(obj.position[0], obj.position[1] + sh * 0.5, obj.position[2]);
        wf.rotation.y = obj.rotationY;
        pc.dynamicGroup.add(wf);
      }

      let pinGroup: THREE.Group | undefined;
      const shouldLabel = isSelected || (showThumbnails && obj.supportSurface !== 'tabletop');
      if (shouldLabel) {
        const distVal =
          typeof obj.distanceM === 'number' && Number.isFinite(obj.distanceM)
            ? obj.distanceM
            : Math.hypot(obj.position[0] - refX, obj.position[2] - refZ);

        let stemH = isSelected ? 0.38 : obj.supportSurface === 'wall' ? 0.16 : 0.25;
        const baseTop = obj.position[1] + obj.size[1];
        for (const [px, py, pz] of placedLabelAnchors) {
          if (Math.hypot(obj.position[0] - px, obj.position[2] - pz) < 1.45 && Math.abs(baseTop + stemH - py) < 0.3) {
            stemH += 0.26;
          }
        }
        placedLabelAnchors.push([obj.position[0], baseTop + stemH, obj.position[2]]);

        pinGroup = buildLeaderPinLabel(
          obj,
          isSelected,
          showThumbnails,
          isSelected ? `${distVal.toFixed(1)}m` : undefined,
          stemH
        );
        wm.furnitureGroup.add(pinGroup);
      }

      if (obj.supportSurface === 'wall') {
        wm.wallMounted.push({
          normalX: Math.sin(obj.rotationY),
          normalZ: Math.cos(obj.rotationY),
          meshGroup,
          pinGroup,
        });
      }
    }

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
  }, [scan, pointColorMode, modelRenderMode, replayFrame, selectedObjectId, showThumbnails, isLive]);

  // Smoothly focus camera target on selected object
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

  const selectedObj = selectedObjectId
    ? scan.objects.find((o) => o.id === selectedObjectId) || null
    : null;

  const rightBadgeLabel =
    modelRenderMode === 'hybrid'
      ? '虚实融合视图'
      : modelRenderMode === 'clay'
        ? '建筑白模视图'
        : '实景 3D 重建';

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
            : `3D 语义体素点云 · ${scan.pointCloud.count.toLocaleString()} 点`}
        </div>
        <div ref={pcContainerRef} className="canvas-host" />
      </div>

      {/* RIGHT PANEL: Reconstructed 3D Room */}
      <div
        className={`viewport-pane pane-whitemodel ${layoutMode === 'pointcloud' ? 'hidden-pane' : ''}`}
        onClick={handleRightCanvasClick}
      >
        <div className="pane-badge light">
          <span className="dot dot-blue" />
          {isLive
            ? `${rightBadgeLabel} · ${scan.structure.width}×${scan.structure.depth}m · ${scan.objects.length} 物体`
            : `${rightBadgeLabel} · ${scan.structure.width}m × ${scan.structure.depth}m · ${scan.objects.length} 物体`}
        </div>
        {measureMode && (
          <div className="measure-banner">
            测距模式：{measureLabel || '点击 3D 房间任意两点估算距离'}
          </div>
        )}

        {/* Selected Object Real-Scan Inspector Card */}
        {selectedObj && !isLive && (
          <div className="selected-obj-card" onClick={(e) => e.stopPropagation()}>
            {selectedObj.thumbnailUrl && (
              <img src={selectedObj.thumbnailUrl} alt={selectedObj.name} className="sel-card-thumb" />
            )}
            <div className="sel-card-body">
              <div className="sel-card-title">
                {selectedObj.primaryColor && (
                  <span className="color-dot" style={{ background: selectedObj.primaryColor }} />
                )}
                <strong>{selectedObj.name}</strong>
                <span className="sel-cat-pill">{CATEGORY_LABELS_ZH[selectedObj.category] || '物品'}</span>
              </div>
              <div className="sel-card-meta">
                <span>
                  尺寸 {selectedObj.size[0]}×{selectedObj.size[2]}×{selectedObj.size[1]}m
                </span>
                {typeof selectedObj.distanceM === 'number' && (
                  <span> · 距相机 {selectedObj.distanceM.toFixed(1)}m</span>
                )}
                <span> · 置信度 {Math.round(selectedObj.confidence * 100)}%</span>
              </div>
            </div>
            <button
              type="button"
              className="sel-card-close"
              onClick={() => onSelectObject(null)}
              aria-label="关闭卡片"
            >
              ×
            </button>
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
          title="室内斜角视角"
        >
          内景
        </button>
        <button
          type="button"
          data-camera-preset="eye"
          className={activePreset === 'eye' ? 'active' : ''}
          onClick={() => applyCameraPreset('eye')}
          title="第一人称人眼漫游视角"
        >
          漫游
        </button>
      </div>
    </div>
  );
};
