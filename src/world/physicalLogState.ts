/**
 * Pure state, dimension derivation, spine math, raycasting, and freeform cutting logic
 * for PSXterra's natural physical fallen logs.
 *
 * ZERO Three.js or DOM imports so geometry math, tree-size scaling, arbitrary cuts,
 * ray intersections, and save sanitization are directly unit-testable.
 *
 * Core invariant:
 *   Every log stores its immutable FULL parent trunk parameters (`lengthM`, `baseRadiusM`,
 *   `tipRadiusM`, `bendX`, `bendY`, `seed`) plus its active slice range `[u0, u1]` in `[0, 1]`.
 *   Cutting at any arbitrary point `t ∈ (0, 1)` splits `[u0, u1]` into `[u0, uSplit]` and
 *   `[uSplit, u1]`, mathematically preserving exact diameter, taper, curvature, radial wobble,
 *   bark UV continuity, and species identity across repeated cuts.
 */

import type { SavedPhysicalLog } from '../terrain/mapTypes';
import type { ForestSpeciesCode } from './forestField';
import { isWoodItemId, speciesToWoodItemId, type WoodItemId } from './woodTypes';

export type { SavedPhysicalLog };

/** Maximum player reach distance for picking up or cutting a fallen log (metres). */
export const PHYSICAL_LOG_REACH_M = 4.2;

/** Minimum length for any cut log segment (metres) to prevent degenerate geometry. */
export const PHYSICAL_LOG_MIN_LEN_M = 0.32;

/** Cut pieces at or below this length (metres) harvest cleanly into collectible inventory wood items. */
export const PHYSICAL_LOG_COLLECTIBLE_LEN_M = 0.76;

/** Reference length (m) of one collectible firewood log piece (matches woodLib.logGeo). */
export const COLLECTIBLE_WOOD_REF_LEN_M = 0.44;

/** Hard cap on persisted dynamic physical logs per map to keep saves & frames lightweight. */
export const PHYSICAL_LOG_MAX_COUNT = 256;

/** Forward distance from camera where a carried log rests in the player's hands. */
export const PHYSICAL_LOG_CARRY_DIST_M = 1.25;

/** Subtle visual separation gap introduced between two newly cut halves (metres). */
export const PHYSICAL_LOG_CUT_GAP_M = 0.05;

/** Deterministic pseudo-random float in [0, 1). */
export function logHash(seed: number, salt: number): number {
  let x = (Math.imul(Math.floor(seed * 10007) | 0, 374761393) + Math.imul(salt | 0, 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177) | 0;
  x = x ^ (x >>> 16);
  return ((x >>> 0) % 100000) / 100000;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface DerivedLogDimensions {
  lengthM: number;
  baseRadiusM: number;
  tipRadiusM: number;
  bendX: number;
  bendY: number;
  sides: number;
}

/**
 * Derives realistic, varied low-poly fallen log dimensions directly from a real tree's
 * species, height, and trunk radius. Small trees never produce giant trunks, and pines
 * stay longer/straighter while oaks stay thicker/slightly more irregular.
 */
export function deriveLogDimensionsFromTree(
  woodItem: WoodItemId,
  heightM: number,
  trunkRadiusM: number,
  seed: number,
): DerivedLogDimensions {
  const safeH = clamp(Number.isFinite(heightM) ? heightM : 8.0, 2.2, 26.0);
  const r1 = logHash(seed, 11);
  const r2 = logHash(seed, 23);
  const r3 = logHash(seed, 37);
  const r4 = logHash(seed, 53);
  const r5 = logHash(seed, 71);
  const r6 = logHash(seed, 89);

  // Fallback trunk radius proportionally scaled from tree height when absent
  const baseFromTree =
    Number.isFinite(trunkRadiusM) && trunkRadiusM > 0.04
      ? trunkRadiusM
      : safeH * (woodItem === 'wood_oak' ? 0.036 : woodItem === 'wood_birch' ? 0.022 : 0.026);

  let lengthFrac: number;
  let taperFrac: number;
  let radiusMult: number;
  let bendScale: number;
  let minLen: number;
  let maxLen: number;

  if (woodItem === 'wood_pine') {
    // Tall, straighter conifer sections with steady taper
    lengthFrac = 0.36 + r1 * 0.16;
    taperFrac = 0.68 + r2 * 0.18;
    radiusMult = 0.96 + r3 * 0.16;
    bendScale = 0.012;
    minLen = 1.25;
    maxLen = 7.4;
  } else if (woodItem === 'wood_birch') {
    // Slimmer, lighter pale trunks with subtle graceful curve
    lengthFrac = 0.32 + r1 * 0.17;
    taperFrac = 0.72 + r2 * 0.16;
    radiusMult = 0.92 + r3 * 0.15;
    bendScale = 0.024;
    minLen = 1.05;
    maxLen = 6.2;
  } else {
    // Broadleaf / oak: thicker, slightly shorter, more organic curvature
    lengthFrac = 0.28 + r1 * 0.15;
    taperFrac = 0.64 + r2 * 0.22;
    radiusMult = 1.02 + r3 * 0.20;
    bendScale = 0.034;
    minLen = 1.15;
    maxLen = 6.6;
  }

  const lengthM = clamp(safeH * lengthFrac, minLen, Math.min(maxLen, safeH * 0.62));
  const baseRadiusM = clamp(baseFromTree * radiusMult, 0.085, 0.54);
  const tipRadiusM = clamp(baseRadiusM * taperFrac, 0.065, baseRadiusM * 0.96);

  // Bend scales proportionally with log length so short logs never look like bananas
  const bendMag = lengthM * bendScale;
  const bendX = (r4 * 2 - 1) * bendMag;
  const bendY = (r5 * 2 - 1) * bendMag * 0.65;

  // Deterministic low-poly facet count (7, 8, or 9 sides) for authentic handmade variety
  const sides = r6 < 0.25 ? 7 : r6 < 0.80 ? 8 : 9;

  return { lengthM, baseRadiusM, tipRadiusM, bendX, bendY, sides };
}

/**
 * Derives procedural forest fallen log dimensions from the local forest species and optional
 * neighborhood tree height so logs match the real forest growing around them.
 */
export function deriveLogDimensionsFromSpecies(
  species: ForestSpeciesCode,
  seed: number,
  localTreeHeightM?: number,
  isDryLog = false,
): DerivedLogDimensions {
  const woodItem = isDryLog ? 'wood_oak' : speciesToWoodItemId(species);
  const rH = logHash(seed, 101);
  const rR = logHash(seed, 137);

  let defaultH: number;
  let radiusPerM: number;
  if (woodItem === 'wood_pine') {
    defaultH = 7.2 + rH * 9.5;
    radiusPerM = 0.021 + rR * 0.011;
  } else if (woodItem === 'wood_birch') {
    defaultH = 5.6 + rH * 6.8;
    radiusPerM = 0.018 + rR * 0.009;
  } else {
    defaultH = 6.2 + rH * 7.8;
    radiusPerM = 0.028 + rR * 0.016;
  }

  const refHeight =
    localTreeHeightM && Number.isFinite(localTreeHeightM) && localTreeHeightM > 2.0
      ? localTreeHeightM * (0.76 + rH * 0.36)
      : defaultH;
  const refRadius = refHeight * radiusPerM;

  return deriveLogDimensionsFromTree(woodItem, refHeight, refRadius, seed);
}

/** Number of cross-section polygon sides for a given trunk seed (7..9). */
export function getTrunkSideCount(seed: number): number {
  const r = logHash(seed, 89);
  return r < 0.25 ? 7 : r < 0.80 ? 8 : 9;
}

/** Deterministic irregular radial wobble factor for vertex ring index `i` at trunk position `u`. */
export function sampleTrunkRadialWobble(seed: number, u: number, angleRad: number): number {
  const p1 = logHash(seed, 211) * Math.PI * 2;
  const p2 = logHash(seed, 223) * Math.PI * 2;
  const p3 = logHash(seed, 227) * Math.PI * 2;
  const p4 = logHash(seed, 233) * Math.PI * 2;
  const lobe2 = Math.sin(angleRad * 2 + p1 + u * 1.4) * 0.065;
  const lobe3 = Math.cos(angleRad * 3 + p2 - u * 2.1) * 0.048;
  const knot = Math.sin(u * Math.PI * 2.6 + p3) * Math.sin(angleRad * 2 + p4) * 0.042;
  // Subtle organic mid-bark swell/waist so silhouettes feel handmade
  const bulge = Math.sin(u * Math.PI * 1.9 + p1 * 0.5) * 0.04;
  return clamp(1.0 + lobe2 + lobe3 + knot + bulge, 0.80, 1.22);
}

/** Returns full trunk curve point (relative to u=0) at normalized trunk parameter `u ∈ [0,1]`. */
function sampleFullTrunkPoint(
  log: Pick<SavedPhysicalLog, 'lengthM' | 'bendX' | 'bendY'>,
  u: number,
): { x: number; y: number; z: number } {
  const arch = 4 * u * (1 - u);
  return {
    x: log.bendX * arch,
    y: log.bendY * arch,
    z: u * log.lengthM,
  };
}

/** Exact trunk centerline & radius at normalized full-trunk parameter `u ∈ [0,1]` in segment-local coords. */
export function sampleTrunkSpine(
  log: Pick<SavedPhysicalLog, 'lengthM' | 'baseRadiusM' | 'tipRadiusM' | 'bendX' | 'bendY' | 'u0' | 'u1' | 'seed'>,
  u: number,
): { x: number; y: number; z: number; radius: number; tx: number; ty: number; tz: number } {
  const segMid = (log.u0 + log.u1) * 0.5;
  const p = sampleFullTrunkPoint(log, u);
  const pMid = sampleFullTrunkPoint(log, segMid);

  // Subtle root flare near u = 0 only on natural butt end
  const buttFlare = Math.pow(clamp(1 - u / 0.22, 0, 1), 2) * 0.14;
  const baseR = log.baseRadiusM + (log.tipRadiusM - log.baseRadiusM) * u;
  const swell = Math.sin(u * Math.PI * 1.7 + logHash(log.seed, 251) * Math.PI * 2) * 0.025;
  const radius = Math.max(0.055, baseR * (1 + buttFlare + swell));

  // Analytical tangent dP/du
  const dArch = 4 * (1 - 2 * u);
  const dux = log.bendX * dArch;
  const duy = log.bendY * dArch;
  const duz = log.lengthM;
  const dLen = Math.hypot(dux, duy, duz) || 1;

  return {
    x: p.x - pMid.x,
    y: p.y - pMid.y,
    z: p.z - pMid.z,
    radius,
    tx: dux / dLen,
    ty: duy / dLen,
    tz: duz / dLen,
  };
}

/** Active physical length of this log segment in metres. */
export function computeSegmentLengthM(log: Pick<SavedPhysicalLog, 'lengthM' | 'u0' | 'u1'>): number {
  return Math.max(0, log.lengthM * (log.u1 - log.u0));
}

/** Average cross-section radius of this segment. */
export function computeSegmentAvgRadiusM(
  log: Pick<SavedPhysicalLog, 'lengthM' | 'baseRadiusM' | 'tipRadiusM' | 'bendX' | 'bendY' | 'u0' | 'u1' | 'seed'>,
): number {
  const r0 = sampleTrunkSpine(log, log.u0).radius;
  const r1 = sampleTrunkSpine(log, log.u1).radius;
  return (r0 + r1) * 0.5;
}

/**
 * Rotates a local vector by Euler (pitch, yaw, roll) with order 'YXZ'
 * — identical to Three.js `Euler(pitch, yaw, roll, 'YXZ')`.
 */
export function rotateLocalYXZ(
  lx: number,
  ly: number,
  lz: number,
  pitch: number,
  yaw: number,
  roll: number,
): { x: number; y: number; z: number } {
  // 1) Roll around Z
  const cz = Math.cos(roll);
  const sz = Math.sin(roll);
  const x1 = lx * cz - ly * sz;
  const y1 = lx * sz + ly * cz;
  const z1 = lz;

  // 2) Pitch around X
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const x2 = x1;
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;

  // 3) Yaw around Y
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return {
    x: x2 * cy + z2 * sy,
    y: y2,
    z: -x2 * sy + z2 * cy,
  };
}

/** Inverse rotation of `rotateLocalYXZ` (world -> segment local). */
export function rotateWorldToLocalYXZ(
  wx: number,
  wy: number,
  wz: number,
  pitch: number,
  yaw: number,
  roll: number,
): { x: number; y: number; z: number } {
  // 1) Inverse Yaw (-yaw around Y)
  const cy = Math.cos(-yaw);
  const sy = Math.sin(-yaw);
  const x1 = wx * cy + wz * sy;
  const y1 = wy;
  const z1 = -wx * sy + wz * cy;

  // 2) Inverse Pitch (-pitch around X)
  const cx = Math.cos(-pitch);
  const sx = Math.sin(-pitch);
  const x2 = x1;
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;

  // 3) Inverse Roll (-roll around Z)
  const cz = Math.cos(-roll);
  const sz = Math.sin(-roll);
  return {
    x: x2 * cz - y2 * sz,
    y: x2 * sz + y2 * cz,
    z: z2,
  };
}

export interface LogWorldEndpoints {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  cx: number;
  cy: number;
  cz: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  segLen: number;
  radiusA: number;
  radiusB: number;
  avgRadius: number;
  maxRadius: number;
}

/** Computes exact world-space spine endpoints and radii for collision, grounding, and raycasting. */
export function segmentEndpointsWorld(log: SavedPhysicalLog): LogWorldEndpoints {
  const sA = sampleTrunkSpine(log, log.u0);
  const sB = sampleTrunkSpine(log, log.u1);
  const wA = rotateLocalYXZ(sA.x, sA.y, sA.z, log.pitch, log.yaw, log.roll);
  const wB = rotateLocalYXZ(sB.x, sB.y, sB.z, log.pitch, log.yaw, log.roll);

  const ax = log.x + wA.x;
  const ay = log.y + wA.y;
  const az = log.z + wA.z;
  const bx = log.x + wB.x;
  const by = log.y + wB.y;
  const bz = log.z + wB.z;

  const vx = bx - ax;
  const vy = by - ay;
  const vz = bz - az;
  const chordLen = Math.hypot(vx, vy, vz) || 1;

  return {
    ax,
    ay,
    az,
    bx,
    by,
    bz,
    cx: (ax + bx) * 0.5,
    cy: (ay + by) * 0.5,
    cz: (az + bz) * 0.5,
    dirX: vx / chordLen,
    dirY: vy / chordLen,
    dirZ: vz / chordLen,
    segLen: computeSegmentLengthM(log),
    radiusA: sA.radius,
    radiusB: sB.radius,
    avgRadius: (sA.radius + sB.radius) * 0.5,
    maxRadius: Math.max(sA.radius, sB.radius),
  };
}

/** Checks whether cutting a log of length `segLen` at fraction `t01 ∈ [0,1]` leaves valid halves. */
export function canCutAtFraction(segLen: number, t01: number): boolean {
  if (!Number.isFinite(segLen) || !Number.isFinite(t01)) return false;
  if (segLen < PHYSICAL_LOG_MIN_LEN_M * 2) return false;
  const lenA = segLen * t01;
  const lenB = segLen * (1 - t01);
  return lenA >= PHYSICAL_LOG_MIN_LEN_M && lenB >= PHYSICAL_LOG_MIN_LEN_M;
}

/** True when a cut physical log segment is short enough to become collectible inventory wood. */
export function isCollectibleLogSegment(segLenM: number): boolean {
  return Number.isFinite(segLenM) && segLenM > 0 && segLenM <= PHYSICAL_LOG_COLLECTIBLE_LEN_M;
}

/**
 * Computes how many collectible inventory wood items (`wood_oak`/`wood_pine`/`wood_birch`)
 * a physical log segment yields based on its length relative to one cut firewood piece.
 * Any single collectible cut slice (`<= PHYSICAL_LOG_COLLECTIBLE_LEN_M`) yields exactly 1 item
 * regardless of trunk thickness; longer segments scale purely by length.
 */
export function computeSegmentWoodYield(
  log: Pick<SavedPhysicalLog, 'lengthM' | 'baseRadiusM' | 'tipRadiusM' | 'bendX' | 'bendY' | 'u0' | 'u1' | 'seed'>,
): number {
  const len = Math.max(0, computeSegmentLengthM(log));
  if (len <= 0.05) return 0;
  if (len <= PHYSICAL_LOG_COLLECTIBLE_LEN_M) return 1;
  return clamp(Math.round(len / COLLECTIBLE_WOOD_REF_LEN_M), 2, 8);
}

/**
 * Splits a physical log at normalized segment fraction `cutFrac01 ∈ (0, 1)` into two completely
 * independent segments preserving exact parent trunk shape, taper, curvature, texture, and species.
 */
export function splitPhysicalLogAt(
  log: SavedPhysicalLog,
  cutFrac01: number,
  idA: string,
  idB: string,
  separationGapM = PHYSICAL_LOG_CUT_GAP_M,
): { a: SavedPhysicalLog; b: SavedPhysicalLog; cutWorld: { x: number; y: number; z: number } } | null {
  const segLen = computeSegmentLengthM(log);
  if (!canCutAtFraction(segLen, cutFrac01)) return null;

  const uSplit = log.u0 + (log.u1 - log.u0) * cutFrac01;
  const midParent = (log.u0 + log.u1) * 0.5;
  const midA = (log.u0 + uSplit) * 0.5;
  const midB = (uSplit + log.u1) * 0.5;

  const pParent = sampleFullTrunkPoint(log, midParent);
  const pA = sampleFullTrunkPoint(log, midA);
  const pB = sampleFullTrunkPoint(log, midB);
  const pCut = sampleFullTrunkPoint(log, uSplit);
  const sCut = sampleTrunkSpine(log, uSplit);

  // Offset each child midpoint along the exact trunk axis plus half the subtle kerf separation
  const halfGap = Math.max(0, separationGapM) * 0.5;
  const relA = rotateLocalYXZ(
    pA.x - pParent.x - sCut.tx * halfGap,
    pA.y - pParent.y - sCut.ty * halfGap,
    pA.z - pParent.z - sCut.tz * halfGap,
    log.pitch,
    log.yaw,
    log.roll,
  );
  const relB = rotateLocalYXZ(
    pB.x - pParent.x + sCut.tx * halfGap,
    pB.y - pParent.y + sCut.ty * halfGap,
    pB.z - pParent.z + sCut.tz * halfGap,
    log.pitch,
    log.yaw,
    log.roll,
  );
  const relCut = rotateLocalYXZ(
    pCut.x - pParent.x,
    pCut.y - pParent.y,
    pCut.z - pParent.z,
    log.pitch,
    log.yaw,
    log.roll,
  );

  const a: SavedPhysicalLog = {
    id: idA,
    woodItem: log.woodItem,
    species: log.species,
    x: log.x + relA.x,
    y: log.y + relA.y,
    z: log.z + relA.z,
    yaw: log.yaw,
    pitch: log.pitch,
    roll: log.roll,
    lengthM: log.lengthM,
    baseRadiusM: log.baseRadiusM,
    tipRadiusM: log.tipRadiusM,
    bendX: log.bendX,
    bendY: log.bendY,
    seed: log.seed,
    u0: log.u0,
    u1: uSplit,
  };

  const b: SavedPhysicalLog = {
    id: idB,
    woodItem: log.woodItem,
    species: log.species,
    x: log.x + relB.x,
    y: log.y + relB.y,
    z: log.z + relB.z,
    yaw: log.yaw,
    pitch: log.pitch,
    roll: log.roll,
    lengthM: log.lengthM,
    baseRadiusM: log.baseRadiusM,
    tipRadiusM: log.tipRadiusM,
    bendX: log.bendX,
    bendY: log.bendY,
    seed: log.seed,
    u0: uSplit,
    u1: log.u1,
  };

  return {
    a,
    b,
    cutWorld: {
      x: log.x + relCut.x,
      y: log.y + relCut.y,
      z: log.z + relCut.z,
    },
  };
}

export interface LogRayHit {
  dist: number;
  /** Exact normalized position along this segment [0..1]. */
  t01: number;
  /** Exact normalized position along the full parent trunk [u0..u1]. */
  u: number;
  /** Exact world-space point on the trunk centerline corresponding to `u`. */
  spineX: number;
  spineY: number;
  spineZ: number;
  /** Exact world-space ray intersection point on the log surface/body. */
  hitX: number;
  hitY: number;
  hitZ: number;
  /** World-space unit tangent vector of the log spine at `u` (perpendicular to cutting plane). */
  tangentX: number;
  tangentY: number;
  tangentZ: number;
  /** Local trunk radius at `u` (used to size the cutting guide cleanly). */
  localRadius: number;
  /** True when cutting at `t01` leaves both halves >= PHYSICAL_LOG_MIN_LEN_M. */
  canCut: boolean;
  /** True when this segment is already short enough (`<= PHYSICAL_LOG_COLLECTIBLE_LEN_M`) to chop into collectible wood items. */
  canHarvest: boolean;
}

/**
 * Analytically intersects a ray against a finite physical log capsule/cylinder in segment-local
 * coordinates, returning the exact longitudinal parameter `t01 ∈ [0,1]` for freeform cutting.
 */
export function raycastPhysicalLog(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  log: SavedPhysicalLog,
  maxDist: number,
  padRadiusM = 0.04,
): LogRayHit | null {
  const segLen = computeSegmentLengthM(log);
  if (segLen < 0.05) return null;
  const halfLen = segLen * 0.5;

  // Transform ray into segment-local frame
  const lo = rotateWorldToLocalYXZ(ox - log.x, oy - log.y, oz - log.z, log.pitch, log.yaw, log.roll);
  const ld = rotateWorldToLocalYXZ(dx, dy, dz, log.pitch, log.yaw, log.roll);

  // Fast bounding sphere reject
  const maxR = Math.max(log.baseRadiusM, log.tipRadiusM) * 1.2 + Math.hypot(log.bendX, log.bendY) + padRadiusM;
  const boundR = Math.hypot(halfLen, maxR);
  const ocDotD = -(lo.x * ld.x + lo.y * ld.y + lo.z * ld.z);
  const nearestDist = clamp(ocDotD, 0, maxDist);
  const nx = lo.x + ld.x * nearestDist;
  const ny = lo.y + ld.y * nearestDist;
  const nz = lo.z + ld.z * nearestDist;
  if (nx * nx + ny * ny + nz * nz > boundR * boundR) return null;

  // Solve quadratic for ray vs slightly padded average cylinder around local Z axis
  const approxR = computeSegmentAvgRadiusM(log) * 1.04 + padRadiusM;
  const a = ld.x * ld.x + ld.y * ld.y;
  const b = 2 * (lo.x * ld.x + lo.y * ld.y);
  const c = lo.x * lo.x + lo.y * lo.y - approxR * approxR;

  let bestT: number | null = null;
  let bestZ = 0;

  if (a > 1e-8) {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      const t0 = (-b - sqrtD) / (2 * a);
      const t1 = (-b + sqrtD) / (2 * a);
      for (const cand of [t0, t1]) {
        if (cand < 0 || cand > maxDist) continue;
        const cz = lo.z + ld.z * cand;
        if (cz >= -halfLen && cz <= halfLen) {
          // Refine against the true curved spine radius at that longitudinal position
          const uCand = clamp(log.u0 + (log.u1 - log.u0) * ((cz + halfLen) / segLen), log.u0, log.u1);
          const sp = sampleTrunkSpine(log, uCand);
          const px = lo.x + ld.x * cand - sp.x;
          const py = lo.y + ld.y * cand - sp.y;
          const allowedR = sp.radius * 1.12 + padRadiusM;
          if (px * px + py * py <= allowedR * allowedR) {
            if (bestT === null || cand < bestT) {
              bestT = cand;
              bestZ = cz;
            }
          }
        }
      }
    }
  }

  // Also test the two circular end caps (so aiming nearly down the length still hits)
  if (Math.abs(ld.z) > 1e-6) {
    for (const endU of [log.u0, log.u1]) {
      const sp = sampleTrunkSpine(log, endU);
      const tCap = (sp.z - lo.z) / ld.z;
      if (tCap < 0 || tCap > maxDist) continue;
      if (bestT !== null && tCap >= bestT) continue;
      const hx = lo.x + ld.x * tCap - sp.x;
      const hy = lo.y + ld.y * tCap - sp.y;
      const rCap = sp.radius * 1.08 + padRadiusM;
      if (hx * hx + hy * hy <= rCap * rCap) {
        bestT = tCap;
        bestZ = sp.z;
      }
    }
  }

  // Final forgiving pass: test curved-axis closest point for slightly bent trunks
  if (bestT === null && a > 1e-8) {
    const disc = b * b - 4 * a * (c - (Math.hypot(log.bendX, log.bendY) * 2 + 0.04) * approxR);
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      const tEnter = Math.max(0, (-b - sqrtD) / (2 * a));
      const tExit = Math.min(maxDist, (-b + sqrtD) / (2 * a));
      const steps = 6;
      for (let i = 0; i <= steps; i++) {
        const cand = tEnter + ((tExit - tEnter) * i) / steps;
        const cz = lo.z + ld.z * cand;
        if (cz < -halfLen || cz > halfLen) continue;
        const uCand = clamp(log.u0 + (log.u1 - log.u0) * ((cz + halfLen) / segLen), log.u0, log.u1);
        const sp = sampleTrunkSpine(log, uCand);
        const hx = lo.x + ld.x * cand - sp.x;
        const hy = lo.y + ld.y * cand - sp.y;
        const r = sp.radius * 1.1 + padRadiusM;
        if (hx * hx + hy * hy <= r * r) {
          bestT = cand;
          bestZ = cz;
          break;
        }
      }
    }
  }

  if (bestT === null) return null;

  const t01 = clamp((bestZ + halfLen) / segLen, 0, 1);
  const u = log.u0 + (log.u1 - log.u0) * t01;
  const sp = sampleTrunkSpine(log, u);
  const wSpine = rotateLocalYXZ(sp.x, sp.y, sp.z, log.pitch, log.yaw, log.roll);
  const wTan = rotateLocalYXZ(sp.tx, sp.ty, sp.tz, log.pitch, log.yaw, log.roll);
  const tanLen = Math.hypot(wTan.x, wTan.y, wTan.z) || 1;

  return {
    dist: bestT,
    t01,
    u,
    spineX: log.x + wSpine.x,
    spineY: log.y + wSpine.y,
    spineZ: log.z + wSpine.z,
    hitX: ox + dx * bestT,
    hitY: oy + dy * bestT,
    hitZ: oz + dz * bestT,
    tangentX: wTan.x / tanLen,
    tangentY: wTan.y / tanLen,
    tangentZ: wTan.z / tanLen,
    localRadius: sp.radius,
    canCut: canCutAtFraction(segLen, t01),
    canHarvest: isCollectibleLogSegment(segLen),
  };
}

/** Validates and clamps persisted physical logs loaded from IndexedDB or .psxmap imports. */
export function sanitizeSavedPhysicalLogs(raw: unknown): SavedPhysicalLog[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SavedPhysicalLog[] = [];
  for (let i = 0; i < raw.length && out.length < PHYSICAL_LOG_MAX_COUNT; i++) {
    const item = raw[i] as Partial<SavedPhysicalLog> | null | undefined;
    if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
    if (
      typeof item.x !== 'number' || !Number.isFinite(item.x) ||
      typeof item.y !== 'number' || !Number.isFinite(item.y) ||
      typeof item.z !== 'number' || !Number.isFinite(item.z)
    ) {
      continue;
    }
    if (typeof item.lengthM !== 'number' || !Number.isFinite(item.lengthM) || item.lengthM < PHYSICAL_LOG_MIN_LEN_M * 0.85) {
      continue;
    }
    const lengthM = clamp(item.lengthM, PHYSICAL_LOG_MIN_LEN_M * 0.85, 16);
    const baseRadiusM = typeof item.baseRadiusM === 'number' && Number.isFinite(item.baseRadiusM) ? clamp(item.baseRadiusM, 0.06, 0.9) : 0.22;
    const tipRadiusM = typeof item.tipRadiusM === 'number' && Number.isFinite(item.tipRadiusM) ? clamp(item.tipRadiusM, 0.05, baseRadiusM * 1.2) : baseRadiusM * 0.78;
    const u0 = typeof item.u0 === 'number' && Number.isFinite(item.u0) ? clamp(item.u0, 0, 0.98) : 0;
    const u1 = typeof item.u1 === 'number' && Number.isFinite(item.u1) ? clamp(item.u1, u0 + 0.02, 1) : 1;
    if (lengthM * (u1 - u0) < PHYSICAL_LOG_MIN_LEN_M * 0.85) continue;

    seen.add(item.id);
    out.push({
      id: item.id,
      woodItem: isWoodItemId(item.woodItem) ? item.woodItem : 'wood_oak',
      species: (typeof item.species === 'number' && Number.isFinite(item.species) ? Math.max(0, Math.floor(item.species)) : 1) as ForestSpeciesCode,
      x: item.x,
      y: item.y,
      z: item.z,
      yaw: typeof item.yaw === 'number' && Number.isFinite(item.yaw) ? item.yaw : 0,
      pitch: typeof item.pitch === 'number' && Number.isFinite(item.pitch) ? clamp(item.pitch, -1.2, 1.2) : 0,
      roll: typeof item.roll === 'number' && Number.isFinite(item.roll) ? item.roll : 0,
      lengthM,
      baseRadiusM,
      tipRadiusM,
      bendX: typeof item.bendX === 'number' && Number.isFinite(item.bendX) ? clamp(item.bendX, -0.8, 0.8) : 0,
      bendY: typeof item.bendY === 'number' && Number.isFinite(item.bendY) ? clamp(item.bendY, -0.8, 0.8) : 0,
      seed: typeof item.seed === 'number' && Number.isFinite(item.seed) ? item.seed : 0.5,
      u0,
      u1,
    });
  }
  return out;
}

/** Populates an existing SavedPhysicalLog in-place from a procedural fallen log (zero allocations). */
export function fillPhysicalLogFromProcedural(
  out: SavedPhysicalLog,
  id: string,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  lengthM: number,
  woodItem: WoodItemId,
  species: ForestSpeciesCode,
  seed: number,
): SavedPhysicalLog {
  const vx = bx - ax;
  const vy = by - ay;
  const vz = bz - az;
  const horiz = Math.hypot(vx, vz) || 1e-4;
  const yaw = Math.atan2(vx, vz);
  const pitch = -Math.atan2(vy, horiz);
  const r2 = logHash(seed, 31);
  const r3 = logHash(seed, 47);
  const r4 = logHash(seed, 59);
  const safeLen = clamp(lengthM, 0.6, 12);
  const baseRadiusM = clamp(radius * (1.03 + r2 * 0.1), 0.08, 0.56);
  const tipRadiusM = clamp(baseRadiusM * (woodItem === 'wood_pine' ? 0.72 + r3 * 0.14 : 0.66 + r3 * 0.18), 0.06, baseRadiusM * 0.96);
  const bendScale = woodItem === 'wood_pine' ? 0.012 : woodItem === 'wood_birch' ? 0.022 : 0.03;

  out.id = id;
  out.woodItem = woodItem;
  out.species = species;
  out.x = (ax + bx) * 0.5;
  out.y = (ay + by) * 0.5;
  out.z = (az + bz) * 0.5;
  out.yaw = yaw;
  out.pitch = pitch;
  out.roll = (r4 * 2 - 1) * 0.4;
  out.lengthM = safeLen;
  out.baseRadiusM = baseRadiusM;
  out.tipRadiusM = tipRadiusM;
  out.bendX = (r3 * 2 - 1) * safeLen * bendScale;
  out.bendY = 0;
  out.seed = seed;
  out.u0 = 0;
  out.u1 = 1;
  return out;
}

/** Creates a deterministic SavedPhysicalLog from a procedural fallen log descriptor. */
export function createPhysicalLogFromProcedural(
  id: string,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  lengthM: number,
  woodItem: WoodItemId,
  species: ForestSpeciesCode,
  seed: number,
): SavedPhysicalLog {
  return fillPhysicalLogFromProcedural(
    {
      id,
      woodItem,
      species,
      x: 0,
      y: 0,
      z: 0,
      yaw: 0,
      pitch: 0,
      roll: 0,
      lengthM: 1,
      baseRadiusM: 0.1,
      tipRadiusM: 0.08,
      bendX: 0,
      bendY: 0,
      seed,
      u0: 0,
      u1: 1,
    },
    id,
    ax,
    ay,
    az,
    bx,
    by,
    bz,
    radius,
    lengthM,
    woodItem,
    species,
    seed,
  );
}
