/**
 * Pure 3D rigid-body physics kernel for physical fallen logs and all dropped items.
 *
 * ZERO Three.js or DOM imports so mass calculations, capsule/sphere collision resolution,
 * slope rolling, buoyancy, and mass-weighted impulse responses are directly unit-testable.
 *
 * Physical units: metres (m), kilograms (kg), seconds (s), gravity g = 9.81 m/s².
 */

import type { SavedPhysicalLog } from '../terrain/mapTypes';
import {
  computeSegmentLengthM,
  rotateLocalYXZ,
  sampleTrunkSpine,
  segmentEndpointsWorld,
  type LogWorldEndpoints,
} from './physicalLogState';
import type { DropItemId } from './woodChoppingState';
import type { WoodItemId } from './woodTypes';

export const PHYSICS_GRAVITY_MPS2 = 9.81;
export const WATER_DENSITY_KG_M3 = 1000;

/** Realistic material densities (kg/m³) for wood families, stone, and sticks. */
export const ITEM_DENSITY_KG_M3: Readonly<Record<DropItemId, number>> = {
  wood_oak: 720,
  wood_birch: 620,
  wood_pine: 500,
  stone: 2600,
  stick: 550,
};

/** Physical dimensions and material response parameters for every dropped item type. */
export interface DroppedItemPhysicsSpec {
  id: DropItemId;
  shape: 'cylinder' | 'sphere';
  /** Half-length along local axis (m); 0 for spheres/cobbles. */
  halfLenM: number;
  /** Collision radius (m). */
  radiusM: number;
  /** Realistic mass (kg). */
  massKg: number;
  /** Material density (kg/m³), determines buoyancy (<1000 floats, >1000 sinks). */
  densityKgM3: number;
  /** Bounce coefficient [0..1]. */
  restitution: number;
  /** Sliding Coulomb friction coefficient. */
  slidingFriction: number;
  /** Rolling resistance coefficient (lower = rolls further down slopes). */
  rollingFriction: number;
  /** Moment of inertia around roll axis (kg·m²). */
  rollInertia: number;
}

const _itemSpecCache = new Map<DropItemId, DroppedItemPhysicsSpec>();

/** Returns realistic physical dimensions, mass, density, and material response for a dropped item. */
export function getDroppedItemPhysicsSpec(id: DropItemId): DroppedItemPhysicsSpec {
  const cached = _itemSpecCache.get(id);
  if (cached) return cached;

  const density = ITEM_DENSITY_KG_M3[id] ?? 650;
  let spec: DroppedItemPhysicsSpec;

  if (id === 'stone') {
    // Faceted cobble (~0.29 m × 0.22 m × 0.20 m) ~2.6 kg solid rock
    const r = 0.115;
    const vol = 0.0012;
    const massKg = Math.max(0.5, vol * density);
    spec = {
      id,
      shape: 'sphere',
      halfLenM: 0,
      radiusM: r,
      massKg,
      densityKgM3: density,
      restitution: 0.22,
      slidingFriction: 0.90,
      rollingFriction: 0.26,
      rollInertia: Math.max(0.005, 0.4 * massKg * r * r),
    };
  } else if (id === 'stick') {
    // Light straight dowel stick (~0.44 m long, ~0.026 m radius) ~0.5 kg
    const r = 0.032;
    const len = 0.44;
    const vol = Math.PI * r * r * len;
    const massKg = Math.max(0.25, vol * density);
    spec = {
      id,
      shape: 'cylinder',
      halfLenM: len * 0.5,
      radiusM: r,
      massKg,
      densityKgM3: density,
      restitution: 0.16,
      slidingFriction: 0.88,
      rollingFriction: 0.22,
      rollInertia: Math.max(0.002, 0.5 * massKg * r * r),
    };
  } else {
    // Chunky 0.44 m cut wood log (matching woodLib.logGeo: r=0.145 m, L=0.44 m)
    const r = 0.145;
    const len = 0.44;
    const vol = Math.PI * r * r * len;
    const massKg = Math.max(5.0, vol * density);
    spec = {
      id,
      shape: 'cylinder',
      halfLenM: len * 0.5,
      radiusM: r,
      massKg,
      densityKgM3: density,
      restitution: 0.12,
      slidingFriction: 0.94,
      rollingFriction: 0.17,
      rollInertia: Math.max(0.04, 0.5 * massKg * r * r),
    };
  }

  _itemSpecCache.set(id, spec);
  return spec;
}

/**
 * Exact truncated-cone (frustum) volume of a physical log segment in cubic metres:
 *   V = (π * L / 3) * (rA² + rA*rB + rB²)
 */
export function computeLogVolumeM3(
  log: Pick<SavedPhysicalLog, 'lengthM' | 'baseRadiusM' | 'tipRadiusM' | 'bendX' | 'bendY' | 'u0' | 'u1' | 'seed'>,
): number {
  const len = Math.max(0.1, computeSegmentLengthM(log));
  const rA = sampleTrunkSpine(log, log.u0).radius;
  const rB = sampleTrunkSpine(log, log.u1).radius;
  return (Math.PI * len / 3) * (rA * rA + rA * rB + rB * rB);
}

/**
 * Realistic mass in kilograms for a physical fallen log or cut segment.
 * A 4.5 m oak trunk weighs ~650–800 kg; a 40 cm cut oak log weighs ~15–22 kg;
 * pine is lighter (~500 kg/m³), birch is medium (~620 kg/m³).
 */
export function computeLogMassKg(
  log: Pick<SavedPhysicalLog, 'woodItem' | 'lengthM' | 'baseRadiusM' | 'tipRadiusM' | 'bendX' | 'bendY' | 'u0' | 'u1' | 'seed'>,
): number {
  const density = ITEM_DENSITY_KG_M3[log.woodItem as WoodItemId] ?? 650;
  const vol = computeLogVolumeM3(log);
  return Math.max(1.5, vol * density);
}

/** Returns axial roll inertia (0.5 * m * r²) and transverse pitch/yaw inertia (m * (3r² + L²) / 12). */
export function computeLogInertias(
  log: Pick<SavedPhysicalLog, 'woodItem' | 'lengthM' | 'baseRadiusM' | 'tipRadiusM' | 'bendX' | 'bendY' | 'u0' | 'u1' | 'seed'>,
): { massKg: number; invMass: number; rollInertia: number; pitchInertia: number; avgRadius: number; segLen: number } {
  const massKg = computeLogMassKg(log);
  const rA = sampleTrunkSpine(log, log.u0).radius;
  const rB = sampleTrunkSpine(log, log.u1).radius;
  const avgRadius = Math.max(0.055, (rA + rB) * 0.5);
  const segLen = Math.max(0.15, computeSegmentLengthM(log));
  const rollInertia = Math.max(0.02, 0.5 * massKg * avgRadius * avgRadius);
  const pitchInertia = Math.max(0.04, (massKg * (3 * avgRadius * avgRadius + segLen * segLen)) / 12);
  return {
    massKg,
    invMass: 1 / massKg,
    rollInertia,
    pitchInertia,
    avgRadius,
    segLen,
  };
}

/** Returns a carry feel factor [0.32..1.0] where heavy trunks feel noticeably weightier than short cut logs. */
export function computeLogCarryResponsiveness(massKg: number): number {
  const t = Math.min(1, Math.max(0, Math.log10(Math.max(4, massKg) / 4) / 2.2));
  return 1.0 - t * 0.65;
}

export interface TerrainNormal {
  y: number;
  nx: number;
  ny: number;
  nz: number;
}

/** Zero-allocation version of sampleTerrainNormal for inner physics stepping. */
export function sampleTerrainNormalOut(
  x: number,
  z: number,
  heightAt: (wx: number, wz: number) => number | null,
  fallbackY: number,
  eps: number,
  out: TerrainNormal,
): TerrainNormal {
  const hc = heightAt(x, z) ?? fallbackY;
  const hx0 = heightAt(x - eps, z) ?? hc;
  const hx1 = heightAt(x + eps, z) ?? hc;
  const hz0 = heightAt(x, z - eps) ?? hc;
  const hz1 = heightAt(x, z + eps) ?? hc;
  const dhdx = (hx1 - hx0) / (2 * eps);
  const dhdz = (hz1 - hz0) / (2 * eps);
  const len = Math.hypot(-dhdx, 1, -dhdz) || 1;
  out.y = hc;
  out.nx = -dhdx / len;
  out.ny = 1 / len;
  out.nz = -dhdz / len;
  return out;
}

/** Estimates ground elevation and unit upward terrain normal via central finite differences. */
export function sampleTerrainNormal(
  x: number,
  z: number,
  heightAt: (wx: number, wz: number) => number | null,
  fallbackY: number,
  eps = 0.45,
): TerrainNormal {
  return sampleTerrainNormalOut(x, z, heightAt, fallbackY, eps, { y: 0, nx: 0, ny: 1, nz: 0 });
}

const _tnScratchA: TerrainNormal = { y: 0, nx: 0, ny: 1, nz: 0 };
const _tnScratchC: TerrainNormal = { y: 0, nx: 0, ny: 1, nz: 0 };
const _tnScratchB: TerrainNormal = { y: 0, nx: 0, ny: 1, nz: 0 };

export interface SegmentClosestPoints {
  /** Closest point on segment A. */
  px: number;
  py: number;
  pz: number;
  /** Closest point on segment B. */
  qx: number;
  qy: number;
  qz: number;
  /** Parameter s ∈ [0..1] along segment A. */
  s: number;
  /** Parameter t ∈ [0..1] along segment B. */
  t: number;
  /** Squared distance between closest points. */
  distSq: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

const _segClosestOut: SegmentClosestPoints = {
  px: 0, py: 0, pz: 0,
  qx: 0, qy: 0, qz: 0,
  s: 0, t: 0, distSq: 0,
};

function closestPointsBetweenSegmentsOut(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
  out: SegmentClosestPoints,
): SegmentClosestPoints {
  const d1x = q1x - p1x;
  const d1y = q1y - p1y;
  const d1z = q1z - p1z;
  const d2x = q2x - p2x;
  const d2y = q2y - p2y;
  const d2z = q2z - p2z;
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const rz = p1z - p2z;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  const EPS = 1e-6;

  if (a <= EPS && e <= EPS) {
    s = 0;
    t = 0;
  } else if (a <= EPS) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom > 1e-6) {
        s = clamp01((b * f - c * e) / denom);
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }

  const px = p1x + d1x * s;
  const py = p1y + d1y * s;
  const pz = p1z + d1z * s;
  const qx = p2x + d2x * t;
  const qy = p2y + d2y * t;
  const qz = p2z + d2z * t;
  const dx = px - qx;
  const dy = py - qy;
  const dz = pz - qz;
  out.px = px;
  out.py = py;
  out.pz = pz;
  out.qx = qx;
  out.qy = qy;
  out.qz = qz;
  out.s = s;
  out.t = t;
  out.distSq = dx * dx + dy * dy + dz * dz;
  return out;
}

/**
 * Exact closest points between two 3D line segments P1->Q1 and P2->Q2
 * (Christer Ericson, Real-Time Collision Detection §5.1.9).
 * Handles parallel and degenerate segments cleanly without NaN.
 */
export function closestPointsBetweenSegments(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): SegmentClosestPoints {
  return closestPointsBetweenSegmentsOut(
    p1x, p1y, p1z, q1x, q1y, q1z,
    p2x, p2y, p2z, q2x, q2y, q2z,
    { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, s: 0, t: 0, distSq: 0 },
  );
}

/** Lightweight mutable rigid-body state shared by the pure capsule solver and PhysicalLogManager. */
export interface PhysicalLogBody {
  data: SavedPhysicalLog;
  vx: number;
  vy: number;
  vz: number;
  /** Roll angular velocity (rad/s around log longitudinal axis). */
  rollVel: number;
  /** Pitch angular velocity (rad/s, tipping front/back ends). */
  pitchVel: number;
  /** Yaw angular velocity (rad/s, turning horizontally around Y). */
  yawVel: number;
  massKg: number;
  invMass: number;
  rollInertia: number;
  pitchInertia: number;
  avgRadius: number;
  segLen: number;
  grounded: boolean;
  /** True when resting gently on top of another physical log or flat obstacle (e.g. log stool). */
  supportedOnLog: boolean;
  /** Number of upward support contacts received in the current/last substep (2+ = cradled/bridged). */
  supportedCount: number;
  /** Longitudinal lever-arm span [min, max] of upward support contacts relative to COM (determines pitch balance). */
  supportSpanMin: number;
  supportSpanMax: number;
  /** Lateral XZ lever-arm span [min, max] of upward support contacts relative to COM (determines roll balance). */
  supportSideMin: number;
  supportSideMax: number;
  /** Short grace timer preserving balance across sub-millimeter alternating Gauss-Seidel contacts. */
  balanceHoldTimer: number;
  inWater: boolean;
  sleeping: boolean;
  sleepTimer: number;
  /** Cached world endpoints & curved midpoint so repeated solver passes skip trig/spine recomputation. */
  _ep: LogWorldEndpoints;
  _epMidX: number;
  _epMidY: number;
  _epMidZ: number;
  _epRadiusM: number;
  _epIsBent: boolean;
  _epX: number;
  _epY: number;
  _epZ: number;
  _epPitch: number;
  _epYaw: number;
  _epRoll: number;
  _epU0: number;
  _epU1: number;
  /** Last pose synced to Three.js mesh (lets sleeping logs skip redundant matrix updates). */
  _syncX: number;
  _syncY: number;
  _syncZ: number;
  _syncPitch: number;
  _syncYaw: number;
  _syncRoll: number;
}

/** Development-only debug record emitted by the solver when explicitly requested. */
export interface PhysicsDebugContact {
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  penetration: number;
}

/**
 * Returns exact world-space spine endpoints (and refreshes curved midpoint cache) for `body`.
 * Uses a zero-allocation, zero-trig translation fast path during Gauss-Seidel separation passes.
 */
export function getLogWorldEndpoints(body: PhysicalLogBody): LogWorldEndpoints {
  const d = body.data;
  const sameOrient =
    body._epPitch === d.pitch &&
    body._epYaw === d.yaw &&
    body._epRoll === d.roll &&
    body._epU0 === d.u0 &&
    body._epU1 === d.u1;
  if (sameOrient) {
    if (body._epX === d.x && body._epY === d.y && body._epZ === d.z) {
      return body._ep;
    }
    const tx = d.x - body._epX;
    const ty = d.y - body._epY;
    const tz = d.z - body._epZ;
    const ep = body._ep;
    ep.ax += tx;
    ep.ay += ty;
    ep.az += tz;
    ep.bx += tx;
    ep.by += ty;
    ep.bz += tz;
    ep.cx += tx;
    ep.cy += ty;
    ep.cz += tz;
    body._epMidX += tx;
    body._epMidY += ty;
    body._epMidZ += tz;
    body._epX = d.x;
    body._epY = d.y;
    body._epZ = d.z;
    return ep;
  }

  const ep = segmentEndpointsWorld(d);
  const spM = sampleTrunkSpine(d, (d.u0 + d.u1) * 0.5);
  const wM = rotateLocalYXZ(spM.x, spM.y, spM.z, d.pitch, d.yaw, d.roll);
  const mx = d.x + wM.x;
  const my = d.y + wM.y;
  const mz = d.z + wM.z;
  const chordMidDev = Math.hypot(mx - ep.cx, my - ep.cy, mz - ep.cz);
  const radDev = Math.abs(spM.radius - ep.avgRadius);

  body._ep = ep;
  body._epMidX = mx;
  body._epMidY = my;
  body._epMidZ = mz;
  body._epRadiusM = spM.radius;
  body._epIsBent = chordMidDev > 0.012 || radDev > 0.010;
  body._epX = d.x;
  body._epY = d.y;
  body._epZ = d.z;
  body._epPitch = d.pitch;
  body._epYaw = d.yaw;
  body._epRoll = d.roll;
  body._epU0 = d.u0;
  body._epU1 = d.u1;
  return ep;
}

/** Zero-allocation uniform 2D XZ spatial hash grid for fast O(N) collision broadphase. */
export class SpatialHashGrid {
  readonly cellSize: number;
  private readonly invCell: number;
  private readonly tableSize: number;
  private readonly tableMask: number;
  private readonly buckets: Int32Array;
  private readonly bucketStamps: Int32Array;
  private nodeNext = new Int32Array(256);
  private nodeItem = new Int32Array(256);
  private nodeCount = 0;
  private stamp = 1;
  private queryStamp = 1;
  private seen = new Int32Array(256);

  constructor(cellSize = 4.0, tablePowerOfTwo = 512) {
    this.cellSize = Math.max(0.5, cellSize);
    this.invCell = 1 / this.cellSize;
    this.tableSize = tablePowerOfTwo;
    this.tableMask = tablePowerOfTwo - 1;
    this.buckets = new Int32Array(tablePowerOfTwo);
    this.bucketStamps = new Int32Array(tablePowerOfTwo);
    this.buckets.fill(-1);
  }

  clear(): void {
    this.stamp++;
    if (this.stamp >= 0x7fffffff) {
      this.stamp = 1;
      this.bucketStamps.fill(0);
    }
    this.nodeCount = 0;
  }

  private ensureNodeCap(needed: number): void {
    if (needed <= this.nodeNext.length) return;
    let nextCap = this.nodeNext.length;
    while (nextCap < needed) nextCap *= 2;
    const nn = new Int32Array(nextCap);
    const ni = new Int32Array(nextCap);
    nn.set(this.nodeNext);
    ni.set(this.nodeItem);
    this.nodeNext = nn;
    this.nodeItem = ni;
  }

  private ensureSeenCap(needed: number): void {
    if (needed <= this.seen.length) return;
    let nextCap = this.seen.length;
    while (nextCap < needed) nextCap *= 2;
    const ns = new Int32Array(nextCap);
    ns.set(this.seen);
    this.seen = ns;
  }

  private hash(cx: number, cz: number): number {
    return (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & this.tableMask;
  }

  /** Inserts item index `idx` into every cell overlapped by its XZ circle `(x, z, r)`. */
  insert(idx: number, x: number, z: number, r: number): void {
    const minCx = Math.floor((x - r) * this.invCell);
    const maxCx = Math.floor((x + r) * this.invCell);
    const minCz = Math.floor((z - r) * this.invCell);
    const maxCz = Math.floor((z + r) * this.invCell);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const h = this.hash(cx, cz);
        const nodeIdx = this.nodeCount++;
        if (nodeIdx >= this.nodeNext.length) this.ensureNodeCap(nodeIdx + 1);
        const head = this.bucketStamps[h] === this.stamp ? this.buckets[h] : -1;
        this.nodeItem[nodeIdx] = idx;
        this.nodeNext[nodeIdx] = head;
        this.buckets[h] = nodeIdx;
        this.bucketStamps[h] = this.stamp;
      }
    }
  }

  /** Appends unique candidate item indices overlapping `(x, z, r)` into `out`. */
  query(x: number, z: number, r: number, out: number[]): void {
    out.length = 0;
    this.queryStamp++;
    if (this.queryStamp >= 0x7fffffff) {
      this.queryStamp = 1;
      this.seen.fill(0);
    }
    const qs = this.queryStamp;
    const st = this.stamp;
    const minCx = Math.floor((x - r) * this.invCell);
    const maxCx = Math.floor((x + r) * this.invCell);
    const minCz = Math.floor((z - r) * this.invCell);
    const maxCz = Math.floor((z + r) * this.invCell);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const h = this.hash(cx, cz);
        if (this.bucketStamps[h] !== st) continue;
        let node = this.buckets[h];
        while (node !== -1) {
          const itemIdx = this.nodeItem[node];
          if (itemIdx >= this.seen.length) this.ensureSeenCap(itemIdx + 1);
          if (this.seen[itemIdx] !== qs) {
            this.seen[itemIdx] = qs;
            out.push(itemIdx);
          }
          node = this.nodeNext[node];
        }
      }
    }
  }
}

/** Initializes or refreshes derived inertial properties from a SavedPhysicalLog. */
export function syncLogBodyMassProps(body: PhysicalLogBody): void {
  const props = computeLogInertias(body.data);
  body.massKg = props.massKg;
  body.invMass = props.invMass;
  body.rollInertia = props.rollInertia;
  body.pitchInertia = props.pitchInertia;
  body.avgRadius = props.avgRadius;
  body.segLen = props.segLen;
  body._epX = NaN;
}

export function createPhysicalLogBody(data: SavedPhysicalLog): PhysicalLogBody {
  const props = computeLogInertias(data);
  const ep = segmentEndpointsWorld(data);
  const spM = sampleTrunkSpine(data, (data.u0 + data.u1) * 0.5);
  const wM = rotateLocalYXZ(spM.x, spM.y, spM.z, data.pitch, data.yaw, data.roll);
  const mx = data.x + wM.x;
  const my = data.y + wM.y;
  const mz = data.z + wM.z;
  const chordMidDev = Math.hypot(mx - ep.cx, my - ep.cy, mz - ep.cz);
  const radDev = Math.abs(spM.radius - ep.avgRadius);
  return {
    data,
    vx: 0,
    vy: 0,
    vz: 0,
    rollVel: 0,
    pitchVel: 0,
    yawVel: 0,
    massKg: props.massKg,
    invMass: props.invMass,
    rollInertia: props.rollInertia,
    pitchInertia: props.pitchInertia,
    avgRadius: props.avgRadius,
    segLen: props.segLen,
    grounded: false,
    supportedOnLog: false,
    supportedCount: 0,
    supportSpanMin: Infinity,
    supportSpanMax: -Infinity,
    supportSideMin: Infinity,
    supportSideMax: -Infinity,
    balanceHoldTimer: 0,
    inWater: false,
    sleeping: false,
    sleepTimer: 0,
    _ep: ep,
    _epMidX: mx,
    _epMidY: my,
    _epMidZ: mz,
    _epRadiusM: spM.radius,
    _epIsBent: chordMidDev > 0.012 || radDev > 0.010,
    _epX: data.x,
    _epY: data.y,
    _epZ: data.z,
    _epPitch: data.pitch,
    _epYaw: data.yaw,
    _epRoll: data.roll,
    _epU0: data.u0,
    _epU1: data.u1,
    _syncX: NaN,
    _syncY: NaN,
    _syncZ: NaN,
    _syncPitch: NaN,
    _syncYaw: NaN,
    _syncRoll: NaN,
  };
}

export function wakeLogBody(body: PhysicalLogBody): void {
  body.sleeping = false;
  body.sleepTimer = 0;
}

export interface PhysicsCylinderObstacle {
  x: number;
  baseY: number;
  z: number;
  radius: number;
  height: number;
}

/** Interpolates spine radius along a 2-segment curved log at normalized parameter `u ∈ [0, 1]`. */
function sampleCachedLogRadius(
  rA: number,
  rM: number,
  rB: number,
  isBent: boolean,
  u: number,
): number {
  if (!isBent) return rA + (rB - rA) * u;
  if (u <= 0.5) return rA + (rM - rA) * (u * 2);
  return rM + (rB - rM) * ((u - 0.5) * 2);
}

/** Evaluates a point along a 2-segment curved log spine into `out` (zero allocations). */
function sampleCachedLogPointOut(
  ep: LogWorldEndpoints,
  mx: number,
  my: number,
  mz: number,
  isBent: boolean,
  u: number,
  out: { x: number; y: number; z: number },
): void {
  if (!isBent) {
    out.x = ep.ax + (ep.bx - ep.ax) * u;
    out.y = ep.ay + (ep.by - ep.ay) * u;
    out.z = ep.az + (ep.bz - ep.az) * u;
    return;
  }
  if (u <= 0.5) {
    const f = u * 2;
    out.x = ep.ax + (mx - ep.ax) * f;
    out.y = ep.ay + (my - ep.ay) * f;
    out.z = ep.az + (mz - ep.az) * f;
    return;
  }
  const f = (u - 0.5) * 2;
  out.x = mx + (ep.bx - mx) * f;
  out.y = my + (ep.by - my) * f;
  out.z = mz + (ep.bz - mz) * f;
}

const _ptScratchA = { x: 0, y: 0, z: 0 };
const _ptScratchB = { x: 0, y: 0, z: 0 };

/** Records an upward support contact's longitudinal & lateral lever arm for pitch/roll balance checks. */
function recordSupportContact(
  body: PhysicalLogBody,
  ep: LogWorldEndpoints,
  rx: number,
  ry: number,
  rz: number,
): void {
  body.supportedOnLog = true;
  body.supportedCount++;
  const sideDot = rx * ep.dirX + ry * ep.dirY + rz * ep.dirZ;
  if (sideDot < body.supportSpanMin) body.supportSpanMin = sideDot;
  if (sideDot > body.supportSpanMax) body.supportSpanMax = sideDot;

  const axLenXZ = Math.hypot(ep.dirX, ep.dirZ) || 1;
  const sideX = ep.dirZ / axLenXZ;
  const sideZ = -ep.dirX / axLenXZ;
  const latOff = rx * sideX + rz * sideZ;
  if (latOff < body.supportSideMin) body.supportSideMin = latOff;
  if (latOff > body.supportSideMax) body.supportSideMax = latOff;
}

/**
 * Resolves a single exact capsule contact point `(cpx, cpy, cpz)` on log A against
 * `(cqx, cqy, cqz)` on log B with radii `rA`, `rB`.
 *
 * Uses:
 *   - Deterministic normal on coincident axes (no erratic jumping)
 *   - Smooth horizontal blend on grounded side-by-side contacts (no snap flip)
 *   - Controlled Gauss-Seidel positional correction (slop = 0.003, sep = 0.36)
 *   - True 3D pitch, yaw, AND roll torque without suppressing single-point tipping
 *   - Distinct static vs dynamic rough-bark friction active even at zero approach speed
 */
function resolveSingleLogContact(
  a: PhysicalLogBody,
  b: PhysicalLogBody,
  epA: LogWorldEndpoints,
  epB: LogWorldEndpoints,
  cpx: number,
  cpy: number,
  cpz: number,
  cqx: number,
  cqy: number,
  cqz: number,
  rA: number,
  rB: number,
  distSq: number,
  restitution: number,
  friction: number,
  isDualParallel: boolean,
  debugContacts?: PhysicsDebugContact[],
): boolean {
  const minDist = rA + rB;
  if (distSq >= minDist * minDist) return false;

  const dist = Math.sqrt(distSq);
  let nx: number;
  let ny: number;
  let nz: number;
  if (dist > 1e-4) {
    nx = (cpx - cqx) / dist;
    ny = (cpy - cqy) / dist;
    nz = (cpz - cqz) / dist;
  } else {
    const hx = a.data.x - b.data.x;
    const hz = a.data.z - b.data.z;
    const hLen = Math.hypot(hx, hz);
    if (hLen > 1e-4) {
      nx = hx / hLen;
      ny = 0;
      nz = hz / hLen;
    } else {
      // Deterministic horizontal fallback perpendicular to log A's axis (never jumps randomly)
      const axLenXZ = Math.hypot(epA.dirX, epA.dirZ) || 1;
      const sign = a.data.id <= b.data.id ? 1 : -1;
      nx = (epA.dirZ / axLenXZ) * sign;
      ny = 0;
      nz = (-epA.dirX / axLenXZ) * sign;
    }
  }

  // Smoothly suppress tiny vertical normal components ONLY when two grounded logs truly lie
  // side-by-side at nearly the same height, so wedged logs against thicker trunks can lift
  // upward along the curved bark flank instead of squeezing sideways and clipping.
  if (a.grounded && b.grounded) {
    const absNy = Math.abs(ny);
    if (absNy < 0.26) {
      const hLen = Math.hypot(nx, nz);
      if (hLen > 1e-4) {
        const blend = absNy <= 0.14 ? 1.0 : (0.26 - absNy) / 0.12;
        ny *= 1.0 - blend;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      }
    }
  }

  // Lever arms from each log's center of mass to the spine contact point
  const rAx = cpx - a.data.x;
  const rAy = cpy - a.data.y;
  const rAz = cpz - a.data.z;
  const rBx = cqx - b.data.x;
  const rBy = cqy - b.data.y;
  const rBz = cqz - b.data.z;

  const sideDotA = rAx * epA.dirX + rAy * epA.dirY + rAz * epA.dirZ;
  const sideDotB = rBx * epB.dirX + rBy * epB.dirY + rBz * epB.dirZ;

  // Radial surface contact point offset (from spine to outer bark) for true rolling surface velocity
  const surfAx = -nx * rA;
  const surfAy = -ny * rA;
  const surfAz = -nz * rA;
  const surfBx = nx * rB;
  const surfBy = ny * rB;
  const surfBz = nz * rB;

  const vAx = a.vx + a.yawVel * rAz + a.rollVel * (epA.dirY * surfAz - epA.dirZ * surfAy);
  const vAy = a.vy - a.pitchVel * sideDotA + a.rollVel * (epA.dirZ * surfAx - epA.dirX * surfAz);
  const vAz = a.vz - a.yawVel * rAx + a.rollVel * (epA.dirX * surfAy - epA.dirY * surfAx);
  const vBx = b.vx + b.yawVel * rBz + b.rollVel * (epB.dirY * surfBz - epB.dirZ * surfBy);
  const vBy = b.vy - b.pitchVel * sideDotB + b.rollVel * (epB.dirZ * surfBx - epB.dirX * surfBz);
  const vBz = b.vz - b.yawVel * rBx + b.rollVel * (epB.dirX * surfBy - epB.dirY * surfBx);

  const rvx = vAx - vBx;
  const rvy = vAy - vBy;
  const rvz = vAz - vBz;
  const velAlongNormal = rvx * nx + rvy * ny + rvz * nz;

  const penetration = minDist - dist;
  const isVerticalStack = Math.abs(ny) > 0.48;

  if (debugContacts) {
    debugContacts.push({
      px: (cpx + surfAx + cqx + surfBx) * 0.5,
      py: (cpy + surfAy + cqy + surfBy) * 0.5,
      pz: (cpz + surfAz + cqz + surfBz) * 0.5,
      nx,
      ny,
      nz,
      penetration,
    });
  }

  // Track vertical log-on-log support with surface lever arms ONLY for gentle resting contacts
  if (velAlongNormal > -1.0) {
    if (ny > 0.48) {
      recordSupportContact(a, epA, rAx + surfAx, rAy + surfAy, rAz + surfAz);
    } else if (ny < -0.48) {
      recordSupportContact(b, epB, rBx + surfBx, rBy + surfBy, rBz + surfBz);
    }
  }

  // Wake sleeping bodies on genuine contact approach or overlap so disturbed piles always react
  // and sleeping logs never remain frozen as rigid mid-air bricks.
  if (penetration > 0.007 || velAlongNormal < -0.10) {
    if (a.sleeping) wakeLogBody(a);
    if (b.sleeping) wakeLogBody(b);
  }

  // Ground- & sleep-aware inverse masses: never shove a sleeping or grounded bottom log down into terrain
  const invA = a.sleeping ? 0 : a.invMass;
  const invB = b.sleeping ? 0 : b.invMass;
  const aBase = a.grounded || a.sleeping;
  const bBase = b.grounded || b.sleeping;
  let sepWeightA = invA;
  let sepWeightB = invB;
  if (aBase && !bBase && ny < -0.25) {
    sepWeightA = 0;
    sepWeightB = invB;
  } else if (bBase && !aBase && ny > 0.25) {
    sepWeightA = invA;
    sepWeightB = 0;
  }
  const sepWeightSum = sepWeightA + sepWeightB;

  // Controlled Gauss-Seidel positional correction: gentle enough to avoid launching piles,
  // strong enough over 6 iterations to eliminate visible clipping.
  const slop = 0.003;
  const sepPercent = isDualParallel ? 0.34 : 0.46;
  const corrDist = Math.min(0.09, Math.max(0, penetration - slop) * sepPercent);
  if (corrDist > 0 && sepWeightSum > 0) {
    const corrScale = corrDist / sepWeightSum;
    a.data.x += nx * corrScale * sepWeightA;
    a.data.y += ny * corrScale * sepWeightA;
    a.data.z += nz * corrScale * sepWeightA;
    b.data.x -= nx * corrScale * sepWeightB;
    b.data.y -= ny * corrScale * sepWeightB;
    b.data.z -= nz * corrScale * sepWeightB;
  }

  let effInvA = invA;
  let effInvB = invB;
  if (aBase && !bBase && ny < -0.25) {
    effInvA = 0;
  } else if (bBase && !aBase && ny > 0.25) {
    effInvB = 0;
  }
  const activeInvSum = effInvA + effInvB;
  if (activeInvSum <= 0) return true;

  // Rotational lever arms for yaw & pitch along the contact normal
  const rACrossY = rAz * nx - rAx * nz;
  const rBCrossY = rBz * nx - rBx * nz;
  const rAPitch = sideDotA * ny;
  const rBPitch = sideDotB * ny;
  const effInvMass =
    activeInvSum +
    (effInvA > 0 ? (rACrossY * rACrossY) / a.pitchInertia + (rAPitch * rAPitch) / a.pitchInertia : 0) +
    (effInvB > 0 ? (rBCrossY * rBCrossY) / b.pitchInertia + (rBPitch * rBPitch) / b.pitchInertia : 0);

  let jNormal = 0;
  if (velAlongNormal < 0) {
    // Solid wood clack on real impacts (> 0.45 m/s), zero bounce on slow resting contacts
    const effRest = velAlongNormal < -0.45 ? restitution : 0;
    jNormal = (-(1 + effRest) * velAlongNormal) / effInvMass;
    const ix = jNormal * nx;
    const iy = jNormal * ny;
    const iz = jNormal * nz;

    a.vx += ix * effInvA;
    a.vy += iy * effInvA;
    a.vz += iz * effInvA;
    b.vx -= ix * effInvB;
    b.vy -= iy * effInvB;
    b.vz -= iz * effInvB;

    // Preserve true rotational response on BOTH impacts AND off-center resting supports so
    // cantilevered logs tip naturally downward under gravity, while using a damped gain on slow
    // vertical contacts to prevent Gauss-Seidel seesaw oscillation across two-point bridges.
    const isSlowStack = isVerticalStack && velAlongNormal > -0.45;
    const dualDamp = isDualParallel && isSlowStack ? 0.40 : 1.0;
    const yawGain = (isSlowStack ? 0.20 : 0.65) * dualDamp;
    const pitchGain = (isSlowStack ? 0.34 : 0.58) * dualDamp;
    if (effInvA > 0) {
      const torqueAY = rAz * ix - rAx * iz;
      a.yawVel = clampVal(a.yawVel + (torqueAY / a.pitchInertia) * yawGain, -3.5, 3.5);
      a.pitchVel = clampVal(a.pitchVel - ((iy * sideDotA) / a.pitchInertia) * pitchGain, -3.2, 3.2);
    }
    if (effInvB > 0) {
      const torqueBY = rBz * (-ix) - rBx * (-iz);
      b.yawVel = clampVal(b.yawVel + (torqueBY / b.pitchInertia) * yawGain, -3.5, 3.5);
      b.pitchVel = clampVal(b.pitchVel + ((iy * sideDotB) / b.pitchInertia) * pitchGain, -3.2, 3.2);
    }
  }

  // Static vs dynamic rough-bark Coulomb friction (active whenever in contact, even at velAlongNormal >= 0!)
  const tx = rvx - velAlongNormal * nx;
  const ty = rvy - velAlongNormal * ny;
  const tz = rvz - velAlongNormal * nz;
  const slipSpeed = Math.hypot(tx, ty, tz);
  if (slipSpeed > 1e-4) {
    // Use real normal impulse on approach; small resting load estimate solely to cap static friction when sliding slowly
    const refNormalLoad =
      jNormal > 0
        ? jNormal
        : isVerticalStack
          ? Math.min(a.massKg, b.massKg) * PHYSICS_GRAVITY_MPS2 * (1 / 180) * Math.abs(ny)
          : 0;
    if (refNormalLoad > 0) {
      const tnx = tx / slipSpeed;
      const tny = ty / slipSpeed;
      const tnz = tz / slipSpeed;

      // True tangential effective mass including roll inertia
      const rACrossT = rAz * tnx - rAx * tnz;
      const rBCrossT = rBz * tnx - rBx * tnz;
      const rollArmAx = surfAy * tnz - surfAz * tny;
      const rollArmAy = surfAz * tnx - surfAx * tnz;
      const rollArmAz = surfAx * tny - surfAy * tnx;
      const rollAxisA = rollArmAx * epA.dirX + rollArmAy * epA.dirY + rollArmAz * epA.dirZ;
      const rollArmBx = surfBy * tnz - surfBz * tny;
      const rollArmBy = surfBz * tnx - surfBx * tnz;
      const rollArmBz = surfBx * tny - surfBy * tnx;
      const rollAxisB = rollArmBx * epB.dirX + rollArmBy * epB.dirY + rollArmBz * epB.dirZ;

      const effInvTang =
        activeInvSum +
        (effInvA > 0 ? (rACrossT * rACrossT) / a.pitchInertia + (rollAxisA * rollAxisA) / a.rollInertia : 0) +
        (effInvB > 0 ? (rBCrossT * rBCrossT) / b.pitchInertia + (rollAxisB * rollAxisB) / b.rollInertia : 0);

      let jt = -slipSpeed / effInvTang;
      // Distinct static bark friction (slow settling) vs dynamic sliding friction
      const isStatic = slipSpeed < 0.14;
      const mu = isStatic ? Math.max(0.88, friction) : friction;
      const maxJt = refNormalLoad * mu;
      if (Math.abs(jt) > maxJt) jt = Math.sign(jt) * maxJt;

      const fx = jt * tnx;
      const fy = jt * tny;
      const fz = jt * tnz;
      a.vx += fx * effInvA;
      a.vy += fy * effInvA;
      a.vz += fz * effInvA;
      b.vx -= fx * effInvB;
      b.vy -= fy * effInvB;
      b.vz -= fz * effInvB;

      // Right-hand-rule roll torque from tangential bark friction
      const rollGain = isVerticalStack && isStatic ? 0.35 : 0.65;
      if (effInvA > 0) {
        const tauX = surfAy * fz - surfAz * fy;
        const tauY = surfAz * fx - surfAx * fz;
        const tauZ = surfAx * fy - surfAy * fx;
        const rollTau = tauX * epA.dirX + tauY * epA.dirY + tauZ * epA.dirZ;
        a.rollVel = clampVal(a.rollVel + (rollTau / a.rollInertia) * rollGain, -8.0, 8.0);
      }
      if (effInvB > 0) {
        const tauX = surfBy * (-fz) - surfBz * (-fy);
        const tauY = surfBz * (-fx) - surfBx * (-fz);
        const tauZ = surfBx * (-fy) - surfBy * (-fx);
        const rollTau = tauX * epB.dirX + tauY * epB.dirY + tauZ * epB.dirZ;
        b.rollVel = clampVal(b.rollVel + (rollTau / b.rollInertia) * rollGain, -8.0, 8.0);
      }
    }
  }

  return true;
}

/**
 * Resolves exact curved/tapered capsule contact between two dynamic physical logs.
 *   - Uses 2-segment cached spine polylines when either trunk is visibly bowed or flared
 *   - Resolves dual-end tapered contacts on nearly parallel logs so neither butt ends sink nor tip ends float
 *   - Emits optional `PhysicsDebugContact` records when the dev overlay is active (zero overhead otherwise)
 */
export function resolveLogLogCollision(
  a: PhysicalLogBody,
  b: PhysicalLogBody,
  restitution = 0.18,
  friction = 0.60,
  debugContacts?: PhysicsDebugContact[],
): boolean {
  if (a.sleeping && b.sleeping) return false;

  // Fast bounding-sphere early out (with cheap axis reject before squaring)
  const dx0 = a.data.x - b.data.x;
  const dy0 = a.data.y - b.data.y;
  const dz0 = a.data.z - b.data.z;
  const boundSum = a.segLen * 0.55 + a.avgRadius + b.segLen * 0.55 + b.avgRadius + 0.12;
  if (dy0 > boundSum || dy0 < -boundSum) return false;
  if (dx0 * dx0 + dy0 * dy0 + dz0 * dz0 > boundSum * boundSum) return false;

  const epA = getLogWorldEndpoints(a);
  const epB = getLogWorldEndpoints(b);

  // Fast tight capsule AABB reject (eliminates ~85% of expensive 2×2 segment tests in dense piles)
  const rMaxA = Math.max(epA.radiusA, epA.radiusB, a._epRadiusM);
  const rMaxB = Math.max(epB.radiusA, epB.radiusB, b._epRadiusM);
  const rMaxSum = rMaxA + rMaxB;
  const aMinX = Math.min(epA.ax, epA.bx, a._epMidX) - rMaxSum;
  const aMaxX = Math.max(epA.ax, epA.bx, a._epMidX) + rMaxSum;
  const bMinX = Math.min(epB.ax, epB.bx, b._epMidX);
  const bMaxX = Math.max(epB.ax, epB.bx, b._epMidX);
  if (aMaxX < bMinX || aMinX > bMaxX) return false;
  const aMinY = Math.min(epA.ay, epA.by, a._epMidY) - rMaxSum;
  const aMaxY = Math.max(epA.ay, epA.by, a._epMidY) + rMaxSum;
  const bMinY = Math.min(epB.ay, epB.by, b._epMidY);
  const bMaxY = Math.max(epB.ay, epB.by, b._epMidY);
  if (aMaxY < bMinY || aMinY > bMaxY) return false;
  const aMinZ = Math.min(epA.az, epA.bz, a._epMidZ) - rMaxSum;
  const aMaxZ = Math.max(epA.az, epA.bz, a._epMidZ) + rMaxSum;
  const bMinZ = Math.min(epB.az, epB.bz, b._epMidZ);
  const bMaxZ = Math.max(epB.az, epB.bz, b._epMidZ);
  if (aMaxZ < bMinZ || aMinZ > bMaxZ) return false;

  const axisDot = epA.dirX * epB.dirX + epA.dirY * epB.dirY + epA.dirZ * epB.dirZ;

  // 1) Genuinely parallel logs (within ~15°) with meaningful overlap: resolve TWO tapered contact
  // points near each end of the shared overlap span so neither butt ends sink nor tip ends float,
  // while keeping parallel stacks level and twist-free without inflating collision radii.
  // Slightly angled / V-shaped logs fall through to exact 2-segment closest-point resolution so
  // intersecting butts, tips, or mid-spans can never slip between the two sampled points.
  let parallelHit = false;
  if (Math.abs(axisDot) > 0.965 && a.segLen > 0.15 && b.segLen > 0.15) {
    const abx = epB.ax - epA.ax;
    const aby = epB.ay - epA.ay;
    const abz = epB.az - epA.az;
    const bbx = epB.bx - epA.ax;
    const bby = epB.by - epA.ay;
    const bbz = epB.bz - epA.az;
    const chordA = Math.hypot(epA.bx - epA.ax, epA.by - epA.ay, epA.bz - epA.az) || a.segLen;
    const chordB = Math.hypot(epB.bx - epB.ax, epB.by - epB.ay, epB.bz - epB.az) || b.segLen;
    const uB0 = (abx * epA.dirX + aby * epA.dirY + abz * epA.dirZ) / chordA;
    const uB1 = (bbx * epA.dirX + bby * epA.dirY + bbz * epA.dirZ) / chordA;
    const loU = Math.max(0, Math.min(uB0, uB1));
    const hiU = Math.min(1, Math.max(uB0, uB1));
    const span = hiU - loU;
    if (span * chordA >= 0.25) {
      const inset = span * 0.04;
      const u1 = loU + inset;
      const u2 = hiU - inset;
      for (let k = 0; k < 2; k++) {
        const uA = k === 0 ? u1 : u2;
        sampleCachedLogPointOut(epA, a._epMidX, a._epMidY, a._epMidZ, a._epIsBent, uA, _ptScratchA);
        const uB = clampVal(
          ((_ptScratchA.x - epB.ax) * epB.dirX + (_ptScratchA.y - epB.ay) * epB.dirY + (_ptScratchA.z - epB.az) * epB.dirZ) / chordB,
          0,
          1,
        );
        sampleCachedLogPointOut(epB, b._epMidX, b._epMidY, b._epMidZ, b._epIsBent, uB, _ptScratchB);
        const rA = sampleCachedLogRadius(epA.radiusA, a._epRadiusM, epA.radiusB, a._epIsBent, uA);
        const rB = sampleCachedLogRadius(epB.radiusA, b._epRadiusM, epB.radiusB, b._epIsBent, uB);
        const mdx = _ptScratchA.x - _ptScratchB.x;
        const mdy = _ptScratchA.y - _ptScratchB.y;
        const mdz = _ptScratchA.z - _ptScratchB.z;
        const dSq = mdx * mdx + mdy * mdy + mdz * mdz;
        if (dSq >= (rA + rB) * (rA + rB)) continue;
        if (
          resolveSingleLogContact(
            a, b, epA, epB,
            _ptScratchA.x, _ptScratchA.y, _ptScratchA.z,
            _ptScratchB.x, _ptScratchB.y, _ptScratchB.z,
            rA, rB, dSq,
            restitution, friction,
            true,
            debugContacts,
          )
        ) {
          parallelHit = true;
        }
      }
      // For nearly-collinear straight logs with dual hits we're done; if either log is bent or
      // slightly angled (or one missed), also check exact segment closest points so no mid-span
      // bow or protruding butt/tip can ever clip past the two sample positions.
      if (parallelHit && Math.abs(axisDot) > 0.994 && !a._epIsBent && !b._epIsBent) {
        return true;
      }
    }
  }

  // 2) General crossing / angled / short-overlap contact:
  // If either trunk is bowed/curved, test its 2-segment spine polyline so contact follows the real mesh!
  let bestPx = 0;
  let bestPy = 0;
  let bestPz = 0;
  let bestQx = 0;
  let bestQy = 0;
  let bestQz = 0;
  let bestRa = 0;
  let bestRb = 0;
  let bestDistSq = Infinity;
  let bestPen = -Infinity;

  const segCountA = a._epIsBent ? 2 : 1;
  const segCountB = b._epIsBent ? 2 : 1;
  const segOut = _segClosestOut;

  for (let sa = 0; sa < segCountA; sa++) {
    const a0x = sa === 0 ? epA.ax : a._epMidX;
    const a0y = sa === 0 ? epA.ay : a._epMidY;
    const a0z = sa === 0 ? epA.az : a._epMidZ;
    const a1x = segCountA === 1 || sa === 1 ? epA.bx : a._epMidX;
    const a1y = segCountA === 1 || sa === 1 ? epA.by : a._epMidY;
    const a1z = segCountA === 1 || sa === 1 ? epA.bz : a._epMidZ;
    const rA0 = sa === 0 ? epA.radiusA : a._epRadiusM;
    const rA1 = segCountA === 1 || sa === 1 ? epA.radiusB : a._epRadiusM;
    const maxRA = rA0 > rA1 ? rA0 : rA1;

    for (let sb = 0; sb < segCountB; sb++) {
      const b0x = sb === 0 ? epB.ax : b._epMidX;
      const b0y = sb === 0 ? epB.ay : b._epMidY;
      const b0z = sb === 0 ? epB.az : b._epMidZ;
      const b1x = segCountB === 1 || sb === 1 ? epB.bx : b._epMidX;
      const b1y = segCountB === 1 || sb === 1 ? epB.by : b._epMidY;
      const b1z = segCountB === 1 || sb === 1 ? epB.bz : b._epMidZ;
      const rB0 = sb === 0 ? epB.radiusA : b._epRadiusM;
      const rB1 = segCountB === 1 || sb === 1 ? epB.radiusB : b._epRadiusM;
      const maxR = maxRA + (rB0 > rB1 ? rB0 : rB1);

      closestPointsBetweenSegmentsOut(a0x, a0y, a0z, a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, segOut);
      if (segOut.distSq >= maxR * maxR) continue;
      const rA = rA0 + (rA1 - rA0) * segOut.s;
      const rB = rB0 + (rB1 - rB0) * segOut.t;
      const minR = rA + rB;
      if (segOut.distSq >= minR * minR) continue;
      const pen = minR - Math.sqrt(segOut.distSq);
      if (pen > bestPen) {
        bestPen = pen;
        bestDistSq = segOut.distSq;
        bestPx = segOut.px;
        bestPy = segOut.py;
        bestPz = segOut.pz;
        bestQx = segOut.qx;
        bestQy = segOut.qy;
        bestQz = segOut.qz;
        bestRa = rA;
        bestRb = rB;
      }
    }
  }

  if (bestPen <= 0) return parallelHit;
  const closestHit = resolveSingleLogContact(
    a, b, epA, epB,
    bestPx, bestPy, bestPz,
    bestQx, bestQy, bestQz,
    bestRa, bestRb, bestDistSq,
    restitution, friction,
    false,
    debugContacts,
  );
  return parallelHit || closestHit;
}

/** Keeps a log strictly at or above terrain after solver iterations so multi-log contacts never push logs underground. */
export function clampLogAboveTerrain(
  body: PhysicalLogBody,
  heightAt: (wx: number, wz: number) => number | null,
): void {
  if (body.sleeping) return;
  const ep = getLogWorldEndpoints(body);
  const gA = heightAt(ep.ax, ep.az);
  const gC = heightAt(body.data.x, body.data.z);
  const gB = heightAt(ep.bx, ep.bz);
  const penA = gA !== null ? (gA + ep.radiusA) - ep.ay : -1;
  const penC = gC !== null ? (gC + body.avgRadius) - body.data.y : -1;
  const penB = gB !== null ? (gB + ep.radiusB) - ep.by : -1;
  const maxPen = Math.max(penA, penC, penB);
  if (maxPen > 0) {
    body.data.y += maxPen;
    body.grounded = true;
    if (body.vy < 0) body.vy = 0;
  }
}

export interface DropSurfaceHit {
  y: number;
  isWater: boolean;
}

/** Minimal segment capsule used when projecting a carried log's landing shadow onto other logs. */
export interface DropLogSurface {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  radius: number;
}

/**
 * Projects a single world point `(wx, wz)` straight downward from `maxY` against terrain, water,
 * dynamic/procedural logs, standing stumps/rocks, placed log stools, and campfires so the carried-log
 * drop shadow lands on the exact first surface underneath.
 */
export function projectPointOntoDropSurface(
  wx: number,
  wz: number,
  maxY: number,
  heightAt: (x: number, z: number) => number | null,
  waterSurfaceAt?: (x: number, z: number) => number | null,
  obstacles?: ReadonlyArray<PhysicsCylinderObstacle>,
  logSurfaces?: ReadonlyArray<DropLogSurface>,
): DropSurfaceHit {
  let bestY = heightAt(wx, wz) ?? -1e6;
  let isWater = false;

  if (waterSurfaceAt) {
    const wy = waterSurfaceAt(wx, wz);
    if (wy !== null && wy > bestY && wy <= maxY + 0.05) {
      bestY = wy;
      isWater = true;
    }
  }

  if (obstacles) {
    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i];
      const topY = ob.baseY + ob.height;
      if (topY > maxY + 0.05) continue;
      if (topY < bestY || (!isWater && topY === bestY)) continue;
      const dx = wx - ob.x;
      const dz = wz - ob.z;
      if (dx * dx + dz * dz <= ob.radius * ob.radius) {
        bestY = topY;
        isWater = false;
      }
    }
  }

  if (logSurfaces) {
    for (let i = 0; i < logSurfaces.length; i++) {
      const ls = logSurfaces[i];
      const vx = ls.bx - ls.ax;
      const vz = ls.bz - ls.az;
      const lenSq = vx * vx + vz * vz;
      const t = lenSq > 1e-6 ? clampVal(((wx - ls.ax) * vx + (wz - ls.az) * vz) / lenSq, 0, 1) : 0.5;
      const cx = ls.ax + vx * t;
      const cz = ls.az + vz * t;
      const dx = wx - cx;
      const dz = wz - cz;
      const dSq = dx * dx + dz * dz;
      const rSq = ls.radius * ls.radius;
      if (dSq >= rSq) continue;
      const cy = ls.ay + (ls.by - ls.ay) * t;
      const topY = cy + Math.sqrt(rSq - dSq);
      if (topY <= maxY + 0.05 && (topY > bestY || (isWater && topY >= bestY - 0.002))) {
        bestY = topY;
        isWater = false;
      }
    }
  }

  if (bestY < -1e5) bestY = maxY - 1.0;
  return { y: bestY, isWater };
}

/** Prevents physical logs from clipping through standing tree trunks and placed log stools. */
export function resolveLogTreeCollision(
  body: PhysicalLogBody,
  tree: PhysicsCylinderObstacle,
  restitution = 0.18,
): boolean {
  if (body.sleeping) return false;
  const dx0 = body.data.x - tree.x;
  const dz0 = body.data.z - tree.z;
  const bound = body.segLen * 0.55 + body.avgRadius + tree.radius + 0.1;
  if (dx0 * dx0 + dz0 * dz0 > bound * bound) return false;

  const ep = getLogWorldEndpoints(body);
  const topY = tree.baseY + tree.height;
  if (Math.min(ep.ay, ep.by) - ep.maxRadius > topY + 0.02) return false;
  if (Math.max(ep.ay, ep.by) + ep.maxRadius < tree.baseY - 0.02) return false;

  const cp = closestPointsBetweenSegments(
    ep.ax, ep.ay, ep.az, ep.bx, ep.by, ep.bz,
    tree.x, tree.baseY, tree.z, tree.x, topY, tree.z,
  );
  const rLog = ep.radiusA + (ep.radiusB - ep.radiusA) * cp.s;
  const minDist = rLog + tree.radius;
  const dx = cp.px - cp.qx;
  const dz = cp.pz - cp.qz;
  const horizDistSq = dx * dx + dz * dz;

  // Flat-top contact on short obstacles (e.g. log stools): rest on top with idempotent friction
  if (cp.py >= topY - 0.04 && cp.py < topY + rLog && horizDistSq < (tree.radius + rLog * 0.45) ** 2) {
    const topPen = (topY + rLog) - cp.py;
    if (topPen > 0) {
      body.data.y += topPen;
      if (body.vy < 0) {
        const jn = -body.vy;
        body.vy = body.vy < -0.9 ? -body.vy * Math.min(0.14, restitution) : 0;
        // Idempotent Coulomb friction scaled by the actual normal impulse (never wipes vx across iterations!)
        const hSpd = Math.hypot(body.vx, body.vz);
        if (hSpd > 1e-4) {
          const frictionDelta = Math.min(hSpd, jn * 0.72);
          const scale = (hSpd - frictionDelta) / hSpd;
          body.vx *= scale;
          body.vz *= scale;
        }
      }
      body.grounded = true;
      recordSupportContact(body, ep, cp.px - body.data.x, cp.py - body.data.y, cp.pz - body.data.z);
      return true;
    }
  }

  if (horizDistSq >= minDist * minDist) return false;

  const dist = Math.sqrt(horizDistSq);
  const nx = dist > 1e-4 ? dx / dist : 1;
  const nz = dist > 1e-4 ? dz / dist : 0;
  const pen = minDist - dist;

  body.data.x += nx * pen;
  body.data.z += nz * pen;

  const vn = body.vx * nx + body.vz * nz;
  if (vn < 0) {
    const rAx = cp.px - body.data.x;
    const rAz = cp.pz - body.data.z;
    const rCrossY = rAz * nx - rAx * nz;
    const effInv = body.invMass + (rCrossY * rCrossY) / body.pitchInertia;
    const effRest = vn < -0.45 ? restitution : 0;
    const j = (-(1 + effRest) * vn) / effInv;
    body.vx += nx * j * body.invMass;
    body.vz += nz * j * body.invMass;
    // Deflect yaw realistically around the pivot point against the trunk/stool
    const torqueY = rAz * (nx * j) - rAx * (nz * j);
    body.yawVel = clampVal(body.yawVel + torqueY / body.pitchInertia, -4.5, 4.5);
  }
  return true;
}

/**
 * Physically pushes a ground log when the player walks into it using mass-weighted
 * impulse response, lever-arm yaw torque, rolling torque, and ground friction resistance.
 *
 * Expects `playerFeetY` (NOT eye height!) and frame `dt` so push strength is smooth,
 * frame-rate independent, proportional to walking/running speed, and never launches logs upward.
 */
export function applyPlayerPushToLog(
  body: PhysicalLogBody,
  playerX: number,
  playerFeetY: number,
  playerZ: number,
  playerVx: number,
  playerVz: number,
  playerRadius = 0.42,
  dt = 1 / 60,
): boolean {
  const playerSpd = Math.hypot(playerVx, playerVz);
  if (playerSpd < 0.12 || dt <= 0) return false;

  const ep = getLogWorldEndpoints(body);
  const logMinY = Math.min(ep.ay, ep.by) - ep.maxRadius;
  const logMaxY = Math.max(ep.ay, ep.by) + ep.maxRadius;
  // Player vertical body span: feet to ~1.7m head height
  if (playerFeetY > logMaxY - 0.06 || playerFeetY + 1.7 < logMinY) {
    return false;
  }

  const cp = closestPointsBetweenSegments(
    ep.ax, ep.ay, ep.az, ep.bx, ep.by, ep.bz,
    playerX, playerFeetY, playerZ, playerX, playerFeetY + 1.6, playerZ,
  );
  const rLog = ep.radiusA + (ep.radiusB - ep.radiusA) * cp.s;
  // Small skin margin (0.09m) keeps contact pushing responsive right after player capsule block
  const contactSkinM = 0.09;
  const minDist = rLog + playerRadius + contactSkinM;
  const dx = cp.px - cp.qx;
  const dz = cp.pz - cp.qz;
  const distSq = dx * dx + dz * dz;
  if (distSq >= minDist * minDist) return false;

  const dist = Math.sqrt(distSq);
  const nx = dist > 1e-4 ? dx / dist : playerVx / playerSpd;
  const nz = dist > 1e-4 ? dz / dist : playerVz / playerSpd;
  // Positive when player is moving INTO the log along (nx, nz)
  const vInto = playerVx * nx + playerVz * nz;
  if (vInto <= 0.05) return false;

  // Decompose push relative to the log's horizontal axis (easier to roll sideways than drag endways)
  const axLenXZ = Math.hypot(ep.dirX, ep.dirZ) || 1;
  const axisX = ep.dirX / axLenXZ;
  const axisZ = ep.dirZ / axLenXZ;
  const sideX = axisZ;
  const sideZ = -axisX;

  const alignSide = Math.abs(nx * sideX + nz * sideZ);
  const alignAxial = Math.abs(nx * axisX + nz * axisZ);
  // Effective ground resistance: sideways rolls against rolling friction; endways slides against sliding friction
  const effMu = alignSide * 0.16 + alignAxial * 0.88;

  // Player mass (~80 kg) + realistic sustained human push force cap (~380 N walking, ~620 N running)
  const playerMass = 80;
  const speedScale = clampVal(playerSpd / 4.2, 0.25, 1.5);
  const maxPushForceN = 400 * speedScale;
  const frictionForceN = effMu * body.massKg * PHYSICS_GRAVITY_MPS2;

  // Effective rotational mass for off-center yaw pushing
  const rAx = cp.px - body.data.x;
  const rAz = cp.pz - body.data.z;
  const rCrossY = rAz * nx - rAx * nz;
  const effInvLog = body.invMass + (rCrossY * rCrossY) / body.pitchInertia;

  // Very heavy logs resist walking pushes strongly; running or pushing lighter/medium logs moves them smoothly
  let netForceN = maxPushForceN - frictionForceN * 0.85;
  if (netForceN <= 0) {
    // Allow tiny perceptible budge only when hitting a heavy log at a brisk jog/sprint
    if (vInto > 2.2 && body.massKg < 420) {
      netForceN = maxPushForceN * 0.16;
    } else {
      return false;
    }
  }

  // Smooth impulse limited by player-log momentum transfer (log never exceeds player push speed!)
  const maxDvFromForce = netForceN * effInvLog * dt;
  const momentumCapDv = vInto * (playerMass / (playerMass + body.massKg * 1.25));
  const currentAlongN = body.vx * nx + body.vz * nz;
  const targetGap = Math.max(0, vInto * 0.92 - currentAlongN);
  const dv = Math.min(2.8, targetGap, Math.max(maxDvFromForce, momentumCapDv * dt * 8.0));
  if (dv < 0.008) return false;

  wakeLogBody(body);
  // Purely horizontal impulse — player pushing can never launch logs into the air!
  const j = dv / effInvLog;
  const ix = j * nx;
  const iz = j * nz;
  body.vx += ix * body.invMass;
  body.vz += iz * body.invMass;

  // Off-center push induces realistic yaw rotation around center of mass
  const torqueY = rAz * ix - rAx * iz;
  body.yawVel = clampVal(body.yawVel + (torqueY / body.pitchInertia) * 0.85, -3.5, 3.5);

  // Sideways push rolls the log naturally using exact right-hand-rule roll coupling
  const dvLat = (ix * sideX + iz * sideZ) * body.invMass;
  body.rollVel = clampVal(
    body.rollVel - (dvLat / Math.max(0.06, body.avgRadius)) * 0.85,
    -9.0,
    9.0,
  );
  return true;
}

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Integrates one physical log body for a fixed substep `dt`:
 *   - Real gravity, terrain contact at ends + center, slope rolling torque
 *   - Realistic rolling resistance & anisotropic sliding friction (easier to roll sideways than drag endways!)
 *   - Water buoyancy & hydrodynamic drag
 *   - Smooth torque-based roll coupling & natural settling without premature air-braking
 */
export function stepPhysicalLogBody(
  body: PhysicalLogBody,
  dt: number,
  heightAt: (wx: number, wz: number) => number | null,
  waterSurfaceAt?: (wx: number, wz: number) => number | null,
): void {
  if (body.sleeping || dt <= 0) return;

  const wasSupportedOnLog = body.supportedOnLog;
  // Determine whether the log's center of mass was actually balanced over its support contacts
  // (either straddling both sides of COM, or sitting directly on top of a centered support).
  const directBalanced =
    wasSupportedOnLog && body.supportSpanMin <= 0.14 && body.supportSpanMax >= -0.14;
  // Hold balance across tiny alternating butt/tip contacts on tapered cradled logs when nearly motionless,
  // while cantilevered logs (which have meaningful pitch velocity/tilt) NEVER trigger this grace timer.
  if (directBalanced) {
    body.balanceHoldTimer = 0.08;
  } else if (
    wasSupportedOnLog &&
    body.balanceHoldTimer > 0 &&
    Math.abs(body.pitchVel) < 0.06 &&
    Math.hypot(body.vx, body.vz) < 0.06
  ) {
    body.balanceHoldTimer = Math.max(0, body.balanceHoldTimer - dt);
  } else {
    body.balanceHoldTimer = 0;
  }
  const wasPitchBalanced = directBalanced || body.balanceHoldTimer > 0;
  body.supportedOnLog = false;
  body.supportedCount = 0;
  body.supportSpanMin = Infinity;
  body.supportSpanMax = -Infinity;
  body.supportSideMin = Infinity;
  body.supportSideMax = -Infinity;

  // 1) Record pre-gravity vertical velocity so logs supported only by other logs can measure
  // true resting speed before the collision solver cancels this substep's gravity impulse.
  const preGravityVy = body.vy;
  body.vy -= PHYSICS_GRAVITY_MPS2 * dt;

  // 2) Water buoyancy & hydrodynamic drag (all wood densities < 1000 kg/m³ float!)
  const waterY = waterSurfaceAt ? waterSurfaceAt(body.data.x, body.data.z) : null;
  const density = ITEM_DENSITY_KG_M3[body.data.woodItem as WoodItemId] ?? 650;
  const submergeBottom = body.data.y - body.avgRadius;
  const submergeDepth = waterY !== null ? clampVal(waterY - submergeBottom, 0, body.avgRadius * 2.2) : 0;
  body.inWater = submergeDepth > 0.01;
  if (body.inWater) {
    const subFrac = clampVal(submergeDepth / Math.max(0.12, body.avgRadius * 2), 0, 1);
    const buoyAccel = PHYSICS_GRAVITY_MPS2 * (WATER_DENSITY_KG_M3 / density) * subFrac;
    body.vy += buoyAccel * dt;
    const linDrag = Math.exp(-3.4 * subFrac * dt);
    const angDrag = Math.exp(-4.2 * subFrac * dt);
    body.vx *= linDrag;
    body.vy *= Math.exp(-2.8 * subFrac * dt);
    body.vz *= linDrag;
    body.rollVel *= angDrag;
    body.pitchVel *= angDrag;
    body.yawVel *= angDrag;
  } else if (wasPitchBalanced && Math.hypot(body.vx, body.vz) < 0.30) {
    // Mild rough-bark settling dissipation ONLY when balanced & slow (never glues or stops unbalanced tipping!)
    const barkLin = Math.exp(-0.9 * dt);
    const barkAng = Math.exp(-1.5 * dt);
    body.vx *= barkLin;
    body.vz *= barkLin;
    body.rollVel *= barkAng;
    body.pitchVel *= barkAng;
    body.yawVel *= barkAng;
  } else {
    // Subtle realistic air drag so logs keep their full momentum until contact occurs
    const airDamp = Math.exp(-0.08 * dt);
    body.vx *= airDamp;
    body.vy *= airDamp;
    body.vz *= airDamp;
    body.rollVel *= Math.exp(-0.12 * dt);
    body.pitchVel *= Math.exp(-0.20 * dt);
    body.yawVel *= Math.exp(-0.20 * dt);
    // Gentle idempotent angular decay once per substep on slowly supported logs (eliminates seesaw chatter
    // on two-point bridges without stalling gravity tipping or depending on solver iteration count!)
    if (wasSupportedOnLog && Math.abs(body.pitchVel) < 0.22) {
      body.pitchVel *= Math.exp(-2.8 * dt);
    }
  }

  // 3) Integrate linear & angular motion
  body.data.x += body.vx * dt;
  body.data.y += body.vy * dt;
  body.data.z += body.vz * dt;
  body.data.roll += body.rollVel * dt;
  body.data.pitch += body.pitchVel * dt;
  body.data.yaw += body.yawVel * dt;

  // Keep Euler angles tidy
  body.data.pitch = clampVal(body.data.pitch, -1.18, 1.18);
  while (body.data.yaw > Math.PI) body.data.yaw -= Math.PI * 2;
  while (body.data.yaw < -Math.PI) body.data.yaw += Math.PI * 2;
  while (body.data.roll > Math.PI) body.data.roll -= Math.PI * 2;
  while (body.data.roll < -Math.PI) body.data.roll += Math.PI * 2;

  // 4) Terrain collision & slope-fit contact at A, Mid, B
  const ep = getLogWorldEndpoints(body);
  const sampleEps = Math.max(0.32, Math.min(0.85, body.avgRadius * 2.2));
  const tnA = sampleTerrainNormalOut(ep.ax, ep.az, heightAt, ep.ay - ep.radiusA, sampleEps, _tnScratchA);
  const tnC = sampleTerrainNormalOut(body.data.x, body.data.z, heightAt, body.data.y - body.avgRadius, sampleEps, _tnScratchC);
  const tnB = sampleTerrainNormalOut(ep.bx, ep.bz, heightAt, ep.by - ep.radiusB, sampleEps, _tnScratchB);

  // Exact zero-sink ground contact so terrain, log-log, and log-stool contacts stay 100% gapless
  const penA = (tnA.y + ep.radiusA) - ep.ay;
  const penC = (tnC.y + body.avgRadius) - body.data.y;
  const penB = (tnB.y + ep.radiusB) - ep.by;

  const maxPen = Math.max(penA, penC, penB);
  if (maxPen > 0) {
    body.grounded = true;
    body.data.y += maxPen;

    // Average terrain normal across touching points
    let nx = 0;
    let ny = 0;
    let nz = 0;
    if (penA > -0.04) { nx += tnA.nx; ny += tnA.ny; nz += tnA.nz; }
    if (penC > -0.04) { nx += tnC.nx; ny += tnC.ny; nz += tnC.nz; }
    if (penB > -0.04) { nx += tnB.nx; ny += tnB.ny; nz += tnB.nz; }
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    // Solid wood-on-earth normal bounce (heavier logs damp slightly more than light cut pieces)
    const vn = body.vx * nx + body.vy * ny + body.vz * nz;
    if (vn < 0) {
      const massBounceScale = clampVal(1.0 - Math.log10(Math.max(10, body.massKg) / 10) * 0.22, 0.55, 1.0);
      const restitution = vn < -0.75 ? 0.20 * massBounceScale : 0.0;
      const dvN = -(1 + restitution) * vn;
      body.vx += nx * dvN;
      body.vy += ny * dvN;
      body.vz += nz * dvN;
    }

    // Slope gravity pitch alignment: if one end is in the air above ground, pivot naturally onto the slope!
    const targetPitch = clampVal(-Math.atan2(tnB.y - tnA.y, Math.max(0.25, body.segLen)), -0.85, 0.85);
    const pitchDiff = targetPitch - body.data.pitch;
    const bothEndsTouch = penA > -0.02 && penB > -0.02;
    const pitchTorqueGain = bothEndsTouch ? 18.0 : 12.0;
    body.pitchVel += pitchDiff * pitchTorqueGain * dt;
    body.pitchVel *= Math.exp(-(bothEndsTouch ? 8.5 : 4.5) * dt);
    body.yawVel *= Math.exp(-3.4 * dt);

    // Orthonormal horizontal basis aligned with the log's longitudinal axis
    const axLenXZ = Math.hypot(ep.dirX, ep.dirZ) || 1;
    const axisX = ep.dirX / axLenXZ;
    const axisZ = ep.dirZ / axLenXZ;
    const sideX = axisZ;
    const sideZ = -axisX;

    // Downhill slope acceleration decomposed into roll (sideways) & axial (lengthwise) axes
    const slopeAccelX = PHYSICS_GRAVITY_MPS2 * nx;
    const slopeAccelZ = PHYSICS_GRAVITY_MPS2 * nz;

    const lateralSlopeA = slopeAccelX * sideX + slopeAccelZ * sideZ;
    const axialSlopeA = slopeAccelX * axisX + slopeAccelZ * axisZ;

    const vLat = body.vx * sideX + body.vz * sideZ;
    const vAx = body.vx * axisX + body.vz * axisZ;

    // Bark-on-forest-floor friction: holds gentle ~6° slopes naturally, rolls freely when pushed or on steeper hillsides
    const rollingMu = Math.max(0.145, Math.min(0.20, 0.16 + (body.avgRadius < 0.15 ? 0.03 : 0)));
    const slidingMu = 0.86;
    const normalG = Math.max(0.1, PHYSICS_GRAVITY_MPS2 * ny);

    let nextVLat = vLat;
    if (Math.abs(lateralSlopeA) > rollingMu * normalG) {
      const netRollA = lateralSlopeA - Math.sign(lateralSlopeA) * rollingMu * normalG;
      nextVLat += netRollA * (2 / 3) * dt;
    } else if (Math.abs(vLat) > 0.004) {
      // Progressive rolling resistance (no abrupt slam-braking at normal rolling speeds!)
      const stopBias = Math.abs(vLat) < 0.25 ? 0.05 : 0.0;
      const decel = (rollingMu + stopBias) * normalG * dt;
      if (Math.abs(vLat) <= decel) nextVLat = 0;
      else nextVLat -= Math.sign(vLat) * decel;
    } else {
      nextVLat = 0;
    }

    let nextVAx = vAx;
    if (Math.abs(axialSlopeA) > slidingMu * normalG) {
      const netSlideA = axialSlopeA - Math.sign(axialSlopeA) * slidingMu * normalG;
      nextVAx += netSlideA * dt;
    } else if (Math.abs(vAx) > 0.004) {
      const decel = slidingMu * normalG * dt;
      if (Math.abs(vAx) <= decel) nextVAx = 0;
      else nextVAx -= Math.sign(vAx) * decel;
    } else {
      nextVAx = 0;
    }

    // Smooth spin-vs-ground traction coupling (like a real log catching dirt without snapping spin!)
    const rEff = Math.max(0.055, body.avgRadius);
    const contactSlip = nextVLat + body.rollVel * rEff;
    if (Math.abs(contactSlip) > 0.015) {
      const grip = Math.min(1, dt * 10.0);
      nextVLat -= contactSlip * grip * 0.28;
      body.rollVel -= (contactSlip / rEff) * grip * 0.72;
    }

    body.vx = sideX * nextVLat + axisX * nextVAx;
    body.vz = sideZ * nextVLat + axisZ * nextVAx;

    // Keep downward velocity aligned to the terrain slope plane without clamping real upward bounces
    const slopeVy = -(nx * body.vx + nz * body.vz) / Math.max(0.25, ny);
    if (body.vy < slopeVy) {
      body.vy = slopeVy;
    }

    // Smoothly pull roll velocity toward no-slip ground rolling when grounded at low slip
    const targetRoll = -nextVLat / rEff;
    body.rollVel += (targetRoll - body.rollVel) * Math.min(1, dt * 14.0);

    // Subtle organic yaw drift when rolling fast over uneven terrain slopes (heavy logs track truer)
    if (Math.abs(nextVLat) > 0.45) {
      const slopeDiff = tnB.y - tnA.y;
      const lighterFactor = clampVal(60 / Math.max(12, body.massKg), 0.15, 1.0);
      body.yawVel += slopeDiff * nextVLat * 0.16 * lighterFactor * dt;
    }

    if (Math.abs(pitchDiff) < 0.025 && Math.abs(body.pitchVel) < 0.18) {
      body.data.pitch = targetPitch;
      body.pitchVel = 0;
    }
  } else {
    body.grounded = false;
  }

  // 5) Sleep detection once resting stably & balanced on terrain OR stacked cleanly on other logs/stools
  const sleepVy = wasPitchBalanced && !body.grounded ? preGravityVy : body.vy;
  const linSpd = Math.hypot(body.vx, sleepVy, body.vz);
  const angSpd = Math.abs(body.rollVel) + Math.abs(body.pitchVel) + Math.abs(body.yawVel);
  const hasSupport = body.grounded || wasPitchBalanced || body.inWater;
  const linThresh = wasPitchBalanced ? 0.065 : 0.055;
  const angThresh = wasPitchBalanced ? 0.14 : 0.11;
  const resting = hasSupport && linSpd < linThresh && angSpd < angThresh;
  if (resting && !body.inWater) {
    body.sleepTimer += dt;
    const sleepDelay = wasPitchBalanced ? 0.36 : 0.28;
    if (body.sleepTimer >= sleepDelay) {
      body.vx = 0;
      body.vy = 0;
      body.vz = 0;
      body.rollVel = 0;
      body.pitchVel = 0;
      body.yawVel = 0;
      body.sleeping = true;
    }
  } else {
    body.sleepTimer = 0;
  }
}

/** Mutable rigid-body state for every pooled dropped item (logs, sticks, stones). */
export interface DroppedItemBody {
  active: boolean;
  woodItem: DropItemId;
  x: number;
  y: number;
  z: number;
  groundY: number;
  vx: number;
  vy: number;
  vz: number;
  /** Roll angular velocity around local X axis (for horizontal cylinder wood logs). */
  wx: number;
  /** Yaw angular velocity around vertical axis. */
  wy: number;
  /** Tumble angular velocity around local Z axis. */
  wz: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  spec: DroppedItemPhysicsSpec;
  grounded: boolean;
  inWater: boolean;
  sleeping: boolean;
  sleepTimer: number;
}

export function wakeItemBody(item: DroppedItemBody): void {
  item.sleeping = false;
  item.sleepTimer = 0;
}

/** Resolves collision between two dropped items (mass-weighted separation, impulse & friction). */
export function resolveItemItemCollision(a: DroppedItemBody, b: DroppedItemBody): boolean {
  if (!a.active || !b.active || (a.sleeping && b.sleeping)) return false;

  const minR = a.spec.radiusM + b.spec.radiusM;
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  const maxCheck = a.spec.halfLenM + b.spec.halfLenM + minR + 0.04;
  if (dx * dx + dy * dy + dz * dz > maxCheck * maxCheck) return false;

  const cosYA = Math.cos(a.rotY);
  const sinYA = Math.sin(a.rotY);
  const aHalf = a.spec.halfLenM;
  const aAx = a.x - cosYA * aHalf;
  const aAz = a.z + sinYA * aHalf;
  const aBx = a.x + cosYA * aHalf;
  const aBz = a.z - sinYA * aHalf;

  const cosYB = Math.cos(b.rotY);
  const sinYB = Math.sin(b.rotY);
  const bHalf = b.spec.halfLenM;
  const bAx = b.x - cosYB * bHalf;
  const bAz = b.z + sinYB * bHalf;
  const bBx = b.x + cosYB * bHalf;
  const bBz = b.z - sinYB * bHalf;

  const cp = closestPointsBetweenSegments(
    aAx, a.y, aAz, aBx, a.y, aBz,
    bAx, b.y, bAz, bBx, b.y, bBz,
  );
  if (cp.distSq >= minR * minR) return false;

  const dist = Math.sqrt(cp.distSq);
  let nx: number;
  let ny: number;
  let nz: number;
  if (dist > 1e-4) {
    nx = (cp.px - cp.qx) / dist;
    ny = (cp.py - cp.qy) / dist;
    nz = (cp.pz - cp.qz) / dist;
  } else {
    nx = 0.707;
    ny = 0.5;
    nz = 0.5;
  }

  const rvx = a.vx - b.vx;
  const rvy = a.vy - b.vy;
  const rvz = a.vz - b.vz;
  const vn = rvx * nx + rvy * ny + rvz * nz;
  const pen = minR - dist;

  if (pen > 0.008 || vn < -0.10) {
    wakeItemBody(a);
    wakeItemBody(b);
  }

  const invA = a.sleeping ? 0 : 1 / a.spec.massKg;
  const invB = b.sleeping ? 0 : 1 / b.spec.massKg;
  const invSum = invA + invB;
  if (invSum <= 0) return false;

  const sep = (Math.max(0, pen - 0.002) * 0.5) / invSum;
  a.x += nx * sep * invA;
  a.y += ny * sep * invA;
  a.z += nz * sep * invA;
  b.x -= nx * sep * invB;
  b.y -= ny * sep * invB;
  b.z -= nz * sep * invB;

  if (vn < 0) {
    const e = vn < -0.45 ? Math.min(a.spec.restitution, b.spec.restitution) : 0;
    const j = (-(1 + e) * vn) / invSum;
    a.vx += j * nx * invA;
    a.vy += j * ny * invA;
    a.vz += j * nz * invA;
    b.vx -= j * nx * invB;
    b.vy -= j * ny * invB;
    b.vz -= j * nz * invB;

    // Tangential Coulomb friction
    const tx = rvx - vn * nx;
    const ty = rvy - vn * ny;
    const tz = rvz - vn * nz;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-4) {
      const tnx = tx / tLen;
      const tny = ty / tLen;
      const tnz = tz / tLen;
      let jt = -(rvx * tnx + rvy * tny + rvz * tnz) / invSum;
      const maxJt = j * 0.55;
      if (Math.abs(jt) > maxJt) jt = Math.sign(jt) * maxJt;
      a.vx += jt * tnx * invA;
      a.vy += jt * tny * invA;
      a.vz += jt * tnz * invA;
      b.vx -= jt * tnx * invB;
      b.vy -= jt * tny * invB;
      b.vz -= jt * tnz * invB;
    }
  }
  return true;
}

/** Resolves collision between a dropped item and a dynamic physical fallen log (real mass exchange!). */
export function resolveItemLogCollision(item: DroppedItemBody, log: PhysicalLogBody): boolean {
  if (!item.active || (item.sleeping && log.sleeping)) return false;

  const dx0 = item.x - log.data.x;
  const dy0 = item.y - log.data.y;
  const dz0 = item.z - log.data.z;
  const bound = log.segLen * 0.55 + log.avgRadius + item.spec.halfLenM + item.spec.radiusM + 0.06;
  if (dx0 * dx0 + dy0 * dy0 + dz0 * dz0 > bound * bound) return false;

  const ep = getLogWorldEndpoints(log);
  const cosY = Math.cos(item.rotY);
  const sinY = Math.sin(item.rotY);
  const half = item.spec.halfLenM;

  const cp = closestPointsBetweenSegments(
    item.x - cosY * half, item.y, item.z + sinY * half,
    item.x + cosY * half, item.y, item.z - sinY * half,
    ep.ax, ep.ay, ep.az, ep.bx, ep.by, ep.bz,
  );
  const rLog = ep.radiusA + (ep.radiusB - ep.radiusA) * cp.t;
  const minDist = item.spec.radiusM + rLog;
  if (cp.distSq >= minDist * minDist) return false;

  const dist = Math.sqrt(cp.distSq);
  const nx = dist > 1e-4 ? (cp.px - cp.qx) / dist : 0;
  const ny = dist > 1e-4 ? (cp.py - cp.qy) / dist : 1;
  const nz = dist > 1e-4 ? (cp.pz - cp.qz) / dist : 0;

  const rvx = item.vx - log.vx;
  const rvy = item.vy - log.vy;
  const rvz = item.vz - log.vz;
  const vn = rvx * nx + rvy * ny + rvz * nz;
  const pen = minDist - dist;

  if (pen > 0.008 || vn < -0.14) {
    wakeItemBody(item);
    // Light sticks won't wake a 600 kg trunk unless struck hard
    if (log.sleeping && (item.spec.massKg >= 4.0 || vn < -1.8)) {
      wakeLogBody(log);
    }
  }

  const invI = item.sleeping ? 0 : 1 / item.spec.massKg;
  const invL = log.sleeping ? 0 : log.invMass;
  const invSum = invI + invL;
  if (invSum <= 0) return false;

  const sep = (Math.max(0, pen - 0.002) * 0.55) / invSum;
  item.x += nx * sep * invI;
  item.y += ny * sep * invI;
  item.z += nz * sep * invI;
  log.data.x -= nx * sep * invL;
  log.data.y -= ny * sep * invL;
  log.data.z -= nz * sep * invL;

  if (vn < 0) {
    const e = vn < -0.45 ? item.spec.restitution : 0;
    const j = (-(1 + e) * vn) / invSum;
    item.vx += j * nx * invI;
    item.vy += j * ny * invI;
    item.vz += j * nz * invI;
    log.vx -= j * nx * invL;
    log.vy -= j * ny * invL;
    log.vz -= j * nz * invL;

    const tx = rvx - vn * nx;
    const ty = rvy - vn * ny;
    const tz = rvz - vn * nz;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-4) {
      const tnx = tx / tLen;
      const tny = ty / tLen;
      const tnz = tz / tLen;
      let jt = -(rvx * tnx + rvy * tny + rvz * tnz) / invSum;
      const maxJt = j * 0.6;
      if (Math.abs(jt) > maxJt) jt = Math.sign(jt) * maxJt;
      item.vx += jt * tnx * invI;
      item.vy += jt * tny * invI;
      item.vz += jt * tnz * invI;
      log.vx -= jt * tnx * invL;
      log.vy -= jt * tny * invL;
      log.vz -= jt * tnz * invL;
    }
  }
  return true;
}

/** Resolves collision between a dropped item and a standing tree trunk or placed log stool cylinder. */
export function resolveItemTreeCollision(item: DroppedItemBody, tree: PhysicsCylinderObstacle): boolean {
  if (!item.active || item.sleeping) return false;
  const topY = tree.baseY + tree.height;
  if (item.y - item.spec.radiusM > topY + 0.01 || item.y + item.spec.radiusM < tree.baseY) {
    return false;
  }
  const dx = item.x - tree.x;
  const dz = item.z - tree.z;
  const distSq = dx * dx + dz * dz;

  // Support dropped items resting on top of flat log stools with idempotent friction
  if (item.y >= topY - 0.02 && distSq < tree.radius * tree.radius) {
    const floorTop = topY + item.spec.radiusM * (item.spec.shape === 'sphere' ? 0.92 : 0.96);
    if (item.y < floorTop) {
      item.y = floorTop;
      if (item.vy < 0) {
        const jn = -item.vy;
        item.vy = item.vy < -0.6 ? -item.vy * item.spec.restitution : 0;
        const hSpd = Math.hypot(item.vx, item.vz);
        if (hSpd > 1e-4) {
          const drop = Math.min(hSpd, jn * 0.65);
          const scale = (hSpd - drop) / hSpd;
          item.vx *= scale;
          item.vz *= scale;
        }
      }
      item.grounded = true;
      return true;
    }
    return false;
  }

  const minDist = tree.radius + item.spec.radiusM;
  if (distSq >= minDist * minDist) return false;

  const dist = Math.sqrt(distSq);
  const nx = dist > 1e-4 ? dx / dist : 1;
  const nz = dist > 1e-4 ? dz / dist : 0;
  const pen = minDist - dist;
  item.x += nx * pen;
  item.z += nz * pen;
  const vn = item.vx * nx + item.vz * nz;
  if (vn < 0) {
    const j = -(1 + item.spec.restitution) * vn;
    item.vx += nx * j;
    item.vz += nz * j;
  }
  return true;
}

/**
 * Integrates one dropped item (cut log, stick, or stone) with REAL gravity, slope rolling,
 * bounce, friction, water buoyancy (wood floats, stone sinks), and resting sleep!
 * Zero fake hover or spin animations.
 */
export function stepDroppedItemBody(
  item: DroppedItemBody,
  dt: number,
  heightAt: (wx: number, wz: number) => number | null,
  waterSurfaceAt?: (wx: number, wz: number) => number | null,
): void {
  if (!item.active || item.sleeping || dt <= 0) return;

  const spec = item.spec;
  item.vy -= PHYSICS_GRAVITY_MPS2 * dt;

  // Water buoyancy: wood & sticks float gently; dense stones sink with drag!
  const waterY = waterSurfaceAt ? waterSurfaceAt(item.x, item.z) : null;
  const submerge = waterY !== null ? clampVal(waterY - (item.y - spec.radiusM), 0, spec.radiusM * 2.2) : 0;
  item.inWater = submerge > 0.01;
  if (item.inWater) {
    const subFrac = clampVal(submerge / Math.max(0.06, spec.radiusM * 2), 0, 1);
    const buoyAccel = PHYSICS_GRAVITY_MPS2 * (WATER_DENSITY_KG_M3 / spec.densityKgM3) * subFrac;
    item.vy += buoyAccel * dt;
    const linDamp = Math.exp(-3.6 * subFrac * dt);
    item.vx *= linDamp;
    item.vy *= Math.exp(-3.0 * subFrac * dt);
    item.vz *= linDamp;
    item.wx *= Math.exp(-4.0 * subFrac * dt);
    item.wy *= Math.exp(-4.0 * subFrac * dt);
    item.wz *= Math.exp(-4.0 * subFrac * dt);
  } else {
    const airDamp = Math.exp(-0.20 * dt);
    item.vx *= airDamp;
    item.vy *= airDamp;
    item.vz *= airDamp;
    item.wx *= Math.exp(-0.35 * dt);
    item.wy *= Math.exp(-0.45 * dt);
    item.wz *= Math.exp(-0.35 * dt);
  }

  item.x += item.vx * dt;
  item.y += item.vy * dt;
  item.z += item.vz * dt;
  item.rotX += item.wx * dt;
  item.rotY += item.wy * dt;
  item.rotZ += item.wz * dt;

  const tn = sampleTerrainNormal(item.x, item.z, heightAt, item.groundY, 0.35);
  item.groundY = tn.y;
  const floorY = tn.y + spec.radiusM * (spec.shape === 'sphere' ? 0.92 : 0.96);

  if (item.y <= floorY) {
    item.grounded = true;
    item.y = floorY;

    const vn = item.vx * tn.nx + item.vy * tn.ny + item.vz * tn.nz;
    if (vn < 0) {
      const rest = vn < -1.0 ? spec.restitution : 0;
      const dvN = -(1 + rest) * vn;
      item.vx += tn.nx * dvN;
      item.vy += tn.ny * dvN;
      item.vz += tn.nz * dvN;
    }

    const slopeAx = PHYSICS_GRAVITY_MPS2 * tn.nx;
    const slopeAz = PHYSICS_GRAVITY_MPS2 * tn.nz;
    const normalG = Math.max(0.1, PHYSICS_GRAVITY_MPS2 * tn.ny);

    if (spec.shape === 'cylinder') {
      // Cylindrical items (logs, sticks) roll sideways down slopes around their local axis (X for logGeo, Y for stickGeo)
      const axisX = Math.cos(item.rotY);
      const axisZ = -Math.sin(item.rotY);
      const sideX = -axisZ;
      const sideZ = axisX;

      const latA = slopeAx * sideX + slopeAz * sideZ;
      const axA = slopeAx * axisX + slopeAz * axisZ;
      let vLat = item.vx * sideX + item.vz * sideZ;
      let vAx = item.vx * axisX + item.vz * axisZ;

      if (Math.abs(latA) > spec.rollingFriction * normalG) {
        vLat += (latA - Math.sign(latA) * spec.rollingFriction * normalG) * (2 / 3) * dt;
      } else {
        const d = (spec.rollingFriction + 0.24) * normalG * dt;
        vLat = Math.abs(vLat) <= d ? 0 : vLat - Math.sign(vLat) * d;
      }

      if (Math.abs(axA) > spec.slidingFriction * normalG) {
        vAx += (axA - Math.sign(axA) * spec.slidingFriction * normalG) * dt;
      } else {
        const d = spec.slidingFriction * normalG * dt;
        vAx = Math.abs(vAx) <= d ? 0 : vAx - Math.sign(vAx) * d;
      }

      item.vx = sideX * vLat + axisX * vAx;
      item.vz = sideZ * vLat + axisZ * vAx;

      // Exact no-slip roll coupling (logGeo axis is local X -> spin rotX; stickGeo rotated flat -> rotZ=π/2)
      const rollSpin = vLat / Math.max(0.03, spec.radiusM);
      if (item.woodItem === 'stick') {
        item.rotZ += (Math.PI * 0.5 - item.rotZ) * Math.min(1, dt * 12.0);
        item.wz *= Math.exp(-10.0 * dt);
        item.wx = rollSpin;
      } else {
        item.rotZ += (0 - item.rotZ) * Math.min(1, dt * 12.0);
        item.wz *= Math.exp(-10.0 * dt);
        item.wx = rollSpin;
      }
      item.wy *= Math.exp(-8.5 * dt);
    } else {
      // Stones bounce, slide & tumble realistically with exact directional no-slip rotation
      const slopeMag = Math.hypot(slopeAx, slopeAz);
      if (slopeMag > spec.rollingFriction * normalG) {
        const sNx = slopeAx / slopeMag;
        const sNz = slopeAz / slopeMag;
        const netA = slopeMag - spec.rollingFriction * normalG;
        item.vx += sNx * netA * 0.7 * dt;
        item.vz += sNz * netA * 0.7 * dt;
      } else {
        const spd = Math.hypot(item.vx, item.vz);
        const d = spec.slidingFriction * normalG * dt;
        if (spd <= d) {
          item.vx = 0;
          item.vz = 0;
        } else {
          const s = (spd - d) / spd;
          item.vx *= s;
          item.vz *= s;
        }
      }
      const rEff = Math.max(0.05, spec.radiusM);
      item.wx = item.vz / rEff;
      item.wz = -item.vx / rEff;
      item.wy *= Math.exp(-7.0 * dt);
    }

    const slopeVy = -(tn.nx * item.vx + tn.nz * item.vz) / Math.max(0.25, tn.ny);
    if (item.vy < slopeVy + 0.12) item.vy = slopeVy;
  } else {
    item.grounded = false;
  }

  const linSpd = Math.hypot(item.vx, item.vy, item.vz);
  const angSpd = Math.abs(item.wx) + Math.abs(item.wy) + Math.abs(item.wz);
  const resting = (item.grounded || item.inWater) && linSpd < 0.065 && angSpd < 0.14;
  if (resting && !item.inWater) {
    item.sleepTimer += dt;
    if (item.sleepTimer >= 0.28) {
      item.vx = 0;
      item.vy = 0;
      item.vz = 0;
      item.wx = 0;
      item.wy = 0;
      item.wz = 0;
      item.sleeping = true;
    }
  } else {
    item.sleepTimer = 0;
  }
}
