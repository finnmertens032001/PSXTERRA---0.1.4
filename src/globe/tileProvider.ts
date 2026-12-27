/**
 * Shared tile manager for the Earth Globe and Local Terrain Inspector.
 * Reuses existing Esri World Imagery (z/y/x), AWS Terrarium DEM (z/x/y),
 * PriorityFetchQueue, LruCache, openTileIdb, and Bayer 4x4 ordered dithering.
 *
 * Key guarantees:
 * - Bounded in-memory LRU caches (no unbounded memory growth)
 * - Concurrency-limited, deduplicated, priority-sorted, abortable fetch queues
 * - IndexedDB persistence via psx-terrain-cache (sat & dem object stores)
 * - Parent-tile fallback lookups so zero black gaps appear while zooming
 * - Restrained PS1-style color & ordered Bayer 4x4 dithering applied once at load time
 */

import { tileKey, type TileCoord } from '../core/geo';
import { clamp, lerp } from '../core/math';
import { LruCache, openTileIdb, type SimpleIdbCache } from '../data/cache';
import {
  createFallbackDemTile,
  decodeTerrariumRgba,
  sampleDemBilinear,
  terrariumUrl,
} from '../data/elevation';
import { PriorityFetchQueue } from '../data/fetcher';
import {
  createBrowserImageDecoder,
  ESRI_ATTRIBUTION,
  esriImageryUrl,
} from '../data/imagery';
import type { DemTile, ImageDecoder, RgbaImage } from '../data/types';
import { bayerThreshold } from '../style/dither';
import { computeAncestorUvRect, wrapTileX, type TileFallbackUv } from './globeGeo';
import { classifyTopoWaterPixel } from './retroTopoStyle';

export { ESRI_ATTRIBUTION };
export const WATER_ATTRIBUTION = 'Water: Esri World Topo';

export function esriTopoUrl(z: number, x: number, y: number): string {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`;
}

export interface WaterMaskTile {
  width: number;
  height: number;
  /** Compact 0..255 water mask (0 = land, 255 = deep water). */
  mask: Uint8Array;
}

export interface WaterMaskMatch {
  tile: WaterMaskTile;
  match: TileFallbackUv;
  isExact: boolean;
}

export interface ImageryTileMatch {
  image: RgbaImage;
  match: TileFallbackUv;
  isExact: boolean;
}

export interface DemTileMatch {
  tile: DemTile;
  match: TileFallbackUv;
  isExact: boolean;
}

export interface TileProviderStats {
  imageryCached: number;
  demCached: number;
  imageryPending: number;
  demPending: number;
  imageryFailedCount: number;
  demFailedCount: number;
}

const IMAGERY_MAX_CACHE = 220;
const DEM_MAX_CACHE = 220;
const WATER_MAX_CACHE = 240;
const WATER_MASK_SIZE = 128;
const FAIL_COOLDOWN_MS = 12_000;
const IMAGERY_CONCURRENCY = 8;
const DEM_CONCURRENCY = 12;
const WATER_CONCURRENCY = 10;

/**
 * Applies restrained PS1-era visual treatment to satellite imagery ONCE at load time:
 * slight desaturation, soft cool-earth contrast, gentle bit quantization, and faint Bayer 4x4 dither.
 * Preserves oceans, deserts, snow, and forests cleanly without crushing them into an earthy-only palette.
 */
export function applySubtlePsxImageryStyle(src: RgbaImage, strength = 0.35): RgbaImage {
  const w = src.width;
  const h = src.height;
  const dst = new Uint8ClampedArray(src.data.length);
  const srcData = src.data;
  const s = clamp(strength, 0, 1);
  // ~5-6 bits per channel gives gentle retro banding without muddying coastlines
  const levels = 36;
  const ditherSpread = 9.5 * s;
  const desat = 0.16 * s;

  for (let y = 0; y < h; y++) {
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = rowOff + x * 4;
      let r = srcData[i];
      let g = srcData[i + 1];
      let b = srcData[i + 2];
      const a = srcData[i + 3];

      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      r = lerp(r, lum * 0.99, desat);
      g = lerp(g, lum * 1.00, desat);
      b = lerp(b, lum * 1.03, desat);

      // Gentle contrast lift keeping midtones clean under Aqua lighting
      r = clamp((r - 122) * 1.05 + 124, 0, 255);
      g = clamp((g - 122) * 1.05 + 124, 0, 255);
      b = clamp((b - 122) * 1.04 + 126, 0, 255);

      const d = bayerThreshold(x, y) * ditherSpread;
      r = Math.round((clamp(r + d, 0, 255) / 255) * levels) / levels * 255;
      g = Math.round((clamp(g + d, 0, 255) / 255) * levels) / levels * 255;
      b = Math.round((clamp(b + d, 0, 255) / 255) * levels) / levels * 255;

      dst[i] = clamp(Math.round(r), 0, 255);
      dst[i + 1] = clamp(Math.round(g), 0, 255);
      dst[i + 2] = clamp(Math.round(b), 0, 255);
      dst[i + 3] = a;
    }
  }
  return { width: w, height: h, data: dst };
}

/** Downsamples an RGBA image smoothly to `targetSize` for compact globe textures. */
export function downscaleRgba(src: RgbaImage, targetSize: number): RgbaImage {
  if (src.width === targetSize && src.height === targetSize) return src;
  const out = new Uint8ClampedArray(targetSize * targetSize * 4);
  const scaleX = src.width / targetSize;
  const scaleY = src.height / targetSize;
  for (let y = 0; y < targetSize; y++) {
    const y0 = Math.min(src.height - 1, Math.floor(y * scaleY));
    for (let x = 0; x < targetSize; x++) {
      const x0 = Math.min(src.width - 1, Math.floor(x * scaleX));
      const si = (y0 * src.width + x0) * 4;
      const di = (y * targetSize + x) * 4;
      out[di] = src.data[si];
      out[di + 1] = src.data[si + 1];
      out[di + 2] = src.data[si + 2];
      out[di + 3] = src.data[si + 3];
    }
  }
  return { width: targetSize, height: targetSize, data: out };
}

export interface TileProviderOptions {
  imageryMaxCache?: number;
  demMaxCache?: number;
  useIdb?: boolean;
  psxStyleStrength?: number;
  decoder?: ImageDecoder;
}

export class GlobeTileProvider {
  private readonly imageryCache: LruCache<RgbaImage>;
  private readonly demCache: LruCache<DemTile>;
  private readonly waterCache: LruCache<WaterMaskTile>;
  private readonly imageryQueue = new PriorityFetchQueue(IMAGERY_CONCURRENCY);
  private readonly demQueue = new PriorityFetchQueue(DEM_CONCURRENCY);
  private readonly waterQueue = new PriorityFetchQueue(WATER_CONCURRENCY);
  private readonly imageryFailed = new Map<string, number>();
  private readonly demFailed = new Map<string, number>();
  private readonly waterFailed = new Map<string, number>();
  private readonly decoder: ImageDecoder;
  private readonly psxStyleStrength: number;
  private readonly useIdb: boolean;
  private idbPromise: Promise<SimpleIdbCache | null> | null = null;
  private readonly activeImageryKeys = new Set<string>();
  private readonly activeDemKeys = new Set<string>();
  private readonly activeWaterKeys = new Set<string>();
  private disposed = false;

  constructor(opts: TileProviderOptions = {}) {
    this.imageryCache = new LruCache<RgbaImage>(opts.imageryMaxCache ?? IMAGERY_MAX_CACHE);
    this.demCache = new LruCache<DemTile>(opts.demMaxCache ?? DEM_MAX_CACHE);
    this.waterCache = new LruCache<WaterMaskTile>(WATER_MAX_CACHE);
    this.psxStyleStrength = opts.psxStyleStrength ?? 0.35;
    this.useIdb = opts.useIdb ?? true;
    this.decoder = opts.decoder ?? createBrowserImageDecoder();
    if (this.useIdb) {
      // Warm IDB connection eagerly so the very first visible tiles don't stall waiting for open()
      void this.getIdb();
    }
  }

  private getIdb(): Promise<SimpleIdbCache | null> {
    if (!this.useIdb) return Promise.resolve(null);
    if (!this.idbPromise) {
      this.idbPromise = openTileIdb('psx-terrain-cache');
    }
    return this.idbPromise;
  }

  private imageryStoreKey(z: number, x: number, y: number): string {
    return `globe_sat_${tileKey(z, x, y)}`;
  }

  private demStoreKey(z: number, x: number, y: number): string {
    return `globe_dem_${tileKey(z, x, y)}`;
  }

  getCachedImagery(z: number, x: number, y: number): RgbaImage | undefined {
    return this.imageryCache.get(tileKey(z, wrapTileX(x, z), y));
  }

  getCachedDem(z: number, x: number, y: number): DemTile | undefined {
    return this.demCache.get(tileKey(z, wrapTileX(x, z), y));
  }

  /** Zero-mutation cache lookup (safe inside tight compositing/meshing loops). */
  peekImagery(z: number, x: number, y: number): RgbaImage | undefined {
    return this.imageryCache.peek(tileKey(z, wrapTileX(x, z), y));
  }

  /** Zero-mutation DEM cache lookup (safe inside tight meshing loops). */
  peekDem(z: number, x: number, y: number): DemTile | undefined {
    return this.demCache.peek(tileKey(z, wrapTileX(x, z), y));
  }

  /** Zero-mutation water-mask cache lookup. */
  peekWaterMask(z: number, x: number, y: number): WaterMaskTile | undefined {
    return this.waterCache.peek(tileKey(z, wrapTileX(x, z), y));
  }

  /** Zero-mutation water-mask + ancestor fallback lookup. */
  peekWaterMaskWithFallback(z: number, x: number, y: number, minZ = 0): WaterMaskMatch | null {
    const wx = wrapTileX(x, z);
    const exact = this.waterCache.peek(tileKey(z, wx, y));
    if (exact) {
      return {
        tile: exact,
        match: { tile: { z, x: wx, y }, uOffset: 0, vOffset: 0, uvScale: 1 },
        isExact: true,
      };
    }
    for (let az = z - 1; az >= minZ; az--) {
      const uv = computeAncestorUvRect({ z, x: wx, y }, az);
      const anc = this.waterCache.peek(tileKey(az, uv.tile.x, uv.tile.y));
      if (anc) {
        return { tile: anc, match: uv, isExact: false };
      }
    }
    return null;
  }

  /** Zero-mutation imagery + ancestor fallback lookup for precomputed tile LUTs. */
  peekImageryWithFallback(z: number, x: number, y: number, minZ = 0): ImageryTileMatch | null {
    const wx = wrapTileX(x, z);
    const exact = this.imageryCache.peek(tileKey(z, wx, y));
    if (exact) {
      return {
        image: exact,
        match: { tile: { z, x: wx, y }, uOffset: 0, vOffset: 0, uvScale: 1 },
        isExact: true,
      };
    }
    for (let az = z - 1; az >= minZ; az--) {
      const uv = computeAncestorUvRect({ z, x: wx, y }, az);
      const anc = this.imageryCache.peek(tileKey(az, uv.tile.x, uv.tile.y));
      if (anc) {
        return { image: anc, match: uv, isExact: false };
      }
    }
    return null;
  }

  /** Zero-mutation DEM + ancestor fallback lookup for precomputed tile LUTs. */
  peekDemWithFallback(z: number, x: number, y: number, minZ = 0): DemTileMatch | null {
    const wx = wrapTileX(x, z);
    const exact = this.demCache.peek(tileKey(z, wx, y));
    if (exact) {
      return {
        tile: exact,
        match: { tile: { z, x: wx, y }, uOffset: 0, vOffset: 0, uvScale: 1 },
        isExact: true,
      };
    }
    for (let az = z - 1; az >= minZ; az--) {
      const uv = computeAncestorUvRect({ z, x: wx, y }, az);
      const anc = this.demCache.peek(tileKey(az, uv.tile.x, uv.tile.y));
      if (anc) {
        return { tile: anc, match: uv, isExact: false };
      }
    }
    return null;
  }

  /**
   * Returns exact cached imagery tile or nearest lower-zoom cached ancestor with UV sub-rect.
   * Ensures zero blank/black gaps while higher-resolution tiles load.
   */
  getImageryWithFallback(z: number, x: number, y: number, minZ = 0): ImageryTileMatch | null {
    const wx = wrapTileX(x, z);
    const exact = this.imageryCache.get(tileKey(z, wx, y));
    if (exact) {
      return {
        image: exact,
        match: { tile: { z, x: wx, y }, uOffset: 0, vOffset: 0, uvScale: 1 },
        isExact: true,
      };
    }
    for (let az = z - 1; az >= minZ; az--) {
      const uv = computeAncestorUvRect({ z, x: wx, y }, az);
      const anc = this.imageryCache.get(tileKey(az, uv.tile.x, uv.tile.y));
      if (anc) {
        return { image: anc, match: uv, isExact: false };
      }
    }
    return null;
  }

  /**
   * Returns exact cached DEM tile or nearest lower-zoom cached ancestor with UV sub-rect.
   */
  getDemWithFallback(z: number, x: number, y: number, minZ = 0): DemTileMatch | null {
    const wx = wrapTileX(x, z);
    const exact = this.demCache.get(tileKey(z, wx, y));
    if (exact) {
      return {
        tile: exact,
        match: { tile: { z, x: wx, y }, uOffset: 0, vOffset: 0, uvScale: 1 },
        isExact: true,
      };
    }
    for (let az = z - 1; az >= minZ; az--) {
      const uv = computeAncestorUvRect({ z, x: wx, y }, az);
      const anc = this.demCache.get(tileKey(az, uv.tile.x, uv.tile.y));
      if (anc) {
        return { tile: anc, match: uv, isExact: false };
      }
    }
    return null;
  }

  /** Samples elevation (m) at normalized tile coords (u, v) using best cached DEM or ancestor. */
  sampleDemTileWithFallback(z: number, x: number, y: number, u: number, v: number, minZ = 0): number | null {
    const found = this.getDemWithFallback(z, x, y, minZ);
    if (!found) return null;
    const { tile, match } = found;
    const au = clamp(match.uOffset + u * match.uvScale, 0, 1);
    const av = clamp(match.vOffset + v * match.uvScale, 0, 1);
    return sampleDemBilinear(tile, au, av);
  }

  isImageryInCooldown(z: number, x: number, y: number): boolean {
    const key = tileKey(z, wrapTileX(x, z), y);
    const at = this.imageryFailed.get(key);
    if (at === undefined) return false;
    if (Date.now() - at > FAIL_COOLDOWN_MS) {
      this.imageryFailed.delete(key);
      return false;
    }
    return true;
  }

  isDemInCooldown(z: number, x: number, y: number): boolean {
    const key = tileKey(z, wrapTileX(x, z), y);
    const at = this.demFailed.get(key);
    if (at === undefined) return false;
    if (Date.now() - at > FAIL_COOLDOWN_MS) {
      this.demFailed.delete(key);
      return false;
    }
    return true;
  }

  isWaterInCooldown(z: number, x: number, y: number): boolean {
    const key = tileKey(z, wrapTileX(x, z), y);
    const at = this.waterFailed.get(key);
    if (at === undefined) return false;
    if (Date.now() - at > FAIL_COOLDOWN_MS) {
      this.waterFailed.delete(key);
      return false;
    }
    return true;
  }

  isDemInFlight(z: number, x: number, y: number): boolean {
    return this.activeDemKeys.has(tileKey(z, wrapTileX(x, z), y));
  }

  isWaterInFlight(z: number, x: number, y: number): boolean {
    return this.activeWaterKeys.has(tileKey(z, wrapTileX(x, z), y));
  }

  /** Requests an Esri imagery tile via priority queue + LRU + IDB cache. */
  async fetchImagery(tile: TileCoord, priority = 100): Promise<RgbaImage> {
    const wx = wrapTileX(tile.x, tile.z);
    const maxTiles = Math.pow(2, tile.z);
    if (tile.y < 0 || tile.y >= maxTiles) {
      throw new Error(`Imagery tile y out of bounds: ${tile.z}/${wx}/${tile.y}`);
    }
    const key = tileKey(tile.z, wx, tile.y);
    const cached = this.imageryCache.get(key);
    if (cached) return cached;

    if (this.isImageryInCooldown(tile.z, wx, tile.y)) {
      throw new Error(`Imagery tile temporarily unavailable: ${key}`);
    }

    this.activeImageryKeys.add(key);
    try {
      const img = await this.imageryQueue.enqueue<RgbaImage>(
        key,
        priority,
        async (signal) => {
          const idb = this.useIdb ? await this.getIdb() : null;
          if (idb) {
            const stored = await idb.get<RgbaImage>('sat', this.imageryStoreKey(tile.z, wx, tile.y));
            if (stored && stored.width > 0 && stored.height > 0 && stored.data?.length) {
              return stored;
            }
          }
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const raw = await this.decoder.decodeUrl(esriImageryUrl(tile.z, wx, tile.y), signal);
          const styled = this.psxStyleStrength > 0 ? applySubtlePsxImageryStyle(raw, this.psxStyleStrength) : raw;
          if (idb) {
            void idb.put('sat', this.imageryStoreKey(tile.z, wx, tile.y), styled);
          }
          return styled;
        },
        1,
      );
      if (!this.disposed) {
        this.imageryCache.set(key, img);
        this.imageryFailed.delete(key);
      }
      return img;
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      if (!isAbort && !this.disposed) {
        this.imageryFailed.set(key, Date.now());
      }
      throw err;
    } finally {
      this.activeImageryKeys.delete(key);
    }
  }

  /** Requests an AWS Terrarium DEM tile via priority queue + LRU + IDB cache. */
  async fetchDem(tile: TileCoord, priority = 100): Promise<DemTile> {
    const wx = wrapTileX(tile.x, tile.z);
    const maxTiles = Math.pow(2, tile.z);
    if (tile.y < 0 || tile.y >= maxTiles) {
      throw new Error(`DEM tile y out of bounds: ${tile.z}/${wx}/${tile.y}`);
    }
    const key = tileKey(tile.z, wx, tile.y);
    const cached = this.demCache.get(key);
    if (cached) return cached;

    if (this.isDemInCooldown(tile.z, wx, tile.y)) {
      return createFallbackDemTile({ z: tile.z, x: wx, y: tile.y }, 64, 0);
    }

    this.activeDemKeys.add(key);
    try {
      const dem = await this.demQueue.enqueue<DemTile>(
        key,
        priority,
        async (signal) => {
          const idb = this.useIdb ? await this.getIdb() : null;
          if (idb) {
            const stored = await idb.get<DemTile>('dem', this.demStoreKey(tile.z, wx, tile.y));
            if (stored && stored.width > 0 && stored.height > 0 && stored.heights?.length) {
              return stored;
            }
          }
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const raw = await this.decoder.decodeUrl(terrariumUrl(tile.z, wx, tile.y), signal);
          const heights = decodeTerrariumRgba(raw);
          const decoded: DemTile = {
            key,
            z: tile.z,
            x: wx,
            y: tile.y,
            width: raw.width,
            height: raw.height,
            heights,
          };
          if (idb) {
            void idb.put('dem', this.demStoreKey(tile.z, wx, tile.y), decoded);
          }
          return decoded;
        },
        1,
      );
      if (!this.disposed) {
        this.demCache.set(key, dem);
        this.demFailed.delete(key);
      }
      return dem;
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      if (!isAbort && !this.disposed) {
        this.demFailed.set(key, Date.now());
      }
      throw err;
    } finally {
      this.activeDemKeys.delete(key);
    }
  }

  /**
   * Fetches and extracts a compact 128×128 water mask (oceans, lakes, ponds, rivers)
   * from Esri World_Topo_Map via priority queue + LRU cache.
   */
  async fetchWaterMask(tile: TileCoord, priority = 100): Promise<WaterMaskTile> {
    const wx = wrapTileX(tile.x, tile.z);
    const maxTiles = Math.pow(2, tile.z);
    if (tile.y < 0 || tile.y >= maxTiles) {
      throw new Error(`Water mask tile y out of bounds: ${tile.z}/${wx}/${tile.y}`);
    }
    const key = tileKey(tile.z, wx, tile.y);
    const cached = this.waterCache.get(key);
    if (cached) return cached;

    const failedAt = this.waterFailed.get(key);
    if (failedAt !== undefined && Date.now() - failedAt <= FAIL_COOLDOWN_MS) {
      return { width: WATER_MASK_SIZE, height: WATER_MASK_SIZE, mask: new Uint8Array(WATER_MASK_SIZE * WATER_MASK_SIZE) };
    }

    this.activeWaterKeys.add(key);
    try {
      const result = await this.waterQueue.enqueue<WaterMaskTile>(
        key,
        priority,
        async (signal) => {
          const idb = this.useIdb ? await this.getIdb() : null;
          const storeKey = `globe_water_${key}`;
          if (idb) {
            const stored = await idb.get<WaterMaskTile>('sat', storeKey);
            if (stored && stored.width > 0 && stored.height > 0 && stored.mask?.length) {
              return stored;
            }
          }
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const raw = await this.decoder.decodeUrl(esriTopoUrl(tile.z, wx, tile.y), signal);
          const sz = Math.min(WATER_MASK_SIZE, raw.width, raw.height);
          const mask = new Uint8Array(sz * sz);
          const sx = raw.width / sz;
          const sy = raw.height / sz;
          for (let y = 0; y < sz; y++) {
            const y0 = Math.min(raw.height - 1, Math.floor(y * sy));
            const rowOff = y0 * raw.width * 4;
            for (let x = 0; x < sz; x++) {
              const x0 = Math.min(raw.width - 1, Math.floor(x * sx));
              const si = rowOff + x0 * 4;
              const p = classifyTopoWaterPixel(raw.data[si], raw.data[si + 1], raw.data[si + 2]);
              mask[y * sz + x] = Math.round(p * 255);
            }
          }
          const built: WaterMaskTile = { width: sz, height: sz, mask };
          if (idb) {
            void idb.put('sat', storeKey, built);
          }
          return built;
        },
        1,
      );
      if (!this.disposed) {
        this.waterCache.set(key, result);
        this.waterFailed.delete(key);
      }
      return result;
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      if (!isAbort && !this.disposed) {
        this.waterFailed.set(key, Date.now());
      }
      throw err;
    } finally {
      this.activeWaterKeys.delete(key);
    }
  }

  /** Cancels any pending/active imagery requests whose tile keys are NOT in `keepKeys`. */
  pruneImageryRequests(keepKeys: ReadonlySet<string>): void {
    for (const key of [...this.activeImageryKeys]) {
      if (!keepKeys.has(key)) {
        this.imageryQueue.cancel(key);
      }
    }
  }

  /** Cancels any pending/active DEM requests whose tile keys are NOT in `keepKeys`. */
  pruneDemRequests(keepKeys: ReadonlySet<string>): void {
    for (const key of [...this.activeDemKeys]) {
      if (!keepKeys.has(key)) {
        this.demQueue.cancel(key);
      }
    }
  }

  /** Updates priority of an already-queued DEM request when camera focus shifts. */
  updateDemPriority(z: number, x: number, y: number, priority: number): void {
    this.demQueue.updatePriority(tileKey(z, wrapTileX(x, z), y), priority);
  }

  /** Updates priority of an already-queued water-mask request when camera focus shifts. */
  updateWaterPriority(z: number, x: number, y: number, priority: number): void {
    this.waterQueue.updatePriority(tileKey(z, wrapTileX(x, z), y), priority);
  }

  /** Cancels any pending/active water-mask requests whose tile keys are NOT in `keepKeys`. */
  pruneWaterRequests(keepKeys: ReadonlySet<string>): void {
    for (const key of [...this.activeWaterKeys]) {
      if (!keepKeys.has(key)) {
        this.waterQueue.cancel(key);
      }
    }
  }

  /** Cancels all pending/active tile requests (e.g., when switching modes or hiding screen). */
  cancelAllRequests(): void {
    this.imageryQueue.clear();
    this.demQueue.clear();
    this.waterQueue.clear();
    this.activeImageryKeys.clear();
    this.activeDemKeys.clear();
    this.activeWaterKeys.clear();
  }

  getStats(): TileProviderStats {
    return {
      imageryCached: this.imageryCache.size,
      demCached: this.demCache.size,
      imageryPending: this.imageryQueue.pendingCount,
      demPending: this.demQueue.pendingCount,
      imageryFailedCount: this.imageryFailed.size,
      demFailedCount: this.demFailed.size,
    };
  }

  clearCaches(): void {
    this.imageryCache.clear();
    this.demCache.clear();
    this.waterCache.clear();
    this.imageryFailed.clear();
    this.demFailed.clear();
    this.waterFailed.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAllRequests();
    this.clearCaches();
  }
}
