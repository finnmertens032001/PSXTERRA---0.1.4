/**
 * Natural Meadow & Open Field Generation (Foundational Spatial Layer).
 *
 * Pure, deterministic, zero-Three.js / zero-DOM module shared by:
 *   - `biomeEcology.ts` (`computeMapEcology` -> 2D Biome View, 3D Preview, shader maps, tree baking)
 *   - `forestField.ts` (dense varied grass, irregular wildflower drifts, bush groups, edge ferns)
 *   - `vegetation.ts` (far-distance meadow grass band continuity)
 *
 * Design goals:
 *   - Generate large, continuous, organic meadows and open fields between dense forests
 *     (~180-650 m across at full map scale, scaled cleanly with map size).
 *   - Strictly preserve dense forest cores, steep cliffs, water margins, wetlands,
 *     high alpine rock/snow, and warm-belt / desert / savanna / tropical biomes.
 *   - Expose a clean `MeadowEcologyProfile` interface so a future full ecological
 *     simulation can drive meadow types, moisture/soil bias, and openness directly
 *     without rewriting spatial carving or rendering.
 */

import { clamp, lerp, smoothstep } from '../core/math';
import { fbm2D, hash1D } from '../core/noise';

export type MeadowOpenFieldKind = 'lush' | 'dry' | 'mixed' | 'edge';

/**
 * Future-compatible profile controlling how strongly natural meadows open up
 * within eligible forested landscapes. A future climate/soil/ecology solver can
 * supply custom profiles per map or per biome region.
 */
export interface MeadowEcologyProfile {
  /** Base multiplier for how readily open meadows form (0 = disabled, 1 = standard). */
  opennessScale: number;
  /** Minimum meadow macro wavelength in metres at full map scale. */
  macroWaveMinM: number;
  /** Maximum meadow macro wavelength in metres at full map scale. */
  macroWaveMaxM: number;
  /** Maximum fraction of eligible forested terrain that may be converted to open meadow. */
  maxForestConversionFraction: number;
  /** Minimum fraction target threshold adjustment for gentle valley/basin preference. */
  valleyPreference: number;
  /** Maximum gentle-terrain slope (degrees) for prime continuous meadows. */
  primeMaxSlopeDeg: number;
  /** Hard slope cutoff (degrees) beyond which meadows do not carve forest. */
  hardMaxSlopeDeg: number;
  /** Regional openness modifiers keyed by `RegionalEcologyId` strings. */
  regionalBias: Readonly<Record<string, number>>;
}

export const DEFAULT_MEADOW_PROFILE: MeadowEcologyProfile = {
  opennessScale: 1.0,
  macroWaveMinM: 420,
  macroWaveMaxM: 760,
  maxForestConversionFraction: 0.30,
  valleyPreference: 0.14,
  primeMaxSlopeDeg: 14,
  hardMaxSlopeDeg: 26,
  regionalBias: {
    temperateContinental: 1.06,
    borealTaiga: 0.86,
    pacificNorthwest: 0.56,
    alpineMountain: 0.92,
    mediterranean: 0.72,
    oceanicTemperate: 1.12,
  },
};

export interface MeadowEnvironmentInput {
  wx: number;
  wz: number;
  elevM: number;
  altRatio: number;
  slopeDeg: number;
  /** Local concavity (-0.5 ridge .. +1.0 valley/basin). */
  valley: number;
  tempNorm: number;
  moistureNorm: number;
  waterDistM: number;
  /** Combined warm-belt weight (Mediterranean + savanna + desert + rainforest + tropical). */
  warmAny: number;
  mediterranean01?: number;
  savanna01?: number;
  desert01?: number;
  rainforest01?: number;
  tropicalParadise01?: number;
  /** 0..1 weight for dense oceanic rainforests (e.g. Pacific Northwest). */
  pnwWeight?: number;
  regionalDominantId?: string;
  isProtected?: boolean;
  isWater?: boolean;
  isWetland?: boolean;
  isGlade?: boolean;
  /** Biome map scale factor from `computeBiomeScaleFactor(sizeM)`. */
  scale: number;
  seed: number;
  profile?: Partial<MeadowEcologyProfile>;
}

export interface MeadowRegionSample {
  /** Continuous 0..1 strength of the open meadow field at this location. */
  meadowWeight: number;
  /** 0..1 interior core strength (high deep inside a meadow, 0 near forest walls). */
  meadowCore: number;
  /** 0..1 transition-edge strength where meadow meets surrounding woodland. */
  meadowEdge: number;
  /** True when the continuous field opens a cell from forest into natural meadow. */
  isMeadowRegion: boolean;
  /** Raw 0..1 environmental suitability before noise carving. */
  suitability: number;
  /** Continuous 0..1 anchor protecting large contiguous forest cores from being carved away. */
  forestAnchor: number;
  /** Smooth unsaturated ranking score used to cap conversion isotropically without plateau ties. */
  rawScore: number;
  openFieldKind: MeadowOpenFieldKind;
}

export interface MeadowVegetationDetails {
  /** 0..1 overall grass coverage wave (leaves natural soil gaps where low). */
  grassDensity: number;
  /** 0..1 strength of occasional taller grass patches. */
  tallGrassFactor: number;
  /** 0..1 strength of irregular clustered wildflower drifts (0 across most of the meadow). */
  flowerClusterFactor: number;
  /** 0..1 local flower palette selector (0 = warm daisies/buttercups, 1 = cool clover/bells). */
  flowerPaletteMix: number;
  /** 0..1 organic clustering strength for small/medium/occasional-large bush groups. */
  bushGroupFactor: number;
  /** 0..1 sparse exposed-soil/loam gap strength aligned with ground shading. */
  soilGapFactor: number;
  /** 0..1 subtle yellowish/dry grass swell strength. */
  dryPatchFactor: number;
  /** 0..1 richer dark-green vegetation swell strength. */
  richPatchFactor: number;
  /** 0..1 broad open walkable clearing factor (suitable for walking & camping). */
  openSpaceFactor: number;
  openFieldKind: MeadowOpenFieldKind;
}

function mergeProfile(override?: Partial<MeadowEcologyProfile>): MeadowEcologyProfile {
  if (!override) return DEFAULT_MEADOW_PROFILE;
  return {
    ...DEFAULT_MEADOW_PROFILE,
    ...override,
    regionalBias: override.regionalBias
      ? { ...DEFAULT_MEADOW_PROFILE.regionalBias, ...override.regionalBias }
      : DEFAULT_MEADOW_PROFILE.regionalBias,
  };
}

/** Deterministic anisotropic domain-warped fBM (prevents circles, boxes, and grid alignment). */
function warpedField(
  wx: number,
  wz: number,
  freq: number,
  warpAmpM: number,
  seed: number,
  octaves = 3,
): number {
  const wf = freq * 0.62;
  const dx = (fbm2D(wx * wf + 11.7, wz * wf - 5.3, 2, seed + 41) - 0.5) * 2 * warpAmpM;
  const dz = (fbm2D(wx * wf - 17.9, wz * wf + 8.1, 2, seed + 97) - 0.5) * 2 * warpAmpM;
  // Rotate by ~37° so dominant noise axes never line up with world X/Z chunks or tiles.
  const px = wx + dx;
  const pz = wz + dz;
  const rx = px * 0.7986 - pz * 0.6018;
  const rz = px * 0.6018 + pz * 0.7986;
  return fbm2D(rx * freq, rz * freq, octaves, seed);
}

/**
 * Environmental suitability (0..1) for carving natural temperate meadows out of forest.
 * Respects slope, elevation, water proximity, wetland status, climate, and regional identity.
 */
export function computeMeadowSuitability(input: MeadowEnvironmentInput): number {
  if (input.isWater || input.isProtected || input.isWetland || input.isGlade) return 0;

  const profile = mergeProfile(input.profile);
  const scale = Math.max(0.25, input.scale);

  // Exclude warm-belt deserts, savannas, tropical rainforests, paradise islands, and heavy Mediterranean scrub
  const warmBlock =
    Math.max(
      input.desert01 ?? 0,
      input.savanna01 ?? 0,
      input.rainforest01 ?? 0,
      input.tropicalParadise01 ?? 0,
    ) > 0.14 ||
    (input.mediterranean01 ?? 0) > 0.34 ||
    input.warmAny > 0.36;
  if (warmBlock) return 0;

  // Slope: strongly favor flat to gently rolling terrain; taper out on steep mountain flanks & cliffs
  if (input.slopeDeg >= profile.hardMaxSlopeDeg) return 0;
  const slopeScore =
    1.0 -
    smoothstep(profile.primeMaxSlopeDeg * 0.65, profile.hardMaxSlopeDeg, input.slopeDeg);

  // Elevation: lush meadows sit cleanly from lowlands up to subalpine benches (before rocky alpine peaks)
  if (input.altRatio >= 0.90) return 0;
  const elevScore = 1.0 - smoothstep(0.66, 0.90, input.altRatio);

  // Water proximity: leave immediate riparian banks intact (handled by bank/riparian system),
  // gently favor open valley flats just back from streams & lakes.
  const minRiverBufM = 10 * scale;
  if (input.waterDistM < minRiverBufM) return 0;
  const waterEdgeClear = smoothstep(minRiverBufM, 28 * scale, input.waterDistM);
  const gentleRiverPlain =
    input.waterDistM < 220 * scale
      ? 1.0 + (1.0 - smoothstep(40 * scale, 220 * scale, input.waterDistM)) * 0.16
      : 1.0;

  // Valley/basin concavity mildly favors broad open meadows over razor-sharp ridge tops
  const valleyBonus = clamp(
    1.0 + smoothstep(-0.12, 0.55, input.valley) * profile.valleyPreference -
      smoothstep(-0.18, -0.45, input.valley) * 0.18,
    0.72,
    1.22,
  );

  // Mild moisture balance: neither parched rock nor saturated bog cores
  const moistOk =
    smoothstep(0.18, 0.38, input.moistureNorm) *
    (1.0 - smoothstep(0.84, 0.98, input.moistureNorm) * 0.55);

  // Regional character modifier (dense PNW conifer forests keep fewer openings; oceanic/temperate plains get more)
  const regBase = input.regionalDominantId
    ? (profile.regionalBias[input.regionalDominantId] ?? 1.0)
    : 1.0;
  const pnwDamp = 1.0 - clamp(input.pnwWeight ?? 0, 0, 1) * 0.38;
  const warmEase = 1.0 - smoothstep(0.16, 0.36, input.warmAny);

  return clamp(
    slopeScore *
      elevScore *
      waterEdgeClear *
      gentleRiverPlain *
      valleyBonus *
      lerp(0.55, 1.0, moistOk) *
      regBase *
      pnwDamp *
      warmEase *
      profile.opennessScale,
    0,
    1,
  );
}

/**
 * Evaluates the continuous multi-scale organic meadow & open-field mask at `(wx, wz)`.
 */
export function evaluateNaturalMeadowRegion(input: MeadowEnvironmentInput): MeadowRegionSample {
  const profile = mergeProfile(input.profile);
  const suitability = computeMeadowSuitability(input);
  if (suitability <= 0.01) {
    return {
      meadowWeight: 0,
      meadowCore: 0,
      meadowEdge: 0,
      isMeadowRegion: false,
      suitability: 0,
      forestAnchor: 1,
      rawScore: 0,
      openFieldKind: 'mixed',
    };
  }

  const scale = Math.max(0.25, input.scale);
  const { wx, wz, seed } = input;

  // Large-scale forest backbone anchor (~780-1350 m): ensures big contiguous forests stay intact
  const anchorWaveM = lerp(780, 1340, hash1D(seed, 19403)) * scale;
  const anchorFreq = 1.0 / Math.max(200, anchorWaveM);
  const forestAnchorRaw = warpedField(wx, wz, anchorFreq, 180 * scale, seed + 19421, 2);
  // Only the stronger upper lobe acts as a solid dense-forest anchor
  const forestAnchor = smoothstep(0.54, 0.80, forestAnchorRaw);

  // Primary continuous meadow lobe (~420-760 m scaled) with heavy warp for sweeping organic shapes
  const macroWaveM = lerp(profile.macroWaveMinM, profile.macroWaveMaxM, hash1D(seed, 19447)) * scale;
  const macroFreq = 1.0 / Math.max(120, macroWaveM);
  const lobeA = warpedField(wx, wz, macroFreq, macroWaveM * 0.44, seed + 19463, 3);

  // Secondary elongated corridor lobe at different angle & wavelength so meadows wind organically between woods
  const subWaveM = macroWaveM * lerp(0.56, 0.78, hash1D(seed, 19483));
  const subFreq = 1.0 / Math.max(90, subWaveM);
  const lobeB = warpedField(
    wx * 0.82 + wz * 0.57,
    -wx * 0.57 + wz * 0.82,
    subFreq,
    subWaveM * 0.48,
    seed + 19501,
    3,
  );

  // Fine perimeter wobble so boundaries have organic bays, tongues, and capes (zero circles or boxes)
  const edgeWaveM = Math.max(48, 125 * scale);
  const edgeWobble =
    (fbm2D(wx / edgeWaveM + 5.1, wz / edgeWaveM - 9.4, 2, seed + 19531) - 0.5) * 0.22;

  // Combine lobes favoring broad connected open patches rather than speckled Swiss-cheese holes
  const shapeField = clamp(lobeA * 0.64 + lobeB * 0.36 + edgeWobble, 0, 1);

  // Pull back inside dense forest anchors so contiguous woodland stands remain substantial
  const rawScore = shapeField * (0.72 + suitability * 0.46) - forestAnchor * 0.28;

  // Soft organic weight (0 outside, ramps smoothly through edge into full interior meadow)
  const meadowWeight = smoothstep(0.45, 0.66, rawScore);
  const meadowCore = smoothstep(0.60, 0.78, rawScore);
  const meadowEdge = clamp(meadowWeight * (1.0 - meadowCore) * 2.2, 0, 1);
  const isMeadowRegion = rawScore >= 0.525;

  let openFieldKind: MeadowOpenFieldKind = 'mixed';
  if (meadowEdge > 0.55) openFieldKind = 'edge';
  else if (input.moistureNorm >= 0.56) openFieldKind = 'lush';
  else if (input.moistureNorm <= 0.38 || (input.tempNorm >= 0.62 && input.altRatio < 0.35)) {
    openFieldKind = 'dry';
  }

  return {
    meadowWeight,
    meadowCore,
    meadowEdge,
    isMeadowRegion,
    suitability,
    forestAnchor,
    rawScore,
    openFieldKind,
  };
}

export interface ApplyNaturalMeadowsResult {
  /** Number of originally forested cells converted into continuous open meadows. */
  convertedCount: number;
  /** Total eligible forested land cells evaluated. */
  eligibleForestCount: number;
  /** Continuous 0..1 natural meadow mask aligned with the `n x n` ecology grid. */
  meadowMask: Float32Array;
}

/**
 * Carves large continuous natural meadows & open fields into `isForest` / `warpedBiomeMask`
 * upstream of `computeSignedForestEdgeDistanceM`.
 *
 * Enforces `profile.maxForestConversionFraction` so heavily forested maps open up into
 * believable landscapes with broad meadows while preserving substantial dense forest stands.
 */
export function applyNaturalMeadowFieldToForest(opts: {
  size: number;
  sizeM: number;
  elevArr: Float32Array;
  slopeArr: Float32Array;
  valleyArr: Float32Array;
  northArr: Float32Array;
  wDist: Float32Array;
  bankWArr: Uint8Array;
  isWaterArr: Uint8Array;
  protectedMask: Uint8Array;
  gladeMask: Uint8Array;
  warpedBiomeMask: Uint8Array;
  isForest: Uint8Array;
  biomeGrassCode: number;
  biomeForestCode: number;
  treeLineM: number;
  scale: number;
  seed: number;
  warmAnyAt: (altRatio: number) => {
    warmAny: number;
    mediterranean01: number;
    savanna01: number;
    desert01: number;
    rainforest01: number;
    tropicalParadise01: number;
  };
  climateAt: (
    altRatio: number,
    northFacing: number,
    waterDistM: number,
    valley: number,
    slopeDeg: number,
    noise: number,
  ) => { tempNorm: number; moistureNorm: number };
  pnwWeight?: number;
  regionalDominantId?: string;
  profile?: Partial<MeadowEcologyProfile>;
}): ApplyNaturalMeadowsResult {
  const {
    size: n,
    sizeM,
    elevArr,
    slopeArr,
    valleyArr,
    northArr,
    wDist,
    bankWArr,
    isWaterArr,
    protectedMask,
    gladeMask,
    warpedBiomeMask,
    isForest,
    biomeGrassCode,
    biomeForestCode,
    treeLineM,
    scale,
    seed,
  } = opts;
  const profile = mergeProfile(opts.profile);
  const total = n * n;
  const half = sizeM * 0.5;
  const meadowMask = new Float32Array(total);
  if (profile.opennessScale <= 0.01) {
    return { convertedCount: 0, eligibleForestCount: 0, meadowMask };
  }

  // First pass: evaluate continuous raw scores on every eligible land cell so we can
  // cleanly apply the global conversion cap (if a map happens to be exceptionally flat).
  const candidateScores = new Float32Array(total);
  const isCandidate = new Uint8Array(total);
  let eligibleForestCount = 0;
  let initialConvertCount = 0;

  // Slightly higher base threshold on maps that are already mostly open grassland
  let existingForestCount = 0;
  let totalLandCount = 0;
  for (let i = 0; i < total; i++) {
    if (isWaterArr[i]) continue;
    totalLandCount++;
    if (isForest[i] === 1 && warpedBiomeMask[i] === biomeForestCode) existingForestCount++;
  }
  const forestRatio = totalLandCount > 0 ? existingForestCount / totalLandCount : 0;
  // If a map is already very open (<22% forest), preserve remaining woods rather than carving them away.
  if (forestRatio < 0.22) {
    return { convertedCount: 0, eligibleForestCount: existingForestCount, meadowMask };
  }

  // Gently increase meadow threshold when a map is only moderately forested (22%..65%),
  // and allow full natural meadow carving on heavily forested maps (>65%).
  const existingOpenFrac = 1.0 - forestRatio;
  const forestFullness = smoothstep(0.28, 0.78, forestRatio);
  const baseThresh = lerp(0.58, 0.485, forestFullness);

  for (let z = 0; z < n; z++) {
    const wz = -half + (z / Math.max(1, n - 1)) * sizeM;
    for (let x = 0; x < n; x++) {
      const i = z * n + x;
      if (isWaterArr[i] || protectedMask[i] || gladeMask[i]) continue;
      const b = warpedBiomeMask[i];
      if (b !== biomeForestCode && b !== biomeGrassCode) continue;

      const wx = -half + (x / Math.max(1, n - 1)) * sizeM;
      const altRatio = clamp(elevArr[i] / Math.max(120, treeLineM), 0, 1.35);
      const warm = opts.warmAnyAt(altRatio);
      const climate = opts.climateAt(
        altRatio,
        northArr[i],
        wDist[i],
        valleyArr[i],
        slopeArr[i],
        0.5,
      );
      const isWetland =
        slopeArr[i] < 4.5 && wDist[i] < 26 * Math.max(0.55, scale) && climate.moistureNorm > 0.72;

      const sample = evaluateNaturalMeadowRegion({
        wx,
        wz,
        elevM: elevArr[i],
        altRatio,
        slopeDeg: slopeArr[i],
        valley: valleyArr[i],
        tempNorm: climate.tempNorm,
        moistureNorm: climate.moistureNorm,
        waterDistM: wDist[i],
        warmAny: warm.warmAny,
        mediterranean01: warm.mediterranean01,
        savanna01: warm.savanna01,
        desert01: warm.desert01,
        rainforest01: warm.rainforest01,
        tropicalParadise01: warm.tropicalParadise01,
        pnwWeight: opts.pnwWeight,
        regionalDominantId: opts.regionalDominantId,
        isProtected: protectedMask[i] === 1 || bankWArr[i] > 140,
        isWater: false,
        isWetland,
        isGlade: gladeMask[i] === 1,
        scale,
        seed,
        profile,
      });

      meadowMask[i] = sample.meadowWeight;

      if (isForest[i] === 1 && b === biomeForestCode && sample.suitability > 0.05) {
        eligibleForestCount++;
        // Use continuous unsaturated rawScore mapped softly to [0, 1] so deep meadow cores
        // never plateau-tie in the top histogram bin.
        const score = clamp(sample.rawScore / 1.25, 0, 0.9999);
        candidateScores[i] = score;
        isCandidate[i] = 1;
        if (score >= baseThresh) initialConvertCount++;
      }
    }
  }

  // Respect existing open grassland so a map that already has meadows keeps its dense forest cores intact
  const remainingOpenHeadroom = clamp(1.0 - existingOpenFrac * 2.1, 0.25, 1.0);
  const maxAllowed = Math.floor(
    eligibleForestCount * profile.maxForestConversionFraction * remainingOpenHeadroom,
  );
  if (maxAllowed <= 0) {
    return { convertedCount: 0, eligibleForestCount, meadowMask };
  }

  // Enforce conversion cap accurately using a fine 128-bin histogram quantile
  let effectiveThresh = baseThresh;
  if (initialConvertCount > maxAllowed) {
    const BINS = 128;
    const hist = new Int32Array(BINS);
    for (let i = 0; i < total; i++) {
      if (!isCandidate[i]) continue;
      const bi = clamp(Math.floor(candidateScores[i] * (BINS - 1)), 0, BINS - 1);
      hist[bi]++;
    }
    let acc = 0;
    for (let bi = BINS - 1; bi >= 0; bi--) {
      acc += hist[bi];
      if (acc >= maxAllowed) {
        // Choose the upper bin boundary when adding bin `bi` would exceed maxAllowed,
        // keeping the threshold 100% isotropic (no row-major cutoff line).
        const chosen = acc > maxAllowed && bi + 1 < BINS ? bi + 1 : bi;
        effectiveThresh = Math.max(baseThresh, chosen / (BINS - 1));
        break;
      }
    }
  }

  let convertedCount = 0;
  for (let i = 0; i < total; i++) {
    if (!isCandidate[i]) continue;
    if (candidateScores[i] >= effectiveThresh) {
      isForest[i] = 0;
      warpedBiomeMask[i] = biomeGrassCode;
      convertedCount++;
    }
  }

  // Remove isolated tiny meadow pinholes (< 5 neighbors out of 8) so newly carved openings
  // stay broad and continuous rather than leaving noisy speckles inside dense woods.
  if (convertedCount > 0) {
    const toRestore: number[] = [];
    for (let z = 1; z < n - 1; z++) {
      const row = z * n;
      for (let x = 1; x < n - 1; x++) {
        const i = row + x;
        if (isForest[i] === 1 || !isCandidate[i]) continue;
        let openN = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dz === 0) continue;
            if (isForest[(z + dz) * n + (x + dx)] === 0) openN++;
          }
        }
        if (openN <= 2) toRestore.push(i);
      }
    }
    for (let k = 0; k < toRestore.length; k++) {
      const idx = toRestore[k];
      isForest[idx] = 1;
      warpedBiomeMask[idx] = biomeForestCode;
      convertedCount--;
    }
  }

  return { convertedCount, eligibleForestCount, meadowMask };
}

/**
 * Deterministic point sampler driving grass density waves, taller grass patches,
 * irregular wildflower drifts, sparse soil gaps, and organic bush groups inside meadows.
 * Shared between `forestField.ts` and `vegetation.ts` far-grass streaming.
 */
export function sampleMeadowVegetationDetails(
  wx: number,
  wz: number,
  seed: number,
  opts?: {
    moisture?: number;
    altRatio?: number;
    slopeDeg?: number;
    edgeProximity?: number; // 0 = deep open meadow, 1 = right against forest edge
    isSoil?: boolean;
  },
): MeadowVegetationDetails {
  const moisture = clamp(opts?.moisture ?? 0.52, 0, 1);
  const altRatio = clamp(opts?.altRatio ?? 0.25, 0, 1.2);
  const slopeDeg = clamp(opts?.slopeDeg ?? 4, 0, 60);
  const edgeProx = clamp(opts?.edgeProximity ?? 0, 0, 1);
  const isSoil = Boolean(opts?.isSoil);

  // Rotate slightly so vegetation patches never line up with world grid / chunk borders
  const rx = wx * 0.8192 - wz * 0.5736;
  const rz = wx * 0.5736 + wz * 0.8192;

  // Macro swell (45-85 m): creates broad open grass stretches, lush hollows & gently drier knolls
  const macroSwell = fbm2D(rx * 0.015, rz * 0.015, 2, seed + 21011);
  // Mid patch (18-32 m): taller grass pockets & irregular wildflower drifts
  const tallWave = fbm2D(wx * 0.032 + 4.3, wz * 0.032 - 7.1, 2, seed + 21029);
  const flowerDrift = fbm2D(rx * 0.038 - 9.2, rz * 0.038 + 3.7, 2, seed + 21059);
  const flowerHue = fbm2D(wx * 0.014 - 2.1, wz * 0.014 + 13.4, 2, seed + 21089);
  // Natural gaps showing exposed ground/soil texture beneath grass
  const soilPatch = fbm2D(rx * 0.052 + 12.7, rz * 0.052 - 5.9, 2, seed + 21121);
  // Bush group clusters: stronger near forest edges and occasional quiet meadow contours
  const bushCluster = fbm2D(wx * 0.026 - 6.4, wz * 0.026 + 15.2, 2, seed + 21157);

  const dryBias = clamp(
    (0.50 - moisture) * 0.88 +
      (1.0 - macroSwell) * 0.28 +
      Math.max(0, slopeDeg - 12) * 0.014 +
      (isSoil ? 0.34 : 0),
    0,
    0.85,
  );
  const dryPatchFactor = smoothstep(0.36, 0.78, dryBias);
  const richPatchFactor = smoothstep(0.46, 0.82, macroSwell * 0.62 + moisture * 0.48 - dryPatchFactor * 0.28);

  // Sparse exposed-soil/loam gaps so ground texture breathes through the grass
  const soilGapFactor = isSoil
    ? clamp(0.62 + (1.0 - soilPatch) * 0.32, 0, 1)
    : smoothstep(0.34, 0.08, soilPatch - dryPatchFactor * 0.08);

  // Grass stays dominant and lush across the meadow with soft organic density transitions
  const edgeDrop = 1.0 - edgeProx * 0.14;
  const grassDensity = clamp(
    lerp(0.94, 0.34, soilGapFactor) * (0.86 + macroSwell * 0.22) * edgeDrop,
    isSoil ? 0.18 : 0.26,
    0.98,
  );

  // Occasional taller grass patches favoring damper swells and forest edges
  const tallGrassFactor = clamp(
    smoothstep(0.44, 0.80, tallWave + edgeProx * 0.14 + (moisture - 0.45) * 0.32) *
      (1.0 - dryPatchFactor * 0.52),
    0,
    1,
  );

  // Wildflowers gather in irregular localized drifts — large stretches remain predominantly grass
  const flowerClusterFactor = isSoil
    ? 0
    : clamp(
        smoothstep(0.62, 0.86, flowerDrift) *
          (1.0 - smoothstep(0.84, 1.02, altRatio)) *
          (1.0 - dryPatchFactor * 0.45),
        0,
        1,
      );

  // Restrained bush groups: clustered strongly along forest edges, occasional small pockets in open fields
  const bushThreshold = lerp(0.76, 0.50, edgeProx);
  const bushGroupFactor = isSoil
    ? 0
    : clamp(smoothstep(bushThreshold, bushThreshold + 0.18, bushCluster), 0, 1);

  // Generous open walkable clearings away from dense bush clusters & thick forest walls
  const openSpaceFactor = clamp(
    (1.0 - edgeProx * 0.85) * (1.0 - bushGroupFactor * 0.90) * smoothstep(20, 8, slopeDeg),
    0,
    1,
  );

  let openFieldKind: MeadowOpenFieldKind = 'mixed';
  if (edgeProx > 0.52) openFieldKind = 'edge';
  else if (dryPatchFactor > 0.52) openFieldKind = 'dry';
  else if (richPatchFactor > 0.52) openFieldKind = 'lush';

  return {
    grassDensity,
    tallGrassFactor,
    flowerClusterFactor,
    flowerPaletteMix: clamp(flowerHue, 0, 1),
    bushGroupFactor,
    soilGapFactor,
    dryPatchFactor,
    richPatchFactor,
    openSpaceFactor,
    openFieldKind,
  };
}
