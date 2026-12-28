/**
 * Pure 3D rigid-body physics kernel for physical fallen logs and all dropped items.
 *
 * ZERO Three.js or DOM imports so mass calculations, capsule/sphere collision resolution,
 * slope rolling, buoyancy, and mass-weighted impulse responses are directly unit-testable.
 *
 * Physical units: metres (m), kilograms (kg), seconds (s), gravity g = 9.81 m/s².
 */

import type { SavedPhysicalLog } from '../terrain/mapTypes';
import { computeSegmentLengthM, sampleTrunkSpine, segmentEndpointsWorld } from './physicalLogState';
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

/** Estimates ground elevation and unit upward terrain normal via central finite differences. */
export function sampleTerrainNormal(
  x: number,
  z: number,
  heightAt: (wx: number, wz: number) => number | null,
  fallbackY: number,
  eps = 0.45,
): TerrainNormal {
  const hc = heightAt(x, z) ?? fallbackY;
  const hx0 = heightAt(x - eps, z) ?? hc;
  const hx1 = heightAt(x + eps, z) ?? hc;
  const hz0 = heightAt(x, z - eps) ?? hc;
  const hz1 = heightAt(x, z + eps) ?? hc;
  const dhdx = (hx1 - hx0) / (2 * eps);
  const dhdz = (hz1 - hz0) / (2 * eps);
  const len = Math.hypot(-dhdx, 1, -dhdz) || 1;
  return {
    y: hc,
    nx: -dhdx / len,
    ny: 1 / len,
    nz: -dhdz / len,
  };
}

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
  return { px, py, pz, qx, qy, qz, s, t, distSq: dx * dx + dy * dy + dz * dz };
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
  /** True when resting on top of another physical log or flat obstacle (e.g. log stool). */
  supportedOnLog: boolean;
  /** Number of upward support contacts received in the current/last substep (2+ = cradled/bridged). */
  supportedCount: number;
  inWater: boolean;
  sleeping: boolean;
  sleepTimer: number;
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
}

export function createPhysicalLogBody(data: SavedPhysicalLog): PhysicalLogBody {
  const props = computeLogInertias(data);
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
    inWater: false,
    sleeping: false,
    sleepTimer: 0,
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

/**
 * Resolves exact capsule-vs-capsule contact between two dynamic physical logs.
 * Uses rotational effective mass, ground-aware separation (never shoves a grounded log underground),
 * zero bounce on slow resting contacts, and damped Gauss-Seidel correction so multi-log piles
 * sit 100% gapless with zero clipping, jumping, or jitter.
 */
export function resolveLogLogCollision(
  a: PhysicalLogBody,
  b: PhysicalLogBody,
  restitution = 0.06,
  friction = 0.84,
): boolean {
  if (a.sleeping && b.sleeping) return false;

  // Fast bounding-sphere early out
  const dx0 = a.data.x - b.data.x;
  const dy0 = a.data.y - b.data.y;
  const dz0 = a.data.z - b.data.z;
  const boundSum = a.segLen * 0.55 + a.avgRadius + b.segLen * 0.55 + b.avgRadius + 0.08;
  if (dx0 * dx0 + dy0 * dy0 + dz0 * dz0 > boundSum * boundSum) return false;

  const epA = segmentEndpointsWorld(a.data);
  const epB = segmentEndpointsWorld(b.data);
  const cp = closestPointsBetweenSegments(
    epA.ax, epA.ay, epA.az, epA.bx, epA.by, epA.bz,
    epB.ax, epB.ay, epB.az, epB.bx, epB.by, epB.bz,
  );

  // Use the exact midpoint of the shared overlap line when two logs are nearly parallel so contact
  // never jumps erratically from one end to the other and twists stacked logs off the pile!
  let cpx = cp.px;
  let cpy = cp.py;
  let cpz = cp.pz;
  let cqx = cp.qx;
  let cqy = cp.qy;
  let cqz = cp.qz;
  let sContact = cp.s;
  let tContact = cp.t;
  let distSq = cp.distSq;

  const axisDot = epA.dirX * epB.dirX + epA.dirY * epB.dirY + epA.dirZ * epB.dirZ;
  if (Math.abs(axisDot) > 0.82 && a.segLen > 0.05 && b.segLen > 0.05) {
    // Project B's endpoints onto A's segment parameter [0..1]
    const abx = epB.ax - epA.ax;
    const aby = epB.ay - epA.ay;
    const abz = epB.az - epA.az;
    const bbx = epB.bx - epA.ax;
    const bby = epB.by - epA.ay;
    const bbz = epB.bz - epA.az;
    const sB0 = (abx * epA.dirX + aby * epA.dirY + abz * epA.dirZ) / a.segLen;
    const sB1 = (bbx * epA.dirX + bby * epA.dirY + bbz * epA.dirZ) / a.segLen;
    const loS = Math.max(0, Math.min(sB0, sB1));
    const hiS = Math.min(1, Math.max(sB0, sB1));
    if (hiS > loS + 0.05) {
      sContact = (loS + hiS) * 0.5;
      cpx = epA.ax + (epA.bx - epA.ax) * sContact;
      cpy = epA.ay + (epA.by - epA.ay) * sContact;
      cpz = epA.az + (epA.bz - epA.az) * sContact;
      const pqx = cpx - epB.ax;
      const pqy = cpy - epB.ay;
      const pqz = cpz - epB.az;
      tContact = clampVal((pqx * epB.dirX + pqy * epB.dirY + pqz * epB.dirZ) / b.segLen, 0, 1);
      cqx = epB.ax + (epB.bx - epB.ax) * tContact;
      cqy = epB.ay + (epB.by - epB.ay) * tContact;
      cqz = epB.az + (epB.bz - epB.az) * tContact;
      const mdx = cpx - cqx;
      const mdy = cpy - cqy;
      const mdz = cpz - cqz;
      distSq = mdx * mdx + mdy * mdy + mdz * mdz;
    }
  }

  // Use exact tapered radius at each contact parameter
  const rA = epA.radiusA + (epA.radiusB - epA.radiusA) * sContact;
  const rB = epB.radiusA + (epB.radiusB - epB.radiusA) * tContact;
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
    // Coincident axes: prefer clean horizontal separation unless stacked directly on top
    const hx = a.data.x - b.data.x;
    const hz = a.data.z - b.data.z;
    const hLen = Math.hypot(hx, hz);
    if (hLen > 1e-4) {
      nx = hx / hLen;
      ny = 0;
      nz = hz / hLen;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }
  }

  // Two logs resting side-by-side on terrain separate horizontally so neither launches upward
  if (a.grounded && b.grounded && Math.abs(ny) < 0.42) {
    const hLen = Math.hypot(nx, nz);
    if (hLen > 1e-4) {
      nx /= hLen;
      ny = 0;
      nz /= hLen;
    }
  }

  // Track vertical log-on-log support so stacked logs damp bark-on-bark and sleep stably
  const isVerticalStack = Math.abs(ny) > 0.45;
  if (ny > 0.45) {
    a.supportedOnLog = true;
    a.supportedCount++;
  } else if (ny < -0.45) {
    b.supportedOnLog = true;
    b.supportedCount++;
  }

  // Ground- & support-aware mass weighting: never shove a resting bottom log downward into terrain/stack
  const invA = a.sleeping ? 0 : a.invMass;
  const invB = b.sleeping ? 0 : b.invMass;
  const aBase = a.grounded || a.sleeping;
  const bBase = b.grounded || b.sleeping;
  let sepWeightA = a.invMass;
  let sepWeightB = b.invMass;
  if (aBase && !bBase && ny < -0.25) {
    sepWeightA = 0;
    sepWeightB = b.invMass;
  } else if (bBase && !aBase && ny > 0.25) {
    sepWeightA = a.invMass;
    sepWeightB = 0;
  }
  const sepWeightSum = sepWeightA + sepWeightB || a.invMass + b.invMass;
  if (sepWeightSum <= 0) return false;

  const penetration = minDist - dist;
  // Tight 0.5 mm slop with damped Gauss-Seidel separation (converges gaplessly across iterations without jumping)
  const slop = 0.0005;
  const sepPercent = 0.55;
  const corrDist = Math.min(0.18, Math.max(0, penetration - slop) * sepPercent);
  if (corrDist > 0) {
    const corrScale = corrDist / sepWeightSum;
    a.data.x += nx * corrScale * sepWeightA;
    a.data.y += ny * corrScale * sepWeightA;
    a.data.z += nz * corrScale * sepWeightA;
    b.data.x -= nx * corrScale * sepWeightB;
    b.data.y -= ny * corrScale * sepWeightB;
    b.data.z -= nz * corrScale * sepWeightB;
  }

  // Lever arms from each log's center of mass to the contact point
  const rAx = cpx - a.data.x;
  const rAy = cpy - a.data.y;
  const rAz = cpz - a.data.z;
  const rBx = cqx - b.data.x;
  const rBy = cqy - b.data.y;
  const rBz = cqz - b.data.z;

  const sideDotA = rAx * epA.dirX + rAy * epA.dirY + rAz * epA.dirZ;
  const sideDotB = rBx * epB.dirX + rBy * epB.dirY + rBz * epB.dirZ;

  // Include both yaw and pitch velocity contributions at the contact point
  const vAx = a.vx + a.yawVel * rAz;
  const vAy = a.vy - a.pitchVel * sideDotA;
  const vAz = a.vz - a.yawVel * rAx;
  const vBx = b.vx + b.yawVel * rBz;
  const vBy = b.vy - b.pitchVel * sideDotB;
  const vBz = b.vz - b.yawVel * rBx;

  const rvx = vAx - vBx;
  const rvy = vAy - vBy;
  const rvz = vAz - vBz;
  const velAlongNormal = rvx * nx + rvy * ny + rvz * nz;

  // Avoid jitter-waking resting piles on tiny contact drift
  if (penetration > 0.012 || Math.abs(velAlongNormal) > 0.24) {
    wakeLogBody(a);
    wakeLogBody(b);
  }

  // Match velocity impulse inverse mass to the grounded-base rule so a resting bottom log supported
  // by terrain transfers full normal force upward to the stacked log instead of absorbing half into
  // the ground and leaving the top log with residual downward velocity every frame.
  let effInvA = invA;
  let effInvB = invB;
  if (aBase && !bBase && ny < -0.25) {
    effInvA = 0;
  } else if (bBase && !aBase && ny > 0.25) {
    effInvB = 0;
  }
  const activeInvSum = effInvA + effInvB;

  if (velAlongNormal < 0 && activeInvSum > 0) {
    // Energy-conserving effective mass including yaw & pitch rotational inertia
    const rACrossY = rAz * nx - rAx * nz;
    const rBCrossY = rBz * nx - rBx * nz;
    const rAPitch = sideDotA * ny;
    const rBPitch = sideDotB * ny;
    const effInvMass =
      activeInvSum +
      (effInvA > 0 ? (rACrossY * rACrossY) / a.pitchInertia + (rAPitch * rAPitch) / a.pitchInertia : 0) +
      (effInvB > 0 ? (rBCrossY * rBCrossY) / b.pitchInertia + (rBPitch * rBPitch) / b.pitchInertia : 0);

    // Zero bounce on slow/settling impacts so log piles come straight to rest without jumping
    const effRest = velAlongNormal < -0.95 ? restitution : 0;
    const j = (-(1 + effRest) * velAlongNormal) / effInvMass;
    const ix = j * nx;
    const iy = j * ny;
    const iz = j * nz;

    a.vx += ix * effInvA;
    a.vy += iy * effInvA;
    a.vz += iz * effInvA;
    b.vx -= ix * effInvB;
    b.vy -= iy * effInvB;
    b.vz -= iz * effInvB;

    // Gentle yaw/pitch damping on vertical stacks so logs never spin sideways off the pile.
    // On slow settling contacts (e.g. a log resting in a cradle against gravity), suppress torque
    // injection so sequential Gauss-Seidel passes cannot pump perpetual one-way spin.
    const isSettlingStack = isVerticalStack && velAlongNormal > -0.45;
    if (!isSettlingStack) {
      const yawGain = isVerticalStack ? 0.14 : 0.42;
      const pitchGain = isVerticalStack ? 0.16 : 0.35;
      if (effInvA > 0) {
        const torqueAY = rAz * ix - rAx * iz;
        a.yawVel = clampVal(a.yawVel + (torqueAY / a.pitchInertia) * yawGain, -1.8, 1.8);
        a.pitchVel = clampVal(a.pitchVel - (iy * sideDotA) / a.pitchInertia * pitchGain, -1.4, 1.4);
      }
      if (effInvB > 0) {
        const torqueBY = rBz * (-ix) - rBx * (-iz);
        b.yawVel = clampVal(b.yawVel + (torqueBY / b.pitchInertia) * yawGain, -1.8, 1.8);
        b.pitchVel = clampVal(b.pitchVel + (iy * sideDotB) / b.pitchInertia * pitchGain, -1.4, 1.4);
      }
    }

    // High rough-bark static friction on log-on-log contacts
    const tx = rvx - velAlongNormal * nx;
    const ty = rvy - velAlongNormal * ny;
    const tz = rvz - velAlongNormal * nz;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-4) {
      const tnx = tx / tLen;
      const tny = ty / tLen;
      const tnz = tz / tLen;
      let jt = -(rvx * tnx + rvy * tny + rvz * tnz) / effInvMass;
      const maxJt = j * (isVerticalStack ? 1.15 : friction);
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

      // Very mild roll transfer on vertical stacks, suppressed on slow settling cradle contacts
      if (!isSettlingStack) {
        const rollGain = isVerticalStack ? 0.12 : 0.32;
        if (effInvA > 0) {
          const sideAx = epA.dirZ;
          const sideAz = -epA.dirX;
          a.rollVel = clampVal(a.rollVel - ((fx * sideAx + fz * sideAz) * a.avgRadius) / a.rollInertia * rollGain, -5.0, 5.0);
        }
        if (effInvB > 0) {
          const sideBx = epB.dirZ;
          const sideBz = -epB.dirX;
          b.rollVel = clampVal(b.rollVel + ((fx * sideBx + fz * sideBz) * b.avgRadius) / b.rollInertia * rollGain, -5.0, 5.0);
        }
      }
    }
  }

  return true;
}

/** Keeps a log strictly at or above terrain after solver iterations so multi-log contacts never push logs underground. */
export function clampLogAboveTerrain(
  body: PhysicalLogBody,
  heightAt: (wx: number, wz: number) => number | null,
): void {
  if (body.sleeping) return;
  const ep = segmentEndpointsWorld(body.data);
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

  const ep = segmentEndpointsWorld(body.data);
  const topY = tree.baseY + tree.height;
  // Quick vertical reject when entirely above or below the cylinder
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

  // Flat-top contact on short obstacles (e.g. log stools): rest on top instead of pushing sideways
  if (cp.py >= topY - 0.04 && cp.py < topY + rLog && horizDistSq < (tree.radius + rLog * 0.45) ** 2) {
    const topPen = (topY + rLog) - cp.py;
    if (topPen > 0) {
      body.data.y += topPen;
      if (body.vy < 0) body.vy = body.vy < -1.1 ? -body.vy * Math.min(0.10, restitution) : 0;
      body.vx *= 0.78;
      body.vz *= 0.78;
      body.yawVel *= 0.72;
      body.pitchVel *= 0.72;
      body.rollVel *= 0.72;
      body.grounded = true;
      body.supportedOnLog = true;
      body.supportedCount++;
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
    const j = -(1 + restitution) * vn;
    body.vx += nx * j;
    body.vz += nz * j;
    // Deflect yaw realistically around the pivot point against the trunk/stool
    const rAx = cp.px - body.data.x;
    const rAz = cp.pz - body.data.z;
    const torqueY = (rAz * (nx * j * body.massKg) - rAx * (nz * j * body.massKg));
    body.yawVel = clampVal(body.yawVel + torqueY / body.pitchInertia, -4.5, 4.5);
  }
  return true;
}

/** Lightly nudges dynamic logs when the player walks directly into them (heavy trunks barely budge!). */
export function applyPlayerPushToLog(
  body: PhysicalLogBody,
  playerX: number,
  playerY: number,
  playerZ: number,
  playerVx: number,
  playerVz: number,
  playerRadius = 0.42,
): boolean {
  const ep = segmentEndpointsWorld(body.data);
  if (playerY > Math.max(ep.ay, ep.by) + ep.maxRadius + 1.4 || playerY + 1.8 < Math.min(ep.ay, ep.by) - ep.maxRadius) {
    return false;
  }
  const cp = closestPointsBetweenSegments(
    ep.ax, ep.ay, ep.az, ep.bx, ep.by, ep.bz,
    playerX, playerY, playerZ, playerX, playerY + 1.1, playerZ,
  );
  const rLog = ep.radiusA + (ep.radiusB - ep.radiusA) * cp.s;
  const minDist = rLog + playerRadius;
  const dx = cp.px - cp.qx;
  const dz = cp.pz - cp.qz;
  const distSq = dx * dx + dz * dz;
  if (distSq >= minDist * minDist) return false;

  const playerSpd = Math.hypot(playerVx, playerVz);
  if (playerSpd < 0.15) return false;

  const dist = Math.sqrt(distSq);
  const nx = dist > 1e-4 ? dx / dist : 1;
  const nz = dist > 1e-4 ? dz / dist : 0;
  const pushTowards = -(playerVx * nx + playerVz * nz);
  if (pushTowards >= -0.05) return false;

  // Real weight response: player (~80 kg) can roll a 10 kg cut log easily, barely moves a 600 kg trunk!
  const playerMass = 80;
  const massFactor = playerMass / (playerMass + body.massKg * 1.4);
  const dv = Math.min(2.6, Math.max(0.0, playerSpd * massFactor * 0.55));
  if (dv < 0.025) return false;

  wakeLogBody(body);
  body.vx += nx * dv;
  body.vz += nz * dv;
  const sideX = ep.dirZ;
  const sideZ = -ep.dirX;
  // Exact right-hand-rule roll direction for +Z cylinder (top moves with pushed side)
  body.rollVel = clampVal(body.rollVel - ((nx * sideX + nz * sideZ) * dv) / Math.max(0.06, body.avgRadius) * 0.75, -9, 9);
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
 *   - Natural settling & sleep detection
 */
export function stepPhysicalLogBody(
  body: PhysicalLogBody,
  dt: number,
  heightAt: (wx: number, wz: number) => number | null,
  waterSurfaceAt?: (wx: number, wz: number) => number | null,
): void {
  if (body.sleeping || dt <= 0) return;

  // Preserve support state from the previous substep's collision pass so stacked logs grip & sleep cleanly
  const wasSupportedOnLog = body.supportedOnLog;
  body.supportedOnLog = false;
  body.supportedCount = 0;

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
  } else if (wasSupportedOnLog) {
    // Strong rough-bark-on-bark static damping: stacked logs settle naturally without turning/sliding off!
    const barkLin = Math.exp(-10.5 * dt);
    const barkAng = Math.exp(-13.0 * dt);
    body.vx *= barkLin;
    body.vz *= barkLin;
    body.rollVel *= barkAng;
    body.pitchVel *= barkAng;
    body.yawVel *= barkAng;
    if (body.vy > -0.25 && body.vy < 0.25) body.vy *= Math.exp(-6.0 * dt);
  } else {
    // Mild air damping
    const airDamp = Math.exp(-0.18 * dt);
    body.vx *= airDamp;
    body.vy *= airDamp;
    body.vz *= airDamp;
    body.rollVel *= Math.exp(-0.22 * dt);
    body.pitchVel *= Math.exp(-0.45 * dt);
    body.yawVel *= Math.exp(-0.45 * dt);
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
  const ep = segmentEndpointsWorld(body.data);
  const sampleEps = Math.max(0.32, Math.min(0.85, body.avgRadius * 2.2));
  const tnA = sampleTerrainNormal(ep.ax, ep.az, heightAt, ep.ay - ep.radiusA, sampleEps);
  const tnC = sampleTerrainNormal(body.data.x, body.data.z, heightAt, body.data.y - body.avgRadius, sampleEps);
  const tnB = sampleTerrainNormal(ep.bx, ep.bz, heightAt, ep.by - ep.radiusB, sampleEps);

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

    // Normal bounce / cancellation
    const vn = body.vx * nx + body.vy * ny + body.vz * nz;
    if (vn < 0) {
      const restitution = vn < -1.1 ? 0.16 : 0.0;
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
    body.pitchVel *= Math.exp(-(bothEndsTouch ? 9.5 : 5.0) * dt);
    body.yawVel *= Math.exp(-4.2 * dt);

    // Build orthonormal horizontal basis aligned with the log's longitudinal axis
    const axLenXZ = Math.hypot(ep.dirX, ep.dirZ) || 1;
    const axisX = ep.dirX / axLenXZ;
    const axisZ = ep.dirZ / axLenXZ;
    // Perpendicular "roll" direction pointing sideways across the log
    const sideX = axisZ;
    const sideZ = -axisX;

    // Project downhill slope acceleration onto roll (sideways) & axial (lengthwise) axes
    const slopeAccelX = PHYSICS_GRAVITY_MPS2 * nx;
    const slopeAccelZ = PHYSICS_GRAVITY_MPS2 * nz;

    const lateralSlopeA = slopeAccelX * sideX + slopeAccelZ * sideZ;
    const axialSlopeA = slopeAccelX * axisX + slopeAccelZ * axisZ;

    // Current velocity decomposed into sideways (rolling) and lengthwise (sliding)
    const vLat = body.vx * sideX + body.vz * sideZ;
    const vAx = body.vx * axisX + body.vz * axisZ;

    // Bark-on-forest-floor grip: rough trunks hold firm on gentle ground and roll only on steeper slopes
    const rollingMu = Math.max(0.14, Math.min(0.24, 0.165 + (body.avgRadius < 0.15 ? 0.04 : 0)));
    const slidingMu = 0.96;
    const normalG = Math.max(0.1, PHYSICS_GRAVITY_MPS2 * ny);

    // Sideways rolling: strong traction so trunks catch & roll rather than sliding on ice
    let nextVLat = vLat;
    if (Math.abs(lateralSlopeA) > rollingMu * normalG) {
      const netRollA = lateralSlopeA - Math.sign(lateralSlopeA) * rollingMu * normalG;
      nextVLat += netRollA * (2 / 3) * dt;
    } else if (Math.abs(vLat) > 0.005) {
      const decel = (rollingMu + 0.22) * normalG * dt;
      if (Math.abs(vLat) <= decel) nextVLat = 0;
      else nextVLat -= Math.sign(vLat) * decel;
    } else {
      nextVLat = 0;
    }

    // Lengthwise sliding: high bark-to-soil friction so logs resist skating end-first
    let nextVAx = vAx;
    if (Math.abs(axialSlopeA) > slidingMu * normalG) {
      const netSlideA = axialSlopeA - Math.sign(axialSlopeA) * slidingMu * normalG;
      nextVAx += netSlideA * dt;
    } else if (Math.abs(vAx) > 0.005) {
      const decel = slidingMu * normalG * dt;
      if (Math.abs(vAx) <= decel) nextVAx = 0;
      else nextVAx -= Math.sign(vAx) * decel;
    } else {
      nextVAx = 0;
    }

    // Convert any excess spin-vs-ground slip into forward rolling grip (like a real tire/trunk catching dirt)
    const rEff = Math.max(0.055, body.avgRadius);
    const contactSlip = nextVLat + body.rollVel * rEff;
    if (Math.abs(contactSlip) > 0.02) {
      nextVLat -= contactSlip * Math.min(1, dt * 7.0) * 0.35;
    }

    body.vx = sideX * nextVLat + axisX * nextVAx;
    body.vz = sideZ * nextVLat + axisZ * nextVAx;

    // Project horizontal velocity onto terrain slope plane so downhill rolling stays seated on the hillside
    const slopeVy = -(nx * body.vx + nz * body.vz) / Math.max(0.25, ny);
    if (body.vy < slopeVy + 0.15) {
      body.vy = slopeVy;
    }

    // Exact right-hand-rule no-slip rolling for local +Z cylinder with side = up × axis = (axisZ, 0, -axisX):
    // positive vLat rotates top surface toward +side, which is NEGATIVE roll around +Z!
    body.rollVel = -nextVLat / rEff;

    // Subtle organic yaw drift when rolling fast over uneven terrain slopes (heavy logs track truer)
    if (Math.abs(nextVLat) > 0.45) {
      const slopeDiff = tnB.y - tnA.y;
      const lighterFactor = clampVal(60 / Math.max(12, body.massKg), 0.15, 1.0);
      body.yawVel += slopeDiff * nextVLat * 0.16 * lighterFactor * dt;
    }

    // Gently keep pitch damped when completely grounded on a flat surface
    if (Math.abs(pitchDiff) < 0.025 && Math.abs(body.pitchVel) < 0.18) {
      body.data.pitch = targetPitch;
      body.pitchVel = 0;
    }
  } else {
    body.grounded = false;
  }

  // 5) Sleep detection once resting firmly on terrain OR stacked cleanly on other logs/stools
  // For log-supported bodies whose gravity is cancelled in the subsequent collision pass, evaluate
  // vertical speed from preGravityVy so resting upper logs do not fail the threshold from g*dt alone.
  const sleepVy = wasSupportedOnLog && !body.grounded ? preGravityVy : body.vy;
  const linSpd = Math.hypot(body.vx, sleepVy, body.vz);
  const angSpd = Math.abs(body.rollVel) + Math.abs(body.pitchVel) + Math.abs(body.yawVel);
  const hasSupport = body.grounded || wasSupportedOnLog || body.inWater;
  const linThresh = wasSupportedOnLog ? 0.14 : 0.08;
  const angThresh = wasSupportedOnLog ? 0.28 : 0.16;
  const resting = hasSupport && linSpd < linThresh && angSpd < angThresh;
  if (resting && !body.inWater) {
    body.sleepTimer += dt;
    const sleepDelay = wasSupportedOnLog ? 0.18 : 0.26;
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

/** Resolves collision between two dropped items (mass-weighted separation & impulse — ZERO clipping). */
export function resolveItemItemCollision(a: DroppedItemBody, b: DroppedItemBody): boolean {
  if (!a.active || !b.active || (a.sleeping && b.sleeping)) return false;

  const minR = a.spec.radiusM + b.spec.radiusM;
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  const maxCheck = a.spec.halfLenM + b.spec.halfLenM + minR + 0.04;
  if (dx * dx + dy * dy + dz * dz > maxCheck * maxCheck) return false;

  // Compute real 3D capsule endpoints for cylinder items, or degenerate point for spheres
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

  const invA = 1 / a.spec.massKg;
  const invB = 1 / b.spec.massKg;
  const invSum = invA + invB;
  const pen = minR - dist;

  const sep = (Math.max(0, pen - 0.001) * 0.85) / invSum;
  a.x += nx * sep * invA;
  a.y += ny * sep * invA;
  a.z += nz * sep * invA;
  b.x -= nx * sep * invB;
  b.y -= ny * sep * invB;
  b.z -= nz * sep * invB;

  const rvx = a.vx - b.vx;
  const rvy = a.vy - b.vy;
  const rvz = a.vz - b.vz;
  const vn = rvx * nx + rvy * ny + rvz * nz;

  if (pen > 0.01 || Math.abs(vn) > 0.1) {
    wakeItemBody(a);
    wakeItemBody(b);
  }

  if (vn < 0) {
    const e = Math.min(a.spec.restitution, b.spec.restitution);
    const j = (-(1 + e) * vn) / invSum;
    a.vx += j * nx * invA;
    a.vy += j * ny * invA;
    a.vz += j * nz * invA;
    b.vx -= j * nx * invB;
    b.vy -= j * ny * invB;
    b.vz -= j * nz * invB;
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

  const ep = segmentEndpointsWorld(log.data);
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

  const invI = 1 / item.spec.massKg;
  const invL = log.invMass;
  const invSum = invI + invL;
  const pen = minDist - dist;

  const sep = (Math.max(0, pen - 0.001) * 0.88) / invSum;
  item.x += nx * sep * invI;
  item.y += ny * sep * invI;
  item.z += nz * sep * invI;
  log.data.x -= nx * sep * invL;
  log.data.y -= ny * sep * invL;
  log.data.z -= nz * sep * invL;

  const rvx = item.vx - log.vx;
  const rvy = item.vy - log.vy;
  const rvz = item.vz - log.vz;
  const vn = rvx * nx + rvy * ny + rvz * nz;

  if (pen > 0.01 || Math.abs(vn) > 0.14) {
    wakeItemBody(item);
    // Light stick won't jitter a 600 kg trunk awake unless hit hard
    if (item.spec.massKg >= 4.0 || Math.abs(vn) > 1.8) {
      wakeLogBody(log);
    }
  }

  if (vn < 0) {
    const j = (-(1 + item.spec.restitution) * vn) / invSum;
    item.vx += j * nx * invI;
    item.vy += j * ny * invI;
    item.vz += j * nz * invI;
    log.vx -= j * nx * invL;
    log.vy -= j * ny * invL;
    log.vz -= j * nz * invL;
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

  // Support dropped items resting on top of flat log stools instead of pushing sideways
  if (item.y >= topY - 0.02 && distSq < tree.radius * tree.radius) {
    const floorTop = topY + item.spec.radiusM * (item.spec.shape === 'sphere' ? 0.92 : 0.96);
    if (item.y < floorTop) {
      item.y = floorTop;
      if (item.vy < 0) item.vy *= -item.spec.restitution;
      item.vx *= 0.85;
      item.vz *= 0.85;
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
