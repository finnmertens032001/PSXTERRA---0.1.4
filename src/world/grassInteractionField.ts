/**
 * Localized, GPU-friendly persistent grass deformation & recovery field.
 *
 * Stores a sliding world-aligned grid (64x64 texels covering 32x32 m -> 0.5 m per cell)
 * in a flat Uint8Array RGBA buffer directly uploadable as a WebGL1-safe RGBA8 DataTexture.
 *
 * Channel layout per texel:
 *   R (0..255) — bend direction X mapped from [-1..+1] (128 = neutral)
 *   G (0..255) — bend direction Z mapped from [-1..+1] (128 = neutral)
 *   B (0..255) — flatten / compression magnitude [0..1] (0 = upright, 1 = fully flattened)
 *   A (0..255) — recovery persistence [0..1] (0 = fast brush recovery, 1 = slow heavy log recovery)
 *
 * ZERO Three.js, DOM, or float-texture requirements so it works identically on WebGL1,
 * Intel HD 4400, SwiftShader, and Node/Vitest unit tests.
 */

import { clamp } from '../core/math';

export const GRASS_BEND_GRID_SIZE = 64;
export const GRASS_BEND_WORLD_SIZE_M = 32;
export const GRASS_BEND_CELL_M = GRASS_BEND_WORLD_SIZE_M / GRASS_BEND_GRID_SIZE; // 0.5 m

export interface GrassBendSample {
  dirX: number;
  dirZ: number;
  flatten: number;
  persistence: number;
}

export class GrassInteractionField {
  readonly gridSize: number;
  readonly worldSizeM: number;
  readonly cellSizeM: number;
  /** Raw RGBA8 texel buffer ready for direct DataTexture upload. */
  readonly rgba: Uint8Array;

  // Floating-point working buffers prevent Uint8 quantization stall during slow recovery
  private readonly bendX: Float32Array;
  private readonly bendZ: Float32Array;
  private readonly flatten: Float32Array;
  private readonly persist: Float32Array;

  /** Snapped world-space minimum X/Z corner of cell (0, 0). */
  originX = -GRASS_BEND_WORLD_SIZE_M * 0.5;
  originZ = -GRASS_BEND_WORLD_SIZE_M * 0.5;

  private cellOriginX = 0;
  private cellOriginZ = 0;
  private initialized = false;

  /** True whenever rgba contains changes requiring GPU upload. */
  dirty = true;

  // Track last player position for movement direction & wake
  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private hasLastPlayer = false;
  private playerDirX = 0;
  private playerDirZ = 1;

  constructor(
    gridSize = GRASS_BEND_GRID_SIZE,
    worldSizeM = GRASS_BEND_WORLD_SIZE_M,
  ) {
    this.gridSize = gridSize;
    this.worldSizeM = worldSizeM;
    this.cellSizeM = worldSizeM / gridSize;
    const total = gridSize * gridSize;
    this.rgba = new Uint8Array(total * 4);
    this.bendX = new Float32Array(total);
    this.bendZ = new Float32Array(total);
    this.flatten = new Float32Array(total);
    this.persist = new Float32Array(total);
    this.syncRgbaAll();
  }

  /** Clears all bend state and recenters around (wx, wz). */
  reset(wx = 0, wz = 0): void {
    this.bendX.fill(0);
    this.bendZ.fill(0);
    this.flatten.fill(0);
    this.persist.fill(0);
    this.cellOriginX = Math.floor((wx - this.worldSizeM * 0.5) / this.cellSizeM);
    this.cellOriginZ = Math.floor((wz - this.worldSizeM * 0.5) / this.cellSizeM);
    this.originX = this.cellOriginX * this.cellSizeM;
    this.originZ = this.cellOriginZ * this.cellSizeM;
    this.initialized = true;
    this.hasLastPlayer = false;
    this.syncRgbaAll();
    this.dirty = true;
  }

  /**
   * Slides the world-aligned grid to stay centered near (centerX, centerZ) without
   * dragging or snapping existing trails across the landscape.
   */
  recenter(centerX: number, centerZ: number): void {
    const targetCellX = Math.floor((centerX - this.worldSizeM * 0.5) / this.cellSizeM);
    const targetCellZ = Math.floor((centerZ - this.worldSizeM * 0.5) / this.cellSizeM);

    if (!this.initialized) {
      this.reset(centerX, centerZ);
      return;
    }

    const dx = targetCellX - this.cellOriginX;
    const dz = targetCellZ - this.cellOriginZ;
    if (dx === 0 && dz === 0) return;

    const N = this.gridSize;
    if (Math.abs(dx) >= N || Math.abs(dz) >= N) {
      this.reset(centerX, centerZ);
      return;
    }

    // Shift in-place carefully according to sign so surviving world cells copy cleanly
    const xStart = dx > 0 ? 0 : N - 1;
    const xEnd = dx > 0 ? N : -1;
    const xStep = dx > 0 ? 1 : -1;
    const zStart = dz > 0 ? 0 : N - 1;
    const zEnd = dz > 0 ? N : -1;
    const zStep = dz > 0 ? 1 : -1;

    for (let z = zStart; z !== zEnd; z += zStep) {
      const srcZ = z + dz;
      const inZ = srcZ >= 0 && srcZ < N;
      for (let x = xStart; x !== xEnd; x += xStep) {
        const dstIdx = z * N + x;
        const srcX = x + dx;
        if (inZ && srcX >= 0 && srcX < N) {
          const srcIdx = srcZ * N + srcX;
          this.bendX[dstIdx] = this.bendX[srcIdx];
          this.bendZ[dstIdx] = this.bendZ[srcIdx];
          this.flatten[dstIdx] = this.flatten[srcIdx];
          this.persist[dstIdx] = this.persist[srcIdx];
        } else {
          this.bendX[dstIdx] = 0;
          this.bendZ[dstIdx] = 0;
          this.flatten[dstIdx] = 0;
          this.persist[dstIdx] = 0;
        }
      }
    }

    this.cellOriginX = targetCellX;
    this.cellOriginZ = targetCellZ;
    this.originX = this.cellOriginX * this.cellSizeM;
    this.originZ = this.cellOriginZ * this.cellSizeM;
    this.dirty = true;
  }

  /**
   * Exponentially recovers all disturbed grass back toward upright.
   * Lightly brushed grass recovers noticeably faster than heavily crushed grass under logs.
   */
  stepRecovery(dt: number): void {
    if (dt <= 0) return;
    const clampedDt = Math.min(dt, 0.25);
    const total = this.flatten.length;
    let changed = false;

    for (let i = 0; i < total; i++) {
      const f = this.flatten[i];
      if (f <= 0.0005) {
        if (f !== 0 || this.bendX[i] !== 0 || this.bendZ[i] !== 0) {
          this.bendX[i] = 0;
          this.bendZ[i] = 0;
          this.flatten[i] = 0;
          this.persist[i] = 0;
          changed = true;
        }
        continue;
      }

      const p = this.persist[i];
      // Fast recovery (~0.62/s -> ~2.5s) for brushed tips; slow (~0.17/s -> ~8s) for heavy log prints
      const flattenRate = 0.62 * (1 - p) + 0.16 * p;
      const dirRate = flattenRate * 0.72;
      const decayF = Math.exp(-flattenRate * clampedDt);
      const decayD = Math.exp(-dirRate * clampedDt);
      const decayP = Math.exp(-0.28 * clampedDt);

      const nf = f * decayF;
      this.flatten[i] = nf < 0.004 ? 0 : nf;
      if (nf < 0.004) {
        this.bendX[i] = 0;
        this.bendZ[i] = 0;
        this.persist[i] = 0;
      } else {
        this.bendX[i] *= decayD;
        this.bendZ[i] *= decayD;
        this.persist[i] *= decayP;
      }
      changed = true;
    }

    if (changed) this.dirty = true;
  }

  /**
   * Stamps a circular depressor (feet, stones, stools, campfires, dropped items).
   * Combines smoothly with existing deformation without overwriting stronger prints.
   */
  stampCircle(
    cx: number,
    cz: number,
    radiusM: number,
    pushDirX = 0,
    pushDirZ = 0,
    strength = 0.75,
    persistence = 0.25,
    radialOutWeight = 0.85,
  ): void {
    if (radiusM <= 0.02 || strength <= 0.001) return;
    const N = this.gridSize;
    const cs = this.cellSizeM;

    const minX = Math.max(0, Math.floor((cx - radiusM - this.originX) / cs));
    const maxX = Math.min(N - 1, Math.ceil((cx + radiusM - this.originX) / cs));
    const minZ = Math.max(0, Math.floor((cz - radiusM - this.originZ) / cs));
    const maxZ = Math.min(N - 1, Math.ceil((cz + radiusM - this.originZ) / cs));
    if (minX > maxX || minZ > maxZ) return;

    const pLen = Math.hypot(pushDirX, pushDirZ);
    const pdx = pLen > 1e-4 ? pushDirX / pLen : 0;
    const pdz = pLen > 1e-4 ? pushDirZ / pLen : 0;
    const invR = 1 / radiusM;
    let touched = false;

    for (let z = minZ; z <= maxZ; z++) {
      const wz = this.originZ + (z + 0.5) * cs;
      const dz = wz - cz;
      for (let x = minX; x <= maxX; x++) {
        const wx = this.originX + (x + 0.5) * cs;
        const dx = wx - cx;
        const d = Math.hypot(dx, dz);
        if (d >= radiusM) continue;

        const t = 1 - d * invR;
        // Soft smoothstep profile so inner footprint flattens well and edges stay partially upright
        const falloff = t * t * (3 - 2 * t);
        const fStamp = clamp(falloff * strength, 0, 1);

        let dirX = pdx;
        let dirZ = pdz;
        if (d > 1e-4 && radialOutWeight > 0) {
          const rx = dx / d;
          const rz = dz / d;
          dirX = rx * radialOutWeight + pdx * (1 - radialOutWeight * 0.55);
          dirZ = rz * radialOutWeight + pdz * (1 - radialOutWeight * 0.55);
          const dl = Math.hypot(dirX, dirZ);
          if (dl > 1e-4) {
            dirX /= dl;
            dirZ /= dl;
          }
        }

        const idx = z * N + x;
        const prevF = this.flatten[idx];
        // Blend smoothly without hard popping or letting weak stamps erase strong ones
        if (fStamp > prevF) {
          this.flatten[idx] = fStamp;
        } else {
          this.flatten[idx] = Math.min(1, prevF + fStamp * 0.08);
        }
        const blendW = clamp(fStamp / Math.max(0.05, Math.max(prevF, fStamp)), 0, 1) * 0.72;
        const nbx = this.bendX[idx] * (1 - blendW) + dirX * fStamp * blendW;
        const nbz = this.bendZ[idx] * (1 - blendW) + dirZ * fStamp * blendW;
        const nLen = Math.hypot(nbx, nbz);
        if (nLen > 1) {
          this.bendX[idx] = nbx / nLen;
          this.bendZ[idx] = nbz / nLen;
        } else {
          this.bendX[idx] = nbx;
          this.bendZ[idx] = nbz;
        }
        if (persistence * falloff > this.persist[idx]) {
          this.persist[idx] = clamp(persistence * falloff, 0, 1);
        }
        touched = true;
      }
    }

    if (touched) this.dirty = true;
  }

  /**
   * Stamps the player's feet:
   * - Stationary: gently compresses grass right underfoot
   * - Moving: bends grass outward & along movement direction with a recovering wake
   */
  stampPlayer(
    px: number,
    pz: number,
    dt: number,
    grounded: boolean,
  ): void {
    if (!grounded) {
      this.hasLastPlayer = true;
      this.lastPlayerX = px;
      this.lastPlayerZ = pz;
      return;
    }

    let speed = 0;
    if (this.hasLastPlayer && dt > 0.0005) {
      const mx = px - this.lastPlayerX;
      const mz = pz - this.lastPlayerZ;
      const dist = Math.hypot(mx, mz);
      speed = Math.min(12, dist / dt);
      if (dist > 0.015) {
        this.playerDirX = mx / dist;
        this.playerDirZ = mz / dist;
      }
    }
    this.lastPlayerX = px;
    this.lastPlayerZ = pz;
    this.hasLastPlayer = true;

    const movingT = clamp(speed / 4.2, 0, 1);
    const radius = 0.88 + movingT * 0.42;
    const strength = 0.56 + movingT * 0.34;
    const persistence = 0.22 + movingT * 0.16;

    // Push grass away from feet, biasing toward forward travel direction when walking/running
    this.stampCircle(
      px,
      pz,
      radius,
      this.playerDirX * movingT,
      this.playerDirZ * movingT,
      strength,
      persistence,
      0.78 - movingT * 0.26,
    );
  }

  /**
   * Stamps an oriented physical log capsule footprint (endpoints A -> B, radius `radiusM`).
   * - Directly beneath the log: strong compression (grass flattens underneath, never vanishes).
   * - Edge fringe: smooth roll-off so adjacent blades remain partially upright.
   * - When moving/dragged (`vx, vz`): bends blades toward motion direction leaving a recovering trail.
   */
  stampCapsule(
    ax: number,
    az: number,
    bx: number,
    bz: number,
    radiusM: number,
    vx = 0,
    vz = 0,
    strength = 0.92,
    persistence = 0.86,
  ): void {
    const pad = Math.max(0.42, radiusM * 1.45);
    const effectR = radiusM + pad;
    const N = this.gridSize;
    const cs = this.cellSizeM;

    const minX = Math.max(0, Math.floor((Math.min(ax, bx) - effectR - this.originX) / cs));
    const maxX = Math.min(N - 1, Math.ceil((Math.max(ax, bx) + effectR - this.originX) / cs));
    const minZ = Math.max(0, Math.floor((Math.min(az, bz) - effectR - this.originZ) / cs));
    const maxZ = Math.min(N - 1, Math.ceil((Math.max(az, bz) + effectR - this.originZ) / cs));
    if (minX > maxX || minZ > maxZ) return;

    const abx = bx - ax;
    const abz = bz - az;
    const abLenSq = abx * abx + abz * abz;
    const velSpeed = Math.hypot(vx, vz);
    const isMoving = velSpeed > 0.14;
    const mvx = isMoving ? vx / velSpeed : 0;
    const mvz = isMoving ? vz / velSpeed : 0;
    const motionMix = clamp((velSpeed - 0.14) / 2.2, 0, 0.78);
    // Perpendicular fallback along capsule side when grass sits right on the centerline
    const abLen = Math.sqrt(abLenSq);
    const perpX = abLen > 1e-4 ? -abz / abLen : 1;
    const perpZ = abLen > 1e-4 ? abx / abLen : 0;

    let touched = false;

    for (let z = minZ; z <= maxZ; z++) {
      const wz = this.originZ + (z + 0.5) * cs;
      for (let x = minX; x <= maxX; x++) {
        const wx = this.originX + (x + 0.5) * cs;

        // Closest point on segment A->B
        let t = 0;
        if (abLenSq > 1e-6) {
          t = clamp(((wx - ax) * abx + (wz - az) * abz) / abLenSq, 0, 1);
        }
        const cpx = ax + abx * t;
        const cpz = az + abz * t;
        const dx = wx - cpx;
        const dz = wz - cpz;
        const dist = Math.hypot(dx, dz);
        if (dist >= effectR) continue;

        // Full flattening directly underneath the log core, soft fringe outside its radius
        let falloff: number;
        if (dist <= radiusM) {
          falloff = 1.0;
        } else {
          const u = 1.0 - (dist - radiusM) / pad;
          falloff = u * u * (3 - 2 * u);
        }

        const fStamp = clamp(falloff * strength, 0, 1);

        // Sideways push away from log centerline, blended toward drag/roll velocity when moving
        let sx = perpX;
        let sz = perpZ;
        if (dist > 0.04) {
          sx = dx / dist;
          sz = dz / dist;
        }
        const dirX = sx * (1 - motionMix) + mvx * motionMix;
        const dirZ = sz * (1 - motionMix) + mvz * motionMix;
        const dLen = Math.hypot(dirX, dirZ) || 1;
        const ux = dirX / dLen;
        const uz = dirZ / dLen;

        const idx = z * N + x;
        const prevF = this.flatten[idx];
        // Heavy objects always impress their full footprint without erasing deeper existing marks
        this.flatten[idx] = Math.max(prevF, fStamp);

        // Strong footprint dominates bend direction smoothly
        const dirW = falloff >= 0.9 ? 0.85 : clamp(fStamp / Math.max(0.08, Math.max(prevF, fStamp)), 0, 1) * 0.78;
        const nbx = this.bendX[idx] * (1 - dirW) + ux * Math.max(fStamp, prevF * 0.65) * dirW;
        const nbz = this.bendZ[idx] * (1 - dirW) + uz * Math.max(fStamp, prevF * 0.65) * dirW;
        const nLen = Math.hypot(nbx, nbz);
        if (nLen > 1) {
          this.bendX[idx] = nbx / nLen;
          this.bendZ[idx] = nbz / nLen;
        } else {
          this.bendX[idx] = nbx;
          this.bendZ[idx] = nbz;
        }

        // Core under resting log stays strongly persistent (recovers slowly after removal)
        const pVal = persistence * (0.45 + 0.55 * falloff);
        if (pVal > this.persist[idx]) {
          this.persist[idx] = clamp(pVal, 0, 1);
        }
        touched = true;
      }
    }

    if (touched) this.dirty = true;
  }

  /** Bilinear sample at world (wx, wz) for unit tests and gameplay queries. */
  sampleAt(wx: number, wz: number, out: GrassBendSample): boolean {
    const u = (wx - this.originX) / this.cellSizeM - 0.5;
    const v = (wz - this.originZ) / this.cellSizeM - 0.5;
    const N = this.gridSize;
    if (u < 0 || v < 0 || u > N - 1 || v > N - 1) {
      out.dirX = 0;
      out.dirZ = 0;
      out.flatten = 0;
      out.persistence = 0;
      return false;
    }

    const x0 = Math.floor(u);
    const z0 = Math.floor(v);
    const x1 = Math.min(N - 1, x0 + 1);
    const z1 = Math.min(N - 1, z0 + 1);
    const fx = u - x0;
    const fz = v - z0;

    const i00 = z0 * N + x0;
    const i10 = z0 * N + x1;
    const i01 = z1 * N + x0;
    const i11 = z1 * N + x1;

    const bilerp = (arr: Float32Array): number => {
      const a = arr[i00] + (arr[i10] - arr[i00]) * fx;
      const b = arr[i01] + (arr[i11] - arr[i01]) * fx;
      return a + (b - a) * fz;
    };

    out.dirX = bilerp(this.bendX);
    out.dirZ = bilerp(this.bendZ);
    out.flatten = bilerp(this.flatten);
    out.persistence = bilerp(this.persist);
    return true;
  }

  /** Packs working float buffers into the RGBA8 Uint8Array prior to GPU upload. */
  syncRgbaIfDirty(): boolean {
    if (!this.dirty) return false;
    this.syncRgbaAll();
    this.dirty = false;
    return true;
  }

  private syncRgbaAll(): void {
    const total = this.flatten.length;
    const rgba = this.rgba;
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      rgba[o] = Math.round(clamp(this.bendX[i] * 0.5 + 0.5, 0, 1) * 255);
      rgba[o + 1] = Math.round(clamp(this.bendZ[i] * 0.5 + 0.5, 0, 1) * 255);
      rgba[o + 2] = Math.round(clamp(this.flatten[i], 0, 1) * 255);
      rgba[o + 3] = Math.round(clamp(this.persist[i], 0, 1) * 255);
    }
  }
}
