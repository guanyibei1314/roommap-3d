import type { PointCloudData } from '../types';

const COORD_BIAS = 512;
const COORD_MAX = 1023;
const SHIFT_Y = 10;
const SHIFT_Z = 20;
const MASK_10 = 0x3ff;

function packVoxelKey(ix: number, iy: number, iz: number): number {
  return (ix & MASK_10) | ((iy & MASK_10) << SHIFT_Y) | ((iz & MASK_10) << SHIFT_Z);
}

/**
 * Spatial 3D voxel-grid hash map for real-time RGB-D point cloud fusion & outlier denoising.
 * Revisiting the same surface cell incrementally refines its mean position & RGB color
 * instead of stacking noisy overlapping layers.
 */
export class VoxelPointCloud {
  public readonly voxelSize: number;
  public readonly maxVoxels: number;

  private readonly invVoxelSize: number;
  private readonly map = new Map<number, number>();
  private pos: Float32Array;
  private col: Float32Array;
  private hits: Uint16Array;
  private weights: Float32Array;
  private frames: Uint16Array;
  private keys: Int32Array;
  private count = 0;
  private skipBeforePrune = 0;

  /** Points further out are dropped as mistakes, and heights are capped, to suit a room or `extent`. */
  private readonly limits: { side: number; low: number; high: number; top: number };

  constructor(voxelSize = 0.045, maxVoxels = 52000, extent?: { side: number; height: number }) {
    this.limits = extent
      ? { side: extent.side, low: 0, high: extent.height, top: extent.height }
      : { side: 16, low: -1.5, high: 6.5, top: 2.65 };
    this.voxelSize = Math.max(0.015, voxelSize);
    this.invVoxelSize = 1 / this.voxelSize;
    this.maxVoxels = Math.max(4000, maxVoxels);

    this.pos = new Float32Array(this.maxVoxels * 3);
    this.col = new Float32Array(this.maxVoxels * 3);
    this.hits = new Uint16Array(this.maxVoxels);
    this.weights = new Float32Array(this.maxVoxels);
    this.frames = new Uint16Array(this.maxVoxels);
    this.keys = new Int32Array(this.maxVoxels);
  }

  public get size(): number {
    return this.count;
  }

  public clear(): void {
    this.map.clear();
    this.count = 0;
    this.skipBeforePrune = 0;
  }

  /**
   * Inserts or blends a single 3D colored point into its quantized voxel cell.
   * `sampleWeight` can be elevated (e.g. 2.5) for calibrated AI depth over DfM fallback.
   */
  public addPoint(
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    frameIdx: number,
    sampleWeight = 1
  ): void {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z) ||
      Math.abs(x) > this.limits.side ||
      Math.abs(z) > this.limits.side ||
      y < this.limits.low ||
      y > this.limits.high
    ) {
      return;
    }

    const ix = Math.round(x * this.invVoxelSize) + COORD_BIAS;
    const iy = Math.round(y * this.invVoxelSize) + COORD_BIAS;
    const iz = Math.round(z * this.invVoxelSize) + COORD_BIAS;
    if (
      ix < 1 ||
      ix >= COORD_MAX ||
      iy < 1 ||
      iy >= COORD_MAX ||
      iz < 1 ||
      iz >= COORD_MAX
    ) {
      return;
    }

    const key = packVoxelKey(ix, iy, iz);
    const existing = this.map.get(key);
    const wIn = Math.max(0.25, sampleWeight);

    if (existing !== undefined) {
      const prevW = Math.min(24, this.weights[existing]);
      const nextW = prevW + wIn;
      const alpha = wIn / nextW;
      const p3 = existing * 3;
      this.pos[p3] += (x - this.pos[p3]) * alpha;
      this.pos[p3 + 1] += (y - this.pos[p3 + 1]) * alpha;
      this.pos[p3 + 2] += (z - this.pos[p3 + 2]) * alpha;
      this.col[p3] += (r - this.col[p3]) * alpha;
      this.col[p3 + 1] += (g - this.col[p3 + 1]) * alpha;
      this.col[p3 + 2] += (b - this.col[p3 + 2]) * alpha;
      this.weights[existing] = Math.min(30, nextW);
      if (this.hits[existing] < 65535) {
        this.hits[existing]++;
      }
      return;
    }

    if (this.count >= this.maxVoxels) {
      // Pruning walks the whole grid. When it cannot free much, running it for every new
      // point would stall the live view, so skip points for a while instead.
      if (this.skipBeforePrune > 0) {
        this.skipBeforePrune--;
        return;
      }
      this.pruneSparseVoxels();
      if (this.count > this.maxVoxels * 0.9) this.skipBeforePrune = this.maxVoxels;
      if (this.count >= this.maxVoxels) return;
    }

    const idx = this.count++;
    const p3 = idx * 3;
    this.pos[p3] = x;
    this.pos[p3 + 1] = y;
    this.pos[p3 + 2] = z;
    this.col[p3] = r;
    this.col[p3 + 1] = g;
    this.col[p3 + 2] = b;
    this.hits[idx] = 1;
    this.weights[idx] = wIn;
    this.frames[idx] = Math.min(65535, Math.max(0, frameIdx));
    this.keys[idx] = key;
    this.map.set(key, idx);
  }

  /**
   * Counts occupied 6-connected face neighbors of a packed voxel key.
   */
  private count6Neighbors(key: number): number {
    const ix = key & MASK_10;
    const iy = (key >>> SHIFT_Y) & MASK_10;
    const iz = (key >>> SHIFT_Z) & MASK_10;
    let n = 0;
    if (this.map.has(packVoxelKey(ix + 1, iy, iz))) n++;
    if (this.map.has(packVoxelKey(ix - 1, iy, iz))) n++;
    if (this.map.has(packVoxelKey(ix, iy + 1, iz))) n++;
    if (this.map.has(packVoxelKey(ix, iy - 1, iz))) n++;
    if (this.map.has(packVoxelKey(ix, iy, iz + 1))) n++;
    if (this.map.has(packVoxelKey(ix, iy, iz - 1))) n++;
    return n;
  }

  /**
   * Evicts isolated 1-hit noise voxels when approaching capacity; if still >90% full,
   * gently thins 1-hit boundary voxels while preserving high-confidence surfaces.
   */
  private pruneSparseVoxels(): void {
    const keepMask = new Uint8Array(this.count);
    let kept = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.hits[i] >= 2 || this.count6Neighbors(this.keys[i]) >= 2) {
        keepMask[i] = 1;
        kept++;
      }
    }

    // If still near capacity, also thin alternating 1-hit voxels
    if (kept > this.maxVoxels * 0.88) {
      kept = 0;
      for (let i = 0; i < this.count; i++) {
        if (this.hits[i] >= 2 || (keepMask[i] === 1 && (i & 1) === 0)) {
          keepMask[i] = 1;
          kept++;
        } else {
          keepMask[i] = 0;
        }
      }
    }

    if (kept >= this.count) return;

    this.map.clear();
    let write = 0;
    for (let i = 0; i < this.count; i++) {
      if (!keepMask[i]) continue;
      if (write !== i) {
        const s3 = i * 3;
        const d3 = write * 3;
        this.pos[d3] = this.pos[s3];
        this.pos[d3 + 1] = this.pos[s3 + 1];
        this.pos[d3 + 2] = this.pos[s3 + 2];
        this.col[d3] = this.col[s3];
        this.col[d3 + 1] = this.col[s3 + 1];
        this.col[d3 + 2] = this.col[s3 + 2];
        this.hits[write] = this.hits[i];
        this.weights[write] = this.weights[i];
        this.frames[write] = this.frames[i];
        this.keys[write] = this.keys[i];
      }
      this.map.set(this.keys[write], write);
      write++;
    }
    this.count = write;
  }

  /**
   * Returns a lightweight zero-copy view of the active voxel positions for room fitting.
   */
  public getRawPositionsView(): { positions: Float32Array; count: number } {
    return {
      positions: this.pos.subarray(0, this.count * 3),
      count: this.count,
    };
  }

  private shouldKeepVoxel(index: number, minHits: number, denoise: boolean, minNeighbors: number): boolean {
    const h = this.hits[index];
    if (minHits > 1) {
      return h >= minHits;
    }
    if (!denoise) return true;
    if (h >= 2) return true;
    return this.count6Neighbors(this.keys[index]) >= minNeighbors;
  }

  /**
   * Exports a clean, outlier-denoised PointCloudData snapshot.
   * Automatically strips isolated 1-hit floating noise voxels once cloud exceeds 2,000 voxels.
   */
  public toPointCloudData(minHits = 1): PointCloudData {
    return this.exportInternal(minHits, null);
  }

  /**
   * Exports denoised point cloud transformed into canonical Manhattan room coordinates
   * (`floorY = 0`, rotated by `alignRot`, centered at `[centerX, centerZ]`).
   * Optional `clipBounds` prunes stray dust outside the fitted room shell & above ceiling.
   */
  public exportTransformed(
    cosA: number,
    sinA: number,
    centerX: number,
    centerZ: number,
    rawFloorY: number,
    minHits = 1,
    clipBounds?: { maxHalfW: number; maxHalfD: number; maxY: number }
  ): PointCloudData {
    return this.exportInternal(minHits, { cosA, sinA, centerX, centerZ, rawFloorY, clipBounds });
  }

  private exportInternal(
    minHits: number,
    xform: {
      cosA: number;
      sinA: number;
      centerX: number;
      centerZ: number;
      rawFloorY: number;
      clipBounds?: { maxHalfW: number; maxHalfD: number; maxY: number };
    } | null
  ): PointCloudData {
    const n = this.count;
    if (n === 0) {
      return {
        positions: new Float32Array(0),
        colors: new Float32Array(0),
        frameIndices: new Uint16Array(0),
        count: 0,
      };
    }

    const denoise = n > 2000;
    const minNeighbors = n > 10000 ? 2 : 1;

    const keepIndices: number[] = [];
    for (let i = 0; i < n; i++) {
      if (this.shouldKeepVoxel(i, minHits, denoise, minNeighbors)) {
        keepIndices.push(i);
      }
    }

    // Fallback if denoising was too strict on a sparse early scan
    const useAll = keepIndices.length < Math.min(200, n);
    const candCount = useAll ? n : keepIndices.length;

    const positions = new Float32Array(candCount * 3);
    const colors = new Float32Array(candCount * 3);
    const frameIndices = new Uint16Array(candCount);
    const clip = xform?.clipBounds;
    let outCount = 0;

    for (let k = 0; k < candCount; k++) {
      const src = useAll ? k : keepIndices[k];
      const s3 = src * 3;
      let px: number;
      let py: number;
      let pz: number;
      if (xform) {
        const x = this.pos[s3];
        const y = this.pos[s3 + 1];
        const z = this.pos[s3 + 2];
        px = x * xform.cosA - z * xform.sinA - xform.centerX;
        py = y - xform.rawFloorY;
        pz = x * xform.sinA + z * xform.cosA - xform.centerZ;
        if (clip) {
          if (
            Math.abs(px) > clip.maxHalfW ||
            Math.abs(pz) > clip.maxHalfD ||
            py < -0.04 ||
            py > clip.maxY
          ) {
            continue;
          }
        }
        py = Math.max(0, Math.min(clip ? clip.maxY : this.limits.top, py));
      } else {
        px = this.pos[s3];
        py = Math.max(0, Math.min(this.limits.top, this.pos[s3 + 1]));
        pz = this.pos[s3 + 2];
      }
      const d3 = outCount * 3;
      positions[d3] = px;
      positions[d3 + 1] = py;
      positions[d3 + 2] = pz;
      colors[d3] = this.col[s3];
      colors[d3 + 1] = this.col[s3 + 1];
      colors[d3 + 2] = this.col[s3 + 2];
      frameIndices[outCount] = this.frames[src];
      outCount++;
    }

    if (outCount === candCount) {
      return { positions, colors, frameIndices, count: outCount };
    }
    return {
      positions: positions.slice(0, outCount * 3),
      colors: colors.slice(0, outCount * 3),
      frameIndices: frameIndices.slice(0, outCount),
      count: outCount,
    };
  }
}
