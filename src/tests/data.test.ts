import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeTerrariumRgba, sampleDemBilinear, terrariumUrl } from '../data/elevation';
import { esriImageryUrl } from '../data/imagery';
import { stylizeSatelliteBuffer } from '../data/satStyle';
import { LruCache } from '../data/cache';
import {
  buildPlaceQueryVariants,
  dedupePlaceResults,
  foldDiacritics,
  resetPlaceSearchState,
  searchPlaceNominatim,
} from '../data/nominatim';
import { EARTHY_TERRAIN_PALETTE } from '../style/palettes';

describe('elevation & imagery clients', () => {
  it('decodes AWS Terrarium formula R*256 + G + B/256 - 32768', () => {
    // Sea level (0m) -> 32768 = 128*256 + 0 + 0
    // 1000.5m -> 33768.5 = 131*256 + 232 + 128/256
    const img = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([128, 0, 0, 255, 131, 232, 128, 255]),
    };
    const h = decodeTerrariumRgba(img);
    expect(h[0]).toBeCloseTo(0, 4);
    expect(h[1]).toBeCloseTo(1000.5, 4);
  });

  it('uses correct URL order (terrarium z/x/y, esri z/y/x)', () => {
    expect(terrariumUrl(13, 4665, 2900)).toContain('/13/4665/2900.png');
    expect(esriImageryUrl(13, 4665, 2900)).toContain('/tile/13/2900/4665');
  });

  it('samples DEM bilinearly', () => {
    const dem = {
      key: '13/0/0',
      x: 0,
      y: 0,
      z: 13,
      width: 2,
      height: 2,
      heights: new Float32Array([0, 10, 20, 30]),
    };
    expect(sampleDemBilinear(dem, 0.5, 0.5)).toBeCloseTo(15, 5);
  });

  it('stylizes satellite buffer into target size using earthy palette', () => {
    const src = {
      width: 4,
      height: 4,
      data: new Uint8ClampedArray(4 * 4 * 4).fill(180),
    };
    const out = stylizeSatelliteBuffer(src, 16, EARTHY_TERRAIN_PALETTE, 0.4, 0.35);
    expect(out.width).toBe(16);
    expect(out.height).toBe(16);
    expect(out.data.length).toBe(16 * 16 * 4);
    const r = out.data[0];
    const g = out.data[1];
    const b = out.data[2];
    const matched = EARTHY_TERRAIN_PALETTE.some((p) => p[0] === r && p[1] === g && p[2] === b);
    expect(matched).toBe(true);
  });
});

describe('cache', () => {
  it('evicts least-recently-used entries in LruCache', () => {
    const c = new LruCache<number>(2);
    c.set('a', 1);
    c.set('b', 2);
    expect(c.get('a')).toBe(1);
    c.set('c', 3);
    expect(c.has('b')).toBe(false);
    expect(c.get('a')).toBe(1);
    expect(c.get('c')).toBe(3);
  });
});

describe('place search lookalike and transliteration variants', () => {
  it('generates Icelandic thorn and transliteration variants for Pórsmörk and ASCII spellings', () => {
    const v1 = buildPlaceQueryVariants('Pórsmörk');
    expect(v1[0]).toBe('Pórsmörk');
    expect(v1).toContain('Þórsmörk');
    expect(v1).toContain('Thórsmörk');

    const v2 = buildPlaceQueryVariants('porsmork');
    expect(v2).toContain('þorsmork');
    expect(v2).toContain('thorsmork');

    const v3 = buildPlaceQueryVariants('Thorsmork');
    expect(v3).toContain('Þorsmork');

    const v4 = buildPlaceQueryVariants('Grossglockner');
    expect(v4).toContain('Großglockner');

    expect(buildPlaceQueryVariants('Lake Garda')).toEqual(['Lake Garda']);
  });

  it('folds diacritics and special Latin letters consistently', () => {
    expect(foldDiacritics('Þórsmörk')).toBe('Thorsmork');
    expect(foldDiacritics('Großglockner')).toBe('Grossglockner');
    expect(foldDiacritics('Tromsø')).toBe('Tromso');
    expect(foldDiacritics('Łódź')).toBe('Lodz');
  });

  it('deduplicates nearly identical place coordinates while preserving priority order', () => {
    const merged = dedupePlaceResults([
      [{ displayName: 'Þórsmörk, Iceland', lat: 63.6801, lon: -19.4832 }],
      [
        { displayName: 'Thorsmork Valley, Iceland', lat: 63.6804, lon: -19.4831 },
        { displayName: 'Skógar, Iceland', lat: 63.5297, lon: -19.5122 },
      ],
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0].displayName).toBe('Þórsmörk, Iceland');
    expect(merged[1].displayName).toBe('Skógar, Iceland');
  });

  it('circuit-breaks Photon after a failure and skips it on subsequent Nominatim fallback searches', async () => {
    resetPlaceSearchState();
    let photonCalls = 0;
    let nominatimCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('photon.komoot.io')) {
        photonCalls++;
        throw new Error('Photon unreachable');
      }
      nominatimCalls++;
      if (url.includes(encodeURIComponent('Þórsmörk'))) {
        return {
          ok: true,
          json: async () => [
            { display_name: 'Þórsmörk, Iceland', lat: '63.6801', lon: '-19.4832' },
          ],
        };
      }
      return { ok: true, json: async () => [] };
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const first = await searchPlaceNominatim('Pórsmörk');
      expect(first[0]?.displayName).toBe('Þórsmörk, Iceland');
      expect(photonCalls).toBe(2);
      expect(nominatimCalls).toBe(2);

      // Second query must skip Photon immediately during cooldown
      const second = await searchPlaceNominatim('Þórsmörk');
      expect(second[0]?.displayName).toBe('Þórsmörk, Iceland');
      expect(photonCalls).toBe(2);
    } finally {
      vi.unstubAllGlobals();
      resetPlaceSearchState();
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetPlaceSearchState();
});
