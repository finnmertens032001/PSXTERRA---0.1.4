/**
 * Place search client with fuzzy autocomplete and lookalike/transliteration fallback.
 * - Uses Photon (OpenStreetMap/OpenSearch) first for fast typeahead & typo tolerance,
 *   guarded by a short timeout and cooldown circuit-breaker so a slow/blocked Photon
 *   endpoint never stalls suggestions for 30-50 seconds.
 * - Generates visual lookalike & Nordic/European letter variants (e.g. Pórsmörk -> Þórsmörk,
 *   Thorsmork -> Þórsmörk, Grossglockner -> Großglockner, Tromso -> Tromsø).
 * - Falls back to rate-limited OpenStreetMap Nominatim (max 1 req/sec) if Photon fails,
 *   times out, or returns no results.
 */

export interface PlaceSearchResult {
  displayName: string;
  lat: number;
  lon: number;
}

const NOMINATIM_MIN_INTERVAL_MS = 1000;
const PHOTON_TIMEOUT_MS = 2200;
const NOMINATIM_TIMEOUT_MS = 5000;
const PHOTON_COOLDOWN_MS = 60_000;
const MAX_RESULTS = 6;
const MAX_VARIANTS = 4;

let lastNominatimAt = 0;
let photonCooldownUntil = 0;

/** Resets internal throttle/circuit-breaker state (for unit tests). */
export function resetPlaceSearchState(): void {
  lastNominatimAt = 0;
  photonCooldownUntil = 0;
}

/** Strips combining diacritical marks and maps common non-decomposing Latin letters to ASCII. */
export function foldDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/Þ/g, 'Th')
    .replace(/þ/g, 'th')
    .replace(/Ð/g, 'D')
    .replace(/ð/g, 'd')
    .replace(/Æ/g, 'AE')
    .replace(/æ/g, 'ae')
    .replace(/Œ/g, 'OE')
    .replace(/œ/g, 'oe')
    .replace(/Ø/g, 'O')
    .replace(/ø/g, 'o')
    .replace(/Ł/g, 'L')
    .replace(/ł/g, 'l')
    .replace(/Đ/g, 'D')
    .replace(/đ/g, 'd')
    .replace(/ß/g, 'ss');
}

/**
 * Produces deduplicated query variants for keyboards missing special characters:
 * - Visual lookalike: word-initial P/p <-> Þ/þ (e.g. "Pórsmörk" -> "Þórsmörk")
 * - Transliteration: word-initial Th/th <-> Þ/þ (e.g. "Thorsmork" -> "Þorsmork")
 * - German sharp s: "ss" <-> "ß" (e.g. "Grossglockner" -> "Großglockner")
 * - Diacritic-folded fallback (e.g. "Pórsmörk" -> "Thorsmork")
 */
export function buildPlaceQueryVariants(rawQuery: string): string[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  const push = (q: string) => {
    const clean = q.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };

  push(trimmed);

  // Word-initial P/p <-> Þ/þ (Icelandic thorn visually resembles P)
  const pToThorn = trimmed.replace(/\bP/g, 'Þ').replace(/\bp/g, 'þ');
  if (pToThorn !== trimmed) {
    push(pToThorn);
  }

  // Word-initial Th/th -> Þ/þ (English spelling for Icelandic/Old Norse names)
  const thToThorn = trimmed.replace(/\bTh/g, 'Þ').replace(/\bth/g, 'þ');
  if (thToThorn !== trimmed) {
    push(thToThorn);
  }

  // Word-initial P/p -> Th/th (so "Pórsmörk" also tries "Thórsmörk" / "Thorsmork")
  const pToTh = trimmed.replace(/\bP/g, 'Th').replace(/\bp/g, 'th');
  if (pToTh !== trimmed) {
    push(pToTh);
    const pToThFolded = foldDiacritics(pToTh);
    if (pToThFolded !== pToTh) push(pToThFolded);
  }

  // German sharp s ("Grossglockner" -> "Großglockner")
  if (trimmed.includes('ss')) {
    push(trimmed.replace(/ss/g, 'ß'));
  }

  // Folded diacritics for exact query (e.g. "Þórsmörk" -> "Thorsmork")
  const folded = foldDiacritics(trimmed);
  if (folded !== trimmed) {
    push(folded);
  }

  // If the user typed non-ASCII vowels like "Pórsmörk" -> also include "Þorsmork"
  const thornFolded = foldDiacritics(pToThorn).replace(/\bTh/g, 'Þ').replace(/\bth/g, 'þ');
  if (pToThorn !== trimmed && thornFolded !== pToThorn) {
    push(thornFolded);
  }

  // Prioritize exact, then thorn/sharp-s substitutions, capped to keep requests fast
  return out.slice(0, MAX_VARIANTS);
}

/** Merges multiple result lists, deduplicating places that resolve to virtually the same point. */
export function dedupePlaceResults(lists: PlaceSearchResult[][], limit = MAX_RESULTS): PlaceSearchResult[] {
  const seenCoords = new Set<string>();
  const out: PlaceSearchResult[] = [];
  for (const list of lists) {
    for (const r of list) {
      if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
      const coordKey = `${r.lat.toFixed(3)},${r.lon.toFixed(3)}`;
      if (seenCoords.has(coordKey)) continue;
      seenCoords.add(coordKey);
      out.push(r);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    city?: string;
    town?: string;
    village?: string;
    county?: string;
    state?: string;
    country?: string;
  };
}

function parsePhotonJson(json: { features?: PhotonFeature[] }): PlaceSearchResult[] {
  if (!Array.isArray(json?.features)) return [];
  const out: PlaceSearchResult[] = [];
  for (const f of json.features) {
    const coords = f.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const p = f.properties ?? {};
    const parts: string[] = [];
    const seenParts = new Set<string>();
    for (const rawPart of [p.name, p.city ?? p.town ?? p.village, p.county, p.state, p.country]) {
      if (!rawPart) continue;
      const clean = rawPart.trim();
      const key = clean.toLowerCase();
      if (!clean || seenParts.has(key)) continue;
      seenParts.add(key);
      parts.push(clean);
    }
    out.push({
      displayName: parts.length > 0 ? parts.join(', ') : `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
      lat,
      lon,
    });
  }
  return out;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<unknown> {
  if (outerSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`Place search failed (HTTP ${res.status})`);
    }
    return await res.json();
  } catch (err) {
    if (timedOut && !outerSignal?.aborted) {
      throw new Error(`Place search timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

async function fetchPhoton(query: string, signal?: AbortSignal): Promise<PlaceSearchResult[]> {
  const url = `https://photon.komoot.io/api/?limit=${MAX_RESULTS}&q=${encodeURIComponent(query)}`;
  const json = (await fetchJsonWithTimeout(url, PHOTON_TIMEOUT_MS, signal)) as {
    features?: PhotonFeature[];
  };
  return parsePhotonJson(json);
}

async function fetchNominatimSingle(query: string, signal?: AbortSignal): Promise<PlaceSearchResult[]> {
  const now = Date.now();
  const waitMs = NOMINATIM_MIN_INTERVAL_MS - (now - lastNominatimAt);
  if (waitMs > 0) {
    await new Promise<void>((resolve, reject) => {
      const t = globalThis.setTimeout(resolve, waitMs);
      signal?.addEventListener(
        'abort',
        () => {
          globalThis.clearTimeout(t);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true },
      );
    });
  }
  lastNominatimAt = Date.now();

  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=${MAX_RESULTS}&q=${encodeURIComponent(query)}`;
  const json = (await fetchJsonWithTimeout(url, NOMINATIM_TIMEOUT_MS, signal)) as Array<{
    display_name?: string;
    lat?: string;
    lon?: string;
  }>;
  if (!Array.isArray(json)) return [];

  const out: PlaceSearchResult[] = [];
  for (const item of json) {
    const lat = Number(item.lat);
    const lon = Number(item.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out.push({
      displayName: item.display_name || `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
      lat,
      lon,
    });
  }
  return out;
}

export async function searchPlaceNominatim(
  query: string,
  signal?: AbortSignal,
): Promise<PlaceSearchResult[]> {
  const variants = buildPlaceQueryVariants(query);
  if (variants.length === 0) return [];

  // 1. Primary: Photon (fast, autocomplete-friendly, fuzzy) — strictly ONE fast round
  // with a short timeout and cooldown so an unreachable/slow Photon never hangs search.
  let photonWorked = false;
  if (Date.now() >= photonCooldownUntil) {
    try {
      const altVariant = variants[1];
      const hasSpecialLookalike = altVariant !== undefined && /[ÞþÐðß]/.test(altVariant);
      let photonPrimary: PlaceSearchResult[] = [];
      let photonAlt: PlaceSearchResult[] = [];

      if (hasSpecialLookalike) {
        const [pRes, aRes] = await Promise.allSettled([
          fetchPhoton(variants[0], signal),
          fetchPhoton(altVariant, signal),
        ]);
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (pRes.status === 'fulfilled') {
          photonWorked = true;
          photonPrimary = pRes.value;
        } else if (isAbortError(pRes.reason)) {
          throw pRes.reason;
        }
        if (aRes.status === 'fulfilled') {
          photonWorked = true;
          photonAlt = aRes.value;
        } else if (isAbortError(aRes.reason)) {
          throw aRes.reason;
        }
      } else {
        photonPrimary = await fetchPhoton(variants[0], signal);
        photonWorked = true;
      }

      if (!photonWorked) {
        photonCooldownUntil = Date.now() + PHOTON_COOLDOWN_MS;
      } else {
        const combinedPhoton = dedupePlaceResults([photonAlt, photonPrimary], MAX_RESULTS);
        if (combinedPhoton.length > 0) {
          return combinedPhoton;
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      photonCooldownUntil = Date.now() + PHOTON_COOLDOWN_MS;
    }
  }

  // 2. Fallback: rate-limited OpenStreetMap Nominatim across lookalike & folded variants
  let lastErr: unknown = null;
  for (const variant of variants) {
    try {
      const res = await fetchNominatimSingle(variant, signal);
      if (res.length > 0) {
        return dedupePlaceResults([res], MAX_RESULTS);
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      lastErr = err;
    }
  }

  if (!photonWorked && lastErr) {
    throw lastErr;
  }
  return [];
}
