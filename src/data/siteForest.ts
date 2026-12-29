/**
 * Optional OpenStreetMap Overpass API fetcher for `natural=wood` and `landuse=forest`
 * polygons carrying a `leaf_type` tag inside the map bounding box.
 *
 * Computes the area-weighted needleleaved share in [0..1] using each polygon's
 * bounding-box area (`needleleaved = 1`, `mixed = 0.5`, `broadleaved = 0`).
 *
 * Pure data layer: ZERO Three.js / DOM imports.
 * Gracefully returns `null` on timeout, error, or missing data so callers fall back
 * cleanly to the coordinate-based climate lookup.
 */

const METERS_PER_DEG_LAT = 111320;
function metersPerDegreeLat(): number {
  return METERS_PER_DEG_LAT;
}
function metersPerDegreeLon(latDeg: number): number {
  return METERS_PER_DEG_LAT * Math.cos((latDeg * Math.PI) / 180);
}

const DEFAULT_OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const DEFAULT_TIMEOUT_MS = 6500;

interface OverpassBounds {
  minlat: number;
  minlon: number;
  maxlat: number;
  maxlon: number;
}

interface OverpassGeomPoint {
  lat: number;
  lon: number;
}

interface OverpassElement {
  id?: number;
  type?: string;
  tags?: Record<string, string | undefined>;
  bounds?: OverpassBounds;
  geometry?: OverpassGeomPoint[];
  members?: Array<{ role?: string; geometry?: OverpassGeomPoint[] }>;
}

/**
 * Maps an OSM `leaf_type` tag value to its needleleaved weight:
 *  - `needleleaved` -> 1
 *  - `mixed`        -> 0.5
 *  - `broadleaved`  -> 0
 * Returns `null` for missing or unrecognized values so they are excluded from weighting.
 */
export function leafTypeNeedleWeight(leafType: string | undefined): number | null {
  if (typeof leafType !== 'string') return null;
  const norm = leafType.trim().toLowerCase();
  if (norm === 'needleleaved') return 1;
  if (norm === 'mixed') return 0.5;
  if (norm === 'broadleaved') return 0;
  return null;
}

/**
 * Builds the Overpass QL query for `natural=wood` and `landuse=forest` with a `leaf_type`
 * tag inside the given geographic bounding box.
 */
export function buildSiteForestOverpassQuery(
  latMin: number,
  lonMin: number,
  latMax: number,
  lonMax: number,
): string {
  const bbox = `${latMin.toFixed(5)},${lonMin.toFixed(5)},${latMax.toFixed(5)},${lonMax.toFixed(5)}`;
  return (
    `[out:json][timeout:6];` +
    `(` +
    `way["natural"="wood"]["leaf_type"](${bbox});` +
    `relation["natural"="wood"]["leaf_type"](${bbox});` +
    `way["landuse"="forest"]["leaf_type"](${bbox});` +
    `relation["landuse"="forest"]["leaf_type"](${bbox});` +
    `);` +
    `out tags bb;`
  );
}

function bboxAreaM2(minLat: number, minLon: number, maxLat: number, maxLon: number): number {
  if (
    !Number.isFinite(minLat) ||
    !Number.isFinite(minLon) ||
    !Number.isFinite(maxLat) ||
    !Number.isFinite(maxLon)
  ) {
    return 0;
  }
  const dLat = maxLat - minLat;
  const dLon = maxLon - minLon;
  if (!(dLat > 0) || !(dLon > 0)) return 0;
  const midLat = (minLat + maxLat) * 0.5;
  const mPerLon = Math.max(1, metersPerDegreeLon(midLat));
  return dLat * metersPerDegreeLat() * (dLon * mPerLon);
}

function elementBboxAreaM2(el: OverpassElement): number {
  if (el.bounds) {
    return bboxAreaM2(el.bounds.minlat, el.bounds.minlon, el.bounds.maxlat, el.bounds.maxlon);
  }
  let minLat = Infinity;
  let minLon = Infinity;
  let maxLat = -Infinity;
  let maxLon = -Infinity;
  const expand = (pts: OverpassGeomPoint[] | undefined) => {
    if (!Array.isArray(pts)) return;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
  };
  expand(el.geometry);
  if (Array.isArray(el.members)) {
    for (const m of el.members) {
      if (m && (m.role === 'outer' || !m.role)) {
        expand(m.geometry);
      }
    }
  }
  if (!Number.isFinite(minLat)) return 0;
  return bboxAreaM2(minLat, minLon, maxLat, maxLon);
}

/**
 * Computes the bounding-box-area-weighted needleleaved share in [0..1] from an Overpass
 * JSON payload. Returns `null` when no usable tagged forest polygons are present.
 */
export function computeNeedleleavedShareFromOverpass(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const elements = (payload as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) return null;

  let weightedSum = 0;
  let totalArea = 0;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i] as OverpassElement | null | undefined;
    if (!el || !el.tags) continue;
    const isForest = el.tags.natural === 'wood' || el.tags.landuse === 'forest';
    if (!isForest) continue;
    const weight = leafTypeNeedleWeight(el.tags.leaf_type);
    if (weight === null) continue;
    const area = elementBboxAreaM2(el);
    if (!(area > 0)) continue;
    weightedSum += weight * area;
    totalArea += area;
  }

  if (!(totalArea > 0)) return null;
  return Math.max(0, Math.min(1, weightedSum / totalArea));
}

/**
 * Fetches OSM `natural=wood` and `landuse=forest` polygons with `leaf_type` tags inside
 * the `sizeM × sizeM` bounding box centered at `(lat, lon)` and returns the area-weighted
 * needleleaved share in [0..1], or `null` on timeout, error, or no data.
 */
export async function fetchSiteNeedleleavedShare(
  lat: number,
  lon: number,
  sizeM: number,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<number | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || sizeM <= 0) return null;
  const halfM = sizeM * 0.5;
  const dLat = halfM / metersPerDegreeLat();
  const dLon = halfM / Math.max(1000, metersPerDegreeLon(lat));
  const query = buildSiteForestOverpassQuery(lat - dLat, lon - dLon, lat + dLat, lon + dLon);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(DEFAULT_OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    return computeNeedleleavedShareFromOverpass(json);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
