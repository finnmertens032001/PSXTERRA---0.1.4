import { describe, expect, it } from 'vitest';
import { buildFlowAnalysisFromGrid, buildRiversAndCarve } from '../terrain/flowHydrology';
import { sampleHeightfieldWorld } from '../terrain/heightfield';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  DEFAULT_MAP_SLIDERS,
  MAP_DATA_VERSION,
  type GeneratedMapData,
  type SavedMapMeta,
  type UserPondEdit,
} from '../terrain/mapTypes';
import { deserializeMapPayload, serializeMapPayload } from '../storage/mapStore';
import { extractNaturalLakes } from '../terrain/naturalLakes';
import { WATER_SDF_INF } from '../terrain/waterSdf';
import { validateWater } from '../terrain/waterValidator';
import { computeMapEcology, FOREST_WEIGHT_COUNT } from '../world/biomeEcology';

function makeValleyWithBasins(
  gridSize: number,
  sizeM: number,
  spec: {
    baseElev: number;
    slopeZ: number;
    valleyWidthM: number;
    valleyDepthM: number;
    basins?: Array<{ cx: number; cz: number; rx: number; rz: number; depthM: number }>;
  },
): Float32Array {
  const h = new Float32Array(gridSize * gridSize);
  const half = sizeM * 0.5;
  const step = sizeM / (gridSize - 1);
  for (let z = 0; z < gridSize; z++) {
    const wz = -half + z * step;
    for (let x = 0; x < gridSize; x++) {
      const wx = -half + x * step;
      const vx = wx / spec.valleyWidthM;
      let y = spec.baseElev + (wz / sizeM) * spec.slopeZ + (vx * vx) * spec.valleyDepthM;
      if (spec.basins) {
        for (const b of spec.basins) {
          const dx = (wx - b.cx) / b.rx;
          const dz = (wz - b.cz) / b.rz;
          const r2 = dx * dx + dz * dz;
          if (r2 < 1.0) {
            const t = 1.0 - r2;
            y -= b.depthM * t * t;
          }
        }
      }
      h[z * gridSize + x] = y;
    }
  }
  return h;
}

describe('Automatic natural hydrology & water generation', () => {
  it('generates natural rivers when autoRivers is enabled without manual edits', () => {
    const aSize = 48;
    const aSpan = 20000;
    const rawDem = makeValleyWithBasins(aSize, aSpan, {
      baseElev: 320,
      slopeZ: -260,
      valleyWidthM: 3200,
      valleyDepthM: 180,
    });
    const analysis = buildFlowAnalysisFromGrid(rawDem, aSize, aSpan);
    const g = 81;
    const sizeM = 3200;
    const spacingM = sizeM / (g - 1);
    const orig = makeValleyWithBasins(g, sizeM, {
      baseElev: 320,
      slopeZ: -60,
      valleyWidthM: 900,
      valleyDepthM: 90,
    });
    const biome = new Uint8Array(g * g).fill(BIOME_FOREST);

    const res = buildRiversAndCarve(
      analysis,
      orig,
      biome,
      g,
      sizeM,
      spacingM,
      180,
      620,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: true },
    );

    expect(res.rivers.length).toBeGreaterThan(0);
    // Coarse preview (spacingM = 40 m > 6 m) uses unified waterSdf with negative interior distances
    let hasWetSdf = false;
    for (let i = 0; i < res.waterSdf.length; i++) {
      if (res.waterSdf[i] < 0) {
        hasWetSdf = true;
        break;
      }
    }
    expect(hasWetSdf).toBe(true);

    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g, sizeM, wx, wz),
      res.waterTiles,
      { sdf: res.waterSdf, level: res.waterSdfLevel, size: res.waterSdfSize, sizeM },
      { maxViolations: 200 },
    );
    expect(val.counts.uphill).toBe(0);
  });

  it('builds sparse 4 m water tiles at full resolution (spacingM <= 6 m) with zero uphill or shallow-bed violations', () => {
    const aSize = 48;
    const aSpan = 16000;
    const rawDem = makeValleyWithBasins(aSize, aSpan, {
      baseElev: 300,
      slopeZ: -180,
      valleyWidthM: 2800,
      valleyDepthM: 120,
      basins: [{ cx: -120, cz: 80, rx: 140, rz: 120, depthM: 3.5 }],
    });
    const analysis = buildFlowAnalysisFromGrid(rawDem, aSize, aSpan);
    const g = 129;
    const sizeM = 512; // spacingM = 4 m (full-resolution world!)
    const spacingM = sizeM / (g - 1);
    const orig = makeValleyWithBasins(g, sizeM, {
      baseElev: 300,
      slopeZ: -8,
      valleyWidthM: 600,
      valleyDepthM: 28,
      basins: [{ cx: -60, cz: 40, rx: 55, rz: 48, depthM: 2.2 }],
    });
    const biome = new Uint8Array(g * g).fill(BIOME_FOREST);

    const res = buildRiversAndCarve(
      analysis,
      orig,
      biome,
      g,
      sizeM,
      spacingM,
      250,
      360,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: true },
    );
    expect(res.rivers.length + res.lakes.length).toBeGreaterThan(0);
    expect(res.waterTiles?.length ?? 0).toBeGreaterThan(0);

    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g, sizeM, wx, wz),
      res.waterTiles,
      { sdf: res.waterSdf, level: res.waterSdfLevel, size: res.waterSdfSize, sizeM },
      { maxViolations: 200 },
    );
    expect(val.counts.uphill).toBe(0);
    expect(val.counts.shallowBed).toBe(0);
  });

  it('returns zero lakes on a dry uniform ramp with no closed depressions', () => {
    const g = 65;
    const sizeM = 3000;
    const spacingM = sizeM / (g - 1);
    const ramp = new Float32Array(g * g);
    for (let z = 0; z < g; z++) {
      for (let x = 0; x < g; x++) {
        ramp[z * g + x] = 400 - (z / (g - 1)) * 120 + (x / (g - 1)) * 45;
      }
    }

    const lakes = extractNaturalLakes({
      analysis: null,
      baseHeights: ramp,
      gridSize: g,
      sizeM,
      spacingM,
      minElev: 280,
      maxElev: 450,
      sliders: { ...DEFAULT_MAP_SLIDERS },
      rivers: [],
      existingLakes: [],
    });
    expect(lakes).toEqual([]);
  });

  it('classifies closed depressions as shallow wetlandPool, pond, and lake with valid depth carving', () => {
    const g = 97;
    const sizeM = 3200;
    const spacingM = sizeM / (g - 1);
    // Gentle flat plain containing 3 distinct natural depressions:
    // 1. Shallow flat wetland pool
    // 2. Medium pond
    // 3. Large deeper lake
    const heights = makeValleyWithBasins(g, sizeM, {
      baseElev: 420,
      slopeZ: 0,
      valleyWidthM: 4000,
      valleyDepthM: 1,
      basins: [
        { cx: -750, cz: -550, rx: 140, rz: 120, depthM: 1.0 },
        { cx: 550, cz: -450, rx: 170, rz: 145, depthM: 2.6 },
        { cx: 0, cz: 600, rx: 320, rz: 260, depthM: 6.5 },
      ],
    });
    const biome = new Uint8Array(g * g).fill(BIOME_GRASS);

    const res = buildRiversAndCarve(
      null,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      410,
      430,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: true, autoLakes: true },
    );

    expect(res.lakes.length).toBeGreaterThanOrEqual(2);
    expect(res.lakes.every((l) => l.isAuto === true)).toBe(true);
    expect(res.lakes.some((l) => l.waterKind === 'lake')).toBe(true);

    // Check shallow wetland pool depth constraint (<= 1.35 m carved depth)
    const wetlandPool = res.lakes.find((l) => l.waterKind === 'wetlandPool');
    if (wetlandPool?.maskBounds && wetlandPool.mask) {
      let maxDepth = 0;
      const mb = wetlandPool.maskBounds;
      for (let z = 0; z < g; z++) {
        const wz = -sizeM * 0.5 + z * spacingM;
        if (wz < mb.minZ || wz > mb.minZ + mb.sizeM) continue;
        for (let x = 0; x < g; x++) {
          const wx = -sizeM * 0.5 + x * spacingM;
          if (wx < mb.minX || wx > mb.minX + mb.sizeM) continue;
          const idx = z * g + x;
          if (Number.isFinite(res.waterSurface[idx])) {
            maxDepth = Math.max(maxDepth, res.waterSurface[idx] - res.heights[idx]);
          }
        }
      }
      expect(maxDepth).toBeGreaterThanOrEqual(0.35);
      expect(maxDepth).toBeLessThanOrEqual(1.6);
    }

    // Check zero floating/shallow/uphill violations on carved lake water tiles
    const val = validateWater(
      res.rivers,
      (wx, wz) => sampleHeightfieldWorld(res.heights, g, sizeM, wx, wz),
      res.waterTiles,
      { sdf: res.waterSdf, level: res.waterSdfLevel, size: res.waterSdfSize, sizeM },
      { maxViolations: 200 },
    );
    expect(val.counts.uphill).toBe(0);
    expect(val.counts.shallowBed).toBe(0);
  });

  it('refines coarse FlowAnalysis depressions onto the exact inner heightfield contour below spill level', () => {
    const aSize = 48;
    const aSpan = 16000;
    const rawDem = makeValleyWithBasins(aSize, aSpan, {
      baseElev: 500,
      slopeZ: 0,
      valleyWidthM: 8000,
      valleyDepthM: 4,
      basins: [
        { cx: -200, cz: 100, rx: 1400, rz: 1200, depthM: 12 },
        { cx: 1100, cz: -1000, rx: 950, rz: 900, depthM: 8 },
      ],
    });
    const analysis = buildFlowAnalysisFromGrid(rawDem, aSize, aSpan);
    const g = 65;
    const sizeM = 3600;
    const spacingM = sizeM / (g - 1);
    const inner = makeValleyWithBasins(g, sizeM, {
      baseElev: 500,
      slopeZ: 0,
      valleyWidthM: 8000,
      valleyDepthM: 4,
      basins: [
        { cx: -200, cz: 100, rx: 1400, rz: 1200, depthM: 12 },
        { cx: 1100, cz: -1000, rx: 950, rz: 900, depthM: 8 },
      ],
    });

    const lakes = extractNaturalLakes({
      analysis,
      baseHeights: inner,
      gridSize: g,
      sizeM,
      spacingM,
      minElev: 485,
      maxElev: 515,
      sliders: { ...DEFAULT_MAP_SLIDERS, autoRivers: true, autoLakes: true },
      rivers: [],
      existingLakes: [],
    });

    expect(lakes.length).toBeGreaterThanOrEqual(1);
    // Ensure every auto lake has compact valid maskBounds and is marked isAuto
    for (const lake of lakes) {
      expect(lake.isAuto).toBe(true);
      expect(lake.maskBounds).toBeDefined();
      expect(lake.mask).toBeDefined();
      expect(lake.outline.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('respects manual pond edits without duplicating auto lakes and respects autoRivers: false', () => {
    const g = 65;
    const sizeM = 2400;
    const spacingM = sizeM / (g - 1);
    const heights = makeValleyWithBasins(g, sizeM, {
      baseElev: 300,
      slopeZ: 0,
      valleyWidthM: 5000,
      valleyDepthM: 1,
      basins: [{ cx: 0, cz: 0, rx: 220, rz: 200, depthM: 4.5 }],
    });
    const biome = new Uint8Array(g * g).fill(BIOME_GRASS);
    const manualPond: UserPondEdit = {
      id: 'user-pond-1',
      type: 'pond',
      mode: 'circle',
      center: { x: 0, z: 0 },
      radiusM: 210,
      outline: [],
      depthM: 3.0,
    };

    const withBoth = buildRiversAndCarve(
      null,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      290,
      310,
      { ...DEFAULT_MAP_SLIDERS },
      undefined,
      undefined,
      [manualPond],
    );
    expect(withBoth.lakes.some((l) => l.editId === 'user-pond-1' && !l.isAuto)).toBe(true);
    expect(withBoth.lakes.some((l) => l.isAuto)).toBe(false);

    // Turning autoRivers & autoLakes OFF disables auto lakes while keeping the manual pond intact
    const manualOnly = buildRiversAndCarve(
      null,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      290,
      310,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoLakes: false },
      undefined,
      undefined,
      [manualPond],
    );
    expect(manualOnly.lakes.length).toBe(1);
    expect(manualOnly.lakes[0].editId).toBe('user-pond-1');
  });

  it('separates autoRivers from autoLakes and supports deleting/editing individual auto lakes via lakeOverrides', () => {
    const aSize = 48;
    const aSpan = 16000;
    const rawDem = makeValleyWithBasins(aSize, aSpan, {
      baseElev: 320,
      slopeZ: -120,
      valleyWidthM: 2800,
      valleyDepthM: 120,
    });
    const analysis = buildFlowAnalysisFromGrid(rawDem, aSize, aSpan);
    const g = 97;
    const sizeM = 3200;
    const spacingM = sizeM / (g - 1);
    const heights = makeValleyWithBasins(g, sizeM, {
      baseElev: 420,
      slopeZ: 0,
      valleyWidthM: 4000,
      valleyDepthM: 1,
      basins: [
        { cx: -750, cz: -550, rx: 140, rz: 120, depthM: 1.0 },
        { cx: 550, cz: -450, rx: 170, rz: 145, depthM: 2.6 },
        { cx: 0, cz: 600, rx: 320, rz: 260, depthM: 6.5 },
      ],
    });
    const biome = new Uint8Array(g * g).fill(BIOME_GRASS);

    // 1. Rivers ON, Lakes OFF -> auto rivers only, zero auto lakes
    const riversOnly = buildRiversAndCarve(
      analysis,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      410,
      430,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: true, autoLakes: false },
    );
    expect(riversOnly.rivers.length).toBeGreaterThan(0);
    expect(riversOnly.lakes.length).toBe(0);

    // 2. Rivers OFF, Lakes ON -> auto lakes only, zero auto rivers
    const lakesOnly = buildRiversAndCarve(
      null,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      410,
      430,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoLakes: true },
    );
    expect(lakesOnly.rivers.length).toBe(0);
    expect(lakesOnly.lakes.length).toBeGreaterThanOrEqual(2);

    // 3. Deleting one unwanted auto lake removes only that lake cleanly without changing sibling IDs
    const victim = lakesOnly.lakes[0];
    const survivorIds = lakesOnly.lakes.slice(1).map((l) => l.editId);
    const afterDelete = buildRiversAndCarve(
      null,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      410,
      430,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoLakes: true },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      { [victim.editId]: { deleted: true } },
    );
    expect(afterDelete.lakes.some((l) => l.editId === victim.editId)).toBe(false);
    for (const sid of survivorIds) {
      expect(afterDelete.lakes.some((l) => l.editId === sid)).toBe(true);
    }

    // 4. Higher lakeMinSize + wetlandPools: false filters out shallow/tiny pools while keeping main lake
    const majorOnly = buildRiversAndCarve(
      null,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      410,
      430,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoLakes: true, lakeMinSize: 2.5, wetlandPools: false },
    );
    expect(majorOnly.lakes.some((l) => l.waterKind === 'wetlandPool')).toBe(false);
    expect(majorOnly.lakes.length).toBeLessThanOrEqual(lakesOnly.lakes.length);

    // 5. Per-lake levelOffsetM and depthScale overrides customize surface & bed depth without affecting siblings
    const tuned = buildRiversAndCarve(
      null,
      heights,
      biome,
      g,
      sizeM,
      spacingM,
      410,
      430,
      { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoLakes: true },
      undefined,
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      { [victim.editId]: { levelOffsetM: -0.5, depthScale: 1.8 } },
    );
    const tunedLake = tuned.lakes.find((l) => l.editId === victim.editId);
    expect(tunedLake).toBeDefined();
    expect(tunedLake!.levelM).toBeCloseTo(victim.levelM - 0.5, 1);

    // 6. Serialization round-trip preserves autoLakes params & lakeOverrides
    const minMeta: SavedMapMeta = {
      version: MAP_DATA_VERSION,
      id: 'test-lake-overrides',
      name: 'Lake Separation Test',
      createdAt: 1,
      params: { ...DEFAULT_MAP_SLIDERS, autoRivers: false, autoLakes: true, lakeMinSize: 1.4, lakeDepth: 1.25, lat: 47, lon: 10, mapSizeKm: 3 },
      sizeM: 3200,
      gridSize: g,
      spacingM,
      minElev: 410,
      maxElev: 430,
    };
    const dummy4 = new Float32Array(4);
    const dummyU8 = new Uint8Array(4);
    const payloadData: GeneratedMapData = {
      version: MAP_DATA_VERSION,
      params: minMeta.params,
      sizeM: 3200,
      halfM: 1600,
      gridSize: g,
      spacingM,
      minElev: 410,
      maxElev: 430,
      originalHeights: dummy4,
      heights: dummy4,
      waterDepth: dummy4,
      activeWaterSurface: dummy4,
      waterSdfSize: 2,
      waterSdf: dummy4,
      waterSdfLevel: dummy4,
      biomeMask: dummyU8,
      bankMask: dummyU8,
      bankWeight: dummyU8,
      colorTintSize: 2,
      colorTintRgb: new Uint8Array(12),
      rivers: [],
      lakes: [],
      waterEdits: [],
      riverOverrides: {},
      lakeOverrides: { [victim.editId]: { deleted: true } },
      preview: {
        gridSize: 2,
        sizeM: 3200,
        minElev: 410,
        maxElev: 430,
        heights: dummy4,
        waterSurface: dummy4,
        waterSdf: dummy4,
        waterSdfLevel: dummy4,
        biomeMask: dummyU8,
        bankMask: dummyU8,
        bankWeight: dummy4,
        colorTintRgb: new Uint8Array(12),
        rivers: [],
        lakes: [],
        editMetas: [],
        seaLevelY: null,
      },
    };
    const serialized = serializeMapPayload(minMeta, payloadData);
    const roundTripped = deserializeMapPayload(JSON.stringify(serialized));
    expect(roundTripped.data.params.autoRivers).toBe(false);
    expect(roundTripped.data.params.autoLakes).toBe(true);
    expect(roundTripped.data.params.lakeMinSize).toBe(1.4);
    expect(roundTripped.data.params.lakeDepth).toBe(1.25);
    expect(roundTripped.data.lakeOverrides?.[victim.editId]?.deleted).toBe(true);
  });

  it('is deterministic across repeated calls', () => {
    const aSize = 48;
    const aSpan = 16000;
    const rawDem = makeValleyWithBasins(aSize, aSpan, {
      baseElev: 380,
      slopeZ: -200,
      valleyWidthM: 2600,
      valleyDepthM: 120,
      basins: [{ cx: -300, cz: 200, rx: 900, rz: 800, depthM: 6 }],
    });
    const analysis = buildFlowAnalysisFromGrid(rawDem, aSize, aSpan);
    const g = 65;
    const sizeM = 3000;
    const spacingM = sizeM / (g - 1);
    const inner = makeValleyWithBasins(g, sizeM, {
      baseElev: 380,
      slopeZ: -45,
      valleyWidthM: 850,
      valleyDepthM: 75,
      basins: [{ cx: -300, cz: 200, rx: 220, rz: 190, depthM: 3.5 }],
    });
    const biome = new Uint8Array(g * g).fill(BIOME_FOREST);

    const a = buildRiversAndCarve(analysis, inner, biome, g, sizeM, spacingM, 250, 560, { ...DEFAULT_MAP_SLIDERS });
    const b = buildRiversAndCarve(analysis, inner, biome, g, sizeM, spacingM, 250, 560, { ...DEFAULT_MAP_SLIDERS });

    expect(a.rivers.length).toBe(b.rivers.length);
    expect(a.lakes.length).toBe(b.lakes.length);
    for (let i = 0; i < a.lakes.length; i++) {
      expect(a.lakes[i].editId).toBe(b.lakes[i].editId);
      expect(a.lakes[i].levelM).toBe(b.lakes[i].levelM);
      expect(a.lakes[i].waterKind).toBe(b.lakes[i].waterKind);
    }
  });

  it('couples narrow streams via waterSdf into computeMapEcology moisture/wetness', () => {
    const g = 65;
    const sizeM = 2000;
    const heights = new Float32Array(g * g).fill(310);
    const biome = new Uint8Array(g * g).fill(BIOME_GRASS);
    const bankMask = new Uint8Array(g * g);
    const bankWeight = new Uint8Array(g * g);
    const activeWater = new Float32Array(g * g).fill(Number.NaN); // Intentionally empty at coarse grid points

    // Create a waterSdf with a narrow stream channel running right down the center (x = sizeM/2)
    const sdfSize = 128;
    const drySdf = new Float32Array(sdfSize * sdfSize).fill(WATER_SDF_INF);
    const streamSdf = new Float32Array(sdfSize * sdfSize).fill(WATER_SDF_INF);
    const cellM = sizeM / (sdfSize - 1);
    for (let z = 0; z < sdfSize; z++) {
      for (let x = 0; x < sdfSize; x++) {
        streamSdf[z * sdfSize + x] = Math.abs(x - sdfSize * 0.5) * cellM;
      }
    }

    const dryEco = computeMapEcology({
      heights,
      gridSize: g,
      sizeM,
      biomeMask: biome,
      bankMask,
      bankWeight,
      activeWaterSurface: activeWater,
      waterSdf: drySdf,
      waterSdfSize: sdfSize,
      lat: 49.0,
      lon: 14.7,
      treeLineM: 1800,
      outSize: 64,
    });
    const wetEco = computeMapEcology({
      heights,
      gridSize: g,
      sizeM,
      biomeMask: biome,
      bankMask,
      bankWeight,
      activeWaterSurface: activeWater,
      waterSdf: streamSdf,
      waterSdfSize: sdfSize,
      lat: 49.0,
      lon: 14.7,
      treeLineM: 1800,
      outSize: 64,
    });

    // Center column near the narrow SDF stream must gain stronger riparian/wetland influence than dry baseline
    const centerIdx = 32 * 64 + 32;
    const dryRiparian = dryEco.typeWeights[centerIdx * FOREST_WEIGHT_COUNT + 5];
    const wetRiparian = wetEco.typeWeights[centerIdx * FOREST_WEIGHT_COUNT + 5];
    const dryWetland = (dryEco.surfaceRgba?.[centerIdx * 4] ?? 0) + dryEco.typeWeights[centerIdx * FOREST_WEIGHT_COUNT + 7];
    const wetWetland = (wetEco.surfaceRgba?.[centerIdx * 4] ?? 0) + wetEco.typeWeights[centerIdx * FOREST_WEIGHT_COUNT + 7];
    expect(wetRiparian + wetWetland).toBeGreaterThan(dryRiparian + dryWetland);
  });
});
