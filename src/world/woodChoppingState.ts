/**
 * Pure wood-chopping mechanics, durability/drop scaling, raycast target picking,
 * and smooth falling-tree tip curve math.
 * ZERO Three.js or DOM imports so every rule is fast and directly unit-testable.
 */

import {
  rayIntersectCapsule,
  rayIntersectCylinder,
  type TorchLogCollider,
  type TorchStumpCollider,
  type TorchTreeCollider,
} from './torchPlacement';

import type { WoodItemId } from './woodTypes';

export const CHOP_REACH_M = 3.6;
/** Slow, weighty bare-hand chopping cadence so upgrading to a Stone Axe feels substantial. */
export const CHOP_COOLDOWN_S = 0.92;
/** Fast crisp swing cadence when chopping wood with a Stone Axe. */
export const STONE_AXE_CHOP_COOLDOWN_S = 0.42;
/** Wood damage dealt per hit with a Stone Axe (double bare-hand damage). */
export const STONE_AXE_WOOD_DAMAGE = 2;
/** Fast pickup/mining cadence when hitting ground stones with a Stone Pickaxe. */
export const STONE_PICKAXE_CHOP_COOLDOWN_S = 0.42;
export const CHOP_PROGRESS_RESET_S = 10.0;
export const CHOP_BAR_HIDE_DELAY_S = 2.6;
export const WOOD_PICKUP_PULL_RADIUS_M = 2.6;
export const WOOD_PICKUP_COLLECT_RADIUS_M = 1.05;
export const WOOD_DROP_MAX_ACTIVE = 128;

export type ChopTargetKind = 'tree' | 'sapling' | 'log' | 'stump' | 'stone' | 'campfire' | 'log_stool';
export type DropItemId = WoodItemId | 'stone' | 'stick';

/** Returns swing cooldown in seconds for the currently held item against the given target kind. */
export function getChopCooldownForItem(
  heldItem: string | null | undefined,
  targetKind: ChopTargetKind = 'tree',
): number {
  if (targetKind === 'stone') {
    return heldItem === 'stone_pickaxe' ? STONE_PICKAXE_CHOP_COOLDOWN_S : CHOP_COOLDOWN_S;
  }
  return heldItem === 'stone_axe' ? STONE_AXE_CHOP_COOLDOWN_S : CHOP_COOLDOWN_S;
}

/** Returns damage per hit for the currently held item against the given target kind. */
export function getChopDamageForItem(
  heldItem: string | null | undefined,
  targetKind: ChopTargetKind = 'tree',
): number {
  if (targetKind === 'stone') return 1;
  return heldItem === 'stone_axe' ? STONE_AXE_WOOD_DAMAGE : 1;
}

export interface ChoppableLogCollider extends TorchLogCollider {
  key: string;
  lengthM: number;
  woodItem?: WoodItemId;
  species?: number;
}

export interface ChoppableStumpCollider extends TorchStumpCollider {
  key: string;
  woodItem?: WoodItemId;
}

export interface ChoppableStoneCollider {
  key: string;
  x: number;
  baseY: number;
  z: number;
  radiusM: number;
  heightM: number;
}

export interface ChoppableSaplingCollider {
  key: string;
  x: number;
  baseY: number;
  z: number;
  radiusM: number;
  heightM: number;
  species?: number;
}

export interface ChopTargetHit {
  kind: ChopTargetKind;
  key: string;
  label: string;
  dist: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  /** For trees: stable baked tree ID. */
  treeId?: number;
  /** For trees: height in metres. */
  heightM: number;
  /** Radius/thickness in metres. */
  radiusM: number;
  /** For logs: length in metres and endpoints for drop distribution. */
  lengthM?: number;
  ax?: number;
  ay?: number;
  az?: number;
  bx?: number;
  by?: number;
  bz?: number;
  /** Base world coords for trees/stumps. */
  originX: number;
  originY: number;
  originZ: number;
  /** Wood family dropped by logs/stumps (trees derive from species). */
  woodItem?: WoodItemId;
}

export interface ChopDamageResult {
  key: string;
  kind: ChopTargetKind;
  label: string;
  hp: number;
  maxHp: number;
  /** Remaining durability ratio [0..1] (1 = fresh, 0 = broken). */
  remainingRatio: number;
  /** Done/progress ratio [0..1] (0 = fresh, 1 = broken). */
  progressRatio: number;
  broken: boolean;
  dropCount: number;
}

/** Deterministic key for procedural fallen log (matches VegetationSystem removal key). */
export function makeLogKey(midX: number, midZ: number): string {
  return `log:${Math.round(midX * 10)}_${Math.round(midZ * 10)}`;
}

/** Deterministic key for procedural stump (matches VegetationSystem removal key). */
export function makeStumpKey(x: number, z: number): string {
  return `stump:${Math.round(x * 10)}_${Math.round(z * 10)}`;
}

/** Deterministic key for a baked tree. */
export function makeTreeKey(treeId: number): string {
  return `tree:${treeId}`;
}

/** Deterministic key for a procedural ground stone (matches VegetationSystem removal key). */
export function makeStoneKey(x: number, z: number): string {
  return `stone:${Math.round(x * 10)}_${Math.round(z * 10)}`;
}

/** Deterministic key for a procedural tree sapling (matches VegetationSystem removal key). */
export function makeSaplingKey(x: number, z: number): string {
  return `sapling:${Math.round(x * 10)}_${Math.round(z * 10)}`;
}

/**
 * Computes wood item drop count from tree height and trunk radius (thickness).
 * - Thin/short trees drop 2–3 wood logs
 * - Medium trees drop 4–7 wood logs
 * - Tall/thick old-growth trees drop 8–14 wood logs
 */
export function computeTreeDropCount(heightM: number, trunkRadiusM: number): number {
  const h = Math.max(1.5, Number.isFinite(heightM) ? heightM : 8);
  const r = Math.max(0.08, Number.isFinite(trunkRadiusM) ? trunkRadiusM : 0.25);
  // Blend cross-sectional volume with linear height/radius so thin tall trees & thick wide trees both feel right.
  const volumeProxy = Math.pow(r / 0.28, 1.15) * Math.pow(h / 10.0, 0.72);
  const raw = 1.6 + volumeProxy * 3.1;
  return Math.max(2, Math.min(14, Math.round(raw)));
}

/**
 * Computes branch/stick drops from a felled tree proportionally to tree size.
 * - Small/thin trees drop 3 sticks
 * - Medium trees drop 4 sticks
 * - Tall/thick old-growth trees drop 5 sticks
 */
export function computeTreeStickDropCount(heightM: number, trunkRadiusM: number): number {
  const h = Math.max(1.5, Number.isFinite(heightM) ? heightM : 8);
  const r = Math.max(0.08, Number.isFinite(trunkRadiusM) ? trunkRadiusM : 0.25);
  const crownProxy = Math.pow(r / 0.28, 0.8) * Math.pow(h / 10.0, 0.9);
  if (crownProxy < 0.78) return 3;
  if (crownProxy < 1.38) return 4;
  return 5;
}

/** Computes hits required to fell a tree based on its height and trunk thickness. */
export function computeTreeMaxHp(heightM: number, trunkRadiusM: number): number {
  const h = Math.max(1.5, Number.isFinite(heightM) ? heightM : 8);
  const r = Math.max(0.08, Number.isFinite(trunkRadiusM) ? trunkRadiusM : 0.25);
  const toughness = Math.pow(r / 0.26, 0.72) * 2.5 + h * 0.14;
  return Math.max(3, Math.min(12, Math.round(1.4 + toughness)));
}

/** Computes wood items dropped when breaking an already fallen log. */
export function computeLogDropCount(lengthM: number, radiusM: number): number {
  const len = Math.max(0.8, Number.isFinite(lengthM) ? lengthM : 2.5);
  const r = Math.max(0.08, Number.isFinite(radiusM) ? radiusM : 0.22);
  const raw = 0.6 + len * (0.45 + r * 1.45);
  return Math.max(1, Math.min(5, Math.round(raw)));
}

/** Computes hits required to break an already fallen log. */
export function computeLogMaxHp(lengthM: number, radiusM: number): number {
  const len = Math.max(0.8, Number.isFinite(lengthM) ? lengthM : 2.5);
  const r = Math.max(0.08, Number.isFinite(radiusM) ? radiusM : 0.22);
  return Math.max(2, Math.min(6, Math.round(1.2 + len * 0.35 + r * 4.2)));
}

/** Computes wood items dropped when breaking a tree stump (always 1 log for a single stump). */
export function computeStumpDropCount(_heightM: number, _radiusM: number): number {
  return 1;
}

/** Computes hits required to break a tree stump. */
export function computeStumpMaxHp(heightM: number, radiusM: number): number {
  const h = Math.max(0.25, Number.isFinite(heightM) ? heightM : 0.6);
  const r = Math.max(0.14, Number.isFinite(radiusM) ? radiusM : 0.3);
  return Math.max(2, Math.min(5, Math.round(1.2 + r * 4.0 + h * 0.9)));
}

/**
 * Computes hits required to break a sapling/little tree (easy to break: 1-2 hits).
 * - Tiny saplings (<= 2.6 m) break in 1 hit
 * - Taller young saplings (> 2.6 m) break in 2 hits (or 1 hit with a Stone Axe)
 */
export function computeSaplingMaxHp(heightM: number): number {
  const h = Math.max(0.8, Number.isFinite(heightM) ? heightM : 2.2);
  return h <= 2.6 ? 1 : 2;
}

/**
 * Computes stick drops from a broken sapling/little tree (always sticks, capped at 5 max).
 * - Tiny saplings drop 2-3 sticks
 * - Larger saplings drop 4-5 sticks (never exceeds 5)
 */
export function computeSaplingDropCount(heightM: number, key = ''): number {
  const h = Math.max(0.8, Number.isFinite(heightM) ? heightM : 2.2);
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash * 31) + key.charCodeAt(i)) | 0;
  }
  const jitter = Math.abs(hash) % 2; // 0 or 1
  const base = h < 2.1 ? 2 : h < 3.4 ? 3 : 4;
  return Math.max(1, Math.min(5, base + jitter));
}

export function computeTargetMaxHp(hit: ChopTargetHit): number {
  if (hit.kind === 'stone') return 1;
  if (hit.kind === 'sapling') return computeSaplingMaxHp(hit.heightM);
  if (hit.kind === 'campfire' || hit.kind === 'log_stool') return 2;
  if (hit.kind === 'tree') return computeTreeMaxHp(hit.heightM, hit.radiusM);
  if (hit.kind === 'log') return computeLogMaxHp(hit.lengthM ?? 2.5, hit.radiusM);
  return computeStumpMaxHp(hit.heightM, hit.radiusM);
}

export function computeTargetDropCount(hit: ChopTargetHit): number {
  if (hit.kind === 'stone' || hit.kind === 'log_stool') return 1;
  if (hit.kind === 'sapling') return computeSaplingDropCount(hit.heightM, hit.key);
  if (hit.kind === 'campfire') return 0;
  if (hit.kind === 'tree') return computeTreeDropCount(hit.heightM, hit.radiusM);
  if (hit.kind === 'log') return computeLogDropCount(hit.lengthM ?? 2.5, hit.radiusM);
  return computeStumpDropCount(hit.heightM, hit.radiusM);
}

/** Computes smooth falling duration (heavier/taller trees take slightly longer to crash down). */
export function computeTreeFallDurationS(heightM: number): number {
  const h = Math.max(2, Math.min(45, Number.isFinite(heightM) ? heightM : 12));
  return 0.95 + Math.min(0.65, (h - 3) * 0.02);
}

/**
 * Smooth accelerating timber-fall angle curve (0 -> 1):
 * - Starts slow as the trunk hinges over
 * - Accelerates naturally under gravity
 * - Hits ground at ~0.88, settles with one subtle damped bounce
 */
export function evaluateTreeFallCurve(t01: number): number {
  const t = Math.max(0, Math.min(1, t01));
  if (t <= 0.86) {
    const u = t / 0.86;
    return Math.pow(u, 2.25);
  }
  // Tiny heavy bounce-settle after impact (max ~2.8% rebound)
  const b = (t - 0.86) / 0.14;
  return 1.0 - Math.sin(b * Math.PI) * 0.028 * (1 - b * 0.35);
}

/** Computes horizontal fall direction unit vector away from player position. */
export function computeFallDirectionXZ(
  treeX: number,
  treeZ: number,
  playerX: number,
  playerZ: number,
  treeId: number,
): { dx: number; dz: number } {
  let dx = treeX - playerX;
  let dz = treeZ - playerZ;
  const len = Math.hypot(dx, dz);
  if (len < 0.01) {
    const ang = ((treeId * 2654435761) >>> 0) / 4294967296 * Math.PI * 2;
    dx = Math.cos(ang);
    dz = Math.sin(ang);
  } else {
    dx /= len;
    dz /= len;
  }
  // Subtle deterministic angle offset (±14 deg) so trees feel organic when falling.
  const seed = ((((treeId * 1103515245 + 12345) >>> 0) & 0xffff) / 65535 - 0.5) * 0.48;
  const c = Math.cos(seed);
  const s = Math.sin(seed);
  return { dx: dx * c - dz * s, dz: dx * s + dz * c };
}

/** Raycasts against nearby trees, saplings, fallen logs, stumps, and breakable ground stones within reach. */
export function raycastChoppableTarget(
  ox: number,
  oy: number,
  oz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  trees: ReadonlyArray<TorchTreeCollider>,
  logs: ReadonlyArray<ChoppableLogCollider>,
  stumps: ReadonlyArray<ChoppableStumpCollider>,
  reachM = CHOP_REACH_M,
  stones: ReadonlyArray<ChoppableStoneCollider> = [],
  saplings: ReadonlyArray<ChoppableSaplingCollider> = [],
): ChopTargetHit | null {
  const dLen = Math.hypot(dirX, dirY, dirZ);
  if (dLen < 1e-6) return null;
  const dx = dirX / dLen;
  const dy = dirY / dLen;
  const dz = dirZ / dLen;

  let best: ChopTargetHit | null = null;
  let bestDist = reachM;

  // 1) Tree trunks (forgiving minimum radius so thin saplings are easy to hit)
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i];
    if (t.id <= 0) continue;
    const isSapling = t.isSapling === true;
    const hitR = Math.max(isSapling ? 0.28 : 0.24, t.radiusM * (isSapling ? 1.25 : 1.12));
    const cylH = Math.max(isSapling ? 1.4 : 2.2, t.heightM);
    const hit = rayIntersectCylinder(
      ox, oy, oz, dx, dy, dz,
      t.x, t.baseY - 0.2, t.z, cylH + 0.2, hitR,
      bestDist,
      false,
    );
    if (hit && hit.dist < bestDist) {
      bestDist = hit.dist;
      best = {
        kind: isSapling ? 'sapling' : 'tree',
        key: makeTreeKey(t.id),
        label: isSapling ? 'Sapling' : 'Tree',
        dist: hit.dist,
        x: ox + dx * hit.dist,
        y: oy + dy * hit.dist,
        z: oz + dz * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        treeId: t.id,
        heightM: t.heightM,
        radiusM: t.radiusM,
        originX: t.x,
        originY: t.baseY,
        originZ: t.z,
      };
    }
  }

  // 2) Fallen logs
  for (let i = 0; i < logs.length; i++) {
    const l = logs[i];
    const hitR = Math.max(0.22, l.radius * 1.18);
    const hit = rayIntersectCapsule(
      ox, oy, oz, dx, dy, dz,
      l.ax, l.ay, l.az, l.bx, l.by, l.bz, hitR,
      bestDist,
    );
    if (hit && hit.dist < bestDist) {
      bestDist = hit.dist;
      best = {
        kind: 'log',
        key: l.key,
        label: 'Log',
        dist: hit.dist,
        x: ox + dx * hit.dist,
        y: oy + dy * hit.dist,
        z: oz + dz * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        heightM: l.radius * 2,
        radiusM: l.radius,
        lengthM: l.lengthM,
        ax: l.ax,
        ay: l.ay,
        az: l.az,
        bx: l.bx,
        by: l.by,
        bz: l.bz,
        originX: (l.ax + l.bx) * 0.5,
        originY: (l.ay + l.by) * 0.5,
        originZ: (l.az + l.bz) * 0.5,
        woodItem: l.woodItem ?? 'wood_oak',
      };
    }
  }

  // 3) Tree stumps
  for (let i = 0; i < stumps.length; i++) {
    const st = stumps[i];
    const hitR = Math.max(0.26, st.radiusM * 1.15);
    const hit = rayIntersectCylinder(
      ox, oy, oz, dx, dy, dz,
      st.x, st.baseY - 0.15, st.z, st.heightM + 0.2, hitR,
      bestDist,
      true,
    );
    if (hit && hit.dist < bestDist) {
      bestDist = hit.dist;
      best = {
        kind: 'stump',
        key: st.key,
        label: 'Stump',
        dist: hit.dist,
        x: ox + dx * hit.dist,
        y: oy + dy * hit.dist,
        z: oz + dz * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        heightM: st.heightM,
        radiusM: st.radiusM,
        originX: st.x,
        originY: st.baseY,
        originZ: st.z,
        woodItem: st.woodItem ?? 'wood_oak',
      };
    }
  }

  // 4) Breakable stones on the ground (1-hit pickup, forgiving radius for small cobbles)
  for (let i = 0; i < stones.length; i++) {
    const rk = stones[i];
    const hitR = Math.max(0.28, rk.radiusM * 1.25);
    const hitH = Math.max(0.32, rk.heightM * 1.15);
    const hit = rayIntersectCylinder(
      ox, oy, oz, dx, dy, dz,
      rk.x, rk.baseY - 0.14, rk.z, hitH + 0.14, hitR,
      bestDist,
      true,
    );
    if (hit && hit.dist < bestDist) {
      bestDist = hit.dist;
      best = {
        kind: 'stone',
        key: rk.key,
        label: 'Stone',
        dist: hit.dist,
        x: ox + dx * hit.dist,
        y: oy + dy * hit.dist,
        z: oz + dz * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        heightM: rk.heightM,
        radiusM: rk.radiusM,
        originX: rk.x,
        originY: rk.baseY,
        originZ: rk.z,
      };
    }
  }

  // 5) Procedural tree saplings (1-2 hits, drop only sticks up to 5)
  for (let i = 0; i < saplings.length; i++) {
    const sp = saplings[i];
    const hitR = Math.max(0.28, sp.radiusM * 1.25);
    const cylH = Math.max(1.2, sp.heightM);
    const hit = rayIntersectCylinder(
      ox, oy, oz, dx, dy, dz,
      sp.x, sp.baseY - 0.2, sp.z, cylH + 0.2, hitR,
      bestDist,
      true,
    );
    if (hit && hit.dist < bestDist) {
      bestDist = hit.dist;
      best = {
        kind: 'sapling',
        key: sp.key,
        label: 'Sapling',
        dist: hit.dist,
        x: ox + dx * hit.dist,
        y: oy + dy * hit.dist,
        z: oz + dz * hit.dist,
        nx: hit.nx,
        ny: hit.ny,
        nz: hit.nz,
        heightM: sp.heightM,
        radiusM: sp.radiusM,
        originX: sp.x,
        originY: sp.baseY,
        originZ: sp.z,
      };
    }
  }

  return best;
}

interface TrackedTarget {
  kind: ChopTargetKind;
  label: string;
  hp: number;
  maxHp: number;
  lastHitTime: number;
}

/** Tracks per-target hit progress, cooldown, and automatic stale-progress cleanup. */
export class ChopProgressTracker {
  private readonly targets = new Map<string, TrackedTarget>();
  private activeKey: string | null = null;
  private lastSwingTime = -999;
  private lastHitFeedbackTime = -999;

  reset(): void {
    this.targets.clear();
    this.activeKey = null;
    this.lastSwingTime = -999;
    this.lastHitFeedbackTime = -999;
  }

  canSwing(elapsed: number, cooldownS = CHOP_COOLDOWN_S): boolean {
    return elapsed - this.lastSwingTime >= cooldownS;
  }

  applyHit(hit: ChopTargetHit, elapsed: number, damage = 1): ChopDamageResult {
    this.lastSwingTime = elapsed;
    this.lastHitFeedbackTime = elapsed;
    let entry = this.targets.get(hit.key);
    if (!entry) {
      const maxHp = computeTargetMaxHp(hit);
      entry = {
        kind: hit.kind,
        label: hit.label,
        hp: maxHp,
        maxHp,
        lastHitTime: elapsed,
      };
      this.targets.set(hit.key, entry);
    }
    entry.hp = Math.max(0, entry.hp - damage);
    entry.lastHitTime = elapsed;
    this.activeKey = hit.key;

    const broken = entry.hp <= 0;
    const result: ChopDamageResult = {
      key: hit.key,
      kind: entry.kind,
      label: entry.label,
      hp: entry.hp,
      maxHp: entry.maxHp,
      remainingRatio: entry.maxHp > 0 ? entry.hp / entry.maxHp : 0,
      progressRatio: entry.maxHp > 0 ? 1 - entry.hp / entry.maxHp : 1,
      broken,
      dropCount: broken ? computeTargetDropCount(hit) : 0,
    };

    if (broken) {
      this.targets.delete(hit.key);
      if (this.activeKey === hit.key) this.activeKey = null;
    }
    return result;
  }

  getActiveProgress(elapsed: number): {
    key: string;
    label: string;
    hp: number;
    maxHp: number;
    remainingRatio: number;
    progressRatio: number;
  } | null {
    if (!this.activeKey) return null;
    const entry = this.targets.get(this.activeKey);
    if (!entry) {
      this.activeKey = null;
      return null;
    }
    if (elapsed - this.lastHitFeedbackTime > CHOP_BAR_HIDE_DELAY_S) {
      return null;
    }
    return {
      key: this.activeKey,
      label: entry.label,
      hp: entry.hp,
      maxHp: entry.maxHp,
      remainingRatio: entry.maxHp > 0 ? entry.hp / entry.maxHp : 0,
      progressRatio: entry.maxHp > 0 ? 1 - entry.hp / entry.maxHp : 1,
    };
  }

  pruneStale(elapsed: number): void {
    for (const [k, entry] of this.targets.entries()) {
      if (elapsed - entry.lastHitTime > CHOP_PROGRESS_RESET_S) {
        this.targets.delete(k);
        if (this.activeKey === k) this.activeKey = null;
      }
    }
  }
}
