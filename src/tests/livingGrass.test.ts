import { describe, expect, it } from 'vitest';
import { BIOME_GRASS, BIOME_ROCK, BIOME_SAND, BIOME_WATER } from '../terrain/mapTypes';
import {
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_NONE,
  FOREST_TYPE_OPEN_DECIDUOUS,
  FOREST_TYPE_OPEN_PINE,
  FOREST_TYPE_OPEN_SPRUCE,
  FOREST_TYPE_PINE_HEATH,
  FOREST_TYPE_SUNNY_GLADE,
} from '../world/biomeEcology';
import {
  buildGrassClusterGeometryData,
  computeGrassClusterTint,
  evaluateGrassHabitat,
  type GrassClusterVariant,
} from '../world/livingGrassField';
import { GrassInteractionField, type GrassBendSample } from '../world/grassInteractionField';

describe('Living Grass System — meadow & habitat integration', () => {
  it('produces dense varied coverage in open meadows and sunny glades with natural gaps', () => {
    const coverages: number[] = [];
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const res = evaluateGrassHabitat({
          wx: x * 7.5,
          wz: z * 7.5,
          seed: 42,
          biomeCode: BIOME_GRASS,
          forestType: FOREST_TYPE_NONE,
          forestDensity: 0.02,
          shade: 0.02,
          moisture: 0.56,
          altRatio: 0.25,
          slopeDeg: 4,
          normalY: 0.99,
          waterDistM: 80,
          snowCoverage: 0,
          bankWeight: 0,
          season: 'summer',
        });
        expect(res.habitat).toBe('meadow');
        coverages.push(res.coverage);
      }
    }
    const mean = coverages.reduce((a, b) => a + b, 0) / coverages.length;
    const min = Math.min(...coverages);
    const max = Math.max(...coverages);
    expect(mean).toBeGreaterThan(0.5);
    expect(max).toBeGreaterThan(0.75);
    // Natural variation across the meadow (not a uniform wall of identical coverage)
    expect(max - min).toBeGreaterThan(0.15);

    const glade = evaluateGrassHabitat({
      wx: 120,
      wz: 80,
      seed: 42,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_SUNNY_GLADE,
      forestDensity: 0.04,
      shade: 0.04,
      moisture: 0.58,
      altRatio: 0.25,
      slopeDeg: 2,
      normalY: 0.998,
      waterDistM: 60,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    expect(glade.coverage).toBeGreaterThan(0.8);
  });

  it('keeps dense deciduous, spruce/boreal, and pine forests litter-dominated', () => {
    for (const ft of [FOREST_TYPE_BROADLEAF, FOREST_TYPE_BOREAL, FOREST_TYPE_PINE_HEATH]) {
      const res = evaluateGrassHabitat({
        wx: 100,
        wz: 100,
        seed: 7,
        biomeCode: BIOME_GRASS,
        forestType: ft,
        forestDensity: 0.72,
        shade: 0.75,
        moisture: 0.55,
        altRatio: 0.25,
        slopeDeg: 6,
        normalY: 0.99,
        waterDistM: 80,
        snowCoverage: 0,
        bankWeight: 0,
        season: 'summer',
      });
      expect(res.habitat).toBe('dense_forest');
      expect(res.coverage).toBeLessThanOrEqual(0.13);
    }
  });

  it('gives open woodlands intermediate patchy coverage and smooth forest-edge ramps', () => {
    const openDecid = evaluateGrassHabitat({
      wx: 40,
      wz: 40,
      seed: 13,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_OPEN_DECIDUOUS,
      forestDensity: 0.34,
      shade: 0.30,
      moisture: 0.55,
      altRatio: 0.22,
      slopeDeg: 5,
      normalY: 0.995,
      waterDistM: 50,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    const openSpruce = evaluateGrassHabitat({
      wx: 40,
      wz: 40,
      seed: 13,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_OPEN_SPRUCE,
      forestDensity: 0.34,
      shade: 0.35,
      moisture: 0.55,
      altRatio: 0.22,
      slopeDeg: 5,
      normalY: 0.995,
      waterDistM: 50,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    const openPine = evaluateGrassHabitat({
      wx: 40,
      wz: 40,
      seed: 13,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_OPEN_PINE,
      forestDensity: 0.34,
      shade: 0.35,
      moisture: 0.45,
      altRatio: 0.22,
      slopeDeg: 5,
      normalY: 0.995,
      waterDistM: 50,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    expect(openDecid.habitat).toBe('open_woodland');
    expect(openSpruce.habitat).toBe('open_woodland');
    expect(openPine.habitat).toBe('open_woodland');
    expect(openDecid.coverage).toBeGreaterThan(openPine.coverage);

    // Smooth monotonic ramp across forest edge density [0.10 -> 0.34]
    const edgeNear = evaluateGrassHabitat({
      wx: 10,
      wz: 10,
      seed: 9,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_BROADLEAF,
      forestDensity: 0.12,
      shade: 0.12,
      moisture: 0.55,
      altRatio: 0.2,
      slopeDeg: 4,
      normalY: 0.99,
      waterDistM: 60,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    const edgeMid = evaluateGrassHabitat({
      wx: 10,
      wz: 10,
      seed: 9,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_BROADLEAF,
      forestDensity: 0.22,
      shade: 0.22,
      moisture: 0.55,
      altRatio: 0.2,
      slopeDeg: 4,
      normalY: 0.99,
      waterDistM: 60,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    const edgeDeep = evaluateGrassHabitat({
      wx: 10,
      wz: 10,
      seed: 9,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_BROADLEAF,
      forestDensity: 0.33,
      shade: 0.33,
      moisture: 0.55,
      altRatio: 0.2,
      slopeDeg: 4,
      normalY: 0.99,
      waterDistM: 60,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    expect(edgeNear.coverage).toBeGreaterThan(edgeMid.coverage);
    expect(edgeMid.coverage).toBeGreaterThan(edgeDeep.coverage);
  });

  it('suppresses grass on water, sand, cliffs, deep snow, and warm arid biomes while allowing sparse soil-shelf tufts on rock', () => {
    const base = {
      wx: 50,
      wz: 50,
      seed: 1,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_NONE,
      forestDensity: 0,
      shade: 0,
      moisture: 0.5,
      altRatio: 0.2,
      slopeDeg: 4,
      normalY: 0.99,
      waterDistM: 50,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer' as const,
    };
    expect(evaluateGrassHabitat({ ...base, biomeCode: BIOME_WATER }).coverage).toBe(0);
    expect(evaluateGrassHabitat({ ...base, waterDistM: 0.2 }).coverage).toBe(0);
    expect(evaluateGrassHabitat({ ...base, biomeCode: BIOME_SAND }).coverage).toBe(0);
    expect(evaluateGrassHabitat({ ...base, normalY: 0.72, slopeDeg: 44 }).coverage).toBe(0);
    expect(evaluateGrassHabitat({ ...base, snowCoverage: 0.7 }).coverage).toBe(0);
    expect(evaluateGrassHabitat({ ...base, forestType: FOREST_TYPE_HOT_DESERT }).coverage).toBe(0);

    const rockyShelf = evaluateGrassHabitat({ ...base, biomeCode: BIOME_ROCK, slopeDeg: 14, normalY: 0.97 });
    expect(rockyShelf.habitat).toBe('rock');
    expect(rockyShelf.coverage).toBeLessThan(0.25);
  });

  it('computes restrained natural PS1 grass colors (no hyper-saturated neon greens)', () => {
    const hab = evaluateGrassHabitat({
      wx: 30,
      wz: 45,
      seed: 17,
      biomeCode: BIOME_GRASS,
      forestType: FOREST_TYPE_NONE,
      forestDensity: 0,
      shade: 0,
      moisture: 0.55,
      altRatio: 0.2,
      slopeDeg: 3,
      normalY: 0.99,
      waterDistM: 40,
      snowCoverage: 0,
      bankWeight: 0,
      season: 'summer',
    });
    const [r, g, b] = computeGrassClusterTint(30, 45, 17, hab, 'summer', false);
    expect(r).toBeGreaterThan(0.3);
    expect(g).toBeGreaterThan(0.35);
    expect(b).toBeGreaterThan(0.22);
    // Avoid garish neon green dominance
    expect(g - r).toBeLessThan(0.32);
    expect(g).toBeLessThanOrEqual(1.04);
  });
});

describe('Living Grass System — low-poly 3D blade cluster geometry', () => {
  it('builds genuine multi-blade 3D cluster geometries rooted below y=0 (not crossed X-planes)', () => {
    const variants: GrassClusterVariant[] = [0, 1, 2, 3];
    for (const v of variants) {
      const geo = buildGrassClusterGeometryData(v);
      expect(geo.bladeCount).toBeGreaterThanOrEqual(3);
      expect(geo.triangleCount).toBeGreaterThanOrEqual(3);
      expect(geo.indices.length).toBe(geo.triangleCount * 3);

      let minY = Infinity;
      let maxY = -Infinity;
      let minBend = Infinity;
      let maxBend = -Infinity;
      const phases = new Set<number>();

      for (let i = 0; i < geo.vertexCount; i++) {
        const y = geo.positions[i * 3 + 1];
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const bw = geo.bendWeights[i];
        if (bw < minBend) minBend = bw;
        if (bw > maxBend) maxBend = bw;
        phases.add(geo.bladePhases[i]);
      }

      // Seated slightly below y=0 so blades never float on sloped terrain
      expect(minY).toBeLessThan(0);
      expect(maxY).toBeGreaterThan(0.25);
      // Roots anchored (0) and tips flexible (1)
      expect(minBend).toBeCloseTo(0, 4);
      expect(maxBend).toBeCloseTo(1, 4);
      // Blades carry distinct per-blade sway phases
      expect(phases.size).toBe(geo.bladeCount);
    }

    // Mid-LOD variant has noticeably fewer triangles than near dense tuft
    const nearDense = buildGrassClusterGeometryData(0);
    const midLod = buildGrassClusterGeometryData(3);
    expect(midLod.triangleCount).toBeLessThan(nearDense.triangleCount);
  });
});

describe('GrassInteractionField — player, physical logs & recovery', () => {
  const sample = (field: GrassInteractionField, x: number, z: number): GrassBendSample => {
    const out: GrassBendSample = { dirX: 0, dirZ: 0, flatten: 0, persistence: 0 };
    field.sampleAt(x, z, out);
    return out;
  };

  it('compresses grass under stationary player and leaves directional wake when moving', () => {
    const f = new GrassInteractionField();
    f.reset(0, 0);

    // Stationary feet gently compress grass right underneath
    f.stampPlayer(0, 0, 0.016, true);
    f.stampPlayer(0, 0, 0.016, true);
    expect(sample(f, 0, 0).flatten).toBeGreaterThan(0.32);
    expect(sample(f, 5, 5).flatten).toBe(0);

    // Walk forward along +X
    f.stampPlayer(0.25, 0, 0.05, true);
    const ahead = sample(f, 0.7, 0);
    expect(ahead.flatten).toBeGreaterThan(0.1);
    expect(ahead.dirX).toBeGreaterThan(0.05);
  });

  it('flattens oriented log capsule footprint while edges stay partially upright and dragged logs bend with velocity', () => {
    const f = new GrassInteractionField();
    f.reset(0, 0);

    // Resting log running along X from -2.5 to +2.5 at z=0, radius 0.30
    f.stampCapsule(-2.5, 0, 2.5, 0, 0.30, 0, 0, 0.92, 0.88);
    const underCenter = sample(f, 0, 0);
    const underEnd = sample(f, 2.2, 0);
    const fringe = sample(f, 0, 0.58);
    const farSide = sample(f, 0, 2.0);
    const pastTip = sample(f, 4.0, 0);

    expect(underCenter.flatten).toBeGreaterThan(0.85);
    expect(underEnd.flatten).toBeGreaterThan(0.85);
    expect(fringe.flatten).toBeGreaterThan(0.05);
    expect(fringe.flatten).toBeLessThan(underCenter.flatten);
    expect(farSide.flatten).toBe(0);
    expect(pastTip.flatten).toBe(0);

    // Dragged log moving along +Z bends grass toward +Z
    const f2 = new GrassInteractionField();
    f2.reset(0, 0);
    f2.stampCapsule(-1.5, 0, 1.5, 0, 0.25, 0, 3.0, 0.9, 0.6);
    const dragged = sample(f2, 0, 0);
    expect(dragged.dirZ).toBeGreaterThan(0.25);
  });

  it('recovers lightly brushed grass faster than heavily flattened grass under dropped logs', () => {
    const f = new GrassInteractionField();
    f.reset(0, 0);

    f.stampCircle(-3, 0, 0.9, 1, 0, 0.85, 0.10); // light footstep brush
    f.stampCapsule(2, -1, 2, 1, 0.32, 0, 0, 0.85, 0.92); // heavy log crush

    for (let i = 0; i < 15; i++) f.stepRecovery(0.2); // 3.0 s elapsed

    const light = sample(f, -3, 0).flatten;
    const heavy = sample(f, 2, 0).flatten;
    expect(light).toBeLessThan(heavy * 0.5);
    expect(heavy).toBeGreaterThan(0.2);

    // Eventually recovers all the way upright
    for (let i = 0; i < 160; i++) f.stepRecovery(0.25);
    expect(sample(f, -3, 0).flatten).toBe(0);
    expect(sample(f, 2, 0).flatten).toBe(0);
  });

  it('preserves world-space trails when recentering the sliding interaction window', () => {
    const f = new GrassInteractionField();
    f.reset(0, 0);

    f.stampCapsule(-1, 2, 1, 2, 0.3, 0, 0, 0.9, 0.85);
    const before = sample(f, 0, 2).flatten;
    expect(before).toBeGreaterThan(0.8);

    // Move player several grid cells away
    f.recenter(4.5, -3.0);
    const after = sample(f, 0, 2).flatten;
    expect(after).toBeCloseTo(before, 2);

    // Far out-of-range coordinates remain clean
    expect(sample(f, 40, 40).flatten).toBe(0);
  });

  it('packs RGBA8 DataTexture cleanly with neutral center bytes and clamped bounds', () => {
    const f = new GrassInteractionField();
    f.reset(0, 0);
    expect(f.syncRgbaIfDirty()).toBe(true);
    // Neutral cell encodes dir=(0,0) -> (128,128), flatten=0, persist=0
    expect(f.rgba[0]).toBe(128);
    expect(f.rgba[1]).toBe(128);
    expect(f.rgba[2]).toBe(0);
    expect(f.rgba[3]).toBe(0);

    f.stampCircle(0, 0, 1.0, 1, 0, 0.95, 0.8, 0.0);
    expect(f.syncRgbaIfDirty()).toBe(true);
    const mid = (32 * f.gridSize + 32) * 4;
    expect(f.rgba[mid]).toBeGreaterThan(150); // pushed +X
    expect(f.rgba[mid + 2]).toBeGreaterThan(150); // flattened
    expect(f.rgba[mid + 3]).toBeGreaterThan(100); // persistent
  });
});
