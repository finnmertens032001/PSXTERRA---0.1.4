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
import { sampleDemContinuous } from './elevation';
import { openTileIdb, type SimpleIdbCache } from './cache';
import { tilesCoveringSquare } from '../terrain/heightfield';
import { COARSE_AREA_SIZE_M, COARSE_DEM_ZOOM } from '../terrain/mapTypes';
import { createFallbackDemTile, fetchDemTile } from './elevation';
import { createBrowserImageDecoder, createFallbackImageryTile, fetchImageryTile } from './imagery';
import type { DemTile, ImageDecoder, RgbaImage } from './types';

export interface DownloadAreaOptions {
  /** Independent elevation tile zoom (defaults to `zoom` when omitted). */
  demZoom?: number;
  /** Minimum fallback parent DEM zoom when high-res tiles fail (defaults to min(13, demZoom)). */
  minFallbackDemZoom?: number;
  /** Override concurrency batch size for DEM tile requests (default 6). */
  demBatchSize?: number;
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
}

interface CachedDemRecord {
  width: number;
  height: number;
  heights: Float32Array;
}

/**
 * Resamples the exact geographic sub-rectangle of a lower-zoom parent DEM tile
 * into a same-zoom `DemTile` so seam-continuous sampling stays uniform at `target`.
 */
export function sliceParentDemTile(parent: DemTile, target: TileCoord): DemTile {
  const dz = target.z - parent.z;
  const scale = 1 << dz;
  const relX = target.x - parent.x * scale;
  const relY = target.y - parent.y * scale;
  const w = parent.width;
  const h = parent.height;
  const heights = new Float32Array(w * h);
  for (let py = 0; py < h; py++) {
    const v = (relY + (py + 0.5) / h) / scale;
    const row = py * w;
    for (let px = 0; px < w; px++) {
      const u = (relX + (px + 0.5) / w) / scale;
      heights[row + px] = sampleDemContinuous(parent, u, v);
    }
  }
  return {
    key: tileKey(target.z, target.x, target.y),
    x: target.x,
    y: target.y,
    z: target.z,
    width: w,
    height: h,
    heights,
  };
}

async function fetchDemWithCache(
  tc: TileCoord,
  decoder: ImageDecoder,
  idb: SimpleIdbCache | null,
  signal?: AbortSignal,
): Promise<DemTile> {
  const key = tileKey(tc.z, tc.x, tc.y);
  if (idb) {
    const hit = await idb.get<CachedDemRecord>('dem', key);
    if (hit && hit.heights instanceof Float32Array && hit.width > 0 && hit.height > 0) {
      return {
        key,
        x: tc.x,
        y: tc.y,
        z: tc.z,
        width: hit.width,
        height: hit.height,
        heights: hit.heights.slice(),
      };
    }
  }
  const dem = await fetchDemTile(tc, decoder, signal);
  if (idb && !dem.isFallback) {
    void idb.put<CachedDemRecord>('dem', key, {
      width: dem.width,
      height: dem.height,
      heights: dem.heights,
    });
  }
  return dem;
}

/**
 * Fetches a DEM tile at `tc.z`, falling back to progressively coarser parent tiles
 * down to `minFallbackZoom` if a high-resolution tile is unavailable or fails.
 */
export async function fetchDemTileWithFallback(
  tc: TileCoord,
  decoder: ImageDecoder,
  minFallbackZoom: number,
  parentCache: Map<string, Promise<DemTile>>,
  idb: SimpleIdbCache | null = null,
  signal?: AbortSignal,
): Promise<{ tile: DemTile; usedFallback: boolean }> {
  try {
    const dem = await fetchDemWithCache(tc, decoder, idb, signal);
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
      pPromise = fetchDemWithCache(pCoord, decoder, idb, signal);
      parentCache.set(pKey, pPromise);
    }
    try {
      const parent = await pPromise;
      return { tile: sliceParentDemTile(parent, tc), usedFallback: false };
    } catch (err) {
      if (signal?.aborted) throw err;
      parentCache.delete(pKey);
    }
  }

  return { tile: createFallbackDemTile(tc, 64, 0), usedFallback: true };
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
  const minFallbackZoom = options?.minFallbackDemZoom ?? Math.min(13, demZoom);
  const sizeM = mapSizeKm * 1000;
  const fineDemTiles = tilesCoveringSquare(lat, lon, sizeM, demZoom);
  const fineImageryTiles =
    demZoom === zoom ? fineDemTiles : tilesCoveringSquare(lat, lon, sizeM, zoom);
  const coarseTiles = tilesCoveringSquare(lat, lon, COARSE_AREA_SIZE_M, COARSE_DEM_ZOOM);
  const decoder = createBrowserImageDecoder();
  const idb = await openTileIdb();
  const parentCache = new Map<string, Promise<DemTile>>();

  const demTiles: Array<{ key: string; tile: DemTile }> = [];
  const coarseDemTiles: Array<{ key: string; tile: DemTile }> = [];
  const imageryTiles: Array<{ key: string; image: RgbaImage }> = [];
  let usedFallbackDem = false;

  const totalSteps = coarseTiles.length + fineDemTiles.length + fineImageryTiles.length;
  let done = 0;
  const demBatchSize = Math.max(1, Math.min(10, options?.demBatchSize ?? 6));
  const imageryBatchSize = 3;

  // 1. Coarse ~35x35 km DEM for upstream basin hydrology
  for (let i = 0; i < coarseTiles.length; i += demBatchSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = coarseTiles.slice(i, i + demBatchSize);
    await Promise.all(
      slice.map(async (tc) => {
        const key = tileKey(tc.z, tc.x, tc.y);
        try {
          const dem = await fetchDemWithCache(tc, decoder, idb, signal);
          coarseDemTiles.push({ key, tile: dem });
        } catch (err) {
          if (signal?.aborted) throw err;
          usedFallbackDem = true;
          coarseDemTiles.push({ key, tile: createFallbackDemTile(tc, 64, 0) });
        }
        done++;
        onProgress(done / totalSteps, `Downloading basin DEM 35×35km (${coarseDemTiles.length}/${coarseTiles.length})...`);
      }),
    );
  }

  // 2. Fine inner square DEM at independent `demZoom` (with parent-tile fallback & IDB cache)
  for (let i = 0; i < fineDemTiles.length; i += demBatchSize) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = fineDemTiles.slice(i, i + demBatchSize);
    await Promise.all(
      slice.map(async (tc) => {
        const key = tileKey(tc.z, tc.x, tc.y);
        const res = await fetchDemTileWithFallback(tc, decoder, minFallbackZoom, parentCache, idb, signal);
        if (res.usedFallback) usedFallbackDem = true;
        demTiles.push({ key, tile: res.tile });
        done++;
        onProgress(done / totalSteps, `Downloading elevation z${demZoom} (${demTiles.length}/${fineDemTiles.length})...`);
      }),
    );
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
  };
}
