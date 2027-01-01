import { describe, expect, it, vi } from 'vitest';
import { tileKey } from '../core/geo';
import {
  downloadSquareArea,
  fetchDemTileWithFallback,
  sliceParentDemTile,
} from '../data/areaLoader';
import {
  analyzeDemMosaic,
  decodeTerrariumRgba,
  decodeTerrariumRgbaWithStats,
  fetchDemTile,
  reconstructDemTileFromNeighbors,
  validateDemTileData,
} from '../data/elevation';
import type { DemTile, ImageDecoder, RgbaImage } from '../data/types';
import {
  buildAdaptiveChunkGeometry,
  sampleAdaptiveChunkSurfaceHeight,
} from '../terrain/chunkLodBuilder';
import { buildFlowAnalysis } from '../terrain/flowHydrology';
import {
  createCenteredOrigin,
  downsampleFloatGrid,
  resampleHeightfield,
  sampleDemMosaic,
  sampleHeightfieldWorld,
  tilesCoveringSquare,
} from '../terrain/heightfield';
import { COARSE_DEM_ZOOM } from '../terrain/mapTypes';

function encodeTerrariumRgba(heights: Float32Array, w: number, h: number): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = Math.max(0, Math.min(65535.99, heights[i] + 32768));
    const r = Math.floor(v / 256);
    const g = Math.floor(v - r * 256);
    const b = Math.round((v - Math.floor(v)) * 256) & 255;
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
}

function makeTerrainTile(
  z: number,
  x: number,
  y: number,
  fn: (gx: number, gy: number) => number,
  size = 64,
): DemTile {
  const heights = new Float32Array(size * size);
  for (let py = 0; py < size; py++) {
    const gy = y + (py + 0.5) / size;
    for (let px = 0; px < size; px++) {
      const gx = x + (px + 0.5) / size;
      heights[py * size + px] = fn(gx, gy);
    }
  }
  return { key: tileKey(z, x, y), z, x, y, width: size, height: size, heights, source: 'network', sourceZoom: z };
}

function makeTerrariumDecoderForFn(
  evalAt: (z: number, gx: number, gy: number) => number,
  shouldFail: (url: string) => boolean = () => false,
  size = 32,
): { decoder: ImageDecoder; calls: string[] } {
  const calls: string[] = [];
  const decoder: ImageDecoder = {
    async decodeImage(): Promise<RgbaImage> {
      throw new Error('not used');
    },
    async decodeUrl(url: string): Promise<RgbaImage> {
      calls.push(url);
      if (url.includes('arcgisonline.com')) {
        throw new Error('skip imagery');
      }
      if (shouldFail(url)) {
        throw new Error(`Simulated failure: ${url}`);
      }
      const m = url.match(/terrarium\/(\d+)\/(\d+)\/(\d+)\.png/);
      if (!m) throw new Error(`Unexpected URL: ${url}`);
      const z = Number(m[1]);
      const x = Number(m[2]);
      const y = Number(m[3]);
      const t = makeTerrainTile(z, x, y, (gx, gy) => evalAt(z, gx, gy), size);
      return encodeTerrariumRgba(t.heights, size, size);
    },
  };
  return { decoder, calls };
}

describe('DEM safety, vertical wall prevention, and continuity diagnostics', () => {
  it('never drops missing fine tiles to 0m in mountainous terrain and preserves continuity', () => {
    const lat = 46.812;
    const lon = 25.814; // Bicaz Gorge region
    const sizeM = 7000;
    const z = 14;
    const origin = createCenteredOrigin(lat, lon, z);
    const req = tilesCoveringSquare(lat, lon, sizeM, z);
    const tiles = new Map<string, DemTile>();
    const mtnFn = (gx: number, gy: number) =>
      980 + Math.sin(gx * 0.9) * 160 + Math.cos(gy * 1.1) * 130;

    for (const tc of req) {
      tiles.set(tileKey(tc.z, tc.x, tc.y), makeTerrainTile(tc.z, tc.x, tc.y, mtnFn, 64));
    }

    // Delete the central tile completely to simulate a missing mosaic tile
    const mid = req[Math.floor(req.length / 2)];
    tiles.delete(tileKey(mid.z, mid.x, mid.y));

    const res = resampleHeightfield(tiles, origin, sizeM, 28);
    expect(res.degraded).toBe(true);
    expect(res.minElev).toBeGreaterThan(600); // NO 0m drop!
    expect(res.maxElev).toBeLessThan(1400);

    let maxAdjStep = 0;
    for (let iz = 0; iz < res.gridSize; iz++) {
      for (let ix = 1; ix < res.gridSize; ix++) {
        const idx = iz * res.gridSize + ix;
        maxAdjStep = Math.max(maxAdjStep, Math.abs(res.heights[idx] - res.heights[idx - 1]));
      }
    }
    for (let iz = 1; iz < res.gridSize; iz++) {
      for (let ix = 0; ix < res.gridSize; ix++) {
        const idx = iz * res.gridSize + ix;
        maxAdjStep = Math.max(maxAdjStep, Math.abs(res.heights[idx] - res.heights[idx - res.gridSize]));
      }
    }
    // Previously ~1099 m cliff! Now smooth and continuous across the missing tile
    expect(maxAdjStep).toBeLessThan(45);
  });

  it('matches differing tile resolutions (256x256 vs 64x64) seamlessly across borders', () => {
    const z = 14;
    const tx = 9269;
    const ty = 5791;
    const slopeFn = (gx: number, gy: number) => 500 + (gx - tx) * 120 + (gy - ty) * 60;
    const a = makeTerrainTile(z, tx, ty, slopeFn, 256);
    const b = makeTerrainTile(z, tx + 1, ty, slopeFn, 64);
    const map = new Map<string, DemTile>([
      [a.key, a],
      [b.key, b],
    ]);
    const baseOrigin = createCenteredOrigin(46.812, 25.814, z);
    const seamOrigin = { ...baseOrigin, originTileX: tx + 1, originTileY: ty + 0.5 };
    const left = sampleDemMosaic(map, seamOrigin, -0.5, 0);
    const right = sampleDemMosaic(map, seamOrigin, 0.5, 0);
    expect(Math.abs(right - left)).toBeLessThan(0.35);
  });

  it('reconstructs missing tiles using neighbor edge profiles rather than a flat average', () => {
    const z = 14;
    const tx = 9000;
    const ty = 5800;
    // Strong tilted ridge descending west-to-east across the missing center tile
    const tilted = (gx: number, gy: number) => 800 + (gx - tx) * 200 + (gy - ty) * 40;
    const valid = new Map<string, DemTile>();
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const t = makeTerrainTile(z, tx + dx, ty + dy, tilted, 32);
        valid.set(t.key, t);
      }
    }
    const rec = reconstructDemTileFromNeighbors({ z, x: tx, y: ty }, valid, 32);
    expect(rec).not.toBeNull();
    expect(rec!.isFallback).toBe(true);
    expect(rec!.source).toBe('neighbor');

    const westEdge = rec!.heights[16 * 32 + 0];
    const eastEdge = rec!.heights[16 * 32 + 31];
    // Preserves the true west-to-east gradient (~200 m across the tile), NOT a flat average!
    expect(eastEdge - westEdge).toBeGreaterThan(150);

    const diag = analyzeDemMosaic(
      new Map([...valid, [rec!.key, rec!]]),
      [{ z, x: tx, y: ty }],
    );
    expect(diag.neighborReconstructed).toBe(1);
    expect(diag.degraded).toBe(true);
    expect(diag.seamJumps.length).toBe(0);
  });

  it('preserves valid steep gorge relief untouched while detecting invalid/transparent samples', async () => {
    const w = 32;
    const h = 32;
    const raw = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = Math.abs(x - w * 0.5);
        // Steep limestone gorge ~240 m deep
        raw[y * w + x] = dx < 4 ? 460 : dx < 8 ? 460 + ((dx - 4) / 4) * 240 : 700;
      }
    }
    const img = encodeTerrariumRgba(raw, w, h);
    // Inject one transparent nodata pixel (would have decoded to -32768 m!)
    img.data[(16 * w + 16) * 4 + 3] = 0;

    const { heights: rawWithNaN, invalidCount } = decodeTerrariumRgbaWithStats(img);
    expect(invalidCount).toBe(1);
    expect(Number.isNaN(rawWithNaN[16 * w + 16])).toBe(true);

    const repaired = decodeTerrariumRgba(img);
    expect(repaired[16 * w + 16]).toBeCloseTo(460, 0);
    // Gorge rim and floor remain sharp and untouched
    expect(repaired[16 * w + 2]).toBeCloseTo(700, 0);
    expect(repaired[16 * w + 14]).toBeCloseTo(460, 0);

    // A completely transparent tile MUST be rejected so fallback engages
    const blankImg: RgbaImage = {
      width: 16,
      height: 16,
      data: new Uint8ClampedArray(16 * 16 * 4),
    };
    const blankDecoder: ImageDecoder = {
      decodeImage: async () => blankImg,
      decodeUrl: async () => blankImg,
    };
    await expect(fetchDemTile({ z: 14, x: 1, y: 1 }, blankDecoder)).rejects.toThrow(/Corrupt|nodata/i);

    // Corrupted length / NaN validation helper catches bad cache entries
    expect(validateDemTileData(new Float32Array(10), 4, 4).valid).toBe(false);
    expect(validateDemTileData(new Float32Array(16).fill(NaN), 4, 4).valid).toBe(false);
  });

  it('reuses already-downloaded coarse z10 DEM when z14/z13/z12/z11 fail (no 0m wall)', async () => {
    const lat = 46.812;
    const lon = 25.814;
    const elevAt = (z: number, gx: number, gy: number) => {
      const scale = Math.pow(2, z - 10);
      const u = gx / scale;
      const v = gy / scale;
      return 1100 + Math.sin(u * 2.5) * 220 + Math.cos(v * 2.5) * 180;
    };
    // Fail ALL z14, z13, z12, z11 requests — only z10 succeeds!
    const { decoder } = makeTerrariumDecoderForFn(
      elevAt,
      (url) =>
        url.includes('/14/') ||
        url.includes('/13/') ||
        url.includes('/12/') ||
        url.includes('/11/'),
      32,
    );

    const downloaded = await downloadSquareArea(lat, lon, 3, 13, () => {}, undefined, {
      demZoom: 14,
      decoder,
      skipCache: true,
      maxRetries: 0,
      demBatchSize: 4,
    });

    expect(downloaded.diagnostics.parentFallback).toBe(downloaded.diagnostics.requested);
    expect(downloaded.diagnostics.generatedFallback).toBe(0);
    expect(downloaded.diagnostics.missing).toBe(0);
    expect(downloaded.diagnostics.minElev).toBeGreaterThan(600);
    expect(downloaded.diagnostics.seamJumps.length).toBe(0);
    expect(downloaded.usedFallbackDem).toBe(false);
    // Every fine tile explicitly records sourceZoom = 10
    expect(downloaded.diagnostics.tiles.every((t) => t.source === 'parent' && t.sourceZoom === COARSE_DEM_ZOOM)).toBe(true);
  });

  it('handles unrecoverable fine & coarse failures via neighbor reconstruction and reports degraded', async () => {
    const lat = 45.9;
    const lon = 10.2; // Alps
    const fineReq = tilesCoveringSquare(lat, lon, 3000, 14);
    const coarseReq = tilesCoveringSquare(lat, lon, 35000, COARSE_DEM_ZOOM);
    const failedFine = fineReq[Math.floor(fineReq.length / 2)];
    const failedCoarse = coarseReq[0];

    const elevAt = (z: number, gx: number, gy: number) => {
      const s = Math.pow(2, z - 10);
      return 1650 + Math.sin(gx / s) * 190 + Math.cos(gy / s) * 140;
    };

    const { decoder } = makeTerrariumDecoderForFn(
      elevAt,
      (url) => {
        // Fail one fine tile AND all of its ancestor tiles so neighbor reconstruction must take over
        if (url.includes(`/14/${failedFine.x}/${failedFine.y}.png`)) return true;
        for (let pz = 13; pz >= 6; pz--) {
          const shift = 14 - pz;
          if (url.includes(`/${pz}/${failedFine.x >> shift}/${failedFine.y >> shift}.png`)) return true;
        }
        // Fail one coarse tile and its ancestors too
        if (url.includes(`/${COARSE_DEM_ZOOM}/${failedCoarse.x}/${failedCoarse.y}.png`)) return true;
        return false;
      },
      24,
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await downloadSquareArea(lat, lon, 3, 13, () => {}, undefined, {
        demZoom: 14,
        decoder,
        skipCache: true,
        maxRetries: 0,
      });

      expect(res.usedFallbackDem).toBe(true);
      expect(res.diagnostics.minElev).toBeGreaterThan(1000);
      expect(res.coarseDiagnostics.minElev).toBeGreaterThan(1000);
      expect(res.diagnostics.seamJumps.length).toBe(0);
      expect(res.coarseDiagnostics.seamJumps.length).toBe(0);
      expect(res.diagnostics.degraded || res.coarseDiagnostics.degraded).toBe(true);
      expect(warnSpy).toHaveBeenCalled();

      // Build coarse flow analysis & fine heightfield — verify zero NaNs or 0m drops
      const coarseMap = new Map(res.coarseDemTiles.map((e) => [e.key, e.tile]));
      const flow = buildFlowAnalysis(coarseMap, createCenteredOrigin(lat, lon, COARSE_DEM_ZOOM), 35000, 64);
      for (let i = 0; i < flow.rawDem.length; i++) {
        expect(Number.isFinite(flow.rawDem[i])).toBe(true);
        expect(flow.rawDem[i]).toBeGreaterThan(1000);
      }

      const fineMap = new Map(res.demTiles.map((e) => [e.key, e.tile]));
      const hf = resampleHeightfield(fineMap, createCenteredOrigin(lat, lon, 14), 3000, 20);
      expect(hf.minElev).toBeGreaterThan(1000);

      // Verify preview downsample matches playable adaptive chunk heights closely
      const preview = downsampleFloatGrid(hf.heights, hf.gridSize, 64);
      const chunk = buildAdaptiveChunkGeometry({
        heights: hf.heights,
        gridSize: hf.gridSize,
        worldSizeM: 3000,
        minX: -500,
        minZ: -500,
        chunkSizeM: 500,
        coarseSeg: 16,
        fineStepM: 20,
        skirtDepthM: 12,
        reliefErrorM: 1.5,
      });
      for (let x = -450; x <= -50; x += 100) {
        const chunkH = sampleAdaptiveChunkSurfaceHeight(chunk, x, -250);
        const worldH = sampleHeightfieldWorld(hf.heights, hf.gridSize, 3000, x, -250);
        const prevH = sampleHeightfieldWorld(preview, 64, 3000, x, -250);
        expect(chunkH).not.toBeNull();
        expect(Math.abs(chunkH! - worldH)).toBeLessThan(2.0);
        expect(Math.abs(prevH - worldH)).toBeLessThan(4.0);
      }
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('reports total outage as missing/degraded instead of silently producing valid 0m terrain', async () => {
    const { decoder } = makeTerrariumDecoderForFn(() => 0, () => true, 16);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await downloadSquareArea(46.8, 25.8, 2, 13, () => {}, undefined, {
        demZoom: 14,
        decoder,
        skipCache: true,
        maxRetries: 0,
      });
      expect(res.usedFallbackDem).toBe(true);
      expect(res.diagnostics.degraded).toBe(true);
      expect(res.diagnostics.missing).toBe(res.diagnostics.requested);
      expect(res.demTiles.length).toBe(0);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('passes parent neighbor lookup cleanly when slicing parent fallback tiles', async () => {
    const parentW = makeTerrainTile(13, 100, 200, (gx, gy) => 600 + gx * 40 + gy * 20, 32);
    const parentE = makeTerrainTile(13, 101, 200, (gx, gy) => 600 + gx * 40 + gy * 20, 32);
    const slicedW = sliceParentDemTile(parentW, { z: 14, x: 201, y: 400 }, (dx, dy) =>
      dx === 1 && dy === 0 ? parentE : undefined,
    );
    const slicedE = sliceParentDemTile(parentE, { z: 14, x: 202, y: 400 }, (dx, dy) =>
      dx === -1 && dy === 0 ? parentW : undefined,
    );
    expect(slicedW.source).toBe('parent');
    expect(slicedW.sourceZoom).toBe(13);
    const rightOfW = slicedW.heights[16 * 32 + 31];
    const leftOfE = slicedE.heights[16 * 32 + 0];
    // Continuous across the shared parent border!
    expect(Math.abs(leftOfE - rightOfW)).toBeLessThan(1.0);

    // Works seamlessly with fetchDemTileWithFallback too
    const parentCache = new Map<string, Promise<DemTile>>();
    parentCache.set(parentW.key, Promise.resolve(parentW));
    const { decoder } = makeTerrariumDecoderForFn(() => 0, () => true, 32);
    const res = await fetchDemTileWithFallback(
      { z: 14, x: 200, y: 400 },
      decoder,
      10,
      parentCache,
      null,
      undefined,
      { maxRetries: 0, deferSyntheticFallback: true },
    );
    expect(res.tile).not.toBeNull();
    expect(res.tile!.source).toBe('parent');
    expect(res.tile!.sourceZoom).toBe(13);
  });

  it('keeps flat landscapes and mixed water+elevation terrain free of artificial cliffs', () => {
    const lat = 47.0;
    const lon = 19.0; // flat plain with shallow basin
    const z = 14;
    const sizeM = 4000;
    const origin = createCenteredOrigin(lat, lon, z);
    const req = tilesCoveringSquare(lat, lon, sizeM, z);
    const flatWaterFn = (gx: number) => 102 + Math.sin((gx - req[0].x) * 1.1) * 8; // 94..110 m
    const tiles = new Map<string, DemTile>();
    for (const tc of req) {
      tiles.set(tileKey(tc.z, tc.x, tc.y), makeTerrainTile(tc.z, tc.x, tc.y, flatWaterFn, 32));
    }
    const res = resampleHeightfield(tiles, origin, sizeM, 20);
    expect(res.degraded).toBe(false);
    expect(res.minElev).toBeGreaterThan(90);
    expect(res.maxElev).toBeLessThan(115);
    const diag = analyzeDemMosaic(tiles, req);
    expect(diag.seamJumps.length).toBe(0);
    expect(diag.degraded).toBe(false);
  });

  it('decodes deep ocean bathymetry validly without turning ocean tiles into NaN', async () => {
    const w = 16;
    const h = 16;
    const ocean = new Float32Array(w * h);
    for (let i = 0; i < ocean.length; i++) {
      // Mix typical abyssal plain (-4200 m) and deep trench (-10984 m)
      ocean[i] = i % 2 === 0 ? -4200 : -10984;
    }
    const img = encodeTerrariumRgba(ocean, w, h);
    const { heights: raw, invalidCount } = decodeTerrariumRgbaWithStats(img);
    expect(invalidCount).toBe(0);
    expect(raw[0]).toBeCloseTo(-4200, 0);
    expect(raw[1]).toBeCloseTo(-10984, 0);
    const decoded = decodeTerrariumRgba(img);
    expect(validateDemTileData(decoded, w, h).valid).toBe(true);

    // Zero-filled (0,0,0,255) Terrarium nodata (-32768 m) must still be rejected
    const zeroData = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) zeroData[i * 4 + 3] = 255;
    const nodataImg: RgbaImage = { width: w, height: h, data: zeroData };
    const nodataStats = decodeTerrariumRgbaWithStats(nodataImg);
    expect(nodataStats.invalidCount).toBe(w * h);
    const nodataDecoder: ImageDecoder = {
      decodeImage: async () => nodataImg,
      decodeUrl: async () => nodataImg,
    };
    await expect(fetchDemTile({ z: 2, x: 0, y: 2 }, nodataDecoder)).rejects.toThrow(/Corrupt|nodata/i);
  });
});
