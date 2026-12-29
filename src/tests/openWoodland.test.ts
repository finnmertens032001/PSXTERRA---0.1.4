import { describe, expect, it } from 'vitest';
import {
  FOREST_TYPE_ALPINE,
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_GROUND_TINTS,
  FOREST_TYPE_META,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_MOUNTAIN_CONIFER,
  FOREST_TYPE_NONE,
  FOREST_TYPE_OPEN_DECIDUOUS,
  FOREST_TYPE_OPEN_PINE,
  FOREST_TYPE_OPEN_SPRUCE,
  FOREST_TYPE_PINE_HEATH,
  FOREST_TYPE_RIPARIAN,
  FOREST_TYPE_WETLAND,
  FOREST_WEIGHT_COUNT,
  isOpenWoodlandForestType,
  resolveGroundBiomeZone,
  resolveOpenWoodlandSubtype,
  type ForestTypeCode,
} from '../world/biomeEcology';
import {
  bakeTreesForMap,
  decodeBakedTree,
  isBroadleafLikeSpecies,
  isConiferLikeSpecies,
} from '../terrain/bakedTrees';
import {
  generateCellInstances,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_PINE,
  type ForestField,
  type ForestSpeciesCode,
} from '../world/forestField';

function makeUniformField(
  forestType: ForestTypeCode,
  species: ForestSpeciesCode,
  densityByte: number,
  heightScaleByte = 200,
  heightFactorByte = 230,
  shrubByte = 96,
): ForestField {
  const size = 16;
  const total = size * size;
  const density = new Uint8Array(total).fill(densityByte);
  const spArr = new Uint8Array(total).fill(species);
  const hs = new Uint8Array(total).fill(heightScaleByte);
  const hf = new Uint8Array(total).fill(heightFactorByte);
  const sh = new Uint8Array(total).fill(shrubByte);
  const ft = new Uint8Array(total).fill(forestType);
  const tw = new Uint8Array(total * FOREST_WEIGHT_COUNT);
  // Fill base dense channel so tests prove Open Woodland does NOT get overwritten by typeWeights
  const baseIdx =
    forestType === FOREST_TYPE_BROADLEAF || forestType === FOREST_TYPE_OPEN_DECIDUOUS
      ? 3
      : forestType === FOREST_TYPE_BOREAL || forestType === FOREST_TYPE_OPEN_SPRUCE
        ? 0
        : forestType === FOREST_TYPE_PINE_HEATH || forestType === FOREST_TYPE_OPEN_PINE
          ? 1
          : 2;
  for (let i = 0; i < total; i++) {
    tw[i * FOREST_WEIGHT_COUNT + baseIdx] = 255;
  }
  return {
    tile: { z: 14, x: 0, y: 0 },
    size,
    coverage: densityByte / 255,
    density,
    species: spArr,
    heightScale: hs,
    heightFactor: hf,
    shrubDensity: sh,
    forestType: ft,
    typeWeights: tw,
  };
}

function bakeUniform(field: ForestField, seed = 4242) {
  const gridSize = 64;
  const sizeM = 240;
  const heights = new Float32Array(gridSize * gridSize).fill(42);
  const activeWaterSurface = new Float32Array(gridSize * gridSize).fill(Number.NaN);
  const bankWeight = new Uint8Array(gridSize * gridSize);
  return bakeTreesForMap({
    seed,
    sizeM,
    halfM: sizeM / 2,
    gridSize,
    heights,
    activeWaterSurface,
    waterSdfSize: 0,
    bankWeight,
    forestField: field,
    treeLineM: 900,
    spacingM: 5.0,
    cellSizeM: 64,
  });
}

function summarizeBaked(data: ReturnType<typeof bakeUniform>, seed = 4242) {
  const heights: number[] = [];
  const radii: number[] = [];
  const speciesCounts = new Map<number, number>();
  for (const cell of data.cells) {
    for (let i = 0; i < cell.count; i++) {
      const t = decodeBakedTree(cell, i, data.cellSizeM, seed, () => 42);
      heights.push(t.heightM);
      radii.push(t.trunkRadiusM);
      speciesCounts.set(t.species, (speciesCounts.get(t.species) ?? 0) + 1);
    }
  }
  const meanH = heights.length ? heights.reduce((a, b) => a + b, 0) / heights.length : 0;
  const varH = heights.length
    ? heights.reduce((a, h) => a + (h - meanH) * (h - meanH), 0) / heights.length
    : 0;
  const meanR = radii.length ? radii.reduce((a, b) => a + b, 0) / radii.length : 0;
  return { count: data.totalTrees, meanH, stdH: Math.sqrt(varH), meanR, speciesCounts };
}

describe('Open Woodland biome types & ecological gating', () => {
  it('keeps FOREST_WEIGHT_COUNT at 15 and registers metadata & ground tints for all 3 variants', () => {
    expect(FOREST_WEIGHT_COUNT).toBe(15);
    const codes: ForestTypeCode[] = [
      FOREST_TYPE_OPEN_DECIDUOUS,
      FOREST_TYPE_OPEN_SPRUCE,
      FOREST_TYPE_OPEN_PINE,
    ];
    for (const c of codes) {
      expect(isOpenWoodlandForestType(c)).toBe(true);
      expect(FOREST_TYPE_META[c].label).toMatch(/Open /);
      expect(FOREST_TYPE_GROUND_TINTS[c]).toHaveLength(3);
    }
    expect(isOpenWoodlandForestType(FOREST_TYPE_BROADLEAF)).toBe(false);
    expect(isOpenWoodlandForestType(FOREST_TYPE_BOREAL)).toBe(false);
    expect(isOpenWoodlandForestType(FOREST_TYPE_PINE_HEATH)).toBe(false);
  });

  it('strictly protects Pacific Northwest, warm biomes, wetlands, steep slopes, and humid dense cores', () => {
    const base = {
      baseForestType: FOREST_TYPE_BROADLEAF as ForestTypeCode,
      warmAny: 0,
      regionalDominantId: 'central_european_mixed',
      pnwWeight: 0,
      tempNorm: 0.56,
      moistureNorm: 0.48,
      altRatio: 0.25,
      slopeDeg: 8,
      wetVal: 0.12,
      waterDistM: 120,
      scale: 1,
      suitabilityNoise: 0.72,
    };

    expect(resolveOpenWoodlandSubtype(base)).toBe(FOREST_TYPE_OPEN_DECIDUOUS);
    expect(resolveOpenWoodlandSubtype({ ...base, regionalDominantId: 'pacific_northwest' })).toBe(
      FOREST_TYPE_NONE,
    );
    expect(resolveOpenWoodlandSubtype({ ...base, pnwWeight: 0.30 })).toBe(FOREST_TYPE_NONE);
    expect(resolveOpenWoodlandSubtype({ ...base, warmAny: 0.25 })).toBe(FOREST_TYPE_NONE);
    expect(resolveOpenWoodlandSubtype({ ...base, moistureNorm: 0.70 })).toBe(FOREST_TYPE_NONE);
    expect(resolveOpenWoodlandSubtype({ ...base, wetVal: 0.55 })).toBe(FOREST_TYPE_NONE);
    expect(resolveOpenWoodlandSubtype({ ...base, slopeDeg: 28 })).toBe(FOREST_TYPE_NONE);
    expect(resolveOpenWoodlandSubtype({ ...base, waterDistM: 10 })).toBe(FOREST_TYPE_NONE);
    expect(resolveOpenWoodlandSubtype({ ...base, suitabilityNoise: 0.35 })).toBe(FOREST_TYPE_NONE);
    expect(resolveOpenWoodlandSubtype({ ...base, baseForestType: FOREST_TYPE_WETLAND })).toBe(
      FOREST_TYPE_NONE,
    );
    expect(resolveOpenWoodlandSubtype({ ...base, baseForestType: FOREST_TYPE_RIPARIAN })).toBe(
      FOREST_TYPE_NONE,
    );
    expect(resolveOpenWoodlandSubtype({ ...base, baseForestType: FOREST_TYPE_ALPINE })).toBe(
      FOREST_TYPE_NONE,
    );
    expect(
      resolveOpenWoodlandSubtype({ ...base, baseForestType: FOREST_TYPE_MOUNTAIN_CONIFER }),
    ).toBe(FOREST_TYPE_NONE);
  });

  it('assigns Open Spruce on cool boreal/montane sites and Open Pine on dry well-drained sites', () => {
    expect(
      resolveOpenWoodlandSubtype({
        baseForestType: FOREST_TYPE_BOREAL,
        warmAny: 0,
        regionalDominantId: 'boreal_taiga',
        pnwWeight: 0,
        tempNorm: 0.30,
        moistureNorm: 0.44,
        altRatio: 0.52,
        slopeDeg: 14,
        wetVal: 0.08,
        waterDistM: 180,
        scale: 1,
        suitabilityNoise: 0.70,
      }),
    ).toBe(FOREST_TYPE_OPEN_SPRUCE);

    expect(
      resolveOpenWoodlandSubtype({
        baseForestType: FOREST_TYPE_PINE_HEATH,
        warmAny: 0,
        regionalDominantId: 'temperate_default',
        pnwWeight: 0,
        tempNorm: 0.48,
        moistureNorm: 0.31,
        altRatio: 0.28,
        slopeDeg: 10,
        wetVal: 0.04,
        waterDistM: 200,
        scale: 1,
        suitabilityNoise: 0.68,
      }),
    ).toBe(FOREST_TYPE_OPEN_PINE);

    expect(
      resolveOpenWoodlandSubtype({
        baseForestType: FOREST_TYPE_MIXED,
        warmAny: 0,
        regionalDominantId: 'central_european_mixed',
        pnwWeight: 0,
        tempNorm: 0.52,
        moistureNorm: 0.32,
        altRatio: 0.22,
        slopeDeg: 8,
        wetVal: 0.02,
        waterDistM: 160,
        scale: 1,
        suitabilityNoise: 0.68,
      }),
    ).toBe(FOREST_TYPE_OPEN_PINE);
  });
});

describe('Open Woodland baking density, maturity, proportions & determinism', () => {
  it('makes each Open Woodland variant sparser yet clearly forested, taller with variation, and species-faithful', () => {
    const denseBroad = summarizeBaked(bakeUniform(makeUniformField(FOREST_TYPE_BROADLEAF, SPECIES_BROADLEAF, 215, 190, 210, 140)));
    const openBroad = summarizeBaked(bakeUniform(makeUniformField(FOREST_TYPE_OPEN_DECIDUOUS, SPECIES_BROADLEAF, 132, 220, 238, 76)));
    expect(openBroad.count).toBeGreaterThan(120);
    expect(openBroad.count).toBeLessThan(denseBroad.count * 0.72);
    expect(openBroad.meanH).toBeGreaterThan(denseBroad.meanH);
    expect(openBroad.stdH).toBeGreaterThan(1.5);
    expect(openBroad.meanR).toBeGreaterThan(denseBroad.meanR);
    for (const sp of openBroad.speciesCounts.keys()) {
      expect(isConiferLikeSpecies(sp as ForestSpeciesCode)).toBe(false);
    }

    const denseSpruce = summarizeBaked(bakeUniform(makeUniformField(FOREST_TYPE_BOREAL, SPECIES_CONIFER, 215, 190, 210, 135)));
    const openSpruce = summarizeBaked(bakeUniform(makeUniformField(FOREST_TYPE_OPEN_SPRUCE, SPECIES_CONIFER, 138, 220, 238, 82)));
    expect(openSpruce.count).toBeGreaterThan(120);
    expect(openSpruce.count).toBeLessThan(denseSpruce.count * 0.74);
    expect(openSpruce.meanH).toBeGreaterThan(denseSpruce.meanH);
    expect(openSpruce.stdH).toBeGreaterThan(1.5);
    let spruceConifers = 0;
    for (const [sp, n] of openSpruce.speciesCounts) {
      if (isConiferLikeSpecies(sp as ForestSpeciesCode)) spruceConifers += n;
    }
    expect(spruceConifers / openSpruce.count).toBeGreaterThan(0.88);

    const densePine = summarizeBaked(bakeUniform(makeUniformField(FOREST_TYPE_PINE_HEATH, SPECIES_PINE, 215, 190, 210, 120)));
    const openPine = summarizeBaked(bakeUniform(makeUniformField(FOREST_TYPE_OPEN_PINE, SPECIES_PINE, 124, 218, 236, 62)));
    expect(openPine.count).toBeGreaterThan(100);
    expect(openPine.count).toBeLessThan(densePine.count * 0.70);
    expect(openPine.meanH).toBeGreaterThan(densePine.meanH);
    expect(openPine.stdH).toBeGreaterThan(1.5);
    let pineConifers = 0;
    for (const [sp, n] of openPine.speciesCounts) {
      if (isConiferLikeSpecies(sp as ForestSpeciesCode)) pineConifers += n;
      expect(isBroadleafLikeSpecies(sp as ForestSpeciesCode) && sp !== 3).toBe(false); // no oak/beech/maple carpet (birch=3 rare ok)
    }
    expect(pineConifers / openPine.count).toBeGreaterThan(0.88);
  });

  it('produces deterministic results for identical seeds', () => {
    const f = makeUniformField(FOREST_TYPE_OPEN_DECIDUOUS, SPECIES_BROADLEAF, 132, 220, 238, 76);
    const a = bakeUniform(f, 9911);
    const b = bakeUniform(f, 9911);
    expect(a.totalTrees).toBe(b.totalTrees);
    expect(a.cells.length).toBe(b.cells.length);
  });
});

describe('Open Woodland ground zones & understory litter fidelity', () => {
  it('maps each Open Woodland variant to its matching ground zone even at open density (0.36)', () => {
    const base = {
      biomeCode: 2,
      bankCode: 0,
      bankWeight: 0,
      waterDistM: 120,
      density: 0.36,
      moisture: 0.45,
      altRatio: 0.25,
      slopeDeg: 8,
      snowCoverage: 0,
      snowDeep: 0,
    };
    expect(resolveGroundBiomeZone({ ...base, forestType: FOREST_TYPE_OPEN_DECIDUOUS })).toBe('broadleaf');
    expect(resolveGroundBiomeZone({ ...base, forestType: FOREST_TYPE_OPEN_SPRUCE })).toBe('boreal');
    expect(resolveGroundBiomeZone({ ...base, forestType: FOREST_TYPE_OPEN_PINE })).toBe('pineHeath');
  });

  it('keeps deciduous leaf litter out of open spruce and open pine understories', () => {
    const run = (forestType: ForestTypeCode, species: ForestSpeciesCode, moisture: number) => {
      const kinds = new Map<string, number>();
      for (let cx = 0; cx < 3; cx++) {
        for (let cz = 0; cz < 3; cz++) {
          const items = generateCellInstances({
            cellX: cx,
            cellZ: cz,
            cellSizeM: 32,
            band: 'near',
            densityScale: 1,
            maxInstances: 600,
            seed: 777,
            sampleAt: () => ({
              density: 0.38,
              species,
              heightM: 22,
              shrubDensity: 0.32,
              forestType,
              biomeCode: 2,
              moisture,
              altRatio: 0.28,
              slopeDeg: 6,
            }),
            hasNearbyTree: () => true,
          });
          for (const it of items) {
            if (it.groundKind) {
              kinds.set(it.groundKind, (kinds.get(it.groundKind) ?? 0) + 1);
            }
          }
        }
      }
      return kinds;
    };

    const dec = run(FOREST_TYPE_OPEN_DECIDUOUS, SPECIES_BROADLEAF, 0.48);
    expect(dec.get('leafLitter') ?? 0).toBeGreaterThan(0);

    const spr = run(FOREST_TYPE_OPEN_SPRUCE, SPECIES_CONIFER, 0.46);
    expect(spr.get('coniferLitter') ?? 0).toBeGreaterThan(0);
    expect(spr.get('leafLitter') ?? 0).toBe(0);

    const pin = run(FOREST_TYPE_OPEN_PINE, SPECIES_PINE, 0.34);
    expect(pin.get('coniferLitter') ?? 0).toBeGreaterThan(0);
    expect(pin.get('leafLitter') ?? 0).toBe(0);
  });
});
