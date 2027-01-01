/**
 * AWS Terrarium PNG elevation tile client & decoder.
 * Formula: height (m) = R*256 + G + B/256 - 32768
 * ZERO Three.js imports.
 */

import type { TileCoord } from '../core/geo';
import { tileKey } from '../core/geo';
import { clamp, lerp } from '../core/math';
import { fbm2D } from '../core/noise';
import type {
  DemDiagnostics,
  DemSeamJump,
  DemTile,
  DemTileDiagnostic,
  DemTileSource,
  ImageDecoder,
  RgbaImage,
} from './types';

/** Plausible terrestrial/bathymetric bounds used to flag corrupted DEM samples (Challenger Deep is ~-10984 m; nodata is -32768 m). */
export const DEM_MIN_VALID_M = -11500;
export const DEM_MAX_VALID_M = 9500;
/** Shared tile-edge elevation jump (m) above which diagnostics report a seam anomaly. */
export const DEM_MAX_SEAM_JUMP_M = 120;

export function isValidElevation(h: number): boolean {
  return Number.isFinite(h) && h >= DEM_MIN_VALID_M && h <= DEM_MAX_VALID_M;
}

export function terrariumUrl(z: number, x: number, y: number): string {
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
}

export function decodeTerrariumRgbaWithStats(img: RgbaImage): {
  heights: Float32Array;
  invalidCount: number;
} {
  const count = img.width * img.height;
  const heights = new Float32Array(count);
  const d = img.data;
  let invalidCount = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    // Transparent pixels (alpha === 0) decode to -32768 m in Terrarium format and indicate nodata/blank images.
    if (d[o + 3] === 0) {
      heights[i] = NaN;
      invalidCount++;
      continue;
    }
    const h = d[o] * 256 + d[o + 1] + d[o + 2] / 256 - 32768;
    if (!isValidElevation(h)) {
      heights[i] = NaN;
      invalidCount++;
      continue;
    }
    heights[i] = h;
  }
  return { heights, invalidCount };
}

export function decodeTerrariumRgba(img: RgbaImage): Float32Array {
  const { heights, invalidCount } = decodeTerrariumRgbaWithStats(img);
  if (invalidCount > 0) {
    sanitizeDemHeightsInPlace(heights, img.width, img.height);
  }
  return heights;
}

export interface DemTileValidation {
  valid: boolean;
  reason?: string;
  invalidCount: number;
  minElev: number;
  maxElev: number;
}

export function validateDemTileData(
  heights: unknown,
  width: number,
  height: number,
): DemTileValidation {
  if (!(heights instanceof Float32Array)) {
    return { valid: false, reason: 'heights is not Float32Array', invalidCount: 0, minElev: NaN, maxElev: NaN };
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return { valid: false, reason: 'invalid dimensions', invalidCount: 0, minElev: NaN, maxElev: NaN };
  }
  const expected = width * height;
  if (heights.length !== expected) {
    return {
      valid: false,
      reason: `buffer length mismatch (${heights.length} vs ${expected})`,
      invalidCount: 0,
      minElev: NaN,
      maxElev: NaN,
    };
  }
  let invalidCount = 0;
  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let i = 0; i < expected; i++) {
    const h = heights[i];
    if (!isValidElevation(h)) {
      invalidCount++;
    } else {
      if (h < minElev) minElev = h;
      if (h > maxElev) maxElev = h;
    }
  }
  if (invalidCount >= expected) {
    return {
      valid: false,
      reason: 'all elevation samples invalid',
      invalidCount,
      minElev: NaN,
      maxElev: NaN,
    };
  }
  return { valid: true, invalidCount, minElev, maxElev };
}

/**
 * Repairs isolated NaN/invalid cells in-place using iterative 8-neighbor averaging,
 * leaving every valid elevation sample completely untouched.
 * Returns the number of cells that remained unrecoverable (only when the entire grid is invalid).
 */
export function sanitizeDemHeightsInPlace(
  heights: Float32Array,
  width: number,
  height: number,
): number {
  const total = width * height;
  let invalid = 0;
  for (let i = 0; i < total; i++) {
    if (!isValidElevation(heights[i])) {
      heights[i] = NaN;
      invalid++;
    }
  }
  if (invalid === 0) return 0;
  if (invalid === total) return total;

  // Iterative neighbor diffusion fills holes cleanly from their valid perimeter
  const next = new Float32Array(total);
  const maxPasses = Math.max(width, height) * 2;
  for (let pass = 0; pass < maxPasses && invalid > 0; pass++) {
    let filled = 0;
    next.set(heights);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        if (!Number.isNaN(heights[idx])) continue;
        let sum = 0;
        let wSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          const nRow = ny * width;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const v = heights[nRow + nx];
            if (!Number.isNaN(v)) {
              const wt = dx === 0 || dy === 0 ? 1.0 : 0.7071;
              sum += v * wt;
              wSum += wt;
            }
          }
        }
        if (wSum > 0) {
          next[idx] = sum / wSum;
          filled++;
        }
      }
    }
    heights.set(next);
    invalid -= filled;
    if (filled === 0) break;
  }
  return invalid;
}

export type DemNeighborLookup = (dx: number, dy: number) => DemTile | undefined;

/** Bilinear sample over normalized tile UV in [0, 1] (ignores invalid/non-finite corners). */
export function sampleDemBilinear(dem: DemTile, u: number, v: number): number {
  const fx = clamp(u, 0, 1) * (dem.width - 1);
  const fy = clamp(v, 0, 1) * (dem.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(dem.width - 1, x0 + 1);
  const y1 = Math.min(dem.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const h00 = dem.heights[y0 * dem.width + x0];
  const h10 = dem.heights[y0 * dem.width + x1];
  const h01 = dem.heights[y1 * dem.width + x0];
  const h11 = dem.heights[y1 * dem.width + x1];

  return bilerpSafe(h00, h10, h01, h11, tx, ty);
}

/** Pixel-center bilinear sample over normalized tile UV in [0, 1] (matches sampleDemContinuous). */
function sampleDemPixelCenterSafe(dem: DemTile, u: number, v: number): number {
  const fx = clamp(u, 0, 1) * dem.width - 0.5;
  const fy = clamp(v, 0, 1) * dem.height - 0.5;
  const x0 = clamp(Math.floor(fx), 0, dem.width - 1);
  const y0 = clamp(Math.floor(fy), 0, dem.height - 1);
  const x1 = clamp(x0 + 1, 0, dem.width - 1);
  const y1 = clamp(y0 + 1, 0, dem.height - 1);
  const tx = clamp(fx - x0, 0, 1);
  const ty = clamp(fy - y0, 0, 1);

  const h00 = dem.heights[y0 * dem.width + x0];
  const h10 = dem.heights[y0 * dem.width + x1];
  const h01 = dem.heights[y1 * dem.width + x0];
  const h11 = dem.heights[y1 * dem.width + x1];

  return bilerpSafe(h00, h10, h01, h11, tx, ty);
}

function bilerpSafe(
  h00: number,
  h10: number,
  h01: number,
  h11: number,
  tx: number,
  ty: number,
): number {
  const v00 = Number.isFinite(h00);
  const v10 = Number.isFinite(h10);
  const v01 = Number.isFinite(h01);
  const v11 = Number.isFinite(h11);
  if (v00 && v10 && v01 && v11) {
    return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), ty);
  }
  let sum = 0;
  let wSum = 0;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  if (v00) { sum += h00 * w00; wSum += w00; }
  if (v10) { sum += h10 * w10; wSum += w10; }
  if (v01) { sum += h01 * w01; wSum += w01; }
  if (v11) { sum += h11 * w11; wSum += w11; }
  if (wSum > 0) return sum / wSum;
  // Fall back to unweighted mean of any valid corner (e.g. exact corner where bilinear weight is 0)
  let cSum = 0;
  let cCnt = 0;
  if (v00) { cSum += h00; cCnt++; }
  if (v10) { cSum += h10; cCnt++; }
  if (v01) { cSum += h01; cCnt++; }
  if (v11) { cSum += h11; cCnt++; }
  return cCnt > 0 ? cSum / cCnt : NaN;
}

/**
 * Continuous bilinear DEM sample in pixel-center coordinates across neighboring tiles.
 * Supports u/v at and slightly beyond [0, 1] so shared edges and border normals match identically.
 * Safely skips non-finite/invalid samples instead of propagating NaN or silently substituting 0.
 */
export function sampleDemContinuous(
  dem: DemTile,
  u: number,
  v: number,
  getNeighbor?: DemNeighborLookup,
): number {
  const w = dem.width;
  const h = dem.height;
  const fx = u * w - 0.5;
  const fy = v * h - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const tx = fx - x0;
  const ty = fy - y0;

  const sampleFrom = (target: DemTile, lx: number, ly: number): number => {
    if (target.width === w && target.height === h) {
      return target.heights[ly * w + lx];
    }
    const nu = (lx + 0.5) / w;
    const nv = (ly + 0.5) / h;
    return sampleDemPixelCenterSafe(target, nu, nv);
  };

  const readPixel = (gx: number, gy: number): number => {
    if (gx >= 0 && gx < w && gy >= 0 && gy < h) {
      return dem.heights[gy * w + gx];
    }
    const cx = Math.max(0, Math.min(w - 1, gx));
    const cy = Math.max(0, Math.min(h - 1, gy));

    if (getNeighbor) {
      const dx = Math.floor(gx / w);
      const dy = Math.floor(gy / h);
      const lx = gx - dx * w;
      const ly = gy - dy * h;

      if (dx !== 0 && dy !== 0) {
        const diag = getNeighbor(dx, dy);
        if (diag) {
          const val = sampleFrom(diag, lx, ly);
          if (Number.isFinite(val)) return val;
        }
        const nx = getNeighbor(dx, 0);
        const ny = getNeighbor(0, dy);
        const vx = nx ? sampleFrom(nx, lx, cy) : NaN;
        const vy = ny ? sampleFrom(ny, cx, ly) : NaN;
        if (Number.isFinite(vx) && Number.isFinite(vy)) return 0.5 * (vx + vy);
        if (Number.isFinite(vx)) return vx;
        if (Number.isFinite(vy)) return vy;
        return dem.heights[cy * w + cx];
      }

      const nDem = getNeighbor(dx, dy);
      if (nDem) {
        const val = sampleFrom(nDem, lx, ly);
        if (Number.isFinite(val)) return val;
      }
    }

    return dem.heights[cy * w + cx];
  };

  const h00 = readPixel(x0, y0);
  const h10 = readPixel(x1, y0);
  const h01 = readPixel(x0, y1);
  const h11 = readPixel(x1, y1);

  return bilerpSafe(h00, h10, h01, h11, tx, ty);
}

/**
 * Deterministic placeholder DEM used ONLY when no real elevation data or neighbor exists at all.
 * Flat at `baseElevationM` with a few metres of gentle undulation.
 * Always marked `isFallback: true` and `source: 'fallback'`.
 */
export function createFallbackDemTile(tile: TileCoord, size = 64, baseElevationM = 0): DemTile {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const wx = tile.x + (x + 0.5) / size;
      const wy = tile.y + (y + 0.5) / size;
      const undulation = fbm2D(wx * 6.5, wy * 6.5, 3, 9191) - 0.5;
      heights[y * size + x] = baseElevationM + undulation * 6;
    }
  }
  return {
    key: tileKey(tile.z, tile.x, tile.y),
    x: tile.x,
    y: tile.y,
    z: tile.z,
    width: size,
    height: size,
    heights,
    isFallback: true,
    source: 'fallback',
    sourceZoom: tile.z,
    invalidSampleCount: 0,
  };
}

/**
 * Reconstructs a missing DEM tile continuously from available neighboring tiles in the mosaic.
 * Uses exact shared-edge boundary values from adjacent tiles (matching edge slope & profile)
 * combined with harmonic (Laplace) relaxation so the reconstructed surface transitions smoothly
 * without vertical cliffs or flat-average patches.
 *
 * Returns `null` if no valid neighboring/reference tile exists anywhere in `validTiles`.
 */
export function reconstructDemTileFromNeighbors(
  target: TileCoord,
  validTiles: ReadonlyMap<string, DemTile>,
  size = 64,
): DemTile | null {
  const maxTiles = Math.pow(2, target.z);
  const getAt = (tx: number, ty: number): DemTile | undefined => {
    if (ty < 0 || ty >= maxTiles) return undefined;
    const wx = ((tx % maxTiles) + maxTiles) % maxTiles;
    return validTiles.get(tileKey(target.z, wx, ty));
  };

  // Sample an edge pixel at normalized offset t in [0,1] from an adjacent tile at (dx,dy)
  const sampleEdgeValue = (tile: DemTile, side: 'W' | 'E' | 'N' | 'S', t: number): number => {
    if (side === 'W') return sampleDemPixelCenterSafe(tile, 0, t);
    if (side === 'E') return sampleDemPixelCenterSafe(tile, 1, t);
    if (side === 'N') return sampleDemPixelCenterSafe(tile, t, 0);
    return sampleDemPixelCenterSafe(tile, t, 1);
  };

  const nTile = getAt(target.x, target.y - 1);
  const sTile = getAt(target.x, target.y + 1);
  const wTile = getAt(target.x - 1, target.y);
  const eTile = getAt(target.x + 1, target.y);

  // Gather boundary constraints (pixel positions pinned along sides backed by real neighbor tiles)
  const heights = new Float32Array(size * size);
  const fixed = new Uint8Array(size * size);
  let hasAnyEdge = false;

  if (nTile) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = sampleEdgeValue(nTile, 'S', u);
      if (isValidElevation(v)) {
        heights[x] = v;
        fixed[x] = 1;
        hasAnyEdge = true;
      }
    }
  }
  if (sTile) {
    const row = (size - 1) * size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = sampleEdgeValue(sTile, 'N', u);
      if (isValidElevation(v)) {
        heights[row + x] = v;
        fixed[row + x] = 1;
        hasAnyEdge = true;
      }
    }
  }
  if (wTile) {
    for (let y = 0; y < size; y++) {
      const tv = (y + 0.5) / size;
      const v = sampleEdgeValue(wTile, 'E', tv);
      if (isValidElevation(v)) {
        const idx = y * size;
        heights[idx] = fixed[idx] ? 0.5 * (heights[idx] + v) : v;
        fixed[idx] = 1;
        hasAnyEdge = true;
      }
    }
  }
  if (eTile) {
    for (let y = 0; y < size; y++) {
      const tv = (y + 0.5) / size;
      const v = sampleEdgeValue(eTile, 'W', tv);
      if (isValidElevation(v)) {
        const idx = y * size + (size - 1);
        heights[idx] = fixed[idx] ? 0.5 * (heights[idx] + v) : v;
        fixed[idx] = 1;
        hasAnyEdge = true;
      }
    }
  }

  // Fallback to nearest boundary samples from any same-zoom tile in validTiles if no 4-connected neighbor exists
  if (!hasAnyEdge) {
    const candidates: Array<{ tile: DemTile; cx: number; cy: number }> = [];
    for (const t of validTiles.values()) {
      if (t.z !== target.z || t.isFallback) continue;
      candidates.push({ tile: t, cx: t.x + 0.5, cy: t.y + 0.5 });
    }
    if (candidates.length === 0) {
      for (const t of validTiles.values()) {
        if (t.z !== target.z) continue;
        candidates.push({ tile: t, cx: t.x + 0.5, cy: t.y + 0.5 });
      }
    }
    if (candidates.length === 0) return null;

    // Inverse-distance weighting to closest boundary points preserves broad surrounding gradient (never flat average)
    for (let y = 0; y < size; y++) {
      const gy = target.y + (y + 0.5) / size;
      for (let x = 0; x < size; x++) {
        const gx = target.x + (x + 0.5) / size;
        let wSum = 0;
        let hSum = 0;
        for (let i = 0; i < candidates.length; i++) {
          const c = candidates[i];
          const clampedX = clamp(gx, c.tile.x, c.tile.x + 1);
          const clampedY = clamp(gy, c.tile.y, c.tile.y + 1);
          const u = clamp(clampedX - c.tile.x, 0, 1);
          const v = clamp(clampedY - c.tile.y, 0, 1);
          const hVal = sampleDemPixelCenterSafe(c.tile, u, v);
          if (!isValidElevation(hVal)) continue;
          const d2 = (gx - clampedX) * (gx - clampedX) + (gy - clampedY) * (gy - clampedY);
          const wt = 1 / Math.max(1e-4, d2);
          hSum += hVal * wt;
          wSum += wt;
        }
        heights[y * size + x] = wSum > 0 ? hSum / wSum : NaN;
      }
    }
    sanitizeDemHeightsInPlace(heights, size, size);
    return {
      key: tileKey(target.z, target.x, target.y),
      x: target.x,
      y: target.y,
      z: target.z,
      width: size,
      height: size,
      heights,
      isFallback: true,
      source: 'neighbor',
      sourceZoom: target.z,
      invalidSampleCount: 0,
    };
  }

  // Initialize free cells via inverse-distance weighting from pinned boundary pixels
  const edgePts: Array<{ x: number; y: number; h: number }> = [];
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      if (fixed[row + x]) {
        edgePts.push({ x, y, h: heights[row + x] });
      }
    }
  }
  const stride = Math.max(1, Math.floor(edgePts.length / 64));
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      if (fixed[row + x]) continue;
      let wSum = 0;
      let hSum = 0;
      for (let i = 0; i < edgePts.length; i += stride) {
        const p = edgePts[i];
        const dx = x - p.x;
        const dy = y - p.y;
        const wt = 1 / Math.max(0.25, dx * dx + dy * dy);
        hSum += p.h * wt;
        wSum += wt;
      }
      heights[row + x] = wSum > 0 ? hSum / wSum : edgePts[0].h;
    }
  }

  // Harmonic (Gauss-Seidel Laplace) relaxation creates a smooth minimal-energy membrane matching all edges
  const iters = size <= 64 ? 48 : 32;
  for (let it = 0; it < iters; it++) {
    for (let y = 0; y < size; y++) {
      const row = y * size;
      for (let x = 0; x < size; x++) {
        const idx = row + x;
        if (fixed[idx]) continue;
        let sum = 0;
        let cnt = 0;
        if (x > 0) { sum += heights[idx - 1]; cnt++; }
        if (x < size - 1) { sum += heights[idx + 1]; cnt++; }
        if (y > 0) { sum += heights[idx - size]; cnt++; }
        if (y < size - 1) { sum += heights[idx + size]; cnt++; }
        if (cnt > 0) heights[idx] = sum / cnt;
      }
    }
  }

  return {
    key: tileKey(target.z, target.x, target.y),
    x: target.x,
    y: target.y,
    z: target.z,
    width: size,
    height: size,
    heights,
    isFallback: true,
    source: 'neighbor',
    sourceZoom: target.z,
    invalidSampleCount: 0,
  };
}

/**
 * Reconstructs any missing coordinates in `requiredCoords` iteratively (starting with tiles
 * that have the most valid 4-connected neighbors) using neighboring terrain profiles.
 */
export function repairDemMosaic(
  tiles: Map<string, DemTile>,
  requiredCoords: ReadonlyArray<TileCoord>,
  fallbackBaseElevM?: number,
  size = 64,
): { reconstructedCount: number; fallbackCount: number } {
  const missing: TileCoord[] = [];
  for (const tc of requiredCoords) {
    const key = tileKey(tc.z, tc.x, tc.y);
    if (!tiles.has(key)) missing.push(tc);
  }
  if (missing.length === 0) return { reconstructedCount: 0, fallbackCount: 0 };

  let reconstructedCount = 0;
  let fallbackCount = 0;
  const remaining = missing.slice();

  while (remaining.length > 0) {
    // Pick missing tile with the most already-valid cardinal neighbors so reconstruction marches inward seamlessly
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < remaining.length; i++) {
      const tc = remaining[i];
      let score = 0;
      if (tiles.has(tileKey(tc.z, tc.x - 1, tc.y))) score++;
      if (tiles.has(tileKey(tc.z, tc.x + 1, tc.y))) score++;
      if (tiles.has(tileKey(tc.z, tc.x, tc.y - 1))) score++;
      if (tiles.has(tileKey(tc.z, tc.x, tc.y + 1))) score++;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    const tc = remaining.splice(bestIdx, 1)[0];
    const rec = reconstructDemTileFromNeighbors(tc, tiles, size);
    if (rec) {
      tiles.set(rec.key, rec);
      reconstructedCount++;
    } else if (fallbackBaseElevM !== undefined && Number.isFinite(fallbackBaseElevM)) {
      const fb = createFallbackDemTile(tc, size, fallbackBaseElevM);
      tiles.set(fb.key, fb);
      fallbackCount++;
    } else {
      // No valid reference exists anywhere in the mosaic or caller; leave missing and report degraded
      break;
    }
  }

  return { reconstructedCount, fallbackCount };
}

/**
 * Inspects a DEM tile mosaic and computes structured diagnostics covering provenance,
 * invalid sample counts, per-tile elevation bounds, and unexpected neighbor seam jumps.
 */
export function analyzeDemMosaic(
  tiles: ReadonlyMap<string, DemTile>,
  requestedCoords: ReadonlyArray<TileCoord>,
  seamJumpThresholdM = DEM_MAX_SEAM_JUMP_M,
): DemDiagnostics {
  let downloaded = 0;
  let cached = 0;
  let parentFallback = 0;
  let neighborReconstructed = 0;
  let generatedFallback = 0;
  let missing = 0;
  let invalidSamples = 0;
  let globalMin = Infinity;
  let globalMax = -Infinity;
  const tileDiags: DemTileDiagnostic[] = [];

  for (const tc of requestedCoords) {
    const key = tileKey(tc.z, tc.x, tc.y);
    const tile = tiles.get(key);
    if (!tile) {
      missing++;
      continue;
    }
    const src: DemTileSource = tile.source ?? (tile.isFallback ? 'fallback' : 'network');
    if (src === 'network') downloaded++;
    else if (src === 'cache') cached++;
    else if (src === 'parent') parentFallback++;
    else if (src === 'neighbor') neighborReconstructed++;
    else generatedFallback++;

    const val = validateDemTileData(tile.heights, tile.width, tile.height);
    const inv = val.invalidCount + (tile.invalidSampleCount ?? 0);
    invalidSamples += inv;
    if (Number.isFinite(val.minElev) && val.minElev < globalMin) globalMin = val.minElev;
    if (Number.isFinite(val.maxElev) && val.maxElev > globalMax) globalMax = val.maxElev;

    tileDiags.push({
      key,
      z: tile.z,
      x: tile.x,
      y: tile.y,
      source: src,
      sourceZoom: tile.sourceZoom ?? tile.z,
      minElev: val.minElev,
      maxElev: val.maxElev,
      invalidCount: inv,
    });
  }

  // Check shared N/S and E/W borders for abrupt elevation jumps indicative of seams/cliffs
  const seamJumps: DemSeamJump[] = [];
  const sampleCount = 16;
  for (const t of tiles.values()) {
    const east = tiles.get(tileKey(t.z, t.x + 1, t.y));
    if (east) {
      let maxJump = 0;
      let sumJump = 0;
      for (let i = 0; i < sampleCount; i++) {
        const v = (i + 0.5) / sampleCount;
        const a = sampleDemPixelCenterSafe(t, 1, v);
        const b = sampleDemPixelCenterSafe(east, 0, v);
        if (isValidElevation(a) && isValidElevation(b)) {
          const d = Math.abs(a - b);
          if (d > maxJump) maxJump = d;
          sumJump += d;
        }
      }
      if (maxJump > seamJumpThresholdM) {
        seamJumps.push({
          fromKey: t.key,
          toKey: east.key,
          axis: 'x',
          maxJumpM: maxJump,
          meanJumpM: sumJump / sampleCount,
        });
      }
    }
    const south = tiles.get(tileKey(t.z, t.x, t.y + 1));
    if (south) {
      let maxJump = 0;
      let sumJump = 0;
      for (let i = 0; i < sampleCount; i++) {
        const u = (i + 0.5) / sampleCount;
        const a = sampleDemPixelCenterSafe(t, u, 1);
        const b = sampleDemPixelCenterSafe(south, u, 0);
        if (isValidElevation(a) && isValidElevation(b)) {
          const d = Math.abs(a - b);
          if (d > maxJump) maxJump = d;
          sumJump += d;
        }
      }
      if (maxJump > seamJumpThresholdM) {
        seamJumps.push({
          fromKey: t.key,
          toKey: south.key,
          axis: 'y',
          maxJumpM: maxJump,
          meanJumpM: sumJump / sampleCount,
        });
      }
    }
  }

  const degraded = missing > 0 || generatedFallback > 0 || neighborReconstructed > 0;
  return {
    requested: requestedCoords.length,
    downloaded,
    cached,
    parentFallback,
    neighborReconstructed,
    generatedFallback,
    missing,
    invalidSamples,
    degraded,
    minElev: Number.isFinite(globalMin) ? globalMin : NaN,
    maxElev: Number.isFinite(globalMax) ? globalMax : NaN,
    tiles: tileDiags,
    seamJumps,
  };
}

export async function fetchDemTile(
  tile: TileCoord,
  decoder: ImageDecoder,
  signal?: AbortSignal,
): Promise<DemTile> {
  const key = tileKey(tile.z, tile.x, tile.y);
  const url = terrariumUrl(tile.z, tile.x, tile.y);
  const img = await decoder.decodeUrl(url, signal);
  if (!img || img.width <= 0 || img.height <= 0 || img.data.length < img.width * img.height * 4) {
    throw new Error(`Invalid DEM image dimensions for ${key}`);
  }
  const { heights, invalidCount } = decodeTerrariumRgbaWithStats(img);
  const total = img.width * img.height;
  // Reject blank/corrupt tiles that are mostly invalid (e.g. transparent nodata PNGs)
  if (invalidCount === total || invalidCount > total * 0.5) {
    throw new Error(`Corrupt/nodata DEM tile ${key} (${invalidCount}/${total} invalid samples)`);
  }
  if (invalidCount > 0) {
    sanitizeDemHeightsInPlace(heights, img.width, img.height);
  }
  return {
    key,
    x: tile.x,
    y: tile.y,
    z: tile.z,
    width: img.width,
    height: img.height,
    heights,
    isFallback: false,
    source: 'network',
    sourceZoom: tile.z,
    invalidSampleCount: invalidCount,
  };
}
