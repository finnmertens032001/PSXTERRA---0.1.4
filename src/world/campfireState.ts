/**
 * Pure campfire rules: fuel economy, placement validation (terrain slope, water,
 * trees, logs, stumps, rocks, existing campfires), aiming raycast, organic flame
 * deformation curves, and irregular light flicker.
 * ZERO Three.js or DOM imports so every rule is fast and directly unit-testable.
 */

import type { HotbarItemId, HotbarState } from './hotbarState';
import { isWoodItemId, type WoodItemId } from './woodTypes';
import {
  rayIntersectCylinder,
  rayIntersectSphere,
  stepTorchRotation,
  type RaycastWorldQuery,
  type Vec3,
} from './torchPlacement';

export const CAMPFIRE_REACH_M = 3.8;
export const CAMPFIRE_RADIUS_M = 0.56;
export const CAMPFIRE_MIN_CLEARANCE_M = 0.62;
export const CAMPFIRE_MAX_SLOPE_DEG = 26;
export const CAMPFIRE_MAX_NORMAL_Y = Math.cos((CAMPFIRE_MAX_SLOPE_DEG * Math.PI) / 180);
export const CAMPFIRE_MAX_PERIMETER_DROP_M = 0.28;
export const CAMPFIRE_AIM_HIT_RADIUS_M = 0.62;

/** Crafted from 4 sticks + 4 stones: starts UNLIT with 4 minutes (240s) of fuel ready to light. */
export const CAMPFIRE_INITIAL_FUEL_S = 240;
export const CAMPFIRE_MAX_FUEL_S = 1200;
export const CAMPFIRE_STICK_FUEL_S = 120;
export const CAMPFIRE_WOOD_FUEL_S = 240;
/** During the final 60 seconds, the flame shrinks, emits less light, and dies out smoothly. */
export const CAMPFIRE_DYING_WINDOW_S = 60;
/** Placed campfires break in at most 2 hits, dropping sticks and 3-4 stones. */
export const CAMPFIRE_MAX_HP = 2;

/** Max simultaneously lit dynamic PointLights allocated once on map load (zero mid-play recompiles). */
export const CAMPFIRE_LIGHT_POOL_SIZE = 2;

export type CampfireInvalidReason =
  | 'water'
  | 'steep'
  | 'uneven'
  | 'tree'
  | 'rock'
  | 'log'
  | 'stump'
  | 'campfire'
  | 'border';

export interface CampfirePlacementEval {
  valid: boolean;
  reason?: CampfireInvalidReason;
  dist: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
}

export interface CampfireFuelSource {
  item: HotbarItemId;
  label: string;
  seconds: number;
}

export interface CampfireRecordLike {
  id: string;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  yawOffset: number;
  fuel: number;
  lit: boolean;
}

export function getCampfireFuelSeconds(item: HotbarItemId | null): number {
  if (item === 'stick') return CAMPFIRE_STICK_FUEL_S;
  if (isWoodItemId(item)) return CAMPFIRE_WOOD_FUEL_S;
  return 0;
}

const FUEL_ITEM_LABELS: Readonly<Record<'stick' | WoodItemId, string>> = {
  stick: 'Stick',
  wood_oak: 'Oak Wood',
  wood_pine: 'Spruce/Pine Wood',
  wood_birch: 'Birch Wood',
};

/**
 * Picks the best available fuel item from the player's inventory:
 * 1) Active hotbar slot if it's a stick or wood
 * 2) Sticks (fine top-up fuel)
 * 3) Any wood log (Oak, Spruce/Pine, Birch)
 */
export function chooseCampfireFuelItem(state: HotbarState): CampfireFuelSource | null {
  const active = state.activeSlot;
  if (active.item && (active.count ?? 0) > 0) {
    const sec = getCampfireFuelSeconds(active.item);
    if (sec > 0) {
      const k = active.item as 'stick' | WoodItemId;
      return { item: k, label: FUEL_ITEM_LABELS[k], seconds: sec };
    }
  }
  if (state.getInventoryItemCount('stick') > 0) {
    return { item: 'stick', label: FUEL_ITEM_LABELS.stick, seconds: CAMPFIRE_STICK_FUEL_S };
  }
  const woodOrder: ReadonlyArray<WoodItemId> = ['wood_oak', 'wood_pine', 'wood_birch'];
  for (const w of woodOrder) {
    if (state.getInventoryItemCount(w) > 0) {
      return { item: w, label: FUEL_ITEM_LABELS[w], seconds: CAMPFIRE_WOOD_FUEL_S };
    }
  }
  return null;
}

/**
 * Adds fuel to a campfire record (clamped to CAMPFIRE_MAX_FUEL_S).
 * Returns seconds actually added, or 0 if already at capacity.
 */
export function addFuelToCampfire(record: { fuel: number }, amountS: number): number {
  if (!Number.isFinite(amountS) || amountS <= 0) return 0;
  const cur = Math.max(0, Number.isFinite(record.fuel) ? record.fuel : 0);
  if (cur >= CAMPFIRE_MAX_FUEL_S) return 0;
  const next = Math.min(CAMPFIRE_MAX_FUEL_S, cur + amountS);
  const added = next - cur;
  record.fuel = next;
  return added;
}

/**
 * Advances campfire fuel strictly by game simulation delta (`dtSim`).
 * When paused (`dtSim <= 0`) or unlit, fuel never changes.
 * Auto-extinguishes cleanly at 0 fuel while leaving the campfire in the world.
 */
export function stepCampfireFuel(
  record: { fuel: number; lit: boolean },
  dtSim: number,
): { extinguished: boolean; changed: boolean } {
  if (!record.lit || !Number.isFinite(dtSim) || dtSim <= 0) {
    return { extinguished: false, changed: false };
  }
  const prev = Math.max(0, Number.isFinite(record.fuel) ? record.fuel : 0);
  if (prev <= 0) {
    record.fuel = 0;
    record.lit = false;
    return { extinguished: true, changed: true };
  }
  const next = Math.max(0, prev - dtSim);
  record.fuel = next;
  if (next <= 0) {
    record.lit = false;
    return { extinguished: true, changed: true };
  }
  return { extinguished: false, changed: next !== prev };
}

/** Formats remaining burn time as crisp M:SS (e.g. `4:00`, `0:45`). */
export function formatCampfireFuel(seconds: number): string {
  const s = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
}

/**
 * Returns a burn strength factor in [0, 1] for flames, glow, smoke, sparks, and light:
 * - Full strength (1.0) while fuel >= CAMPFIRE_DYING_WINDOW_S (60s)
 * - Smooth linear fade down to 0.0 during the final 60 seconds
 * - 0.0 when out of fuel
 */
export function computeCampfireBurnFactor(fuelSeconds: number): number {
  if (!Number.isFinite(fuelSeconds) || fuelSeconds <= 0) return 0;
  if (fuelSeconds >= CAMPFIRE_DYING_WINDOW_S) return 1;
  return fuelSeconds / CAMPFIRE_DYING_WINDOW_S;
}

/** Returns salvaged part counts when breaking a placed campfire: 2-3 sticks and 3-4 stones. */
export function computeCampfireBreakDrops(rng: () => number = Math.random): {
  sticks: number;
  stones: number;
} {
  const sticks = rng() >= 0.5 ? 3 : 2;
  const stones = rng() >= 0.5 ? 4 : 3;
  return { sticks, stones };
}

export function stepCampfireRotation(currentRad: number, steps = 1): number {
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
 * Raycasts the terrain under the reticle and returns BOTH valid and invalid placements
 * so the player sees an immediate valid/invalid preview right under the cursor.
 * Returns null only if the ray doesn't strike terrain within `reachM`.
 */
export function evaluateCampfirePlacement(
  ox: number, oy: number, oz: number,
  dirX: number, dirY: number, dirZ: number,
  query: RaycastWorldQuery,
  existingCampfires: Iterable<{ x: number; y: number; z: number }>,
  reachM = CAMPFIRE_REACH_M,
): CampfirePlacementEval | null {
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

  const fail = (reason: CampfireInvalidReason): CampfirePlacementEval => ({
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

  // 1) Map boundary clearance
  const borderPad = CAMPFIRE_RADIUS_M + 0.65;
  if (Math.abs(hx) > query.mapHalfM - borderPad || Math.abs(hz) > query.mapHalfM - borderPad) {
    return fail('border');
  }

  // 2) Water check at center and around stone ring perimeter
  if (query.isWaterAt(hx, hz, hy)) return fail('water');
  const ringR = CAMPFIRE_RADIUS_M * 0.92;
  const perimOffsets: ReadonlyArray<readonly [number, number]> = [
    [ringR, 0], [-ringR, 0], [0, ringR], [0, -ringR],
  ];
  for (let i = 0; i < perimOffsets.length; i++) {
    const px = hx + perimOffsets[i][0];
    const pz = hz + perimOffsets[i][1];
    const ph = query.heightAt(px, pz);
    if (ph === null) return fail('border');
    if (query.isWaterAt(px, pz, ph)) return fail('water');
    if (Math.abs(ph - hy) > CAMPFIRE_MAX_PERIMETER_DROP_M) return fail('uneven');
  }

  // 3) Slope limit (prevents awkward tilted fires on cliffs/steep banks)
  if (n.y < CAMPFIRE_MAX_NORMAL_Y) return fail('steep');

  // 4) Reject overlap with tree trunks
  for (let i = 0; i < query.trees.length; i++) {
    const t = query.trees[i];
    const minD = Math.max(0.22, t.radiusM) + CAMPFIRE_MIN_CLEARANCE_M;
    if (Math.hypot(hx - t.x, hz - t.z) < minD) return fail('tree');
  }

  // 5) Reject overlap with fallen logs
  for (let i = 0; i < query.logs.length; i++) {
    const l = query.logs[i];
    const minD = Math.max(0.18, l.radius) + CAMPFIRE_MIN_CLEARANCE_M;
    if (distToSegmentXZ(hx, hz, l.ax, l.az, l.bx, l.bz) < minD) return fail('log');
  }

  // 6) Reject overlap with stumps
  for (let i = 0; i < query.stumps.length; i++) {
    const st = query.stumps[i];
    const minD = Math.max(0.22, st.radiusM) + CAMPFIRE_MIN_CLEARANCE_M;
    if (Math.hypot(hx - st.x, hz - st.z) < minD) return fail('stump');
  }

  // 7) Reject overlap with rocks/boulders
  for (let i = 0; i < query.rocks.length; i++) {
    const rk = query.rocks[i];
    const minD = Math.max(0.28, rk.radiusM) + CAMPFIRE_MIN_CLEARANCE_M;
    if (Math.hypot(hx - rk.x, hz - rk.z) < minD) return fail('rock');
  }

  // 8) Reject overlap with existing campfires
  const minFireDist = CAMPFIRE_RADIUS_M * 2 + 0.24;
  for (const cf of existingCampfires) {
    if (Math.hypot(hx - cf.x, hz - cf.z) < minFireDist && Math.abs(hy - cf.y) < 1.2) {
      return fail('campfire');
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

/** Finds the closest aimed placed campfire within `reachM` for E / F interactions. */
export function raycastPlacedCampfire<T extends { id: string; x: number; y: number; z: number }>(
  ox: number, oy: number, oz: number,
  dirX: number, dirY: number, dirZ: number,
  campfires: Iterable<T>,
  reachM = CAMPFIRE_REACH_M,
): { campfire: T; dist: number } | null {
  const d = normalize3(dirX, dirY, dirZ);
  let best: { campfire: T; dist: number } | null = null;
  for (const cf of campfires) {
    const dx = cf.x - ox;
    const dy = cf.y - oy;
    const dz = cf.z - oz;
    if (dx * dx + dy * dy + dz * dz > (reachM + 1.2) * (reachM + 1.2)) continue;
    // Check broad low cylinder over stone ring + flame sphere for forgiving aiming
    const cylHit = rayIntersectCylinder(
      ox, oy, oz, d.x, d.y, d.z,
      cf.x, cf.y - 0.12, cf.z, 0.72, CAMPFIRE_AIM_HIT_RADIUS_M,
      reachM,
      true,
    );
    const sphHit = rayIntersectSphere(
      ox, oy, oz, d.x, d.y, d.z,
      cf.x, cf.y + 0.24, cf.z, CAMPFIRE_AIM_HIT_RADIUS_M * 0.85,
      reachM,
    );
    const hit = cylHit && sphHit ? (cylHit.dist <= sphHit.dist ? cylHit : sphHit) : (cylHit ?? sphHit);
    if (hit && (!best || hit.dist < best.dist)) {
      best = { campfire: cf, dist: hit.dist };
    }
  }
  return best;
}

/**
 * Pseudo-noise helper using incommensurable harmonic sums so flicker and flame
 * motion never exhibit obvious periodic looping.
 */
function organicWave(t: number, f1: number, f2: number, f3: number, phase: number): number {
  return (
    Math.sin(t * f1 + phase) * 0.48 +
    Math.sin(t * f2 + phase * 1.73 + 1.1) * 0.34 +
    Math.sin(t * f3 + phase * 2.61 + 2.9) * 0.18
  );
}

export interface CampfireFlameSample {
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  leanX: number;
  leanZ: number;
  twistY: number;
  /** Offset along Y inside the pit so tips dance while bases stay planted in the embers. */
  liftY: number;
  /** Discrete flipbook frame index [0..3]. */
  frame: number;
}

// Hand-tuned prime/irrational-ratio frequencies per flame element so NO two tongues move synchronously.
const FLAME_SPEED_Y = [4.1, 5.3, 6.7, 7.9, 5.9, 8.6, 4.7];
const FLAME_SPEED_X = [3.3, 4.8, 5.5, 6.2, 4.4, 7.1, 3.9];
const FLAME_FPS = [7.4, 8.9, 6.6, 9.7, 7.1, 10.3, 6.2];

/** Evaluates irregular organic motion for a single campfire flame blade/tongue. */
export function evaluateCampfireFlameLayer(
  elapsed: number,
  campfireSeed: number,
  layerIdx: number,
  fuelStrength = 1,
): CampfireFlameSample {
  const i = Math.abs(layerIdx) % FLAME_SPEED_Y.length;
  const p = campfireSeed * 3.17 + i * 2.41;
  const t = elapsed + campfireSeed * 1.91;

  const wy = organicWave(t, FLAME_SPEED_Y[i], FLAME_SPEED_Y[i] * 1.618, FLAME_SPEED_Y[i] * 2.414, p);
  const wx = organicWave(t, FLAME_SPEED_X[i], FLAME_SPEED_X[i] * 1.414, FLAME_SPEED_X[i] * 2.236, p + 1.3);
  const wz = organicWave(t, FLAME_SPEED_X[i] * 0.87, FLAME_SPEED_X[i] * 1.732, FLAME_SPEED_X[i] * 2.13, p + 3.7);
  // Occasional small draft gust that bends the fire slightly to one side
  const gust = Math.max(0, Math.sin(t * 0.73 + campfireSeed) * Math.sin(t * 0.31 + 0.8));

  const fAmp = 0.55 + Math.max(0, Math.min(1, fuelStrength)) * 0.45;
  const scaleY = (0.86 + wy * 0.24 + gust * 0.16) * fAmp;
  const scaleX = (0.90 + wx * 0.14 - wy * 0.06) * (0.82 + fAmp * 0.18);
  const scaleZ = (0.90 + wz * 0.13) * (0.82 + fAmp * 0.18);

  const leanX = wx * 0.16 + gust * 0.18 * Math.cos(campfireSeed + t * 0.17);
  const leanZ = wz * 0.15 + gust * 0.14 * Math.sin(campfireSeed + t * 0.21);
  const twistY = organicWave(t, 1.3, 2.71, 4.19, p + 0.5) * 0.11;
  const liftY = Math.max(-0.02, wy * 0.015);

  // Staggered irregular flipbook stepping (classic early-2000s sprite card look)
  const frameJitter = Math.sin(t * 2.3 + p) * 0.35;
  const rawFrame = Math.floor(t * FLAME_FPS[i] + i * 1.3 + frameJitter);
  const frame = ((rawFrame % 4) + 4) % 4;

  return { scaleX, scaleY, scaleZ, leanX, leanZ, twistY, liftY, frame };
}

export interface FlameVertexOffset {
  x: number;
  y: number;
  z: number;
}

// Prime/irrational-ratio per-tongue speeds so no two flame volumes move in sync.
const TONGUE_RISE_SPD = [5.1, 6.4, 7.3, 5.8, 6.9, 7.9, 8.6, 5.4];
const TONGUE_WHIP_SPD = [2.9, 3.7, 4.3, 3.3, 4.1, 4.7, 5.2, 2.7];
const TONGUE_PINCH_SPD = [6.2, 7.1, 5.6, 8.1, 6.8, 7.5, 8.9, 5.9];

/**
 * Evaluates zero-GC per-vertex deformation for a low-poly 3D campfire flame volume.
 * Strictly returns (bx, 0, bz) when base height ny <= 0.001 so flames stay anchored
 * inside the crossed firewood logs and charcoal chunks.
 */
export function evaluateCampfireFlameVertexOffset(
  bx: number,
  by: number,
  bz: number,
  height: number,
  elapsed: number,
  campfireSeed: number,
  tongueIdx: number,
  fuelStrength: number,
  out: FlameVertexOffset,
): FlameVertexOffset {
  const hSafe = height > 0.001 ? height : 0.4;
  const ny = Math.max(0, Math.min(1, by / hSafe));
  if (ny <= 0.001) {
    out.x = bx;
    out.y = by;
    out.z = bz;
    return out;
  }

  const i = ((tongueIdx % TONGUE_RISE_SPD.length) + TONGUE_RISE_SPD.length) % TONGUE_RISE_SPD.length;
  const p = campfireSeed * 3.17 + i * 2.39;
  const t = elapsed + campfireSeed * 1.91;
  const fNorm = Math.max(0, Math.min(1, fuelStrength));
  const fAmp = 0.56 + fNorm * 0.44;
  const fW = 0.78 + fNorm * 0.22;

  const riseSpd = TONGUE_RISE_SPD[i];
  const whipSpd = TONGUE_WHIP_SPD[i];
  const pinchSpd = TONGUE_PINCH_SPD[i];

  // Travelling upward wave & height-lagged S-curve curl
  const phaseUp = ny * 5.2 - t * riseSpd + p;
  const bend = Math.pow(ny, 1.32);
  const gust = Math.max(0, Math.sin(t * 0.67 + campfireSeed * 1.3) * Math.sin(t * 0.29 + 0.6));

  // Radial silhouette pinch/bulge travelling upward
  const midEnv = Math.sin(ny * Math.PI);
  const bulge = Math.sin(ny * 6.4 - t * pinchSpd + p * 0.9) * 0.19 * midEnv;
  const rx = bx * fW * (1 + bulge);
  const rz = bz * fW * (1 + bulge);

  // Subtle organic twist around Y (stronger near upper third)
  const twistAng =
    ny * (0.42 * Math.sin(t * 1.85 + p * 1.25) + 0.22 * Math.sin(t * 3.07 + p * 0.6));
  const ct = Math.cos(twistAng);
  const st = Math.sin(twistAng);
  const tx = rx * ct - rz * st;
  const tz = rx * st + rz * ct;

  // Height-lagged lateral snaking whip + slow rotating wind gust
  const whipScale = Math.min(0.11, hSafe * 0.22);
  const wx =
    (Math.sin(phaseUp) * 0.64 + Math.sin(ny * 2.9 - t * whipSpd * 1.41 + p * 1.7) * 0.36) *
    whipScale *
    bend;
  const wz =
    (Math.cos(phaseUp * 0.91 + 1.15) * 0.62 +
      Math.cos(ny * 3.2 - t * whipSpd * 1.19 + p * 2.3) * 0.38) *
    whipScale *
    bend;
  const gustX = Math.cos(t * 0.19 + campfireSeed) * gust * whipScale * 0.95 * bend;
  const gustZ = Math.sin(t * 0.19 + campfireSeed) * gust * whipScale * 0.85 * bend;

  // Vertical breathing anchored at ny = 0
  const heightWave = organicWave(t, riseSpd * 0.72, riseSpd * 1.17, riseSpd * 1.71, p + 0.8);
  const yScale = fAmp * (0.92 + heightWave * 0.21 + gust * 0.09);

  out.x = tx + wx + gustX;
  out.y = by * Math.max(0.32, yScale);
  out.z = tz + wz + gustZ;
  return out;
}

export interface CampfireLightSample {
  /** Multiplier typically ~0.68..1.14 (moody warm breathing + occasional small flare). */
  intensityMult: number;
  /** Color blend factor [0..1] (0 = deeper burnt coal orange, 1 = warmer amber lick). */
  warmthMix: number;
  /** Tiny subtle position offset so stone/grass shadows shift organically. */
  jitterX: number;
  jitterY: number;
  jitterZ: number;
}

/**
 * Irregular, warm, non-strobing campfire light flicker inspired by early-2000s
 * software/DirectX point lights (much moodier and slower than a fast strobe).
 */
export function computeCampfireLightFlicker(
  elapsed: number,
  campfireSeed: number,
  fuelStrength = 1,
): CampfireLightSample {
  const t = elapsed + campfireSeed * 2.13;
  // Slow breathing coal glow + gentle flame swell + rare subtle crackle dip/flare
  const breath = Math.sin(t * 1.17) * 0.5 + 0.5;
  const swell = organicWave(t, 2.3, 3.71, 5.83, campfireSeed * 4.1);
  const crackleRaw = Math.sin(t * 9.7 + campfireSeed * 7.2) * Math.sin(t * 2.3 + 1.4);
  const crackle = crackleRaw > 0.68 ? (crackleRaw - 0.68) * 0.34 : 0;
  const dipRaw = Math.sin(t * 0.73 + campfireSeed * 1.7);
  const dip = dipRaw < -0.78 ? (dipRaw + 0.78) * 0.32 : 0;

  const baseAmp = 0.62 + Math.max(0, Math.min(1, fuelStrength)) * 0.38;
  const intensityMult = Math.max(0.45, Math.min(1.16, (0.85 + breath * 0.11 + swell * 0.11 + crackle + dip) * baseAmp));
  const warmthMix = Math.max(0, Math.min(1, 0.38 + breath * 0.24 + swell * 0.2 + crackle * 0.75));

  return {
    intensityMult,
    warmthMix,
    jitterX: organicWave(t, 1.9, 3.3, 5.4, campfireSeed + 0.4) * 0.028,
    jitterY: organicWave(t, 2.4, 4.1, 6.2, campfireSeed + 1.8) * 0.036,
    jitterZ: organicWave(t, 1.7, 3.1, 4.9, campfireSeed + 3.1) * 0.028,
  };
}
