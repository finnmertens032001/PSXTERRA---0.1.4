/**
 * Pure deterministic meadow-integrated living grass field & low-poly 3D cluster geometry data.
 *
 * ZERO Three.js or DOM imports so ecological coverage rules, meadow/woodland/forest transitions,
 * natural soil gaps, color palettes, and 3D blade cluster geometry are directly unit-testable.
 *
 * Reuses the existing world systems as its single source of truth:
 * - `sampleMeadowVegetationDetails()` from `./meadowField` (meadow density, tall patches, soil gaps)
 * - `ForestSample` & `ForestTypeCode` from `./biomeEcology` / `./forestField`
 * - `GroundContext` (biome code, moisture, slope, altitude, water distance, snow, season)
 */

import { clamp, lerp } from '../core/math';
import { hash2D } from '../core/noise';
import { BIOME_GRASS, BIOME_ROCK, BIOME_SAND, BIOME_WATER } from '../terrain/mapTypes';
import {
  FOREST_TYPE_ALPINE,
  FOREST_TYPE_BOREAL,
  FOREST_TYPE_BROADLEAF,
  FOREST_TYPE_HOT_DESERT,
  FOREST_TYPE_MEDITERRANEAN,
  FOREST_TYPE_MIXED,
  FOREST_TYPE_MOUNTAIN_CONIFER,
  FOREST_TYPE_NONE,
  FOREST_TYPE_OLIVE_GROVE,
  FOREST_TYPE_OPEN_DECIDUOUS,
  FOREST_TYPE_OPEN_PINE,
  FOREST_TYPE_OPEN_SPRUCE,
  FOREST_TYPE_ORANGE_GROVE,
  FOREST_TYPE_PALM_COAST,
  FOREST_TYPE_PINE_HEATH,
  FOREST_TYPE_RAINFOREST,
  FOREST_TYPE_RIPARIAN,
  FOREST_TYPE_SAVANNA,
  FOREST_TYPE_SUNNY_GLADE,
  FOREST_TYPE_WETLAND,
  isOpenWoodlandForestType,
} from './biomeEcology';
import { sampleMeadowVegetationDetails } from './meadowField';

/** Cluster geometry variants: 0=dense meadow, 1=tall arched, 2=short dry/chunky, 3=mid-distance LOD. */
export type GrassClusterVariant = 0 | 1 | 2 | 3;

export interface GrassHabitatInput {
  wx: number;
  wz: number;
  seed: number;
  biomeCode: number;
  forestType: number;
  /** Existing forest canopy density [0..1] from ForestSample. */
  forestDensity: number;
  /** Existing shade factor [0..1] from ForestSample / canopy. */
  shade: number;
  moisture: number;
  altRatio: number;
  slopeDeg: number;
  /** Terrain normal Y component [0..1]; < 0.855 is cliff/steep rock. */
  normalY: number;
  waterDistM: number;
  snowCoverage: number;
  bankWeight: number;
  season: 'spring' | 'summer' | 'autumn' | 'winter';
  isExcluded?: boolean;
  isSoil?: boolean;
}

export interface GrassHabitatResult {
  /** Final grass placement probability / coverage density [0..1]. */
  coverage: number;
  /** Target height scale relative to variant base height. */
  heightScale: number;
  /** Target width scale relative to variant base width. */
  widthScale: number;
  /** Dry/yellowish straw blend [0..1]. */
  dryMix: number;
  /** Lush rich green pocket blend [0..1]. */
  richMix: number;
  /** Preferred tall-grass factor [0..1]. */
  tallFactor: number;
  /** Local soil-gap factor from meadowField [0..1]. */
  soilGapFactor: number;
  /** Shade darkening multiplier [0.45..1]. */
  shadeLight: number;
  /** Ecological habitat band label for diagnostics & tests. */
  habitat:
    | 'excluded'
    | 'rock'
    | 'water'
    | 'snow'
    | 'meadow'
    | 'forest_edge'
    | 'open_woodland'
    | 'dense_forest';
}

export interface GrassClusterData {
  positions: Float32Array;
  normals: Float32Array;
  /** Vertex bend weight in [0..1] (0 = anchored root below ground, 1 = flexible blade tip). */
  bendWeights: Float32Array;
  /** Per-vertex shade/AO tint (rgb, linear-ish multiplier: dark at root, warm/lit at tip). */
  colors: Float32Array;
  /** Local per-blade phase jitter in [0..1] so blades inside one cluster sway imperfectly. */
  bladePhases: Float32Array;
  indices: Uint16Array;
  bladeCount: number;
  vertexCount: number;
  triangleCount: number;
}

export interface LivingGrassTuft {
  wx: number;
  wz: number;
  variant: 0 | 1 | 2;
  yaw: number;
  heightScale: number;
  widthScale: number;
  tiltX: number;
  tiltZ: number;
  r: number;
  g: number;
  b: number;
  phase: number;
  stiffness: number;
}

export interface MidGrassTuft {
  wx: number;
  wz: number;
  yaw: number;
  heightScale: number;
  widthScale: number;
  r: number;
  g: number;
  b: number;
  phase: number;
}

/**
 * Evaluates authoritative grass habitat parameters at world (wx, wz).
 * Respects existing meadow masks/details, forest types, open woodland identity,
 * forest-floor litter preservation, and rocky/steep/wet/snow exclusions.
 */
export function evaluateGrassHabitat(input: GrassHabitatInput): GrassHabitatResult {
  const zero: GrassHabitatResult = {
    coverage: 0,
    heightScale: 0,
    widthScale: 0,
    dryMix: 0,
    richMix: 0,
    tallFactor: 0,
    soilGapFactor: 1,
    shadeLight: 1,
    habitat: 'excluded',
  };

  if (input.isExcluded) return zero;
  if (input.biomeCode === BIOME_WATER || input.waterDistM < 0.8) {
    return { ...zero, habitat: 'water' };
  }
  if (input.biomeCode === BIOME_SAND) {
    return { ...zero, habitat: 'excluded' };
  }
  // Keep deep snow largely bare so winter landscapes stay crisp
  if (input.snowCoverage > 0.36) {
    return { ...zero, habitat: 'snow' };
  }
  // Steep rock faces / cliffs cannot grow dense grass
  if (input.normalY < 0.855 || input.slopeDeg >= 30.5) {
    return { ...zero, habitat: 'rock' };
  }

  // Warm arid / specialty biomes keep their own vegetation identity in VegetationSystem
  const ft = input.forestType;
  if (
    ft === FOREST_TYPE_HOT_DESERT ||
    ft === FOREST_TYPE_PALM_COAST ||
    ft === FOREST_TYPE_SAVANNA ||
    ft === FOREST_TYPE_MEDITERRANEAN ||
    ft === FOREST_TYPE_OLIVE_GROVE ||
    ft === FOREST_TYPE_ORANGE_GROVE ||
    ft === FOREST_TYPE_RAINFOREST
  ) {
    return { ...zero, habitat: 'excluded' };
  }

  const moist = clamp(input.moisture, 0, 1);
  const altR = clamp(input.altRatio, 0, 1.5);
  const density = clamp(input.forestDensity, 0, 1);
  const shade = clamp(input.shade, 0, 1);
  const isGlade = ft === FOREST_TYPE_SUNNY_GLADE;
  const isOpenWoodland = isOpenWoodlandForestType(ft);

  // Compute rocky ground suppression while still allowing sparse tufts on soil-covered shelves
  const isRockBiome = input.biomeCode === BIOME_ROCK;
  const rockSlopeT = clamp((input.slopeDeg - 19.0) / 11.5, 0, 1);
  const rockFactor = isRockBiome ? clamp(0.72 + rockSlopeT * 0.28, 0, 1) : rockSlopeT * 0.65;
  const soilShelfAllow = isRockBiome ? clamp((1.0 - rockSlopeT) * (moist > 0.32 ? 0.26 : 0.10), 0, 0.28) : 1.0;

  // Query the existing authoritative meadow detail field (NEVER duplicate meadow generation!)
  const edgeProx = clamp(density / 0.24, 0, 1);
  const meadowInfo = sampleMeadowVegetationDetails(input.wx, input.wz, input.seed, {
    moisture: moist,
    altRatio: altR,
    slopeDeg: input.slopeDeg,
    edgeProximity: edgeProx,
    isSoil: input.isSoil,
  });

  // Classify habitat directly from existing forestType & canopy density
  let habitat: GrassHabitatResult['habitat'];
  let baseCoverage: number;
  let heightBase: number;
  let widthBase: number;

  const isDenseConifer =
    ft === FOREST_TYPE_BOREAL ||
    ft === FOREST_TYPE_MOUNTAIN_CONIFER ||
    ft === FOREST_TYPE_PINE_HEATH ||
    ft === FOREST_TYPE_ALPINE;
  const isDenseDeciduous = ft === FOREST_TYPE_BROADLEAF;
  const isDenseMixed = ft === FOREST_TYPE_MIXED;
  const isWetOrRiparian = ft === FOREST_TYPE_WETLAND || ft === FOREST_TYPE_RIPARIAN;

  if (isRockBiome) {
    habitat = 'rock';
    // Only sparse grass tufts in soil-covered pockets on rocky mountain slopes
    baseCoverage = meadowInfo.grassDensity * soilShelfAllow * 0.65;
    heightBase = 0.62;
    widthBase = 0.78;
  } else if (isGlade) {
    habitat = 'meadow';
    baseCoverage = clamp(Math.max(0.84, meadowInfo.grassDensity * 1.08), 0.72, 0.98);
    heightBase = 1.06;
    widthBase = 1.06;
  } else if (isOpenWoodland) {
    habitat = 'open_woodland';
    // Patchy open woodland grass conditioned on local light, forest type, and moisture.
    // Open deciduous holds fuller grass patches; open pine stays slightly drier/thinner.
    const lightPatch = hash2D(Math.floor(input.wx * 0.085), Math.floor(input.wz * 0.085), input.seed + 311);
    const finePatch = hash2D(Math.floor(input.wx * 0.19), Math.floor(input.wz * 0.19), input.seed + 419);
    const patchBlend = clamp(lightPatch * 0.65 + finePatch * 0.35, 0, 1);
    const typeBase =
      ft === FOREST_TYPE_OPEN_DECIDUOUS
        ? 0.56
        : ft === FOREST_TYPE_OPEN_SPRUCE
          ? 0.40
          : 0.34; // open pine
    const shadeDrop = clamp(1.0 - shade * 0.48, 0.42, 1.0);
    // Keep woodland identity: some denser grassy pockets, some bare moss/litter patches
    const patchGate = clamp((patchBlend - 0.18) / 0.68, 0.16, 1.0);
    baseCoverage = clamp(typeBase * shadeDrop * patchGate * (0.72 + meadowInfo.grassDensity * 0.45), 0.08, 0.68);
    heightBase = ft === FOREST_TYPE_OPEN_DECIDUOUS ? 0.88 : 0.74;
    widthBase = 0.94;
  } else if (isWetOrRiparian) {
    // Moist riverbanks and wetlands support lush taller grass fringes while respecting water banks
    const wetScale = density > 0.45 ? 0.48 : lerp(0.90, 0.46, clamp(density / 0.45, 0, 1));
    habitat = density > 0.35 ? 'forest_edge' : 'meadow';
    baseCoverage = clamp(meadowInfo.grassDensity * wetScale, 0.14, 0.88);
    heightBase = lerp(1.12, 0.86, clamp(density, 0, 1));
    widthBase = 1.02;
  } else if ((isDenseConifer || isDenseDeciduous || isDenseMixed) && density > 0.30) {
    habitat = 'dense_forest';
    // STRICTLY preserve forest-floor identities!
    // Dense deciduous = leaf litter; dense spruce/boreal = needle litter & moss; dense pine = pine floor.
    const floorCap =
      isDenseDeciduous
        ? 0.11
        : ft === FOREST_TYPE_PINE_HEATH
          ? 0.09
          : isDenseConifer
            ? 0.08
            : 0.15; // mixed
    const lightBreak = clamp(1.0 - (density - 0.30) / 0.50, 0.18, 1.0);
    baseCoverage = clamp(floorCap * lightBreak * (0.55 + meadowInfo.richPatchFactor * 0.55), 0.0, floorCap * 1.15);
    heightBase = 0.66;
    widthBase = 0.82;
  } else if (density > 0.10) {
    habitat = 'forest_edge';
    // Gradual smooth transition from forest-floor litter to full open meadow grass (no abrupt line!)
    const edgeT = clamp((density - 0.10) / 0.24, 0, 1);
    const forestFloorTarget = isDenseConifer || isDenseDeciduous ? 0.12 : 0.22;
    const meadowTarget = meadowInfo.grassDensity;
    baseCoverage = lerp(meadowTarget, forestFloorTarget, edgeT * edgeT * (3 - 2 * edgeT));
    heightBase = lerp(1.02, 0.78, edgeT);
    widthBase = lerp(1.0, 0.88, edgeT);
  } else if (ft === FOREST_TYPE_NONE || input.biomeCode === BIOME_GRASS) {
    habitat = 'meadow';
    baseCoverage = meadowInfo.grassDensity;
    heightBase = 0.96 + meadowInfo.tallGrassFactor * 0.36;
    widthBase = 1.02 + meadowInfo.richPatchFactor * 0.14;
  } else {
    habitat = 'forest_edge';
    baseCoverage = meadowInfo.grassDensity * 0.55;
    heightBase = 0.82;
    widthBase = 0.92;
  }

  // Respect river/lake gravel bank fringe
  if (input.bankWeight > 0.28) {
    const bankFade = 1.0 - clamp((input.bankWeight - 0.28) / 0.45, 0, 1);
    baseCoverage *= lerp(0.18, 1.0, bankFade);
  }

  // Respect bare soil patches inside open meadows (keeps underlying terrain texture visible)
  if (input.isSoil) {
    baseCoverage *= 0.28;
    heightBase *= 0.74;
  }

  // Subtle slope reduction even below cliff cutoff
  baseCoverage *= 1.0 - rockFactor * 0.42;

  // Snow edge taper (never snaps abruptly)
  if (input.snowCoverage > 0.06) {
    const snFade = 1.0 - clamp((input.snowCoverage - 0.06) / 0.30, 0, 1);
    baseCoverage *= snFade;
    heightBase *= lerp(0.68, 1.0, snFade);
  }

  // Season tint & slight winter dormancy
  let seasonDryBoost = 0;
  if (input.season === 'autumn') {
    seasonDryBoost = 0.28;
    heightBase *= 0.94;
  } else if (input.season === 'winter') {
    seasonDryBoost = 0.42;
    baseCoverage *= 0.72;
    heightBase *= 0.76;
  } else if (input.season === 'spring') {
    heightBase *= 0.92;
  }

  // Slight elevation dwarfing near alpine timberline
  if (altR > 0.65) {
    const altT = clamp((altR - 0.65) / 0.45, 0, 1);
    heightBase *= lerp(1.0, 0.64, altT);
    baseCoverage *= lerp(1.0, 0.58, altT);
  }

  const shadeLight = clamp(lerp(1.0, 0.62, shade * 0.85), 0.52, 1.0);
  const dryMix = clamp(
    meadowInfo.dryPatchFactor * 0.82 +
      seasonDryBoost +
      (ft === FOREST_TYPE_PINE_HEATH || ft === FOREST_TYPE_OPEN_PINE ? 0.24 : 0) +
      (moist < 0.36 ? (0.36 - moist) * 0.85 : 0),
    0,
    1,
  );
  const richMix = clamp(meadowInfo.richPatchFactor * (1.0 - dryMix * 0.45), 0, 1);

  return {
    coverage: clamp(baseCoverage, 0, 0.96),
    heightScale: clamp(heightBase, 0.42, 1.55),
    widthScale: clamp(widthBase, 0.68, 1.38),
    dryMix,
    richMix,
    tallFactor: meadowInfo.tallGrassFactor,
    soilGapFactor: meadowInfo.soilGapFactor,
    shadeLight,
    habitat,
  };
}

/**
 * Computes restrained, natural PS1/early-2000s grass RGB tint matching PSXterra's terrain palette.
 * Avoids hyper-saturated neon greens in favor of muted meadow greens, olive, moss, and dry straw.
 */
export function computeGrassClusterTint(
  wx: number,
  wz: number,
  seed: number,
  habitat: GrassHabitatResult,
  season: GrassHabitatInput['season'],
  isDryVariant: boolean,
): [number, number, number] {
  const n1 = hash2D(Math.floor(wx * 0.45), Math.floor(wz * 0.45), seed + 9923);
  const n2 = hash2D(Math.floor(wx * 1.35), Math.floor(wz * 1.35), seed + 9941);
  const jitter = (n1 - 0.5) * 0.10 + (n2 - 0.5) * 0.06;

  // Base muted meadow olive-green (linear-ish multiplier over vertex color palette)
  let r = 0.72 + jitter * 0.85;
  let g = 0.78 + jitter * 0.65;
  let b = 0.56 + jitter * 0.45;

  // Rich lush patches pull slightly cooler/deeper mossy green
  if (habitat.richMix > 0.05) {
    r = lerp(r, 0.58, habitat.richMix * 0.35);
    g = lerp(g, 0.76, habitat.richMix * 0.28);
    b = lerp(b, 0.50, habitat.richMix * 0.25);
  }

  // Dry / yellowish patches pull toward muted straw & olive-ochre
  const dryW = clamp(habitat.dryMix * 0.78 + (isDryVariant ? 0.38 : 0), 0, 1);
  if (dryW > 0.02) {
    r = lerp(r, 0.88, dryW * 0.52);
    g = lerp(g, 0.79, dryW * 0.40);
    b = lerp(b, 0.46, dryW * 0.55);
  }

  if (season === 'spring') {
    g *= 1.05;
    r *= 0.96;
  } else if (season === 'autumn') {
    r *= 1.08;
    g *= 0.94;
    b *= 0.86;
  } else if (season === 'winter') {
    r = lerp(r, 0.72, 0.40);
    g = lerp(g, 0.70, 0.35);
    b = lerp(b, 0.64, 0.45);
  }

  // Shade darkening under canopies & woodland crowns
  r *= habitat.shadeLight;
  g *= habitat.shadeLight;
  b *= habitat.shadeLight * 0.96;

  return [clamp(r, 0.32, 1.08), clamp(g, 0.36, 1.04), clamp(b, 0.24, 0.86)];
}

/**
 * Generates pure low-poly 3D multi-blade grass cluster geometry data (NOT crossed X-planes!).
 * Each blade is a curved, tapered 3D ribbon seated slightly below y=0 (-0.05 m) so clusters
 * stay solidly grounded on slopes with chunky PS1 readable silhouettes.
 *
 * Variants:
 *   0 — Dense meadow tuft: 5 curved 2-segment tapered blades of irregular heights & angles
 *   1 — Tall arched meadow tuft: 4 taller sweeping 2-segment blades
 *   2 — Short chunky / olive-dry tuft: 4 shorter wide 2-segment blades splayed outward
 *   3 — Mid-distance LOD tuft: 3 single-segment wider tapered blades (low tri count, full silhouette)
 */
export function buildGrassClusterGeometryData(variant: GrassClusterVariant): GrassClusterData {
  interface BladeSpec {
    ox: number;
    oz: number;
    angle: number;
    height: number;
    baseWidth: number;
    lean: number;
    phase: number;
    colorMode: 'green' | 'olive' | 'dry';
  }

  let specs: BladeSpec[];
  let segments: number;

  if (variant === 0) {
    segments = 2;
    specs = [
      { ox: -0.09, oz: -0.04, angle: 0.22, height: 0.42, baseWidth: 0.095, lean: 0.14, phase: 0.12, colorMode: 'green' },
      { ox: 0.08, oz: -0.07, angle: 1.54, height: 0.50, baseWidth: 0.105, lean: 0.19, phase: 0.38, colorMode: 'olive' },
      { ox: 0.02, oz: 0.08, angle: 2.86, height: 0.35, baseWidth: 0.090, lean: 0.17, phase: 0.64, colorMode: 'green' },
      { ox: -0.06, oz: 0.09, angle: 4.18, height: 0.46, baseWidth: 0.085, lean: 0.22, phase: 0.85, colorMode: 'dry' },
      { ox: 0.12, oz: 0.05, angle: 5.32, height: 0.31, baseWidth: 0.080, lean: 0.20, phase: 0.51, colorMode: 'olive' },
    ];
  } else if (variant === 1) {
    segments = 2;
    specs = [
      { ox: -0.07, oz: -0.03, angle: 0.55, height: 0.72, baseWidth: 0.105, lean: 0.27, phase: 0.18, colorMode: 'green' },
      { ox: 0.07, oz: -0.05, angle: 2.15, height: 0.84, baseWidth: 0.110, lean: 0.34, phase: 0.49, colorMode: 'olive' },
      { ox: 0.01, oz: 0.08, angle: 3.82, height: 0.64, baseWidth: 0.095, lean: 0.25, phase: 0.73, colorMode: 'dry' },
      { ox: -0.10, oz: 0.06, angle: 5.10, height: 0.56, baseWidth: 0.090, lean: 0.22, phase: 0.91, colorMode: 'green' },
    ];
  } else if (variant === 2) {
    segments = 2;
    specs = [
      { ox: -0.10, oz: -0.05, angle: 0.10, height: 0.28, baseWidth: 0.110, lean: 0.18, phase: 0.08, colorMode: 'dry' },
      { ox: 0.09, oz: -0.06, angle: 1.72, height: 0.34, baseWidth: 0.105, lean: 0.20, phase: 0.34, colorMode: 'olive' },
      { ox: 0.04, oz: 0.09, angle: 3.25, height: 0.25, baseWidth: 0.098, lean: 0.21, phase: 0.67, colorMode: 'dry' },
      { ox: -0.07, oz: 0.08, angle: 4.82, height: 0.31, baseWidth: 0.102, lean: 0.16, phase: 0.92, colorMode: 'green' },
    ];
  } else {
    // Mid-distance simplified 3-blade single-segment cluster (chunky silhouette, 3 tris per cluster!)
    segments = 1;
    specs = [
      { ox: -0.10, oz: -0.05, angle: 0.35, height: 0.48, baseWidth: 0.175, lean: 0.20, phase: 0.20, colorMode: 'green' },
      { ox: 0.11, oz: -0.04, angle: 2.42, height: 0.54, baseWidth: 0.185, lean: 0.22, phase: 0.58, colorMode: 'olive' },
      { ox: 0.0, oz: 0.10, angle: 4.48, height: 0.42, baseWidth: 0.170, lean: 0.18, phase: 0.84, colorMode: 'dry' },
    ];
  }

  const vertsPerBlade = segments * 2 + 1;
  const trisPerBlade = segments * 2 - 1;
  const totalVerts = specs.length * vertsPerBlade;
  const totalTris = specs.length * trisPerBlade;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const bendWeights = new Float32Array(totalVerts);
  const colors = new Float32Array(totalVerts * 3);
  const bladePhases = new Float32Array(totalVerts);
  const indices = new Uint16Array(totalTris * 3);

  let vCursor = 0;
  let iCursor = 0;
  const rootSinkY = -0.055; // Solidly seated below terrain to avoid floating on slopes

  for (let b = 0; b < specs.length; b++) {
    const s = specs[b];
    const ca = Math.cos(s.angle);
    const sa = Math.sin(s.angle);
    // Blade face normal points slightly upward & along its outward lean direction
    const outX = sa;
    const outZ = ca;
    const sideX = ca;
    const sideZ = -sa;

    // Slight blade-to-blade palette variation inside every tuft (green / olive / muted dry)
    const tipR = s.colorMode === 'dry' ? 1.06 : s.colorMode === 'olive' ? 0.94 : 0.86;
    const tipG = s.colorMode === 'dry' ? 0.95 : s.colorMode === 'olive' ? 0.98 : 1.04;
    const tipB = s.colorMode === 'dry' ? 0.72 : s.colorMode === 'olive' ? 0.78 : 0.82;
    const baseR = tipR * 0.46;
    const baseG = tipG * 0.48;
    const baseB = tipB * 0.44;

    const baseV = vCursor;

    for (let seg = 0; seg < segments; seg++) {
      const t = seg / segments;
      const arch = t * t * s.lean;
      const y = rootSinkY + (s.height - rootSinkY) * t;
      const cx = s.ox + outX * arch;
      const cz = s.oz + outZ * arch;
      const halfW = s.baseWidth * 0.5 * (1.0 - t * 0.44);
      const bw = Math.pow(t, 1.55);

      const cr = lerp(baseR, tipR, t * 0.9);
      const cg = lerp(baseG, tipG, t * 0.9);
      const cb = lerp(baseB, tipB, t * 0.9);

      // Rounded upward-biased blade normal so sun & moon lighting stays soft and grounded
      const ny = lerp(0.88, 0.68, t);
      const nh = Math.sqrt(Math.max(0.01, 1 - ny * ny));

      // Left vertex
      positions[vCursor * 3 + 0] = cx - sideX * halfW;
      positions[vCursor * 3 + 1] = y;
      positions[vCursor * 3 + 2] = cz - sideZ * halfW;
      normals[vCursor * 3 + 0] = outX * nh;
      normals[vCursor * 3 + 1] = ny;
      normals[vCursor * 3 + 2] = outZ * nh;
      bendWeights[vCursor] = bw;
      colors[vCursor * 3 + 0] = cr;
      colors[vCursor * 3 + 1] = cg;
      colors[vCursor * 3 + 2] = cb;
      bladePhases[vCursor] = s.phase;
      vCursor++;

      // Right vertex
      positions[vCursor * 3 + 0] = cx + sideX * halfW;
      positions[vCursor * 3 + 1] = y;
      positions[vCursor * 3 + 2] = cz + sideZ * halfW;
      normals[vCursor * 3 + 0] = outX * nh;
      normals[vCursor * 3 + 1] = ny;
      normals[vCursor * 3 + 2] = outZ * nh;
      bendWeights[vCursor] = bw;
      colors[vCursor * 3 + 0] = cr;
      colors[vCursor * 3 + 1] = cg;
      colors[vCursor * 3 + 2] = cb;
      bladePhases[vCursor] = s.phase;
      vCursor++;
    }

    // Pointed blade tip
    const tipX = s.ox + outX * s.lean;
    const tipZ = s.oz + outZ * s.lean;
    positions[vCursor * 3 + 0] = tipX;
    positions[vCursor * 3 + 1] = s.height;
    positions[vCursor * 3 + 2] = tipZ;
    normals[vCursor * 3 + 0] = outX * 0.65;
    normals[vCursor * 3 + 1] = 0.76;
    normals[vCursor * 3 + 2] = outZ * 0.65;
    bendWeights[vCursor] = 1.0;
    colors[vCursor * 3 + 0] = tipR;
    colors[vCursor * 3 + 1] = tipG;
    colors[vCursor * 3 + 2] = tipB;
    bladePhases[vCursor] = s.phase;
    const tipV = vCursor;
    vCursor++;

    // Build triangles for each quad segment + final tip triangle
    for (let seg = 0; seg < segments - 1; seg++) {
      const a = baseV + seg * 2;
      const bIdx = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices[iCursor++] = a;
      indices[iCursor++] = bIdx;
      indices[iCursor++] = c;
      indices[iCursor++] = bIdx;
      indices[iCursor++] = d;
      indices[iCursor++] = c;
    }
    const lastL = baseV + (segments - 1) * 2;
    const lastR = lastL + 1;
    indices[iCursor++] = lastL;
    indices[iCursor++] = lastR;
    indices[iCursor++] = tipV;
  }

  return {
    positions,
    normals,
    bendWeights,
    colors,
    bladePhases,
    indices,
    bladeCount: specs.length,
    vertexCount: totalVerts,
    triangleCount: totalTris,
  };
}
