import { describe, expect, it } from 'vitest';
import { BIOME_FOREST, BIOME_GRASS, BIOME_WATER } from '../terrain/mapTypes';
import { computeBiomeSeed, computeMapEcology } from '../world/biomeEcology';
import {
  applyNaturalMeadowFieldToForest,
  computeMeadowSuitability,
  DEFAULT_MEADOW_PROFILE,
  evaluateNaturalMeadowRegion,
  sampleMeadowVegetationDetails,
} from '../world/meadowField';

function makeRollingTerrain(
  gridSize: number,
  sizeM: number,
  baseElevM: number,
  ampM: number,
  steepRidge = false,
): Float32Array {
  const h = new Float32Array(gridSize * gridSize);
  for (let z = 0; z < gridSize; z++) {
    const nz = z / (gridSize - 1) - 0.5;
    for (let x = 0; x < gridSize; x++) {
      const nx = x / (gridSize - 1) - 0.5;
      const roll =
        Math.sin(nx * 5.2 + 0.4) * Math.cos(nz * 4.6 - 0.3) * ampM +
        Math.sin((nx + nz) * 9.0) * ampM * 0.25;
      const ridge = steepRidge && nx > 0.15 ? (nx - 0.15) * sizeM * 0.95 : 0;
      h[z * gridSize + x] = baseElevM + roll + ridge;
    }
  }
  return h;
}

function largestOpenPatchCells(mask: Uint8Array, n: number, openCode: number): number {
  const visited = new Uint8Array(n * n);
  let best = 0;
  const stack: number[] = [];
  for (let i = 0; i < n * n; i++) {
    if (visited[i] || mask[i] !== openCode) continue;
    let count = 0;
    visited[i] = 1;
    stack.push(i);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      count++;
      const cx = cur % n;
      const cz = (cur - cx) / n;
      if (cx > 0 && !visited[cur - 1] && mask[cur - 1] === openCode) {
        visited[cur - 1] = 1;
        stack.push(cur - 1);
      }
      if (cx + 1 < n && !visited[cur + 1] && mask[cur + 1] === openCode) {
        visited[cur + 1] = 1;
        stack.push(cur + 1);
      }
      if (cz > 0 && !visited[cur - n] && mask[cur - n] === openCode) {
        visited[cur - n] = 1;
        stack.push(cur - n);
      }
      if (cz + 1 < n && !visited[cur + n] && mask[cur + n] === openCode) {
        visited[cur + n] = 1;
        stack.push(cur + n);
      }
    }
    if (count > best) best = count;
  }
  return best;
}

describe('Natural meadow & open field generation', () => {
  it('carves large continuous organic meadows in heavily forested temperate terrain while preserving dense forests', () => {
    const n = 96;
    const sizeM = 3000;
    const heights = makeRollingTerrain(n, sizeM, 420, 48);
    const biomeMask = new Uint8Array(n * n).fill(BIOME_FOREST);
    const bankMask = new Uint8Array(n * n);
    const bankWeight = new Uint8Array(n * n);

    const eco = computeMapEcology({
      heights,
      gridSize: n,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      lat: 46.5,
      lon: 24.5,
      treeLineM: 1800,
      outSize: n,
    });

    let grassCells = 0;
    let forestCells = 0;
    for (let i = 0; i < n * n; i++) {
      if (eco.warpedBiomeMask[i] === BIOME_GRASS) grassCells++;
      if (eco.warpedBiomeMask[i] === BIOME_FOREST) forestCells++;
    }
    const grassFrac = grassCells / (n * n);
    const forestFrac = forestCells / (n * n);
    const cellAreaM2 = (sizeM / (n - 1)) ** 2;
    const largestMeadowM2 = largestOpenPatchCells(eco.warpedBiomeMask, n, BIOME_GRASS) * cellAreaM2;

    // Noticeable open meadows created, yet forests stay clearly dominant / preserved
    expect(grassFrac).toBeGreaterThan(0.10);
    expect(grassFrac).toBeLessThanOrEqual(DEFAULT_MEADOW_PROFILE.maxForestConversionFraction + 0.04);
    expect(forestFrac).toBeGreaterThan(0.55);
    // At least one genuinely large continuous open meadow (> ~80,000 m² ~ 280x280 m equiv)
    expect(largestMeadowM2).toBeGreaterThan(80_000);

    // Smooth forest-to-meadow transition: interior edge cells show tapered density/height and heightened shrubs
    let taperedEdges = 0;
    for (let z = 1; z < n - 1; z++) {
      for (let x = 1; x < n - 1; x++) {
        const i = z * n + x;
        if (eco.warpedBiomeMask[i] !== BIOME_FOREST) continue;
        const adjGrass =
          eco.warpedBiomeMask[i - 1] === BIOME_GRASS ||
          eco.warpedBiomeMask[i + 1] === BIOME_GRASS ||
          eco.warpedBiomeMask[i - n] === BIOME_GRASS ||
          eco.warpedBiomeMask[i + n] === BIOME_GRASS;
        if (adjGrass && eco.edgeFactor[i] < 180 && eco.shrubFactor[i] >= 120) {
          taperedEdges++;
        }
      }
    }
    expect(taperedEdges).toBeGreaterThan(10);
  });

  it('is strictly deterministic for the same world seed and coordinates', () => {
    const n = 64;
    const sizeM = 2000;
    const heights = makeRollingTerrain(n, sizeM, 380, 35);
    const biomeMask = new Uint8Array(n * n).fill(BIOME_FOREST);
    const bankMask = new Uint8Array(n * n);
    const bankWeight = new Uint8Array(n * n);

    const a = computeMapEcology({
      heights,
      gridSize: n,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      lat: 47.2,
      lon: 19.4,
      treeLineM: 1750,
      outSize: n,
    });
    const b = computeMapEcology({
      heights,
      gridSize: n,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      lat: 47.2,
      lon: 19.4,
      treeLineM: 1750,
      outSize: n,
    });

    expect(a.warpedBiomeMask).toEqual(b.warpedBiomeMask);
    expect(a.edgeFactor).toEqual(b.edgeFactor);
    expect(a.shrubFactor).toEqual(b.shrubFactor);
  });

  it('protects steep slopes, water margins, wetlands, alpine peaks, and warm/arid/tropical biomes', () => {
    const baseInput = {
      wx: 120,
      wz: -80,
      elevM: 350,
      altRatio: 0.22,
      slopeDeg: 5,
      valley: 0.2,
      tempNorm: 0.55,
      moistureNorm: 0.54,
      waterDistM: 160,
      warmAny: 0,
      scale: 1,
      seed: 4242,
    };

    expect(computeMeadowSuitability(baseInput)).toBeGreaterThan(0.5);
    expect(computeMeadowSuitability({ ...baseInput, slopeDeg: 30 })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, waterDistM: 4 })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, isWetland: true })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, isWater: true })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, altRatio: 0.96 })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, desert01: 0.5, warmAny: 0.5 })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, savanna01: 0.4, warmAny: 0.4 })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, rainforest01: 0.6, warmAny: 0.6 })).toBe(0);
    expect(computeMeadowSuitability({ ...baseInput, mediterranean01: 0.5, warmAny: 0.5 })).toBe(0);

    // Dense Pacific Northwest rainforest admits fewer meadows than oceanic temperate plains
    const pnw = computeMeadowSuitability({
      ...baseInput,
      pnwWeight: 0.95,
      regionalDominantId: 'pacificNorthwest',
    });
    const oceanic = computeMeadowSuitability({
      ...baseInput,
      pnwWeight: 0,
      regionalDominantId: 'oceanicTemperate',
    });
    expect(pnw).toBeLessThan(oceanic);

    // Steep cliff half of a mountain map remains forested/rocky while gentler valley side opens meadows
    const n = 64;
    const sizeM = 2000;
    const heights = makeRollingTerrain(n, sizeM, 420, 20, true);
    const biomeMask = new Uint8Array(n * n).fill(BIOME_FOREST);
    const bankMask = new Uint8Array(n * n);
    const bankWeight = new Uint8Array(n * n);
    const eco = computeMapEcology({
      heights,
      gridSize: n,
      sizeM,
      biomeMask,
      bankMask,
      bankWeight,
      lat: 45.9,
      lon: 25.1,
      treeLineM: 1850,
      outSize: n,
    });
    let cliffMeadows = 0;
    for (let z = 0; z < n; z++) {
      for (let x = Math.floor(n * 0.72); x < n; x++) {
        if (eco.warpedBiomeMask[z * n + x] === BIOME_GRASS) cliffMeadows++;
      }
    }
    expect(cliffMeadows).toBe(0);
  });

  it('respects opennessScale=0 override hook for future ecological control', () => {
    const n = 48;
    const sizeM = 1600;
    const total = n * n;
    const isForest = new Uint8Array(total).fill(1);
    const warpedBiomeMask = new Uint8Array(total).fill(BIOME_FOREST);
    const res = applyNaturalMeadowFieldToForest({
      size: n,
      sizeM,
      elevArr: new Float32Array(total).fill(350),
      slopeArr: new Float32Array(total).fill(4),
      valleyArr: new Float32Array(total).fill(0.1),
      northArr: new Float32Array(total),
      wDist: new Float32Array(total).fill(200),
      bankWArr: new Uint8Array(total),
      isWaterArr: new Uint8Array(total),
      protectedMask: new Uint8Array(total),
      gladeMask: new Uint8Array(total),
      warpedBiomeMask,
      isForest,
      biomeGrassCode: BIOME_GRASS,
      biomeForestCode: BIOME_FOREST,
      treeLineM: 1800,
      scale: 0.75,
      seed: computeBiomeSeed(46.5, 24.5),
      warmAnyAt: () => ({
        warmAny: 0,
        mediterranean01: 0,
        savanna01: 0,
        desert01: 0,
        rainforest01: 0,
        tropicalParadise01: 0,
      }),
      climateAt: () => ({ tempNorm: 0.55, moistureNorm: 0.55 }),
      profile: { opennessScale: 0 },
    });
    expect(res.convertedCount).toBe(0);
    expect(warpedBiomeMask.every((v) => v === BIOME_FOREST)).toBe(true);
  });

  it('keeps grass dominant with localized flower drifts, restrained bush groups, and open camping clearings', () => {
    const seed = 7711;
    let total = 0;
    let flowerActive = 0;
    let openBushSum = 0;
    let edgeBushSum = 0;
    let walkableOpen = 0;
    let soilGaps = 0;
    let tallPatches = 0;

    for (let gz = -12; gz <= 12; gz++) {
      for (let gx = -12; gx <= 12; gx++) {
        const wx = gx * 18;
        const wz = gz * 18;
        const openSample = sampleMeadowVegetationDetails(wx, wz, seed, {
          moisture: 0.54,
          altRatio: 0.25,
          slopeDeg: 4,
          edgeProximity: 0,
        });
        const edgeSample = sampleMeadowVegetationDetails(wx, wz, seed, {
          moisture: 0.54,
          altRatio: 0.25,
          slopeDeg: 4,
          edgeProximity: 0.85,
        });
        total++;
        if (openSample.flowerClusterFactor > 0.1) flowerActive++;
        if (openSample.openSpaceFactor > 0.65) walkableOpen++;
        if (openSample.soilGapFactor > 0.15) soilGaps++;
        if (openSample.tallGrassFactor > 0.35) tallPatches++;
        openBushSum += openSample.bushGroupFactor;
        edgeBushSum += edgeSample.bushGroupFactor;
      }
    }

    // Wildflowers are clustered in drifts, NOT spread uniformly over the entire meadow
    expect(flowerActive / total).toBeGreaterThan(0.03);
    expect(flowerActive / total).toBeLessThan(0.50);
    // Bushes cluster noticeably more strongly along forest edges than in deep open meadows
    expect(edgeBushSum).toBeGreaterThan(openBushSum * 1.4);
    // Generous open grass space remains for walking and camping
    expect(walkableOpen / total).toBeGreaterThan(0.50);
    // Natural soil gaps & taller grass patches both occur
    expect(soilGaps).toBeGreaterThan(5);
    expect(tallPatches).toBeGreaterThan(10);

    // Region sampler handles water safely
    const waterSample = evaluateNaturalMeadowRegion({
      wx: 0,
      wz: 0,
      elevM: 0,
      altRatio: 0,
      slopeDeg: 0,
      valley: 0,
      tempNorm: 0.5,
      moistureNorm: 0.5,
      waterDistM: 0,
      warmAny: 0,
      isWater: true,
      scale: 1,
      seed,
    });
    expect(waterSample.meadowWeight).toBe(0);
    expect(waterSample.isMeadowRegion).toBe(false);
    expect(BIOME_WATER).toBeDefined();
  });
});
