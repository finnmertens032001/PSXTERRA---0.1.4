/**
 * Pure geographic math for the 3D Earth Globe and Local Terrain Inspector.
 * Reuses src/core/geo.ts and src/terrain/heightfield.ts as the single source of truth.
 * ZERO Three.js or DOM imports (fully unit-testable in Node).
 */

import {
  latLonToTileFloat,
  metersPerPixel,
  tileToLatLon,
  type LatLon,
  type TileCoord,
  type WorldOrigin,
} from '../core/geo';
import { clamp } from '../core/math';
import { createCenteredOrigin, tilesCoveringSquare } from '../terrain/heightfield';

export type MapSizeChoice = 7 | 15;

export interface RegionSelection {
  lat: number;
  lon: number;
  mapSizeKm: MapSizeChoice;
  displayName?: string;
}

export interface SpherePoint {
  x: number;
  y: number;
  z: number;
}

export interface FootprintBounds {
  centerLat: number;
  centerLon: number;
  mapSizeKm: MapSizeChoice;
  sizeM: number;
  halfM: number;
  areaKm2: number;
  north: number;
  south: number;
  west: number;
  east: number;
  tileZoom: number;
  coveringTileCount: number;
}

export interface TileFallbackUv {
  tile: TileCoord;
  uOffset: number;
  vOffset: number;
  uvScale: number;
}

export const GLOBE_RADIUS = 10;
export const MAX_MERCATOR_LAT = 85.05112878;
export const RECOMMENDED_MAX_LAT = 75;
export const GENERATOR_ZOOM = 13;

/** Normalizes any longitude into [-180, +180]. */
export function normalizeLon(lon: number): number {
  let out = ((lon + 180) % 360 + 360) % 360 - 180;
  // Preserve +180 cleanly if input was exactly 180
  if (out === -180 && lon > 0) out = 180;
  return out;
}

/** Clamps latitude to valid Web Mercator range [-85.05112878, +85.05112878]. */
export function clampMercatorLat(lat: number): number {
  return clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
}

/** Shortest signed delta from lonA to lonB in [-180, +180]. */
export function shortestLonDelta(lonA: number, lonB: number): number {
  let d = ((lonB - lonA + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

/**
 * Converts (lat, lon) in degrees to 3D Cartesian coordinates matching Three.js SphereGeometry:
 * - North Pole (+90°): (0, +r, 0)
 * - Prime Meridian (0°, 0°): (+r, 0, 0)
 * - Americas (0°, -90°): (0, 0, +r)
 * - Asia (0°, +90°): (0, 0, -r)
 * - Antimeridian (0°, ±180°): (-r, 0, 0)
 * Equirectangular texture U = (lon + 180) / 360, V = (lat + 90) / 180 (flipY=true).
 */
export function latLonToSphere(lat: number, lon: number, radius = GLOBE_RADIUS): SpherePoint {
  const safeLat = clamp(lat, -90, 90);
  const safeLon = normalizeLon(lon);
  const theta = ((90 - safeLat) * Math.PI) / 180;
  const phi = ((safeLon + 180) * Math.PI) / 180;
  const sinT = Math.sin(theta);
  return {
    x: -radius * Math.cos(phi) * sinT,
    y: radius * Math.cos(theta),
    z: radius * Math.sin(phi) * sinT,
  };
}

/** Inverse of latLonToSphere: maps a 3D point on/near the sphere back to (lat, lon) degrees. */
export function sphereToLatLon(x: number, y: number, z: number): LatLon {
  const len = Math.hypot(x, y, z);
  if (len < 1e-8) return { lat: 0, lon: 0 };
  const ny = clamp(y / len, -1, 1);
  const theta = Math.acos(ny);
  const lat = 90 - (theta * 180) / Math.PI;
  let phi = Math.atan2(z, -x);
  if (phi < 0) phi += Math.PI * 2;
  const lon = normalizeLon((phi * 180) / Math.PI - 180);
  return { lat, lon };
}

/** Great-circle angular distance in radians between two geographic points. */
export function greatCircleAngleRad(a: LatLon, b: LatLon): number {
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const dLat = lat2 - lat1;
  const dLon = (shortestLonDelta(a.lon, b.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
  return 2 * Math.atan2(Math.sqrt(clamp(s, 0, 1)), Math.sqrt(clamp(1 - s, 0, 1)));
}

/** Spherical linear interpolation between two lat/lon points (shortest path, antimeridian safe). */
export function slerpLatLon(a: LatLon, b: LatLon, t: number): LatLon {
  const k = clamp(t, 0, 1);
  const pa = latLonToSphere(a.lat, a.lon, 1);
  const pb = latLonToSphere(b.lat, b.lon, 1);
  const dot = clamp(pa.x * pb.x + pa.y * pb.y + pa.z * pb.z, -1, 1);
  const omega = Math.acos(dot);
  if (omega < 1e-5) {
    return {
      lat: a.lat + (b.lat - a.lat) * k,
      lon: normalizeLon(a.lon + shortestLonDelta(a.lon, b.lon) * k),
    };
  }
  const sinO = Math.sin(omega);
  const wA = Math.sin((1 - k) * omega) / sinO;
  const wB = Math.sin(k * omega) / sinO;
  return sphereToLatLon(
    pa.x * wA + pb.x * wB,
    pa.y * wA + pb.y * wB,
    pa.z * wA + pb.z * wB,
  );
}

/** Wraps a tile X index cleanly into [0, 2^z - 1]. */
export function wrapTileX(tx: number, z: number): number {
  const n = Math.pow(2, z);
  return ((tx % n) + n) % n;
}

/**
 * Projects (lat, lon) into local Web Mercator world metres relative to `focusOrigin`,
 * normalizing X across the antimeridian so crossing ±180° never causes a huge world jump.
 * Matches heightfield.ts convention: 1 unit = 1m, +X East, +Z South, -Z North.
 */
export function projectLatLonToLocalWorld(
  lat: number,
  lon: number,
  focusOrigin: WorldOrigin,
): { x: number; z: number } {
  const safeLat = clampMercatorLat(lat);
  const safeLon = normalizeLon(lon);
  const f = latLonToTileFloat(safeLat, safeLon, focusOrigin.z);
  const n = Math.pow(2, focusOrigin.z);
  let dxTiles = f.x - focusOrigin.originTileX;
  if (dxTiles > n * 0.5) dxTiles -= n;
  if (dxTiles < -n * 0.5) dxTiles += n;
  return {
    x: dxTiles * focusOrigin.tileSizeM,
    z: (f.y - focusOrigin.originTileY) * focusOrigin.tileSizeM,
  };
}

/** Inverse of projectLatLonToLocalWorld, wrapping longitude cleanly into [-180, +180]. */
export function localWorldToLatLon(
  wx: number,
  wz: number,
  focusOrigin: WorldOrigin,
): LatLon {
  const tx = focusOrigin.originTileX + wx / focusOrigin.tileSizeM;
  const ty = focusOrigin.originTileY + wz / focusOrigin.tileSizeM;
  const n = Math.pow(2, focusOrigin.z);
  const wrappedTx = ((tx % n) + n) % n;
  const clampedTy = clamp(ty, 0, n);
  const ll = tileToLatLon(wrappedTx, clampedTy, focusOrigin.z);
  return {
    lat: clampMercatorLat(ll.lat),
    lon: normalizeLon(ll.lon),
  };
}

/**
 * Computes exact Web Mercator map bounds matching MapGenerator / mapWorker 1:1.
 * No extra padding is added so the visual footprint matches the playable map exactly.
 */
export function computeMapFootprintBounds(
  centerLat: number,
  centerLon: number,
  mapSizeKm: MapSizeChoice,
  tileZoom = GENERATOR_ZOOM,
): FootprintBounds {
  const safeLat = clampMercatorLat(centerLat);
  const safeLon = normalizeLon(centerLon);
  const sizeM = mapSizeKm * 1000;
  const halfM = sizeM * 0.5;
  const origin = createCenteredOrigin(safeLat, safeLon, tileZoom);
  const maxTiles = Math.pow(2, tileZoom);

  const nw = tileToLatLon(
    origin.originTileX - halfM / origin.tileSizeM,
    clamp(origin.originTileY - halfM / origin.tileSizeM, 0, maxTiles),
    tileZoom,
  );
  const se = tileToLatLon(
    origin.originTileX + halfM / origin.tileSizeM,
    clamp(origin.originTileY + halfM / origin.tileSizeM, 0, maxTiles),
    tileZoom,
  );

  return {
    centerLat: safeLat,
    centerLon: safeLon,
    mapSizeKm,
    sizeM,
    halfM,
    areaKm2: mapSizeKm * mapSizeKm,
    north: clampMercatorLat(nw.lat),
    south: clampMercatorLat(se.lat),
    west: normalizeLon(nw.lon),
    east: normalizeLon(se.lon),
    tileZoom,
    coveringTileCount: tilesCoveringSquare(safeLat, safeLon, sizeM, tileZoom).length,
  };
}

/**
 * Samples the exact perimeter of the generator's square map in `focusOrigin` local metres.
 * Orders vertices clockwise starting from NW: NW -> NE -> SE -> SW (last point not duplicated).
 * Uses the exact same centered Web Mercator origin formula as mapWorker.ts.
 */
export function sampleFootprintPerimeter(
  centerLat: number,
  centerLon: number,
  mapSizeKm: MapSizeChoice,
  focusOrigin: WorldOrigin,
  samplesPerEdge = 24,
  generatorZoom = GENERATOR_ZOOM,
): Array<{ x: number; z: number; lat: number; lon: number }> {
  const safeLat = clampMercatorLat(centerLat);
  const safeLon = normalizeLon(centerLon);
  const sizeM = mapSizeKm * 1000;
  const halfM = sizeM * 0.5;
  const selOrigin = createCenteredOrigin(safeLat, safeLon, generatorZoom);
  const nTiles = Math.pow(2, generatorZoom);
  const halfTiles = halfM / selOrigin.tileSizeM;

  const minTx = selOrigin.originTileX - halfTiles;
  const maxTx = selOrigin.originTileX + halfTiles;
  const minTy = clamp(selOrigin.originTileY - halfTiles, 0, nTiles);
  const maxTy = clamp(selOrigin.originTileY + halfTiles, 0, nTiles);

  const steps = Math.max(2, Math.floor(samplesPerEdge));
  const out: Array<{ x: number; z: number; lat: number; lon: number }> = [];

  const pushTilePt = (tx: number, ty: number) => {
    const ll = tileToLatLon(tx, ty, generatorZoom);
    const normLon = normalizeLon(ll.lon);
    const clampedLat = clampMercatorLat(ll.lat);
    const w = projectLatLonToLocalWorld(clampedLat, normLon, focusOrigin);
    out.push({ x: w.x, z: w.z, lat: clampedLat, lon: normLon });
  };

  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    pushTilePt(minTx + (maxTx - minTx) * t, minTy);
  }
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    pushTilePt(maxTx, minTy + (maxTy - minTy) * t);
  }
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    pushTilePt(maxTx - (maxTx - minTx) * t, maxTy);
  }
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    pushTilePt(minTx, maxTy - (maxTy - minTy) * t);
  }

  return out;
}

/**
 * Computes the exact bounding box of a selection square projected into `focusOrigin` metres.
 */
export function computeFootprintLocalBounds(
  centerLat: number,
  centerLon: number,
  mapSizeKm: MapSizeChoice,
  focusOrigin: WorldOrigin,
  generatorZoom = GENERATOR_ZOOM,
): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const b = computeMapFootprintBounds(centerLat, centerLon, mapSizeKm, generatorZoom);
  const nw = projectLatLonToLocalWorld(b.north, b.west, focusOrigin);
  const se = projectLatLonToLocalWorld(b.south, b.east, focusOrigin);
  return {
    minX: Math.min(nw.x, se.x),
    maxX: Math.max(nw.x, se.x),
    minZ: Math.min(nw.z, se.z),
    maxZ: Math.max(nw.z, se.z),
  };
}

/** Maps a globe camera distance (in units of GLOBE_RADIUS) to an appropriate Web Mercator imagery zoom. */
export function chooseRegionalZoomForDistance(
  cameraDist: number,
  globeRadius = GLOBE_RADIUS,
): number {
  const altitudeRatio = Math.max(0.05, (cameraDist - globeRadius) / globeRadius);
  if (altitudeRatio > 1.4) return 3;
  if (altitudeRatio > 0.85) return 4;
  if (altitudeRatio > 0.50) return 5;
  if (altitudeRatio > 0.30) return 6;
  if (altitudeRatio > 0.20) return 7;
  if (altitudeRatio > 0.145) return 8;
  return 9;
}

export interface FramingDistanceOptions {
  mapSizeKm: MapSizeChoice;
  fovDeg: number;
  aspect: number;
  pitchRad: number;
  yawRad?: number;
  reliefM?: number;
  fillFactor?: number;
}

/**
 * Computes the perspective camera distance (metres) so the selected square map footprint
 * fills `fillFactor` (~0.72) of the viewport cleanly across aspect ratios, pitches, yaws, and terrain relief.
 */
export function computeFramingDistance(opts: FramingDistanceOptions): number {
  const sizeM = opts.mapSizeKm * 1000;
  const halfM = sizeM * 0.5;
  const aspect = Math.max(0.4, Number.isFinite(opts.aspect) ? opts.aspect : 1.6);
  const vHalfFov = ((opts.fovDeg * Math.PI) / 180) * 0.5;
  const tanV = Math.tan(vHalfFov);
  const tanH = tanV * aspect;
  const fill = clamp(opts.fillFactor ?? 0.72, 0.45, 0.9);
  const pitch = clamp(opts.pitchRad, 0.18, Math.PI * 0.5);
  const sinPitch = Math.max(0.25, Math.sin(pitch));
  const cosPitch = Math.max(0, Math.cos(pitch));
  const yaw = opts.yawRad ?? 0;
  // Projected axis-aligned bounding half-extent of a rotated square (1.0 when North-up, √2 at 45°)
  const rotFactor = Math.abs(Math.cos(yaw)) + Math.abs(Math.sin(yaw));
  const halfSpan = halfM * rotFactor;
  const relief = Math.max(0, opts.reliefM ?? 0);

  const distH = halfSpan / (fill * tanH);
  const distV = (halfSpan * sinPitch + relief * 0.35) / (fill * tanV);
  // Slight offset so the nearer corner of a tilted square stays comfortably inside the viewport
  const frontDepthOffset = cosPitch * halfSpan * 0.42;
  return Math.max(distH, distV) + frontDepthOffset;
}

/** Chooses a sensible local terrain inspection patch size (m) that fits both 7×7 and 15×15 with context. */
export const LOCAL_TERRAIN_SPAN_M = 30_000;

/** Picks an appropriate Terrarium DEM zoom for the local terrain inspector (~110m/px at z=10, ~55m/px at z=11). */
export function chooseLocalDemZoom(lat: number): number {
  const mpp11 = metersPerPixel(lat, 11);
  // Keep tile grid compact: <= 5x5 tiles for 30 km patch
  return mpp11 * 256 >= 10_000 ? 11 : 10;
}

/**
 * Given a desired tile (z, x, y) and an ancestor zoom `ancestorZ < z`, computes the UV sub-rect
 * inside the ancestor tile that corresponds to the desired child tile.
 */
export function computeAncestorUvRect(
  tile: TileCoord,
  ancestorZ: number,
): TileFallbackUv {
  const dz = Math.max(0, tile.z - ancestorZ);
  const scale = 1 / Math.pow(2, dz);
  const ax = wrapTileX(Math.floor(tile.x / Math.pow(2, dz)), ancestorZ);
  const ay = Math.floor(tile.y / Math.pow(2, dz));
  const subX = tile.x - Math.floor(tile.x / Math.pow(2, dz)) * Math.pow(2, dz);
  const subY = tile.y - ay * Math.pow(2, dz);
  return {
    tile: { z: ancestorZ, x: ax, y: ay },
    uOffset: subX * scale,
    vOffset: subY * scale,
    uvScale: scale,
  };
}

/** Clamps a selection center so its full square stays inside Web Mercator latitude bounds. */
export function clampSelectionCenterForMapSize(
  lat: number,
  lon: number,
  mapSizeKm: MapSizeChoice,
): LatLon {
  const safeLon = normalizeLon(lon);
  // Keep small safety margin inside MAX_MERCATOR_LAT so ±halfM never clips the pole
  const maxCenter = MAX_MERCATOR_LAT - (mapSizeKm >= 15 ? 0.35 : 0.18);
  return {
    lat: clamp(lat, -maxCenter, maxCenter),
    lon: safeLon,
  };
}
