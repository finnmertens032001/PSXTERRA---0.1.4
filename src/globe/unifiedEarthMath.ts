/**
 * Pure double-precision spherical geometry & LOD math for the Unified Continuous
 * PS1 Earth Globe (planet scale down to tiny lake/pond scale, ZERO mode switching).
 * ZERO Three.js or DOM imports (unit-testable in Node).
 */

import { clamp, lerp } from '../core/math';
import { clampMercatorLat, MAX_MERCATOR_LAT, normalizeLon, shortestLonDelta, wrapTileX } from './globeGeo';

export const EARTH_RADIUS_M = 6_371_000;
export const MIN_ALTITUDE_M = 220;
export const MAX_ALTITUDE_M = 18_500_000;
export const DEFAULT_ALTITUDE_M = 10_500_000;
export const MIN_TILE_ZOOM = 2;
export const MAX_TILE_ZOOM = 14;
export const MAX_TILT_RAD = 1.26; // ~72° sweeping 3D mountain view

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export interface LocalVec3 {
  x: number;
  y: number;
  z: number;
}

export interface TileGeoBounds {
  north: number;
  south: number;
  west: number;
  east: number;
  centerLat: number;
  centerLon: number;
  spanMeters: number;
  angularRadiusRad: number;
}

/** Converts Web Mercator tile Y index (float) to latitude in degrees. */
export function tileYToLat(ty: number, z: number): number {
  const n = Math.pow(2, z);
  const mercN = Math.PI * (1 - (2 * ty) / n);
  return clamp((Math.atan(Math.sinh(mercN)) * 180) / Math.PI, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
}

/** Converts Web Mercator tile X index (float) to longitude in degrees [-180, 180]. */
export function tileXToLon(tx: number, z: number): number {
  const n = Math.pow(2, z);
  return normalizeLon((tx / n) * 360 - 180);
}

/** Computes geographic bounds, center, approximate span (m), and angular radius of a tile. */
export function computeTileGeoBounds(z: number, x: number, y: number): TileGeoBounds {
  const wx = wrapTileX(x, z);
  const west = tileXToLon(wx, z);
  const east = tileXToLon(wx + 1, z);
  const north = tileYToLat(y, z);
  const south = tileYToLat(y + 1, z);
  const centerLat = (north + south) * 0.5;
  const centerLon = normalizeLon(west + shortestLonDelta(west, east) * 0.5);
  const latSpanM = Math.abs(north - south) * DEG2RAD * EARTH_RADIUS_M;
  const lonSpanDeg = Math.abs(shortestLonDelta(west, east));
  const cosLat = Math.max(0.08, Math.cos(centerLat * DEG2RAD));
  const lonSpanM = lonSpanDeg * DEG2RAD * EARTH_RADIUS_M * cosLat;
  const spanMeters = Math.max(latSpanM, lonSpanM);
  const diagM = Math.hypot(latSpanM, lonSpanM) * 0.5;
  return {
    north,
    south,
    west,
    east,
    centerLat,
    centerLon,
    spanMeters,
    angularRadiusRad: Math.min(Math.PI * 0.6, diagM / EARTH_RADIUS_M),
  };
}

/**
 * Exact cancellation-free transform from geographic (lat, lon, elevM) into the
 * local tangent frame centered at (lat0, lon0, elev0M):
 *   +X = East, +Y = Outward Up, +Z = South (-Z = North).
 *
 * Uses half-angle sine & haversine curvature drop so coordinates remain accurate
 * to sub-millimetre precision from full-planet orbit down to a tiny pond!
 */
export function deltaToLocalTangent(
  lat0: number,
  lon0: number,
  elev0M: number,
  lat: number,
  lon: number,
  elevM: number,
): LocalVec3 {
  const lat0R = lat0 * DEG2RAD;
  const latR = lat * DEG2RAD;
  const dLatR = (lat - lat0) * DEG2RAD;
  const dLonR = shortestLonDelta(lon0, lon) * DEG2RAD;

  const sinLat0 = Math.sin(lat0R);
  const cosLat0 = Math.cos(lat0R);
  const sinLat = Math.sin(latR);
  const cosLat = Math.cos(latR);
  const sinDLon = Math.sin(dLonR);
  const cosDLon = Math.cos(dLonR);
  const sinHalfLat = Math.sin(dLatR * 0.5);
  const sinHalfLon = Math.sin(dLonR * 0.5);

  const r = EARTH_RADIUS_M + elevM;
  const hav = sinHalfLat * sinHalfLat + cosLat0 * cosLat * sinHalfLon * sinHalfLon;

  return {
    x: r * (cosLat * sinDLon),
    y: (elevM - elev0M) - 2 * r * hav,
    z: r * (sinLat0 * cosLat * cosDLon - cosLat0 * sinLat),
  };
}

/**
 * Exact inverse of deltaToLocalTangent for zero-height picking on the curved sphere
 * near (lat0, lon0). Returns geographic (lat, lon) in degrees.
 */
export function localTangentToLatLon(
  lat0: number,
  lon0: number,
  wx: number,
  wz: number,
): { lat: number; lon: number } {
  const distHoriz = Math.hypot(wx, wz);
  if (distHoriz < 1e-6) {
    return { lat: clampMercatorLat(lat0), lon: normalizeLon(lon0) };
  }
  const c = Math.asin(clamp(distHoriz / EARTH_RADIUS_M, 0, 1));
  const lat0R = lat0 * DEG2RAD;
  const sinLat0 = Math.sin(lat0R);
  const cosLat0 = Math.cos(lat0R);
  const sinC = Math.sin(c);
  const cosC = Math.cos(c);

  // Bearing clockwise from North (-Z): atan2(east, north) = atan2(wx, -wz)
  const bearing = Math.atan2(wx, -wz);
  const sinLat = clamp(sinLat0 * cosC + cosLat0 * sinC * Math.cos(bearing), -1, 1);
  const lat = Math.asin(sinLat) * RAD2DEG;
  const dLon = Math.atan2(
    Math.sin(bearing) * sinC * cosLat0,
    cosC - sinLat0 * sinLat,
  );
  return {
    lat: clampMercatorLat(lat),
    lon: normalizeLon(lon0 + dLon * RAD2DEG),
  };
}

/**
 * Smoothly computes the rotation matrix (3×3 column-major) that transforms a vector
 * from tile tangent frame (latT, lonT) into camera-anchor tangent frame (lat0, lon0).
 * Used to place cached tile meshes around the curved Earth with ZERO vertex rebuilds!
 */
export function computeTangentBasisEcef(lat: number, lon: number): {
  east: LocalVec3;
  up: LocalVec3;
  south: LocalVec3;
} {
  const latR = lat * DEG2RAD;
  const lonR = lon * DEG2RAD;
  const sinLat = Math.sin(latR);
  const cosLat = Math.cos(latR);
  const sinLon = Math.sin(lonR);
  const cosLon = Math.cos(lonR);

  // ECEF: +X = (0,0), +Y = (0,90E), +Z = North Pole (90N)
  const up: LocalVec3 = { x: cosLat * cosLon, y: cosLat * sinLon, z: sinLat };
  const east: LocalVec3 = { x: -sinLon, y: cosLon, z: 0 };
  const south: LocalVec3 = { x: sinLat * cosLon, y: sinLat * sinLon, z: -cosLat };
  return { east, up, south };
}

/**
 * Computes unit direction dot product between two lat/lon points on the sphere.
 */
export function sphereDot(latA: number, lonA: number, latB: number, lonB: number): number {
  const aR = latA * DEG2RAD;
  const bR = latB * DEG2RAD;
  const dLon = shortestLonDelta(lonA, lonB) * DEG2RAD;
  return Math.sin(aR) * Math.sin(bR) + Math.cos(aR) * Math.cos(bR) * Math.cos(dLon);
}

/**
 * Smoothly unlocks camera tilt from 0 (nadir orbital view in space) up to MAX_TILT_RAD
 * (~72° sweeping 3D mountain view) as altitude drops toward terrain/pond scale.
 */
export function computeMaxTiltForAltitude(altitudeM: number): number {
  if (altitudeM >= 3_200_000) return 0;
  if (altitudeM <= 90_000) return MAX_TILT_RAD;
  const t =
    (Math.log(3_200_000) - Math.log(altitudeM)) /
    (Math.log(3_200_000) - Math.log(90_000));
  return clamp(t, 0, 1) * MAX_TILT_RAD;
}

/**
 * Computes atmosphere blend [0..1] (0 = crisp deep space, 1 = sunlit atmospheric horizon)
 * continuously across altitude without hard mode thresholds.
 */
export function computeAtmosphereFactor(altitudeM: number): number {
  if (altitudeM >= 2_400_000) return 0;
  if (altitudeM <= 18_000) return 1;
  const t =
    (Math.log(2_400_000) - Math.log(altitudeM)) /
    (Math.log(2_400_000) - Math.log(18_000));
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Determines whether a quadtree tile should subdivide into 4 children based on its
 * approximate projected screen size vs viewport height.
 */
export function shouldSplitTile(opts: {
  z: number;
  spanMeters: number;
  distMeters: number;
  fovDeg: number;
  viewportH: number;
  splitPxThreshold?: number;
}): boolean {
  if (opts.z >= MAX_TILE_ZOOM) return false;
  if (opts.distMeters <= 1) return true;
  const tanHalf = Math.tan(((opts.fovDeg * 0.5) * Math.PI) / 180);
  const projectedPx = (opts.spanMeters / (2 * Math.max(120, opts.distMeters) * tanHalf)) * opts.viewportH;
  const threshold = opts.splitPxThreshold ?? 255;
  return projectedPx > threshold;
}

/**
 * Computes a comfortable camera altitude (m) to frame a 7×7 or 15×15 km map footprint cleanly.
 */
export function computeAltitudeForFootprint(
  mapSizeKm: 7 | 15,
  fovDeg: number,
  aspect: number,
  fillFactor = 0.62,
): number {
  const halfM = mapSizeKm * 500;
  const tanV = Math.tan(((fovDeg * 0.5) * Math.PI) / 180);
  const tanH = tanV * Math.max(0.5, aspect);
  return clamp(Math.max(halfM / (fillFactor * tanV), halfM / (fillFactor * tanH)), MIN_ALTITUDE_M, MAX_ALTITUDE_M);
}

/**
 * Exponentially interpolates altitude along a logarithmic curve so flying from space
 * down to a valley or pond glides at a perceptually constant speed.
 */
export function lerpAltitudeLog(fromM: number, toM: number, t: number): number {
  const a = Math.log(Math.max(MIN_ALTITUDE_M, fromM));
  const b = Math.log(Math.max(MIN_ALTITUDE_M, toM));
  return Math.exp(lerp(a, b, clamp(t, 0, 1)));
}

/** Clean human-readable altitude readout for the HUD chip. */
export function formatAltitude(altitudeM: number): string {
  if (altitudeM >= 1_000_000) {
    return `${(altitudeM / 1000).toFixed(0)} km`;
  }
  if (altitudeM >= 100_000) {
    return `${(altitudeM / 1000).toFixed(0)} km`;
  }
  if (altitudeM >= 10_000) {
    return `${(altitudeM / 1000).toFixed(1)} km`;
  }
  if (altitudeM >= 1_500) {
    return `${(altitudeM / 1000).toFixed(2)} km`;
  }
  return `${Math.round(altitudeM / 10) * 10} m`;
}

/**
 * Computes the closest geographic point inside a tile's lat/lon box to (camLat, camLon),
 * handling antimeridian wrapping cleanly. When the camera is inside the tile, returns (camLat, camLon).
 */
export function closestPointOnTileBounds(
  camLat: number,
  camLon: number,
  bounds: TileGeoBounds,
): { lat: number; lon: number; inside: boolean } {
  const clampedLat = clamp(camLat, bounds.south, bounds.north);
  const insideLat = camLat >= bounds.south && camLat <= bounds.north;
  const halfLon = Math.abs(shortestLonDelta(bounds.west, bounds.east)) * 0.5;
  const dLonFromCenter = shortestLonDelta(bounds.centerLon, camLon);
  const insideLon = Math.abs(dLonFromCenter) <= halfLon;
  const clampedLon = insideLon
    ? normalizeLon(camLon)
    : normalizeLon(bounds.centerLon + Math.sign(dLonFromCenter) * halfLon);
  return { lat: clampedLat, lon: clampedLon, inside: insideLat && insideLon };
}

/** Returns angular distance threshold beyond which a tile center is behind the curved horizon. */
export function horizonDotThreshold(altitudeM: number, tileAngularRadiusRad: number): number {
  const cosHorizon = clamp(EARTH_RADIUS_M / (EARTH_RADIUS_M + Math.max(0, altitudeM)), -1, 1);
  // Generous margin from orbit, tighter margin near ground so LOD budget stays focused near camera
  const altMargin = altitudeM > 500_000 ? 0.08 : clamp((altitudeM / 500_000) * 0.08, 0.012, 0.08);
  // Never cap tileAngularRadiusRad below the tile's real radius — z=2 tiles exceed 0.85 rad!
  const angle = Math.acos(cosHorizon) + Math.min(Math.PI, tileAngularRadiusRad * 1.18 + altMargin);
  return angle >= Math.PI ? -1 : Math.cos(angle);
}

/**
 * Exact horizon visibility test for a Web Mercator tile:
 * guarantees a tile containing the camera (even at the far corner of a huge z=2 tile)
 * is NEVER culled regardless of altitude.
 */
export function isTileVisibleFromHorizon(
  camLat: number,
  camLon: number,
  altitudeM: number,
  bounds: TileGeoBounds,
): boolean {
  const closest = closestPointOnTileBounds(camLat, camLon, bounds);
  if (closest.inside) return true;
  const dot = sphereDot(camLat, camLon, closest.lat, closest.lon);
  return dot >= horizonDotThreshold(altitudeM, 0);
}
