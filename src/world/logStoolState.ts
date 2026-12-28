/**
 * Pure placement, raycast, variation, and sitting rules for placeable wood log stools.
 * ZERO Three.js or DOM imports so every rule is fast and directly unit-testable.
 */

import {
  rayIntersectCylinder,
  stepTorchRotation,
  type RaycastWorldQuery,
  type Vec3,
} from './torchPlacement';
import type { WoodItemId } from './woodTypes';

export const LOG_STOOL_REACH_M = 3.8;
export const LOG_STOOL_RADIUS_M = 0.28;
export const LOG_STOOL_MAX_SLOPE_DEG = 26;
export const LOG_STOOL_MAX_NORMAL_Y = Math.cos((LOG_STOOL_MAX_SLOPE_DEG * Math.PI) / 180);
export const LOG_STOOL_VARIANT_COUNT = 5;
export const LOG_STOOL_MAX_HP = 2;
/** Natural seated eye height above the stool's flat seat surface (total ~1.06-1.15m above dirt). */
export const LOG_STOOL_EYE_ABOVE_SEAT_M = 0.64;

export type LogStoolInvalidReason =
  | 'water'
  | 'steep'
  | 'tree'
  | 'rock'
  | 'log'
  | 'stump'
  | 'campfire'
  | 'stool'
  | 'border';

export interface LogStoolPlacementEval {
  valid: boolean;
  reason?: LogStoolInvalidReason;
  dist: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface LogStoolVariationSpec {
  variant: number;
  scaleXZ: number;
  scaleY: number;
  seatHeightM: number;
  colliderRadiusM: number;
  leanX: number;
  leanZ: number;
  shadeIdx: number;
}

const VARIANT_BASE_HEIGHT: ReadonlyArray<number> = [
  0.45, // 0: classic stout wide round log
  0.47, // 1: wide flared root-buttress stump stool
  0.43, // 2: chunky weathered tapered stub
  0.41, // 3: wide low knotted log stool (no plank)
  0.50, // 4: slightly taller split-side log stool
];

const VARIANT_BASE_RADIUS: ReadonlyArray<number> = [0.272, 0.292, 0.274, 0.288, 0.252];

function hash01(seed: number, salt: number): number {
  const x = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Deterministic visual variation for each placed wood log stool so every stool
 * around a campfire looks organically unique (size, height, subtle lean, tint).
 */
export function resolveLogStoolVariation(variant: number, seed: number): LogStoolVariationSpec {
  const v = ((Math.floor(variant) % LOG_STOOL_VARIANT_COUNT) + LOG_STOOL_VARIANT_COUNT) % LOG_STOOL_VARIANT_COUNT;
  const r0 = hash01(seed, 1);
  const r1 = hash01(seed, 2);
  const r2 = hash01(seed, 3);
  const r3 = hash01(seed, 4);
  const r4 = hash01(seed, 5);
  const scaleXZ = 0.90 + r0 * 0.24;
  const scaleY = 0.89 + r1 * 0.25;
  return {
    variant: v,
    scaleXZ,
    scaleY,
    seatHeightM: VARIANT_BASE_HEIGHT[v] * scaleY,
    colliderRadiusM: VARIANT_BASE_RADIUS[v] * scaleXZ,
    leanX: (r2 - 0.5) * 0.055,
    leanZ: (r3 - 0.5) * 0.055,
    shadeIdx: Math.floor(r4 * 3) % 3,
  };
}

export function stepLogStoolRotation(currentRad: number, steps = 1): number {
  return stepTorchRotation(currentRad, steps);
}

function normalize3(x: number, y: number, z: number): Vec3 {
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) return { x: 0, y: 1, z: 0 };
  return { x: x / len, y: y / len, z: z / len };
}

function distToSegmentXZ(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const abLenSq = abx * abx + abz * abz;
  if (abLenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / abLenSq));
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

/**
 * Raycasts terrain under the reticle to validate where a wood log stool can be set down.
 * Allows placing right beside campfires (~0.78m from fire center) so players can build
 * natural seating circles around the pit without placing logs inside the flames.
 */
export function evaluateLogStoolPlacement(
  ox: number, oy: number, oz: number,
  dirX: number, dirY: number, dirZ: number,
  query: RaycastWorldQuery,
  existingCampfires: Iterable<{ x: number; y: number; z: number }>,
  existingStools: Iterable<{ x: number; y: number; z: number; variant?: number; seed?: number }>,
  reachM = LOG_STOOL_REACH_M,
  previewRadiusM = LOG_STOOL_RADIUS_M,
): LogStoolPlacementEval | null {
  const d = normalize3(dirX, dirY, dirZ);
  const step = 0.1;
  let prevT = 0.35;
  const startH = query.heightAt(ox + d.x * prevT, oz + d.z * prevT);
  if (startH === null || oy + d.y * prevT <= startH) return null;

  let hitT: number | null = null;
  let prevDiff = oy + d.y * prevT - startH;

  for (let t = prevT + step; t <= reachM + step; t += step) {
    const clampedT = Math.min(t, reachM);
    const px = ox + d.x * clampedT;
    const py = oy + d.y * clampedT;
    const pz = oz + d.z * clampedT;
    const gh = query.heightAt(px, pz);
    if (gh === null) {
      prevT = clampedT;
      continue;
    }
    const diff = py - gh;
    if (diff <= 0 && prevDiff > 0) {
      let lo = prevT;
      let hi = clampedT;
      for (let bi = 0; bi < 5; bi++) {
        const mid = (lo + hi) * 0.5;
        const mg = query.heightAt(ox + d.x * mid, oz + d.z * mid);
        if (mg === null) { lo = mid; continue; }
        if (oy + d.y * mid - mg > 0) lo = mid;
        else hi = mid;
      }
      hitT = (lo + hi) * 0.5;
      break;
    }
    prevT = clampedT;
    prevDiff = diff;
    if (clampedT >= reachM) break;
  }

  if (hitT === null) return null;

  const hx = ox + d.x * hitT;
  const hz = oz + d.z * hitT;
  const hy = query.heightAt(hx, hz);
  if (hy === null) return null;

  const nrm: Vec3 = { x: 0, y: 1, z: 0 };
  if (!query.normalAt(hx, hz, nrm)) {
    nrm.x = 0;
    nrm.y = 1;
    nrm.z = 0;
  }
  const n = normalize3(nrm.x, nrm.y, nrm.z);

  const fail = (reason: LogStoolInvalidReason): LogStoolPlacementEval => ({
    valid: false,
    reason,
    dist: hitT,
    x: hx,
    y: hy,
    z: hz,
    nx: n.x,
    ny: n.y,
    nz: n.z,
  });

  const borderPad = LOG_STOOL_RADIUS_M + 0.5;
  if (Math.abs(hx) > query.mapHalfM - borderPad || Math.abs(hz) > query.mapHalfM - borderPad) {
    return fail('border');
  }
  if (query.isWaterAt(hx, hz, hy)) return fail('water');
  if (n.y < LOG_STOOL_MAX_NORMAL_Y) return fail('steep');

  for (let i = 0; i < query.trees.length; i++) {
    const t = query.trees[i];
    if (Math.hypot(hx - t.x, hz - t.z) < Math.max(0.18, t.radiusM) + previewRadiusM + 0.01) {
      return fail('tree');
    }
  }
  for (let i = 0; i < query.logs.length; i++) {
    const l = query.logs[i];
    if (distToSegmentXZ(hx, hz, l.ax, l.az, l.bx, l.bz) < Math.max(0.06, l.radius) + previewRadiusM - 0.015) {
      return fail('log');
    }
  }
  for (let i = 0; i < query.stumps.length; i++) {
    const st = query.stumps[i];
    if (Math.hypot(hx - st.x, hz - st.z) < Math.max(0.18, st.radiusM) + previewRadiusM + 0.01) {
      return fail('stump');
    }
  }
  for (let i = 0; i < query.rocks.length; i++) {
    const rk = query.rocks[i];
    if (Math.hypot(hx - rk.x, hz - rk.z) < Math.max(0.22, rk.radiusM) + previewRadiusM + 0.01) {
      return fail('rock');
    }
  }
  // Keep wider seats cleanly outside the campfire stone ring (~0.86m from pit center)
  for (const cf of existingCampfires) {
    if (Math.hypot(hx - cf.x, hz - cf.z) < 0.86 && Math.abs(hy - cf.y) < 1.0) {
      return fail('campfire');
    }
  }
  // Gapless placement: match exact per-stool radii with tiny bark-wobble allowance so seats sit flush
  for (const st of existingStools) {
    const existingR =
      typeof st.variant === 'number' && typeof st.seed === 'number'
        ? resolveLogStoolVariation(st.variant, st.seed).colliderRadiusM
        : LOG_STOOL_RADIUS_M;
    const minDist = Math.max(0.32, existingR + previewRadiusM - 0.025);
    if (Math.hypot(hx - st.x, hz - st.z) < minDist && Math.abs(hy - st.y) < 0.9) {
      return fail('stool');
    }
  }

  return {
    valid: true,
    dist: hitT,
    x: hx,
    y: hy,
    z: hz,
    nx: n.x,
    ny: n.y,
    nz: n.z,
  };
}

/** Finds the closest aimed placed log stool within `reachM` for sitting (E) or breaking (LMB). */
export function raycastPlacedLogStool<
  T extends { id: string; x: number; y: number; z: number; variant: number; seed: number; woodItem: WoodItemId },
>(
  ox: number, oy: number, oz: number,
  dirX: number, dirY: number, dirZ: number,
  stools: Iterable<T>,
  reachM = LOG_STOOL_REACH_M,
): { stool: T; dist: number } | null {
  const d = normalize3(dirX, dirY, dirZ);
  let best: { stool: T; dist: number } | null = null;
  for (const st of stools) {
    const dx = st.x - ox;
    const dy = st.y - oy;
    const dz = st.z - oz;
    if (dx * dx + dy * dy + dz * dz > (reachM + 0.9) * (reachM + 0.9)) continue;
    const spec = resolveLogStoolVariation(st.variant, st.seed);
    const hit = rayIntersectCylinder(
      ox, oy, oz, d.x, d.y, d.z,
      st.x, st.y - 0.04, st.z, spec.seatHeightM + 0.08, spec.colliderRadiusM + 0.09,
      reachM,
      true,
    );
    if (hit && (!best || hit.dist < best.dist)) {
      best = { stool: st, dist: hit.dist };
    }
  }
  return best;
}
