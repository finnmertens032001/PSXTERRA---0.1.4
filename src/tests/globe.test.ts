import { describe, expect, it } from 'vitest';
import { latLonToTileFloat, tileBoundsWorld, tileToLatLon } from '../core/geo';
import { createCenteredOrigin, tilesCoveringSquare } from '../terrain/heightfield';
import type { ImageDecoder, RgbaImage } from '../data/types';
import {
  chooseLocalDemZoom,
  chooseRegionalZoomForDistance,
  clampSelectionCenterForMapSize,
  computeAncestorUvRect,
  computeFootprintLocalBounds,
  computeFramingDistance,
  computeMapFootprintBounds,
  GLOBE_RADIUS,
  latLonToSphere,
  localWorldToLatLon,
  normalizeLon,
  projectLatLonToLocalWorld,
  sampleFootprintPerimeter,
  shortestLonDelta,
  slerpLatLon,
  sphereToLatLon,
  wrapTileX,
} from '../globe/globeGeo';
import { classifyTopoWaterPixel, estimateTopoSnowLineM, evaluateRetroTopoRgb } from '../globe/retroTopoStyle';
import { applySubtlePsxImageryStyle, GlobeTileProvider } from '../globe/tileProvider';
import {
  closestPointOnTileBounds,
  computeAtmosphereFactor,
  computeMaxTiltForAltitude,
  computeTileGeoBounds,
  deltaToLocalTangent,
  EARTH_RADIUS_M,
  formatAltitude,
  horizonDotThreshold,
  isTileVisibleFromHorizon,
  lerpAltitudeLog,
  localTangentToLatLon,
  MAX_TILE_ZOOM,
  shouldSplitTile,
  sphereDot,
} from '../globe/unifiedEarthMath';

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
}

function makeFakeTerrarium(w: number, h: number, elevM: number): RgbaImage {
  const raw = Math.round((elevM + 32768) * 256);
  const b = raw & 255;
  const g = (raw >> 8) & 255;
  const r = (raw >> 16) & 255;
  return makeSolidRgba(w, h, r, g, b);
}

describe('globeGeo sphere & coordinate math', () => {
  it('round-trips latLon <-> sphere across hemispheres & poles', () => {
    const samples = [
      { lat: 0, lon: 0 },
      { lat: 47.9498, lon: -124.3855 }, // Forks, WA
      { lat: 46.6535, lon: 25.0293 },   // Default Romania
      { lat: -33.8688, lon: 151.2093 }, // Sydney
      { lat: 35.6762, lon: 139.6503 },  // Tokyo
      { lat: 64.1466, lon: -21.9426 },  // Reykjavik
      { lat: -54.8019, lon: -68.303 },  // Ushuaia
    ];
    for (const s of samples) {
      const p = latLonToSphere(s.lat, s.lon, GLOBE_RADIUS);
      expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(GLOBE_RADIUS, 5);
      const back = sphereToLatLon(p.x, p.y, p.z);
      expect(back.lat).toBeCloseTo(s.lat, 4);
      expect(shortestLonDelta(s.lon, back.lon)).toBeCloseTo(0, 4);
    }
    const north = latLonToSphere(90, 0, GLOBE_RADIUS);
    expect(north.y).toBeCloseTo(GLOBE_RADIUS, 5);
    const south = latLonToSphere(-90, 0, GLOBE_RADIUS);
    expect(south.y).toBeCloseTo(-GLOBE_RADIUS, 5);
  });

  it('orients Americas (+Z), Europe/Africa (+X), Asia (-Z) with North up', () => {
    expect(latLonToSphere(0, 0, 1).x).toBeCloseTo(1, 5);
    expect(latLonToSphere(0, -90, 1).z).toBeCloseTo(1, 5);
    expect(latLonToSphere(0, 90, 1).z).toBeCloseTo(-1, 5);
    expect(latLonToSphere(0, 180, 1).x).toBeCloseTo(-1, 5);
  });

  it('slerps smoothly across the antimeridian', () => {
    const mid = slerpLatLon({ lat: 0, lon: 175 }, { lat: 0, lon: -175 }, 0.5);
    expect(Math.abs(Math.abs(mid.lon) - 180)).toBeLessThan(0.01);
    expect(mid.lat).toBeCloseTo(0, 4);
  });

  it('normalizes longitudes and wraps tile X across antimeridian', () => {
    expect(normalizeLon(190)).toBeCloseTo(-170, 5);
    expect(normalizeLon(-190)).toBeCloseTo(170, 5);
    expect(wrapTileX(-1, 3)).toBe(7);
    expect(wrapTileX(8, 3)).toBe(0);
  });

  it('projects local coordinates safely across the antimeridian', () => {
    const origin = createCenteredOrigin(0, 179.99, 10);
    const west = projectLatLonToLocalWorld(0, -179.99, origin);
    // 0.02 deg east at equator ~ 2.22 km (NOT ~40,000 km west!)
    expect(west.x).toBeGreaterThan(1800);
    expect(west.x).toBeLessThan(2700);
    expect(Math.abs(west.z)).toBeLessThan(1);

    const back = localWorldToLatLon(west.x, west.z, origin);
    expect(back.lat).toBeCloseTo(0, 4);
    expect(back.lon).toBeCloseTo(-179.99, 4);
  });

  it('matches exact 7×7 and 15×15 generator map dimensions and covering tile counts', () => {
    const forksLat = 47.9498;
    const forksLon = -124.3855;
    for (const km of [7, 15] as const) {
      const bounds = computeMapFootprintBounds(forksLat, forksLon, km, 13);
      expect(bounds.sizeM).toBe(km * 1000);
      expect(bounds.halfM).toBe(km * 500);
      expect(bounds.areaKm2).toBe(km * km);
      expect(bounds.coveringTileCount).toBe(tilesCoveringSquare(forksLat, forksLon, km * 1000, 13).length);

      const selOrigin = createCenteredOrigin(forksLat, forksLon, 13);
      const localBox = computeFootprintLocalBounds(forksLat, forksLon, km, selOrigin, 13);
      expect(localBox.minX).toBeCloseTo(-km * 500, 1);
      expect(localBox.maxX).toBeCloseTo(km * 500, 1);
      expect(localBox.minZ).toBeCloseTo(-km * 500, 1);
      expect(localBox.maxZ).toBeCloseTo(km * 500, 1);

      // Perimeter points stay strictly on exact ±halfM square in generator origin frame
      const perim = sampleFootprintPerimeter(forksLat, forksLon, km, selOrigin, 8, 13);
      expect(perim.length).toBe(32);
      for (const p of perim) {
        const onX = Math.abs(Math.abs(p.x) - km * 500) < 0.25;
        const onZ = Math.abs(Math.abs(p.z) - km * 500) < 0.25;
        expect(onX || onZ).toBe(true);
      }

      // Check tile math consistency with core/geo
      const tf = latLonToTileFloat(bounds.north, bounds.west, 13);
      const tb = tileBoundsWorld({ z: 13, x: Math.floor(tf.x), y: Math.floor(tf.y) }, selOrigin);
      expect(tb.sizeM).toBeCloseTo(selOrigin.tileSizeM, 4);
      const back = tileToLatLon(tf.x, tf.y, 13);
      expect(back.lat).toBeCloseTo(bounds.north, 5);
    }
  });

  it('computes correct ancestor UV sub-rect for parent fallback', () => {
    const uv = computeAncestorUvRect({ z: 5, x: 5, y: 7 }, 4);
    expect(uv.tile).toEqual({ z: 4, x: 2, y: 3 });
    expect(uv.uOffset).toBeCloseTo(0.5, 5);
    expect(uv.vOffset).toBeCloseTo(0.5, 5);
    expect(uv.uvScale).toBeCloseTo(0.5, 5);
  });

  it('clamps extreme high-latitude selection centers safely inside Web Mercator bounds', () => {
    const c = clampSelectionCenterForMapSize(89.5, 10, 15);
    expect(c.lat).toBeLessThan(85.05);
    expect(c.lon).toBe(10);
    expect(chooseRegionalZoomForDistance(32, 10)).toBeLessThan(chooseRegionalZoomForDistance(12, 10));
    expect([10, 11]).toContain(chooseLocalDemZoom(47.9498));
  });
});

describe('GlobeTileProvider caching, fallback & cancellation', () => {
  it('deduplicates, caches hits, decodes Terrarium, and falls back to parent tiles', async () => {
    const calls: string[] = [];
    const decoder: ImageDecoder = {
      async decodeImage() {
        throw new Error('unused');
      },
      async decodeUrl(url) {
        calls.push(url);
        if (url.includes('terrarium')) {
          return makeFakeTerrarium(8, 8, 512.25);
        }
        return makeSolidRgba(8, 8, 70, 120, 150);
      },
    };

    const provider = new GlobeTileProvider({
      useIdb: false,
      psxStyleStrength: 0.35,
      decoder,
    });

    // Dedup concurrent identical calls
    const [i1, i2] = await Promise.all([
      provider.fetchImagery({ z: 3, x: 2, y: 3 }, 10),
      provider.fetchImagery({ z: 3, x: 2, y: 3 }, 5),
    ]);
    expect(i1).toBe(i2);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain('/tile/3/3/2'); // Esri z/y/x order

    // Subsequent fetch hits LRU cache without network call
    const i3 = await provider.fetchImagery({ z: 3, x: 2, y: 3 }, 1);
    expect(i3).toBe(i1);
    expect(calls.length).toBe(1);

    // Child tile falls back to parent z=3 tile while unloaded
    const fb = provider.getImageryWithFallback(4, 5, 7, 0);
    expect(fb).not.toBeNull();
    expect(fb!.isExact).toBe(false);
    expect(fb!.match.tile).toEqual({ z: 3, x: 2, y: 3 });
    expect(fb!.match.uOffset).toBeCloseTo(0.5, 5);
    expect(fb!.match.vOffset).toBeCloseTo(0.5, 5);

    // DEM decode matches Terrarium formula
    const dem = await provider.fetchDem({ z: 10, x: 158, y: 356 }, 1);
    expect(calls[1]).toContain('/10/158/356.png'); // Terrarium z/x/y order
    expect(dem.heights[0]).toBeCloseTo(512.25, 2);

    // Fallback DEM sampling from parent z=10 for child z=11
    const h = provider.sampleDemTileWithFallback(11, 316, 712, 0.5, 0.5, 8);
    expect(h).toBeCloseTo(512.25, 2);

    provider.dispose();
  });

  it('applies subtle PSX styling without destroying image dimensions or alpha', () => {
    const src = makeSolidRgba(16, 16, 60, 115, 165);
    const out = applySubtlePsxImageryStyle(src, 0.35);
    expect(out.width).toBe(16);
    expect(out.height).toBe(16);
    expect(out.data[3]).toBe(255);
    // Still predominantly blue ocean color
    expect(out.data[2]).toBeGreaterThan(out.data[0]);
  });

  it('cancels obsolete pending requests via pruneImageryRequests', async () => {
    let aborted = 0;
    const decoder: ImageDecoder = {
      async decodeImage() {
        throw new Error('unused');
      },
      async decodeUrl(_url, signal) {
        return new Promise<RgbaImage>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aborted++;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      },
    };

    const provider = new GlobeTileProvider({ useIdb: false, decoder });
    const p1 = provider.fetchImagery({ z: 4, x: 0, y: 0 }, 10).catch(() => null);
    const p2 = provider.fetchImagery({ z: 4, x: 1, y: 0 }, 10).catch(() => null);

    provider.pruneImageryRequests(new Set(['4/1/0']));
    await p1;
    expect(aborted).toBe(1);

    provider.cancelAllRequests();
    await p2;
    expect(aborted).toBe(2);
    provider.dispose();
  });

  it('frames 7×7 km closely (~72% fill), scales cleanly for 15×15 km & aspect ratios, and reaches z=9 on globe', () => {
    const d7Overhead = computeFramingDistance({
      mapSizeKm: 7,
      fovDeg: 44,
      aspect: 16 / 9,
      pitchRad: 1.47,
      yawRad: 0,
      fillFactor: 0.72,
    });
    const d15Overhead = computeFramingDistance({
      mapSizeKm: 15,
      fovDeg: 44,
      aspect: 16 / 9,
      pitchRad: 1.47,
      yawRad: 0,
      fillFactor: 0.72,
    });
    const d7Oblique = computeFramingDistance({
      mapSizeKm: 7,
      fovDeg: 44,
      aspect: 16 / 9,
      pitchRad: 0.68,
      yawRad: 0.48,
      reliefM: 500,
      fillFactor: 0.72,
    });
    const d7Portrait = computeFramingDistance({
      mapSizeKm: 7,
      fovDeg: 44,
      aspect: 9 / 16,
      pitchRad: 1.47,
      yawRad: 0,
      fillFactor: 0.72,
    });

    // Much closer than the old hardcoded 21.5–24 km framing
    expect(d7Overhead).toBeGreaterThan(10_500);
    expect(d7Overhead).toBeLessThan(13_500);
    expect(d7Oblique).toBeGreaterThan(10_500);
    expect(d7Oblique).toBeLessThan(15_000);
    // 15×15 frames noticeably farther out than 7×7
    expect(d15Overhead).toBeGreaterThan(d7Overhead * 2.0);
    // Narrow portrait viewport pulls camera back so horizontal edges fit
    expect(d7Portrait).toBeGreaterThan(d7Overhead * 1.5);
    // Close globe zoom unlocks z=9 regional imagery
    expect(chooseRegionalZoomForDistance(11.25, GLOBE_RADIUS)).toBe(9);
  });

  it('supports zero-mutation peekImageryWithFallback and peekDemWithFallback', async () => {
    const decoder: ImageDecoder = {
      async decodeImage() {
        throw new Error('unused');
      },
      async decodeUrl(url) {
        if (url.includes('terrarium')) {
          return makeSolidRgba(4, 4, 129, 0, 0); // 256m
        }
        return makeSolidRgba(4, 4, 40, 120, 200);
      },
    };
    const provider = new GlobeTileProvider({ useIdb: false, psxStyleStrength: 0, decoder });
    await provider.fetchImagery({ z: 3, x: 1, y: 2 }, 1);
    await provider.fetchDem({ z: 10, x: 10, y: 20 }, 1);

    const satMatch = provider.peekImageryWithFallback(4, 3, 5, 2);
    expect(satMatch).not.toBeNull();
    expect(satMatch!.isExact).toBe(false);
    expect(satMatch!.match.tile).toEqual({ z: 3, x: 1, y: 2 });

    const demMatch = provider.peekDemWithFallback(11, 20, 40, 8);
    expect(demMatch).not.toBeNull();
    expect(demMatch!.isExact).toBe(false);
    expect(demMatch!.match.tile).toEqual({ z: 10, x: 10, y: 20 });
    provider.dispose();
  });
});

describe('retroTopoStyle PS1 topographic palette', () => {
  it('lowers snowline toward the poles', () => {
    expect(estimateTopoSnowLineM(0)).toBeGreaterThan(estimateTopoSnowLineM(46));
    expect(estimateTopoSnowLineM(46)).toBeGreaterThan(estimateTopoSnowLineM(68));
    expect(estimateTopoSnowLineM(80)).toBeLessThan(100);
  });

  it('colors oceans deep blue, lowlands emerald green, and high alpine peaks snow/stone', () => {
    const ocean = evaluateRetroTopoRgb({ elevM: -1800, lat: 30, shade: 0.95, px: 0, py: 0 });
    expect(ocean[2]).toBeGreaterThan(ocean[0] + 80);
    expect(ocean[2]).toBeGreaterThan(ocean[1] + 50);

    const shelf = evaluateRetroTopoRgb({ elevM: -10, lat: 30, shade: 0.95, px: 0, py: 0 });
    expect(shelf[1]).toBeGreaterThan(ocean[1]);

    const lowland = evaluateRetroTopoRgb({ elevM: 120, lat: 46, shade: 0.95, px: 1, py: 1 });
    expect(lowland[1]).toBeGreaterThan(lowland[0] + 80);
    expect(lowland[1]).toBeGreaterThan(lowland[2] + 60);

    const alpineSnow = evaluateRetroTopoRgb({ elevM: 3600, lat: 46, shade: 1.0, px: 0, py: 0 });
    expect(alpineSnow[0]).toBeGreaterThan(200);
    expect(alpineSnow[1]).toBeGreaterThan(200);
    expect(alpineSnow[2]).toBeGreaterThan(210);

    const steepRock = evaluateRetroTopoRgb({
      elevM: 1800,
      lat: 46,
      shade: 0.95,
      slope: 0.6,
      px: 2,
      py: 2,
    });
    expect(Math.abs(steepRock[0] - steepRock[1])).toBeLessThan(32);
    expect(Math.abs(steepRock[1] - steepRock[2])).toBeLessThan(32);
  });

  it('brightens polar land with frost and darkens topographic contour crossings', () => {
    const polarLand = evaluateRetroTopoRgb({ elevM: 150, lat: 78, shade: 0.95, px: 0, py: 0 });
    const temperateLand = evaluateRetroTopoRgb({ elevM: 150, lat: 35, shade: 0.95, px: 0, py: 0 });
    expect(polarLand[0] + polarLand[1] + polarLand[2]).toBeGreaterThan(
      temperateLand[0] + temperateLand[1] + temperateLand[2] + 180,
    );

    const onContour = evaluateRetroTopoRgb({
      elevM: 600,
      lat: 46,
      shade: 0.95,
      px: 1,
      py: 0,
      levels: 32,
      ditherStrength: 0,
      contourStepM: 200,
    });
    const offContour = evaluateRetroTopoRgb({
      elevM: 640,
      lat: 46,
      shade: 0.95,
      px: 1,
      py: 0,
      levels: 32,
      ditherStrength: 0,
      contourStepM: 200,
    });
    expect(onContour[0] + onContour[1] + onContour[2]).toBeLessThan(
      offContour[0] + offContour[1] + offContour[2],
    );
  });

  it('classifies World Topo water tints accurately and renders inland lakes/ponds blue even at high elevation', () => {
    // Verified Esri World_Topo_Map water RGBs vs neutral land/ink RGBs
    expect(classifyTopoWaterPixel(180, 221, 232)).toBeGreaterThan(0.8); // #B4DDE8 interior
    expect(classifyTopoWaterPixel(114, 162, 177)).toBeGreaterThan(0.8); // #72A2B1 shore edge
    expect(classifyTopoWaterPixel(182, 183, 180)).toBe(0);              // #B6B7B4 land
    expect(classifyTopoWaterPixel(190, 193, 185)).toBe(0);              // #BEC1B9 land
    expect(classifyTopoWaterPixel(195, 196, 186)).toBe(0);              // #C3C4BA land
    expect(classifyTopoWaterPixel(55, 55, 55)).toBe(0);                 // #373737 label ink

    // High-altitude alpine tarn at 1,800 m renders crisp blue when waterMask = 1.0
    const alpineTarn = evaluateRetroTopoRgb({
      elevM: 1800,
      lat: 46,
      shade: 0.95,
      waterMask: 1.0,
      px: 0,
      py: 0,
    });
    expect(alpineTarn[2]).toBeGreaterThan(alpineTarn[0] + 90);
    expect(alpineTarn[2]).toBeGreaterThan(alpineTarn[1] + 50);
  });
});

describe('unifiedEarthMath continuous space-to-pond precision', () => {
  it('round-trips local tangent <-> latLon across pond, city, and continent scales + antimeridian', () => {
    const cases = [
      { lat0: 45.65, lon0: 10.65, wx: 42, wz: -35 },          // ~55 m pond offset
      { lat0: 45.65, lon0: 10.65, wx: -4500, wz: 3200 },      // city/lake scale
      { lat0: 0, lon0: 179.95, wx: 18_000, wz: -12_000 },     // antimeridian crossing
      { lat0: -33.8, lon0: 151.2, wx: 600_000, wz: 400_000 }, // regional/country scale
    ];
    for (const c of cases) {
      const ll = localTangentToLatLon(c.lat0, c.lon0, c.wx, c.wz);
      const back = deltaToLocalTangent(c.lat0, c.lon0, 0, ll.lat, ll.lon, 0);
      expect(back.x).toBeCloseTo(c.wx, Math.abs(c.wx) < 1000 ? 1 : -1);
      expect(back.z).toBeCloseTo(c.wz, Math.abs(c.wz) < 1000 ? 1 : -1);
      // Curvature drop must always be <= 0 on equal-elevation sphere
      expect(back.y).toBeLessThanOrEqual(0.01);
    }

    // Exact anchor retains elevation offset with zero curvature drop
    const selfPt = deltaToLocalTangent(46.0, 10.0, 200, 46.0, 10.0, 550);
    expect(selfPt.x).toBeCloseTo(0, 6);
    expect(selfPt.y).toBeCloseTo(350, 6);
    expect(selfPt.z).toBeCloseTo(0, 6);
    expect(EARTH_RADIUS_M).toBe(6_371_000);
  });

  it('transitions tilt, atmosphere, LOD splitting, and log altitude smoothly', () => {
    expect(computeMaxTiltForAltitude(10_000_000)).toBe(0);
    expect(computeMaxTiltForAltitude(20_000)).toBeGreaterThan(1.1);
    expect(computeAtmosphereFactor(10_000_000)).toBe(0);
    expect(computeAtmosphereFactor(5_000)).toBe(1);

    const mid = lerpAltitudeLog(1000, 1_000_000, 0.5);
    expect(mid).toBeCloseTo(Math.sqrt(1000 * 1_000_000), 0);
    expect(formatAltitude(15_500_000)).toContain('km');
    expect(formatAltitude(850)).toContain('m');

    expect(shouldSplitTile({ z: 10, spanMeters: 3000, distMeters: 900, fovDeg: 44, viewportH: 720 })).toBe(true);
    expect(shouldSplitTile({ z: MAX_TILE_ZOOM, spanMeters: 1700, distMeters: 250, fovDeg: 44, viewportH: 720 })).toBe(false);

    const b = computeTileGeoBounds(14, 8676, 5849);
    expect(b.spanMeters).toBeGreaterThan(1000);
    expect(b.spanMeters).toBeLessThan(3000);
    expect(sphereDot(b.centerLat, b.centerLon, b.centerLat, b.centerLon)).toBeCloseTo(1, 6);
  });

  it('fetches, caches, and falls back water masks in GlobeTileProvider', async () => {
    const decoder: ImageDecoder = {
      async decodeImage() {
        throw new Error('unused');
      },
      async decodeUrl() {
        // Solid Esri World_Topo_Map lake blue #B4DDE8
        return makeSolidRgba(16, 16, 180, 221, 232);
      },
    };
    const provider = new GlobeTileProvider({ useIdb: false, decoder });
    const wm = await provider.fetchWaterMask({ z: 10, x: 542, y: 366 }, 1);
    expect(wm.mask[0]).toBeGreaterThan(200);

    const fb = provider.peekWaterMaskWithFallback(12, 542 * 4, 366 * 4, 2);
    expect(fb).not.toBeNull();
    expect(fb!.isExact).toBe(false);
    expect(fb!.match.tile).toEqual({ z: 10, x: 542, y: 366 });
    provider.dispose();
  });

  it('never culls huge z=2 tiles containing the camera near corners or high latitudes', () => {
    // Exact regression for Wales (51.8639 N, 3.5936 W) at 50.4 km altitude (inside corner of 2/1/1)
    const walesTile = computeTileGeoBounds(2, 1, 1);
    expect(isTileVisibleFromHorizon(51.8639, -3.5936, 50_400, walesTile)).toBe(true);
    expect(sphereDot(51.8639, -3.5936, walesTile.centerLat, walesTile.centerLon)).toBeGreaterThanOrEqual(
      horizonDotThreshold(50_400, walesTile.angularRadiusRad),
    );
    const insideWales = closestPointOnTileBounds(51.8639, -3.5936, walesTile);
    expect(insideWales.inside).toBe(true);
    expect(insideWales.lat).toBeCloseTo(51.8639, 5);
    expect(insideWales.lon).toBeCloseTo(-3.5936, 5);

    // Adjacent tile across prime meridian (2/2/1) is also visible from Wales at 50.4 km
    const europeTile = computeTileGeoBounds(2, 2, 1);
    expect(isTileVisibleFromHorizon(51.8639, -3.5936, 50_400, europeTile)).toBe(true);
    const clampedEurope = closestPointOnTileBounds(51.8639, -3.5936, europeTile);
    expect(clampedEurope.inside).toBe(false);
    expect(clampedEurope.lon).toBeCloseTo(0, 4);

    // Opposite-hemisphere tile is still culled cleanly
    const antipodeTile = computeTileGeoBounds(2, 3, 3);
    expect(isTileVisibleFromHorizon(51.8639, -3.5936, 50_400, antipodeTile)).toBe(false);

    // Extreme corner near northern edge of z=2 (Iceland/Norway) at pond altitude (220 m)
    const highLatTile = computeTileGeoBounds(2, 1, 1);
    expect(isTileVisibleFromHorizon(66.2, -0.5, 220, highLatTile)).toBe(true);
  });

  it('tracks in-flight DEM/water requests accurately and exposes live priority updates', async () => {
    let release!: () => void;
    const decoder: ImageDecoder = {
      async decodeImage() {
        throw new Error('unused');
      },
      async decodeUrl() {
        await new Promise<void>((r) => {
          release = r;
        });
        return makeFakeTerrarium(8, 8, 120);
      },
    };
    const provider = new GlobeTileProvider({ useIdb: false, decoder });
    expect(provider.isDemInFlight(8, 125, 84)).toBe(false);
    const pending = provider.fetchDem({ z: 8, x: 125, y: 84 }, 20);
    expect(provider.isDemInFlight(8, 125, 84)).toBe(true);
    provider.updateDemPriority(8, 125, 84, 1);
    release();
    await pending;
    expect(provider.isDemInFlight(8, 125, 84)).toBe(false);
    expect(provider.peekDem(8, 125, 84)).toBeDefined();
    provider.dispose();
  });
});
