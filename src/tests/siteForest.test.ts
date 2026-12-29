import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSiteForestOverpassQuery,
  computeNeedleleavedShareFromOverpass,
  fetchSiteNeedleleavedShare,
  leafTypeNeedleWeight,
} from '../data/siteForest';
import {
  dominantClimateKind,
  estimateClimateWeights,
  getActiveNeedleleavedShare,
  isNeedleleavedOverrideActive,
  lookupClimateWeights,
  NEEDLELEAVED_TEMPERATE_THRESHOLD,
  setActiveNeedleleavedShare,
} from '../world/climate';

afterEach(() => {
  setActiveNeedleleavedShare(null);
  vi.restoreAllMocks();
});

describe('siteForest OSM leaf_type needleleaved share', () => {
  it('builds Overpass QL querying natural=wood and landuse=forest with leaf_type', () => {
    const q = buildSiteForestOverpassQuery(37.7, -119.65, 37.8, -119.53);
    expect(q).toContain('way["natural"="wood"]["leaf_type"]');
    expect(q).toContain('relation["natural"="wood"]["leaf_type"]');
    expect(q).toContain('way["landuse"="forest"]["leaf_type"]');
    expect(q).toContain('relation["landuse"="forest"]["leaf_type"]');
    expect(q).toContain('out tags bb;');
  });

  it('maps leaf_type tags to exact weights', () => {
    expect(leafTypeNeedleWeight('needleleaved')).toBe(1);
    expect(leafTypeNeedleWeight(' Mixed ')).toBe(0.5);
    expect(leafTypeNeedleWeight('broadleaved')).toBe(0);
    expect(leafTypeNeedleWeight('leafless')).toBeNull();
    expect(leafTypeNeedleWeight(undefined)).toBeNull();
  });

  it('weights needleleaved share by polygon bounding-box area and ignores invalid entries', () => {
    const payload = {
      elements: [
        // 0.02 x 0.02 deg needleleaved (area 4 units) -> weight 1
        {
          id: 1,
          type: 'way',
          tags: { landuse: 'forest', leaf_type: 'needleleaved' },
          bounds: { minlat: 37.70, minlon: -119.60, maxlat: 37.72, maxlon: -119.58 },
        },
        // 0.01 x 0.02 deg mixed (area 2 units) -> weight 0.5
        {
          id: 2,
          type: 'way',
          tags: { natural: 'wood', leaf_type: 'mixed' },
          bounds: { minlat: 37.72, minlon: -119.60, maxlat: 37.73, maxlon: -119.58 },
        },
        // 0.01 x 0.02 deg broadleaved via geometry fallback (area 2 units) -> weight 0
        {
          id: 3,
          type: 'way',
          tags: { natural: 'wood', leaf_type: 'broadleaved' },
          geometry: [
            { lat: 37.73, lon: -119.60 },
            { lat: 37.73, lon: -119.58 },
            { lat: 37.74, lon: -119.58 },
          ],
        },
        // Ignored: unknown leaf_type
        {
          id: 4,
          type: 'way',
          tags: { landuse: 'forest', leaf_type: 'unknown' },
          bounds: { minlat: 37.70, minlon: -119.60, maxlat: 37.80, maxlon: -119.50 },
        },
        // Ignored: not forest/wood
        {
          id: 5,
          type: 'way',
          tags: { landuse: 'orchard', leaf_type: 'broadleaved' },
          bounds: { minlat: 37.70, minlon: -119.60, maxlat: 37.80, maxlon: -119.50 },
        },
      ],
    };

    const share = computeNeedleleavedShareFromOverpass(payload);
    expect(share).not.toBeNull();
    // (4*1 + 2*0.5 + 2*0) / (4 + 2 + 2) = 5 / 8 = 0.625 (up to tiny cos(lat) variation < 1e-3)
    expect(share!).toBeCloseTo(0.625, 3);
  });

  it('returns null when no usable forest data is present or fetch fails', async () => {
    expect(computeNeedleleavedShareFromOverpass({ elements: [] })).toBeNull();
    expect(computeNeedleleavedShareFromOverpass(null)).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    expect(await fetchSiteNeedleleavedShare(37.745, -119.59, 7000)).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    expect(await fetchSiteNeedleleavedShare(37.745, -119.59, 7000)).toBeNull();
  });

  it('switches off warm-belt climates when needleleaved share >= 0.6 and restores on clear', () => {
    // Baseline warm-belt locations
    expect(dominantClimateKind(lookupClimateWeights(37.98, 23.72))).toBe('mediterranean'); // Athens
    expect(dominantClimateKind(lookupClimateWeights(-2.3, 34.8))).toBe('savanna'); // Serengeti
    expect(dominantClimateKind(lookupClimateWeights(23.8, 11.2))).toBe('hotDesert'); // Sahara
    expect(dominantClimateKind(lookupClimateWeights(-3.1, -60.0))).toBe('tropicalRainforest'); // Amazon
    expect(dominantClimateKind(lookupClimateWeights(21.3, -157.85))).toBe('tropicalParadise'); // Hawaii

    // Below threshold: no override
    setActiveNeedleleavedShare(NEEDLELEAVED_TEMPERATE_THRESHOLD - 0.01);
    expect(isNeedleleavedOverrideActive()).toBe(false);
    expect(dominantClimateKind(lookupClimateWeights(37.98, 23.72))).toBe('mediterranean');

    // At/above threshold: pure temperate everywhere
    setActiveNeedleleavedShare(NEEDLELEAVED_TEMPERATE_THRESHOLD);
    expect(getActiveNeedleleavedShare()).toBe(0.6);
    expect(isNeedleleavedOverrideActive()).toBe(true);
    for (const [lat, lon] of [
      [37.98, 23.72],
      [-2.3, 34.8],
      [23.8, 11.2],
      [-3.1, -60.0],
      [21.3, -157.85],
    ]) {
      const w = estimateClimateWeights(lat, lon, 0.05);
      expect(w).toEqual({
        temperate: 1,
        mediterranean: 0,
        savanna: 0,
        hotDesert: 0,
        tropicalRainforest: 0,
        tropicalParadise: 0,
      });
    }

    // Clearing restores normal coordinate-based lookup
    setActiveNeedleleavedShare(null);
    expect(getActiveNeedleleavedShare()).toBeNull();
    expect(isNeedleleavedOverrideActive()).toBe(false);
    expect(dominantClimateKind(lookupClimateWeights(37.98, 23.72))).toBe('mediterranean');
  });
});
