import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../config';
import { tileKey } from '../core/geo';
import { fetchDemTileWithFallback, sliceParentDemTile } from '../data/areaLoader';
import type { DemTile, ImageDecoder, RgbaImage } from '../data/types';
import { buildAdaptiveChunkGeometry, sampleAdaptiveChunkSurfaceHeight } from '../terrain/chunkLodBuilder';
import { buildRiversAndCarve } from '../terrain/flowHydrology';
import {
  applyHeightSliders,
  createCenteredOrigin,
  sampleDemMosaic,
  transformElevWithSliders,
} from '../terrain/heightfield';
import { DEFAULT_MAP_SLIDERS, type MapRiverPath } from '../terrain/mapTypes';

function makeRampDemTile(z: number, x: number, y: number, w = 256, h = 256): DemTile {
  const heights = new Float32Array(w * h);
  for (let py = 0; py < h; py++) {
    const gy = y + (py + 0.5) / h;
    for (let px = 0; px < w; px++) {
      const gx = x + (px + 0.5) / w;
      // Continuous linear ramp across tile borders: f(gx, gy) = 100 + gx * 25 + gy * 15
      heights[py * w + px] = 100 + gx * 25 + gy * 15;
    }
  }
  return { key: tileKey(z, x, y), z, x, y, width: w, height: h, heights };
}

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

describe('Elevation accuracy, independent DEM zoom, and gorge LOD preservation', () => {
  it('keeps DEM_ZOOM independent from CHUNK_ZOOM imagery/chunk zoom', () => {
    expect(DEFAULT_CONFIG.CHUNK_ZOOM).toBe(13);
    expect(DEFAULT_CONFIG.DEM_ZOOM).toBe(14);
    expect(DEFAULT_CONFIG.DEM_ZOOM).toBeGreaterThanOrEqual(DEFAULT_CONFIG.CHUNK_ZOOM);
  });

  it('maintains exact 1:1 vertical scale at default sliders', () => {
    expect(DEFAULT_MAP_SLIDERS.heightScale).toBe(1.0);
    expect(DEFAULT_MAP_SLIDERS.mountainHeight).toBe(1.0);
    const orig = new Float32Array([430, 520, 610, 777]);
    const depth = new Float32Array(orig.length);
    const baseSurf = new Float32Array(orig.length).fill(NaN);
    const outH = new Float32Array(orig.length);
    const outS = new Float32Array(orig.length);
    applyHeightSliders(orig, depth, baseSurf, 430, 777, DEFAULT_MAP_SLIDERS, outH, outS);
    for (let i = 0; i < orig.length; i++) {
      expect(outH[i]).toBeCloseTo(orig[i], 4);
      expect(transformElevWithSliders(orig[i], 430, 777, DEFAULT_MAP_SLIDERS)).toBeCloseTo(orig[i], 4);
    }
  });

  it('samples DEM tile borders seamlessly with pixel-center continuity', () => {
    const z = 14;
    const tx = 9269;
    const ty = 5791;
    const tiles = new Map<string, DemTile>();
    const t00 = makeRampDemTile(z, tx, ty, 64, 64);
    const t10 = makeRampDemTile(z, tx + 1, ty, 64, 64);
    const t01 = makeRampDemTile(z, tx, ty + 1, 64, 64);
    const t11 = makeRampDemTile(z, tx + 1, ty + 1, 64, 64);
    tiles.set(t00.key, t00);
    tiles.set(t10.key, t10);
    tiles.set(t01.key, t01);
    tiles.set(t11.key, t11);

    const origin = createCenteredOrigin(46.564, 23.679, z);
    // Shift origin to sit exactly on the shared vertical seam between tx and tx+1
    const seamOrigin = {
      ...origin,
      originTileX: tx + 1.0,
      originTileY: ty + 0.5,
    };

    const hLeft = sampleDemMosaic(tiles, seamOrigin, -0.5, 0);
    const hSeam = sampleDemMosaic(tiles, seamOrigin, 0, 0);
    const hRight = sampleDemMosaic(tiles, seamOrigin, 0.5, 0);
    const expected = 100 + (tx + 1.0) * 25 + (ty + 0.5) * 15;

    expect(hSeam).toBeCloseTo(expected, 4);
    expect(Math.abs(hRight - hLeft)).toBeLessThan(0.05);
  });

  it('falls back to deduplicated parent DEM tiles when high-res tiles fail', async () => {
    const parent = makeRampDemTile(13, 100, 200, 64, 64);
    const parentImg = encodeTerrariumRgba(parent.heights, parent.width, parent.height);

    const decodeUrl = vi.fn(async (url: string): Promise<RgbaImage> => {
      if (url.includes('/14/')) {
        throw new Error('HTTP 404');
      }
      if (url.includes('/13/100/200.png')) {
        return parentImg;
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    const decoder: ImageDecoder = {
      decodeImage: async () => parentImg,
      decodeUrl,
    };

    const parentCache = new Map<string, Promise<DemTile>>();
    const c0 = await fetchDemTileWithFallback({ z: 14, x: 200, y: 400 }, decoder, 13, parentCache, null);
    const c1 = await fetchDemTileWithFallback({ z: 14, x: 201, y: 400 }, decoder, 13, parentCache, null);

    expect(c0.usedFallback).toBe(false);
    expect(c1.usedFallback).toBe(false);
    expect(c0.tile.z).toBe(14);
    expect(c1.tile.z).toBe(14);
    // Parent tile fetched only ONCE across multiple missing children
    const parentCalls = decodeUrl.mock.calls.filter(([u]) => u.includes('/13/100/200.png'));
    expect(parentCalls.length).toBe(1);

    // Sub-region values match exact analytical ramp at pixel center (32.5 / 64)
    const uChild = (32 + 0.5) / 64;
    const expectedCenter = 100 + (100 + uChild * 0.5) * 25 + (200 + uChild * 0.5) * 15;
    expect(c0.tile.heights[32 * 64 + 32]).toBeCloseTo(expectedCenter, 1);

    // Direct slice helper produces matching coordinates
    const sliced = sliceParentDemTile(parent, { z: 14, x: 201, y: 401 });
    expect(sliced.z).toBe(14);
    expect(sliced.x).toBe(201);
    expect(sliced.y).toBe(401);
  });

  it('preserves steep dry gorge depth and wall error at LOD 1/2 while keeping flat ground low-poly', () => {
    const worldSizeM = 512;
    const gridSize = 129; // 4 m spacing
    const half = worldSizeM * 0.5;
    const flatHeights = new Float32Array(gridSize * gridSize).fill(450);
    const gorgeHeights = new Float32Array(gridSize * gridSize);

    // Steep narrow limestone gorge (~240 m deep, ~48 m wide flat floor, near-vertical 70° walls)
    for (let iz = 0; iz < gridSize; iz++) {
      for (let ix = 0; ix < gridSize; ix++) {
        const wx = -half + (ix / (gridSize - 1)) * worldSizeM;
        const absX = Math.abs(wx);
        let h = 690;
        if (absX < 24) h = 450;
        else if (absX < 110) {
          const t = (absX - 24) / (110 - 24);
          h = 450 + 240 * (t * t * (3 - 2 * t));
        }
        gorgeHeights[iz * gridSize + ix] = h;
      }
    }

    const flatLod2 = buildAdaptiveChunkGeometry({
      heights: flatHeights,
      gridSize,
      worldSizeM,
      minX: -half,
      minZ: -half,
      chunkSizeM: worldSizeM,
      coarseSeg: 16,
      fineStepM: 4,
      skirtDepthM: 0,
      reliefErrorM: 2.5,
      reliefMinStepM: 8,
    });
    // Flat terrain stays at exact baseline 16x16x2 = 512 triangles
    expect(flatLod2.triangles).toBe(512);
    expect(flatLod2.detailedCellCount).toBe(0);

    const gorgeUnrefined = buildAdaptiveChunkGeometry({
      heights: gorgeHeights,
      gridSize,
      worldSizeM,
      minX: -half,
      minZ: -half,
      chunkSizeM: worldSizeM,
      coarseSeg: 16,
      fineStepM: 4,
      skirtDepthM: 0,
      reliefErrorM: 0,
    });
    const gorgeRefined = buildAdaptiveChunkGeometry({
      heights: gorgeHeights,
      gridSize,
      worldSizeM,
      minX: -half,
      minZ: -half,
      chunkSizeM: worldSizeM,
      coarseSeg: 16,
      fineStepM: 4,
      skirtDepthM: 0,
      reliefErrorM: 2.5,
      reliefMinStepM: 8,
    });

    expect(gorgeRefined.detailedCellCount).toBeGreaterThan(0);
    expect(gorgeRefined.triangles).toBeGreaterThan(gorgeUnrefined.triangles);

    // Measure max error right across the gorge wall & floor
    let maxErrOld = 0;
    let maxErrNew = 0;
    for (let x = -120; x <= 120; x += 4) {
      const ix = Math.round(((x + half) / worldSizeM) * (gridSize - 1));
      const trueH = gorgeHeights[64 * gridSize + ix];
      const oldH = sampleAdaptiveChunkSurfaceHeight(gorgeUnrefined, x, 0);
      const newH = sampleAdaptiveChunkSurfaceHeight(gorgeRefined, x, 0);
      expect(oldH).not.toBeNull();
      expect(newH).not.toBeNull();
      maxErrOld = Math.max(maxErrOld, Math.abs(oldH! - trueH));
      maxErrNew = Math.max(maxErrNew, Math.abs(newH! - trueH));
    }
    expect(maxErrNew).toBeLessThan(maxErrOld);
    expect(maxErrNew).toBeLessThan(3.0);
  });

  it('protects steep canyon walls from river-bank Laplacian smoothing', () => {
    const gridSize = 65; // 256 m box, 4 m spacing
    const sizeM = 256;
    const spacingM = 4;
    const half = sizeM * 0.5;
    const orig = new Float32Array(gridSize * gridSize);
    const biome = new Uint8Array(gridSize * gridSize).fill(3); // rock

    for (let iz = 0; iz < gridSize; iz++) {
      for (let ix = 0; ix < gridSize; ix++) {
        const wx = -half + ix * spacingM;
        const absX = Math.abs(wx);
        // Narrow 20 m river floor rising sharply at > 55° limestone walls
        let h = 500;
        if (absX > 12) {
          h = 500 + Math.min(200, (absX - 12) * 2.2);
        }
        orig[iz * gridSize + ix] = h;
      }
    }

    const river: MapRiverPath = {
      id: 1,
      riverClass: 'stream',
      points: [
        { x: 0, z: -half, y: 499.6, widthM: 12, depthM: 1.5, speed: 2, slope: 0.01 },
        { x: 0, z: half, y: 499.4, widthM: 12, depthM: 1.5, speed: 2, slope: 0.01 },
      ],
    };

    const res = buildRiversAndCarve(
      null,
      orig,
      biome,
      gridSize,
      sizeM,
      spacingM,
      500,
      700,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: true, erosionStrength: 0 },
      [river],
    );

    // Mid-wall cell at x = +40 m (well inside drySmoothMask, slope > 55°) stays virtually unmodified
    const midZ = 32;
    const wallX = 32 + 10; // wx = +40 m
    expect(Math.abs(res.heights[midZ * gridSize + wallX] - orig[midZ * gridSize + wallX])).toBeLessThan(1.0);
  });
});
