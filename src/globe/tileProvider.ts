/**
 * Cached, deduplicated, priority-scheduled tile provider for the 3D Earth Globe
 * and local terrain inspector: Esri World Imagery, AWS Terrarium DEM, and Esri
 * World_Topo_Map-derived inland water masks.
 * Reuses existing data/cache/geo/style helpers.
 */

import { tileKey, type TileCoord } from '../core/geo';
import { clamp, lerp } from '../core/math';
import { LruCache, openTileIdb, type SimpleIdbCache } from '../data/cache';
import {
  decodeTerrariumRgba,
  sampleDemBilinear,
  sanitizeDemHeightsInPlace,
  terrariumUrl,
  validateDemTileData,
} from '../data/elevation';
import { createBrowserImageDecoder, esriImageryUrl } from '../data/imagery';
import type { DemTile, ImageDecoder, RgbaImage } from '../data/types';
import { bayerThreshold } from '../style/dither';
import { computeAncestorUvRect, wrapTileX, type TileFallbackUv } from './globeGeo';
import { classifyTopoWaterPixel } from './retroTopoStyle';

export const WATER_ATTRIBUTION = 'Water: Esri World Topo Map';

export interface WaterMaskTile {
  key: string;
  z: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Water probability quantized to [0..255]. */
  mask: Uint8Array;
}

export interface TileFallbackResult<T> {
  tile: T;
  match: TileFallbackUv;
  isExact: boolean;
}

export interface GlobeTileProviderOptions {
  useIdb?: boolean;
  psxStyleStrength?: number;
  decoder?: ImageDecoder;
  maxImagery?: number;
  maxDem?: number;
  maxWater?: number;
  maxConcurrent?: number;
  failureCooldownMs?: number;
}

interface PendingEntry<T> {
  key: string;
  kind: 'sat' | 'dem' | 'water';
  priority: number;
  controller: AbortController;
  started: boolean;
  aborted: boolean;
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  run: () => void;
}

function esriWorldTopoUrl(z: number, x: number, y: number): string {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`;
}

/**
 * Applies a subtle ordered Bayer 4×4 dither and gentle color quantization to
 * satellite imagery while preserving dimensions, alpha, and natural hues.
 */
export function applySubtlePsxImageryStyle(src: RgbaImage, strength = 0.35): RgbaImage {
  const s = clamp(strength, 0, 1);
  if (s <= 0) {
    return {
      width: src.width,
      height: src.height,
      data: new Uint8ClampedArray(src.data),
    };
  }
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(data.length);
  const levels = Math.max(8, Math.round(lerp(48, 16, s)));
  const ditherAmp = lerp(0, 14, s);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const i = (rowOff + x) * 4;
      const d = bayerThreshold(x, y) * ditherAmp;
      for (let c = 0; c < 3; c++) {
        const orig = data[i + c];
        const quant = Math.round((clamp(orig + d, 0, 255) / 255) * levels) * (255 / levels);
        out[i + c] = clamp(Math.round(lerp(orig, quant, s)), 0, 255);
      }
      out[i + 3] = data[i + 3];
    }
  }

  return { width, height, data: out };
}

function extractWaterMaskTile(tile: TileCoord, img: RgbaImage): WaterMaskTile {
  const count = img.width * img.height;
  const mask = new Uint8Array(count);
  const d = img.data;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const p = classifyTopoWaterPixel(d[o], d[o + 1], d[o + 2]);
    mask[i] = clamp(Math.round(p * 255), 0, 255);
  }
  return {
    key: tileKey(tile.z, tile.x, tile.y),
    z: tile.z,
    x: tile.x,
    y: tile.y,
    width: img.width,
    height: img.height,
    mask,
  };
}

function exactUv(tile: TileCoord): TileFallbackUv {
  return { tile, uOffset: 0, vOffset: 0, uvScale: 1 };
}

export class GlobeTileProvider {
  private readonly decoder: ImageDecoder;
  private readonly psxStyleStrength: number;
  private readonly maxConcurrent: number;
  private readonly failureCooldownMs: number;
  private readonly imageryCache: LruCache<RgbaImage>;
  private readonly demCache: LruCache<DemTile>;
  private readonly waterCache: LruCache<WaterMaskTile>;

  private readonly pendingSat = new Map<string, PendingEntry<RgbaImage>>();
  private readonly pendingDem = new Map<string, PendingEntry<DemTile>>();
  private readonly pendingWater = new Map<string, PendingEntry<WaterMaskTile>>();
  private readonly queue: Array<PendingEntry<any>> = [];
  private activeCount = 0;

  private readonly demCooldown = new Map<string, number>();
  private readonly waterCooldown = new Map<string, number>();

  private idbPromise: Promise<SimpleIdbCache | null> | null = null;
  private disposed = false;

  constructor(opts: GlobeTileProviderOptions = {}) {
    this.decoder = opts.decoder ?? createBrowserImageDecoder();
    this.psxStyleStrength = clamp(opts.psxStyleStrength ?? 0.35, 0, 1);
    this.maxConcurrent = Math.max(1, opts.maxConcurrent ?? 6);
    this.failureCooldownMs = Math.max(0, opts.failureCooldownMs ?? 12_000);

    this.imageryCache = new LruCache<RgbaImage>(opts.maxImagery ?? 220);
    this.demCache = new LruCache<DemTile>(opts.maxDem ?? 260);
    this.waterCache = new LruCache<WaterMaskTile>(opts.maxWater ?? 260);

    if (opts.useIdb !== false) {
      this.idbPromise = openTileIdb('psx-globe-tiles');
    }
  }

  private normalizeTile(tile: TileCoord): TileCoord {
    return { z: tile.z, x: wrapTileX(tile.x, tile.z), y: tile.y };
  }

  private enqueue<T>(
    map: Map<string, PendingEntry<T>>,
    kind: 'sat' | 'dem' | 'water',
    tile: TileCoord,
    priority: number,
    loader: (signal: AbortSignal) => Promise<T>,
    onSuccess: (value: T) => void,
    onError: () => void,
  ): Promise<T> {
    const norm = this.normalizeTile(tile);
    const key = tileKey(norm.z, norm.x, norm.y);
    const existing = map.get(key);
    if (existing) {
      if (priority < existing.priority) {
        existing.priority = priority;
      }
      return existing.promise;
    }

    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    const controller = new AbortController();
    const entry: PendingEntry<T> = {
      key,
      kind,
      priority,
      controller,
      started: false,
      aborted: false,
      promise,
      resolve,
      reject,
      run: () => {
        if (entry.aborted || this.disposed) {
          map.delete(key);
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        entry.started = true;
        this.activeCount++;
        loader(controller.signal)
          .then((val) => {
            map.delete(key);
            if (entry.aborted || this.disposed) {
              reject(new DOMException('Aborted', 'AbortError'));
              return;
            }
            onSuccess(val);
            resolve(val);
          })
          .catch((err) => {
            map.delete(key);
            const isAbort =
              entry.aborted ||
              controller.signal.aborted ||
              (err instanceof DOMException && err.name === 'AbortError');
            if (!isAbort) onError();
            reject(err);
          })
          .finally(() => {
            this.activeCount = Math.max(0, this.activeCount - 1);
            this.pumpQueue();
          });
      },
    };

    map.set(key, entry);
    this.queue.push(entry);
    this.pumpQueue();
    return promise;
  }

  private pumpQueue(): void {
    if (this.disposed) return;
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      let bestIdx = 0;
      for (let i = 1; i < this.queue.length; i++) {
        if (this.queue[i].priority < this.queue[bestIdx].priority) {
          bestIdx = i;
        }
      }
      const [next] = this.queue.splice(bestIdx, 1);
      if (next.aborted) continue;
      next.run();
    }
  }

  private abortEntry<T>(map: Map<string, PendingEntry<T>>, key: string): void {
    const entry = map.get(key);
    if (!entry) return;
    entry.aborted = true;
    map.delete(key);
    const qIdx = this.queue.indexOf(entry);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
    }
    entry.controller.abort();
    if (!entry.started) {
      entry.reject(new DOMException('Aborted', 'AbortError'));
    }
  }

  private pruneMap<T>(map: Map<string, PendingEntry<T>>, keepKeys: ReadonlySet<string>): void {
    const toAbort: string[] = [];
    for (const key of map.keys()) {
      if (!keepKeys.has(key)) toAbort.push(key);
    }
    for (const key of toAbort) {
      this.abortEntry(map, key);
    }
  }

  async fetchImagery(tile: TileCoord, priority = 10): Promise<RgbaImage> {
    if (this.disposed) throw new DOMException('Aborted', 'AbortError');
    const norm = this.normalizeTile(tile);
    const key = tileKey(norm.z, norm.x, norm.y);
    const cached = this.imageryCache.get(key);
    if (cached) return cached;

    return this.enqueue(
      this.pendingSat,
      'sat',
      norm,
      priority,
      async (signal) => {
        if (this.idbPromise) {
          const idb = await this.idbPromise;
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const hit = await idb?.get<RgbaImage>('sat', key);
          if (hit && hit.width > 0 && hit.height > 0) return hit;
        }
        const raw = await this.decoder.decodeUrl(esriImageryUrl(norm.z, norm.x, norm.y), signal);
        const styled = this.psxStyleStrength > 0 ? applySubtlePsxImageryStyle(raw, this.psxStyleStrength) : raw;
        if (this.idbPromise) {
          void this.idbPromise.then((idb) => idb?.put('sat', key, styled));
        }
        return styled;
      },
      (img) => this.imageryCache.set(key, img),
      () => {},
    );
  }

  async fetchDem(tile: TileCoord, priority = 10): Promise<DemTile> {
    if (this.disposed) throw new DOMException('Aborted', 'AbortError');
    const norm = this.normalizeTile(tile);
    const key = tileKey(norm.z, norm.x, norm.y);
    const cached = this.demCache.get(key);
    if (cached) return cached;

    return this.enqueue(
      this.pendingDem,
      'dem',
      norm,
      priority,
      async (signal) => {
        if (this.idbPromise) {
          const idb = await this.idbPromise;
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const hit = await idb?.get<DemTile>('dem', key);
          if (hit) {
            const val = validateDemTileData(hit.heights, hit.width, hit.height);
            if (val.valid) {
              if (val.invalidCount > 0) {
                sanitizeDemHeightsInPlace(hit.heights, hit.width, hit.height);
              }
              return hit;
            }
          }
        }
        const img = await this.decoder.decodeUrl(terrariumUrl(norm.z, norm.x, norm.y), signal);
        const heights = decodeTerrariumRgba(img);
        const val = validateDemTileData(heights, img.width, img.height);
        if (!val.valid) {
          throw new Error(`Invalid/nodata DEM tile ${key}: ${val.reason ?? 'unknown'}`);
        }
        const dem: DemTile = {
          key,
          z: norm.z,
          x: norm.x,
          y: norm.y,
          width: img.width,
          height: img.height,
          heights,
        };
        if (this.idbPromise) {
          void this.idbPromise.then((idb) => idb?.put('dem', key, dem));
        }
        return dem;
      },
      (dem) => {
        this.demCooldown.delete(key);
        this.demCache.set(key, dem);
      },
      () => {
        this.demCooldown.set(key, performance.now() + this.failureCooldownMs);
      },
    );
  }

  async fetchWaterMask(tile: TileCoord, priority = 12): Promise<WaterMaskTile> {
    if (this.disposed) throw new DOMException('Aborted', 'AbortError');
    const norm = this.normalizeTile(tile);
    const key = tileKey(norm.z, norm.x, norm.y);
    const cached = this.waterCache.get(key);
    if (cached) return cached;

    return this.enqueue(
      this.pendingWater,
      'water',
      norm,
      priority,
      async (signal) => {
        const waterIdbKey = `water:${key}`;
        if (this.idbPromise) {
          const idb = await this.idbPromise;
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const hit = await idb?.get<WaterMaskTile>('osm', waterIdbKey);
          if (hit && hit.mask && hit.mask.length === hit.width * hit.height) return hit;
        }
        const img = await this.decoder.decodeUrl(esriWorldTopoUrl(norm.z, norm.x, norm.y), signal);
        const wm = extractWaterMaskTile(norm, img);
        if (this.idbPromise) {
          void this.idbPromise.then((idb) => idb?.put('osm', waterIdbKey, wm));
        }
        return wm;
      },
      (wm) => {
        this.waterCooldown.delete(key);
        this.waterCache.set(key, wm);
      },
      () => {
        this.waterCooldown.set(key, performance.now() + this.failureCooldownMs);
      },
    );
  }

  peekImagery(z: number, x: number, y: number): RgbaImage | undefined {
    return this.imageryCache.peek(tileKey(z, wrapTileX(x, z), y));
  }

  peekDem(z: number, x: number, y: number): DemTile | undefined {
    return this.demCache.peek(tileKey(z, wrapTileX(x, z), y));
  }

  peekWaterMask(z: number, x: number, y: number): WaterMaskTile | undefined {
    return this.waterCache.peek(tileKey(z, wrapTileX(x, z), y));
  }

  private lookupWithFallback<T>(
    cache: LruCache<T>,
    z: number,
    x: number,
    y: number,
    minZoom: number,
    mutate: boolean,
  ): TileFallbackResult<T> | null {
    const coord: TileCoord = { z, x: wrapTileX(x, z), y };
    const read = (k: string): T | undefined => (mutate ? cache.get(k) : cache.peek(k));
    const exact = read(tileKey(coord.z, coord.x, coord.y));
    if (exact !== undefined) {
      return { tile: exact, match: exactUv(coord), isExact: true };
    }
    const lowZ = Math.max(0, minZoom);
    for (let az = z - 1; az >= lowZ; az--) {
      const uv = computeAncestorUvRect(coord, az);
      const hit = read(tileKey(uv.tile.z, uv.tile.x, uv.tile.y));
      if (hit !== undefined) {
        return { tile: hit, match: uv, isExact: false };
      }
    }
    return null;
  }

  getImageryWithFallback(z: number, x: number, y: number, minZoom = 0): TileFallbackResult<RgbaImage> | null {
    return this.lookupWithFallback(this.imageryCache, z, x, y, minZoom, true);
  }

  peekImageryWithFallback(z: number, x: number, y: number, minZoom = 0): TileFallbackResult<RgbaImage> | null {
    return this.lookupWithFallback(this.imageryCache, z, x, y, minZoom, false);
  }

  peekDemWithFallback(z: number, x: number, y: number, minZoom = 0): TileFallbackResult<DemTile> | null {
    return this.lookupWithFallback(this.demCache, z, x, y, minZoom, false);
  }

  peekWaterMaskWithFallback(z: number, x: number, y: number, minZoom = 0): TileFallbackResult<WaterMaskTile> | null {
    return this.lookupWithFallback(this.waterCache, z, x, y, minZoom, false);
  }

  sampleDemTileWithFallback(
    z: number,
    x: number,
    y: number,
    u: number,
    v: number,
    minZoom = 0,
  ): number | null {
    const fb = this.lookupWithFallback(this.demCache, z, x, y, minZoom, true);
    if (!fb) return null;
    const { tile, match } = fb;
    return sampleDemBilinear(
      tile,
      clamp(match.uOffset + u * match.uvScale, 0, 1),
      clamp(match.vOffset + v * match.uvScale, 0, 1),
    );
  }

  isDemInFlight(z: number, x: number, y: number): boolean {
    return this.pendingDem.has(tileKey(z, wrapTileX(x, z), y));
  }

  isWaterInFlight(z: number, x: number, y: number): boolean {
    return this.pendingWater.has(tileKey(z, wrapTileX(x, z), y));
  }

  isDemInCooldown(z: number, x: number, y: number): boolean {
    const key = tileKey(z, wrapTileX(x, z), y);
    const until = this.demCooldown.get(key);
    if (until === undefined) return false;
    if (performance.now() >= until) {
      this.demCooldown.delete(key);
      return false;
    }
    return true;
  }

  isWaterInCooldown(z: number, x: number, y: number): boolean {
    const key = tileKey(z, wrapTileX(x, z), y);
    const until = this.waterCooldown.get(key);
    if (until === undefined) return false;
    if (performance.now() >= until) {
      this.waterCooldown.delete(key);
      return false;
    }
    return true;
  }

  updateDemPriority(z: number, x: number, y: number, priority: number): void {
    const entry = this.pendingDem.get(tileKey(z, wrapTileX(x, z), y));
    if (entry) entry.priority = priority;
  }

  updateWaterPriority(z: number, x: number, y: number, priority: number): void {
    const entry = this.pendingWater.get(tileKey(z, wrapTileX(x, z), y));
    if (entry) entry.priority = priority;
  }

  pruneImageryRequests(keepKeys: ReadonlySet<string>): void {
    this.pruneMap(this.pendingSat, keepKeys);
  }

  pruneDemRequests(keepKeys: ReadonlySet<string>): void {
    this.pruneMap(this.pendingDem, keepKeys);
  }

  pruneWaterRequests(keepKeys: ReadonlySet<string>): void {
    this.pruneMap(this.pendingWater, keepKeys);
  }

  cancelAllRequests(): void {
    const empty = new Set<string>();
    this.pruneMap(this.pendingSat, empty);
    this.pruneMap(this.pendingDem, empty);
    this.pruneMap(this.pendingWater, empty);
    this.queue.length = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAllRequests();
    this.imageryCache.clear();
    this.demCache.clear();
    this.waterCache.clear();
    this.demCooldown.clear();
    this.waterCooldown.clear();
  }
}
