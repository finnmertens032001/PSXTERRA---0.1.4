/**
 * Downloads ONLY height maps (AWS Terrarium) and satellite imagery (strictly as a
 * colour/ground-type template — never displayed). ZERO OSM / Overpass calls.
 * - Fine DEM tiles covering the inner square (configurable `demZoom`, independent of imagery zoom)
 * - Coarse DEM tiles covering ~35x35 km centered on the map (zoom 10) for upstream flow
 * - Satellite imagery tiles covering the inner square (at imagery/chunk `zoom`)
 * - Deduplicated parent-tile fallback when high-res DEM tiles are missing or fail
 * - Optional IndexedDB caching ('dem' store) for real decoded tiles to speed up revisits
 */

import { tileKey, type TileCoord } from '../core/geo';
import { openTileIdb, type SimpleIdbCache } from './cache';
import {
  analyzeDemMosaic,
  createFallbackDemTile,
  fetchDemTile,
  isValidElevation,
  repairDemMosaic,
  sampleDemContinuous,
  sanitizeDemHeightsInPlace,
  validateDemTileData,
} from './elevation';
import { tilesCoveringSquare } from '../terrain/heightfield';
import { COARSE_AREA_SIZE_M, COARSE_DEM_ZOOM } from '../terrain/mapTypes';
import { createBrowserImageDecoder, createFallbackImageryTile, fetchImageryTile } from './imagery';
import type { DemDiagnostics, DemTile, ImageDecoder, RgbaImage } from './types';

export interface DownloadAreaOptions {
  /** Independent elevation tile zoom (defaults to `zoom` when omitted). */
  demZoom?: number;
  /** Minimum fallback parent DEM zoom when high-res tiles fail (defaults to min(COARSE_DEM_ZOOM, demZoom)). */
  minFallbackDemZoom?: number;
  /** Override concurrency batch size for DEM tile requests (default 6). */
  demBatchSize?: number;
  /** Optional injected decoder for tests/offline verification. */
  decoder?: ImageDecoder;
  /** Skip IndexedDB cache (useful in tests or forced refresh). */
  skipCache?: boolean;
  /** Max retries per failed tile fetch (default 2). */
  maxRetries?: number;
}

export interface DownloadedAreaData {
  zoom: number;
  demZoom: number;
  coarseZoom: number;
  coarseSpanM: number;
  demTiles: Array<{ key: string; tile: DemTile }>;
  coarseDemTiles: Array<{ key: string; tile: DemTile }>;
  imageryTiles: Array<{ key: string; image: RgbaImage }>;
  usedFallbackDem: boolean;
  diagnostics: DemDiagnostics;
  coarseDiagnostics: DemDiagnostics;
}

interface CachedDemRecord {
  width: number;
  height: number;
  heights: Float32Array;
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function computeMedianValidElevation(tiles: ReadonlyMap<string, DemTile>): number | undefined {
  const samples: number[] = [];
  for (const t of tiles.values()) {
    if (t.isFallback) continue;
    const step = Math.max(1, Math.floor(t.heights.length / 32));
    for (let i = 0; i < t.heights.length; i += step) {
      const h = t.heights[i];
      if (isValidElevation(h)) samples.push(h);
    }
  }
  if (samples.length === 0) return undefined;
  samples.sort((a, b) => a - b);
  return samples[samples.length >> 1];
}

/**
 * Resamples the exact geographic sub-rectangle of a lower-zoom parent DEM tile
 * into a same-zoom `DemTile` so seam-continuous sampling stays uniform at `target`.
 * Accepts an optional `getParentNeighbor` lookup so parent tile borders interpolate seamlessly.
 */
export function sliceParentDemTile(
  parent: DemTile,
  target: TileCoord,
  getParentNeighbor?: (dx: number, dy: number) => DemTile | undefined,
): DemTile {
  const dz = target.z - parent.z;
  const scale = 1 << dz;
  const relX = target.x - parent.x * scale;
  const relY = target.y - parent.y * scale;
  const w = parent.width;
  const h = parent.height;
  const heights = new Float32Array(w * h);
  let invalidCount = 0;
  for (let py = 0; py < h; py++) {
    const v = (relY + (py + 0.5) / h) / scale;
    const row = py * w;
    for (let px = 0; px < w; px++) {
      const u = (relX + (px + 0.5) / w) / scale;
      const val = sampleDemContinuous(parent, u, v, getParentNeighbor);
      heights[row + px] = val;
      if (!isValidElevation(val)) invalidCount++;
    }
  }
  if (invalidCount > 0) {
    sanitizeDemHeightsInPlace(heights, w, h);
  }
  return {
    key: tileKey(target.z, target.x, target.y),
    x: target.x,
    y: target.y,
    z: target.z,
    width: w,
    height: h,
    heights,
    isFallback: false,
    source: 'parent',
    sourceZoom: parent.sourceZoom ?? parent.z,
    invalidSampleCount: invalidCount,
  };
}

async function fetchDemWithCache(
  tc: TileCoord,
  decoder: ImageDecoder,
  idb: SimpleIdbCache | null,
  signal?: AbortSignal,
  maxRetries = 2,
): Promise<DemTile> {
  const key = tileKey(tc.z, tc.x, tc.y);
  if (idb) {
    const hit = await idb.get<CachedDemRecord>('dem', key);
    if (hit) {
      const val = validateDemTileData(hit.heights, hit.width, hit.height);
      if (val.valid && val.invalidCount <= hit.width * hit.height * 0.5) {
        const heights = hit.heights.slice();
        if (val.invalidCount > 0) {
          sanitizeDemHeightsInPlace(heights, hit.width, hit.height);
        }
        return {
          key,
          x: tc.x,
          y: tc.y,
          z: tc.z,
          width: hit.width,
          height: hit.height,
          heights,
          isFallback: false,
          source: 'cache',
          sourceZoom: tc.z,
          invalidSampleCount: val.invalidCount,
        };
      }
    }
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const dem = await fetchDemTile(tc, decoder, signal);
      if (idb && !dem.isFallback) {
        void idb.put<CachedDemRecord>('dem', key, {
          width: dem.width,
          height: dem.height,
          heights: dem.heights,
        });
      }
      return dem;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      if (attempt < maxRetries) {
        await delayWithAbort(180 * (attempt + 1), signal);
      }
    }
  }
  throw lastErr ?? new Error(`Failed to fetch DEM tile ${key}`);
}

/**
 * Fetches a DEM tile at `tc.z`, falling back to progressively coarser parent tiles
 * down to `minFallbackZoom` if a high-resolution tile is unavailable or fails.
 * If even all parent tiles fail, returns `tile: null` when `deferSyntheticFallback` is true
 * so the caller can reconstruct continuously from neighboring tiles instead of emitting 0 m.
 */
export function fetchDemTileWithFallback(
  tc: TileCoord,
  decoder: ImageDecoder,
  minFallbackZoom: number,
  parentCache: Map<string, Promise<DemTile>>,
  idb: SimpleIdbCache | null,
  signal: AbortSignal | undefined,
  options: {
    maxRetries?: number;
    resolvedParents?: ReadonlyMap<string, DemTile>;
    deferSyntheticFallback: true;
  },
): Promise<{ tile: DemTile; usedFallback: boolean; parentMissing?: false } | { tile: null; usedFallback: true; parentMissing: true }>;
export function fetchDemTileWithFallback(
  tc: TileCoord,
  decoder: ImageDecoder,
  minFallbackZoom: number,
  parentCache: Map<string, Promise<DemTile>>,
  idb?: SimpleIdbCache | null,
  signal?: AbortSignal,
  options?: {
    maxRetries?: number;
    resolvedParents?: ReadonlyMap<string, DemTile>;
    deferSyntheticFallback?: false;
  },
): Promise<{ tile: DemTile; usedFallback: boolean }>;
export async function fetchDemTileWithFallback(
  tc: TileCoord,
  decoder: ImageDecoder,
  minFallbackZoom: number,
  parentCache: Map<string, Promise<DemTile>>,
  idb: SimpleIdbCache | null = null,
  signal?: AbortSignal,
  options?: {
    maxRetries?: number;
    resolvedParents?: ReadonlyMap<string, DemTile>;
    deferSyntheticFallback?: boolean;
  },
): Promise<{ tile: DemTile; usedFallback: boolean; parentMissing?: false } | { tile: null; usedFallback: true; parentMissing: true }> {
  const maxRetries = options?.maxRetries ?? 2;
  try {
    const dem = await fetchDemWithCache(tc, decoder, idb, signal, maxRetries);
    return { tile: dem, usedFallback: false };
  } catch (err) {
    if (signal?.aborted) throw err;
  }

  const floorZ = Math.min(minFallbackZoom, tc.z - 1);
  for (let pz = tc.z - 1; pz >= floorZ && pz >= 0; pz--) {
    const shift = tc.z - pz;
    const pCoord: TileCoord = { z: pz, x: tc.x >> shift, y: tc.y >> shift };
    const pKey = tileKey(pCoord.z, pCoord.x, pCoord.y);
    let pPromise = parentCache.get(pKey);
    if (!pPromise) {
      pPromise = fetchDemWithCache(pCoord, decoder, idb, signal, Math.min(1, maxRetries));
      parentCache.set(pKey, pPromise);
    }
    try {
      const parent = await pPromise;
      const getParentNeighbor = options?.resolvedParents
        ? (dx: number, dy: number) => {
            const maxTiles = Math.pow(2, pz);
            const ny = pCoord.y + dy;
            if (ny < 0 || ny >= maxTiles) return undefined;
            const nx = (((pCoord.x + dx) % maxTiles) + maxTiles) % maxTiles;
            return options.resolvedParents!.get(tileKey(pz, nx, ny));
          }
        : undefined;
      return { tile: sliceParentDemTile(parent, tc, getParentNeighbor), usedFallback: false };
    } catch (err) {
      if (signal?.aborted) throw err;
      parentCache.delete(pKey);
    }
  }

  if (options?.deferSyntheticFallback) {
    return { tile: null, usedFallback: true, parentMissing: true };
  }
  return { tile: createFallbackDemTile(tc, 64, 0), usedFallback: true };
}

function logDiagnosticsIfNeeded(label: string, diag: DemDiagnostics): void {
  const hasNotes =
    diag.degraded || diag.parentFallback > 0 || diag.invalidSamples > 0 || diag.seamJumps.length > 0;
  if (!hasNotes) return;
  const summary =
    `[DEM:${label}] req=${diag.requested} net=${diag.downloaded} cache=${diag.cached} ` +
    `parent=${diag.parentFallback} neighbor=${diag.neighborReconstructed} fallback=${diag.generatedFallback} ` +
    `missing=${diag.missing} invalid=${diag.invalidSamples} ` +
    `range=[${Number.isFinite(diag.minElev) ? diag.minElev.toFixed(1) : 'n/a'}, ` +
    `${Number.isFinite(diag.maxElev) ? diag.maxElev.toFixed(1) : 'n/a'}]m ` +
    `seamJumps=${diag.seamJumps.length}`;
  if (diag.degraded || diag.seamJumps.length > 0) {
    console.warn(summary, diag.seamJumps.length > 0 ? diag.seamJumps : '');
  } else {
    console.debug(summary);
  }
}

export async function downloadSquareArea(
  lat: number,
  lon: number,
  mapSizeKm: number,
  zoom: number,
  onProgress: (frac: number, stage: string) => void,
  signal?: AbortSignal,
  options?: DownloadAreaOptions,
): Promise<DownloadedAreaData> {
  const demZoom = Math.max(zoom, options?.demZoom ?? zoom);
  // Default parent fallback descends all the way to COARSE_DEM_ZOOM (z10), never stopping prematurely at z13.
  const minFallbackZoom = options?.minFallbackDemZoom ?? Math.min(COARSE_DEM_ZOOM, demZoom);
  const sizeM = mapSizeKm * 1000;
  const fineDemTiles = tilesCoveringSquare(lat, lon, sizeM, demZoom);
  const fineImageryTiles =
    demZoom === zoom ? fineDemTiles : tilesCoveringSquare(lat, lon, sizeM, zoom);
  const coarseTiles = tilesCoveringSquare(lat, lon, COARSE_AREA_SIZE_M, COARSE_DEM_ZOOM);
  const decoder = options?.decoder ?? createBrowserImageDecoder();
  const idb = options?.skipCache ? null : await openTileIdb();
  const maxRetries = options?.maxRetries ?? 2;
  const parentCache = new Map<string, Promise<DemTile>>();
  const resolvedParents = new Map<string, DemTile>();

  const coarseMap = new Map<string, DemTile>();
  const fineMap = new Map<string, DemTile>();
  const imageryTiles: Array<{ key: string; image: RgbaImage }> = [];

  const totalSteps = coarseTiles.length + fineDemTiles.length + fineImageryTiles.length;
  let done = 0;
  const demBatchSize = Math.max(1, Math.min(10, options?.demBatchSize ?? 6));
  const imageryBatchSize = 3;
  const coarseFloorZoom = Math.max(6, COARSE_DEM_ZOOM - 3);

  // 1. Coarse ~35x35 km DEM for upstream basin hydrology (also pre-seeds parentCache for fine tiles!)
  for (let i = 0; i < coarseTiles.length; i += demBatchSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = coarseTiles.slice(i, i + demBatchSize);
    await Promise.all(
      slice.map(async (tc) => {
        const key = tileKey(tc.z, tc.x, tc.y);
        const res = await fetchDemTileWithFallback(
          tc,
          decoder,
          coarseFloorZoom,
          parentCache,
          idb,
          signal,
          { maxRetries, resolvedParents, deferSyntheticFallback: true },
        );
        if (res.tile) {
          coarseMap.set(key, res.tile);
          resolvedParents.set(key, res.tile);
          // Reuse successfully fetched coarse z10 tiles directly as parent fallback for fine DEM tiles
          parentCache.set(key, Promise.resolve(res.tile));
        }
        done++;
        onProgress(done / totalSteps, `Downloading basin DEM 35×35km (${coarseMap.size}/${coarseTiles.length})...`);
      }),
    );
  }

  // 2. Fine inner square DEM at independent `demZoom` (parent fallback down to z10 + IDB cache + retry)
  for (let i = 0; i < fineDemTiles.length; i += demBatchSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = fineDemTiles.slice(i, i + demBatchSize);
    await Promise.all(
      slice.map(async (tc) => {
        const key = tileKey(tc.z, tc.x, tc.y);
        const res = await fetchDemTileWithFallback(
          tc,
          decoder,
          minFallbackZoom,
          parentCache,
          idb,
          signal,
          { maxRetries, resolvedParents, deferSyntheticFallback: true },
        );
        if (res.tile) {
          fineMap.set(key, res.tile);
        }
        done++;
        onProgress(done / totalSteps, `Downloading elevation z${demZoom} (${fineMap.size}/${fineDemTiles.length})...`);
      }),
    );
  }

  // Reconstruct any tiles that failed both primary & all parent zooms from neighboring real terrain profiles.
  // Cross-seed median elevation only if an entire mosaic (coarse or fine) came back completely empty.
  const fineMedian = computeMedianValidElevation(fineMap);
  const coarseMedian = computeMedianValidElevation(coarseMap);
  repairDemMosaic(coarseMap, coarseTiles, fineMedian, 64);
  repairDemMosaic(fineMap, fineDemTiles, coarseMedian, 64);

  const demTiles: Array<{ key: string; tile: DemTile }> = [];
  for (const tc of fineDemTiles) {
    const key = tileKey(tc.z, tc.x, tc.y);
    const tile = fineMap.get(key);
    if (tile) demTiles.push({ key, tile });
  }
  const coarseDemTiles: Array<{ key: string; tile: DemTile }> = [];
  for (const tc of coarseTiles) {
    const key = tileKey(tc.z, tc.x, tc.y);
    const tile = coarseMap.get(key);
    if (tile) coarseDemTiles.push({ key, tile });
  }

  // 3. Satellite imagery colour template at chunk/imagery `zoom`
  for (let i = 0; i < fineImageryTiles.length; i += imageryBatchSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = fineImageryTiles.slice(i, i + imageryBatchSize);
    await Promise.all(
      slice.map(async (tc) => {
        const key = tileKey(tc.z, tc.x, tc.y);
        try {
          const img = await fetchImageryTile(tc, decoder, signal);
          imageryTiles.push({ key, image: img });
        } catch (err) {
          if (signal?.aborted) throw err;
          imageryTiles.push({ key, image: createFallbackImageryTile(tc, 128) });
        }
        done++;
        onProgress(done / totalSteps, `Downloading colour template (${imageryTiles.length}/${fineImageryTiles.length})...`);
      }),
    );
  }

  const diagnostics = analyzeDemMosaic(fineMap, fineDemTiles);
  const coarseDiagnostics = analyzeDemMosaic(coarseMap, coarseTiles);
  const usedFallbackDem = diagnostics.degraded || coarseDiagnostics.degraded;

  logDiagnosticsIfNeeded(`z${demZoom}`, diagnostics);
  logDiagnosticsIfNeeded(`coarse-z${COARSE_DEM_ZOOM}`, coarseDiagnostics);

  onProgress(1.0, 'Height maps downloaded');
  return {
    zoom,
    demZoom,
    coarseZoom: COARSE_DEM_ZOOM,
    coarseSpanM: COARSE_AREA_SIZE_M,
    demTiles,
    coarseDemTiles,
    imageryTiles,
    usedFallbackDem,
    diagnostics,
    coarseDiagnostics,
  };
}
