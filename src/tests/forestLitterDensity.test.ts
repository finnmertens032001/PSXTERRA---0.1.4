import { describe, expect, it } from 'vitest';
import { buildTreeLitterMap } from '../terrain/litterMap';
import type { BakedTreeData } from '../terrain/mapTypes';
import { SPECIES_BROADLEAF, SPECIES_CONIFER } from '../world/forestField';

function makeMap(
  trees: Array<{ wx: number; wz: number; heightM: number; species: number; id: number }>,
  sizeM = 512,
  texSize = 256,
) {
  const cellSizeM = 64;
  const halfM = sizeM * 0.5;
  const byCell = new Map<string, typeof trees>();
  for (const t of trees) {
    const cx = Math.floor(t.wx / cellSizeM);
    const cz = Math.floor(t.wz / cellSizeM);
    const key = `${cx},${cz}`;
    const list = byCell.get(key) ?? [];
    list.push(t);
    byCell.set(key, list);
  }
  const baked: BakedTreeData = {
    cellSizeM,
    spacingM: 4.5,
    seed: 99,
    totalTrees: trees.length,
    cells: Array.from(byCell.entries()).map(([key, list]) => {
      const [cx, cz] = key.split(',').map(Number);
      return {
        cx,
        cz,
        count: list.length,
        localX: Uint16Array.from(
          list.map((t) => Math.max(0, Math.min(65535, Math.round(((t.wx - cx * cellSizeM) / cellSizeM) * 65535)))),
        ),
        localZ: Uint16Array.from(
          list.map((t) => Math.max(0, Math.min(65535, Math.round(((t.wz - cz * cellSizeM) / cellSizeM) * 65535)))),
        ),
        species: Uint8Array.from(list.map((t) => t.species)),
        size: Uint16Array.from(
          list.map((t) => Math.max(0, Math.min(65535, Math.round(((t.heightM - 2.0) / 43.0) * 65535)))),
        ),
        id: Uint32Array.from(list.map((t) => t.id)),
      };
    }),
  };
  return buildTreeLitterMap(baked, sizeM, halfM, texSize);
}

function stats(rgba: Uint8Array) {
  let maxA = 0;
  let nonZero = 0;
  let sumA = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i];
    if (a > maxA) maxA = a;
    if (a > 0) {
      nonZero++;
      sumA += a;
    }
  }
  return { maxA, nonZero, sumA };
}

describe('density- and height-aware organic tree litter map', () => {
  it('scales litter strength and footprint naturally with tree height', () => {
    const young = stats(makeMap([{ wx: 0, wz: 0, heightM: 7, species: SPECIES_BROADLEAF, id: 101 }]).rgba);
    const mature = stats(makeMap([{ wx: 0, wz: 0, heightM: 28, species: SPECIES_BROADLEAF, id: 101 }]).rgba);

    expect(young.maxA).toBeGreaterThan(0);
    expect(mature.maxA).toBeGreaterThan(young.maxA);
    expect(mature.nonZero).toBeGreaterThan(young.nonZero * 2);
  });

  it('keeps lone sparse trees subtle while dense overlapping stands blend into rich floor', () => {
    const lone = stats(makeMap([{ wx: 0, wz: 0, heightM: 18, species: SPECIES_BROADLEAF, id: 202 }]).rgba);
    const denseTrees = [
      { wx: 0, wz: 0, heightM: 22, species: SPECIES_BROADLEAF, id: 1 },
      { wx: 4, wz: 2, heightM: 24, species: SPECIES_BROADLEAF, id: 2 },
      { wx: -3, wz: 4, heightM: 20, species: SPECIES_CONIFER, id: 3 },
      { wx: 2, wz: -4, heightM: 25, species: SPECIES_BROADLEAF, id: 4 },
      { wx: -4, wz: -3, heightM: 21, species: SPECIES_CONIFER, id: 5 },
      { wx: 0, wz: 5, heightM: 23, species: SPECIES_BROADLEAF, id: 6 },
    ];
    const dense = stats(makeMap(denseTrees).rgba);

    // Lone tree stays well below saturated carpet
    expect(lone.maxA).toBeLessThan(150);
    // Dense overlapping stand reaches substantially richer coverage
    expect(dense.maxA).toBeGreaterThan(lone.maxA + 60);
    expect(dense.maxA).toBeGreaterThan(180);
  });

  it('produces deterministic, non-circular organically lobed patches and leaves distant meadows at zero', () => {
    const runA = makeMap([{ wx: 0, wz: 0, heightM: 30, species: SPECIES_BROADLEAF, id: 777 }]);
    const runB = makeMap([{ wx: 0, wz: 0, heightM: 30, species: SPECIES_BROADLEAF, id: 777 }]);
    expect(runA.rgba).toEqual(runB.rgba);

    // Far clearing corner stays strictly zero (zero smear away from real trees)
    expect(runA.rgba[3]).toBe(0);
    expect(runA.rgba[(255 * 256 + 255) * 4 + 3]).toBe(0);

    // Sample the 4 cardinal offsets 4 texels from center; an organically lobed ellipse should not be perfectly symmetric
    const c = 128;
    const n = runA.rgba[((c - 4) * 256 + c) * 4 + 3];
    const s = runA.rgba[((c + 4) * 256 + c) * 4 + 3];
    const w = runA.rgba[(c * 256 + (c - 4)) * 4 + 3];
    const e = runA.rgba[(c * 256 + (c + 4)) * 4 + 3];
    const vals = [n, s, w, e];
    expect(Math.max(...vals)).toBeGreaterThan(Math.min(...vals));
  });
});
