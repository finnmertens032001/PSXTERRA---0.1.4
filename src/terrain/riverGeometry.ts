/**
 * Pure river path smoothing, spline resampling, minimum bend radius enforcement,
 * river class ranking, width/depth scaling, and imagery water-width measurement.
 * ZERO Three.js or DOM imports.
 */

import { clamp, lerp } from '../core/math';
import type { RiverClass, RiverPathPoint } from './mapTypes';

export interface ImageryWaterGrid {
  size: number;
  sizeM: number;
  mask: Uint8Array; // 1 = detected open water, 0 = land
}

/** Ranks a river reach into stream / river / main based on catchment and detected real width. */
export function classifyRiver(
  accumRatio: number,
  areaKm2: number,
  detectedWidthM?: number,
): RiverClass {
  if (detectedWidthM !== undefined && detectedWidthM >= 130) return 'main';
  if (detectedWidthM !== undefined && detectedWidthM >= 15) return 'river';
  if (accumRatio >= 0.42 || areaKm2 >= 28) return 'main';
  if (accumRatio >= 0.09 || areaKm2 >= 4.5) return 'river';
  return 'stream';
}

/** Default width range for a river class (metres) before global scale/real-width overrides. */
export function defaultWidthForClass(
  riverClass: RiverClass,
  sizeFrac01: number,
  widthScale: number,
  mainRiverWidthM: number,
): number {
  const t = clamp(sizeFrac01, 0, 1);
  let base: number;
  if (riverClass === 'stream') {
    base = lerp(2, 10, t);
  } else if (riverClass === 'river') {
    base = lerp(15, 80, t);
  } else {
    // Main river scales around the dedicated 200..600m (up to 2000m) main width setting
    const target = clamp(mainRiverWidthM, 80, 2000);
    base = lerp(Math.max(120, target * 0.55), target, t);
  }
  return clamp(base * clamp(widthScale, 0.15, 4.0), 2, 2000);
}

/**
 * River depth formula:
 * clamp(0.3 * width^0.55, 0.5, 20) * depthScale.
 */
export function depthFromWidth(
  widthM: number,
  _riverClass: RiverClass,
  depthScale: number,
): number {
  const w = Math.max(1.5, widthM);
  const base = clamp(0.3 * Math.pow(w, 0.55), 0.5, 20.0);
  return clamp(base * clamp(depthScale, 0.2, 3.0), 0.2, 40);
}

function sampleWaterMask(grid: ImageryWaterGrid, wx: number, wz: number): number {
  const half = grid.sizeM * 0.5;
  if (Math.abs(wx) > half || Math.abs(wz) > half) return 0;
  const gx = clamp(Math.round(((wx + half) / grid.sizeM) * (grid.size - 1)), 0, grid.size - 1);
  const gz = clamp(Math.round(((wz + half) / grid.sizeM) * (grid.size - 1)), 0, grid.size - 1);
  return grid.mask[gz * grid.size + gx];
}

/**
 * Measures real river width (metres) perpendicular to a river centerline using
 * the imagery water-detection mask (never displayed). Bridges small 1-cell gaps.
 */
export function measureRealRiverWidth(
  pts: ReadonlyArray<RiverPathPoint>,
  grid: ImageryWaterGrid,
): number | undefined {
  if (pts.length < 2) return undefined;
  const stepM = grid.sizeM / Math.max(1, grid.size - 1);
  const maxProbeM = Math.min(1100, grid.sizeM * 0.32);
  const snapRangeM = Math.min(360, grid.sizeM * 0.12);
  const widths: number[] = [];

  const stride = Math.max(1, Math.floor(pts.length / 10));
  for (let i = 0; i < pts.length; i += stride) {
    const p = pts[i];
    if (Math.abs(p.x) > grid.sizeM * 0.48 || Math.abs(p.z) > grid.sizeM * 0.48) continue;
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const tLen = Math.hypot(tx, tz);
    if (tLen < 1e-3) continue;
    const nx = -tz / tLen;
    const nz = tx / tLen;

    // Locate nearby water center (handles coarse DEM offset on wide rivers like the Danube)
    let centerOff = 0;
    if (!sampleWaterMask(grid, p.x, p.z)) {
      let found = false;
      for (let off = stepM; off <= snapRangeM; off += stepM) {
        if (sampleWaterMask(grid, p.x + nx * off, p.z + nz * off)) {
          centerOff = off;
          found = true;
          break;
        }
        if (sampleWaterMask(grid, p.x - nx * off, p.z - nz * off)) {
          centerOff = -off;
          found = true;
          break;
        }
      }
      if (!found) continue;
    }

    const cx = p.x + nx * centerOff;
    const cz = p.z + nz * centerOff;

    const traceSide = (sign: number): number => {
      let lastWater = 0;
      let dryStreak = 0;
      for (let d = stepM; d <= maxProbeM; d += stepM) {
        if (sampleWaterMask(grid, cx + nx * d * sign, cz + nz * d * sign)) {
          lastWater = d;
          dryStreak = 0;
        } else if (++dryStreak >= 2) {
          break;
        }
      }
      return lastWater;
    };

    const wTotal = traceSide(1) + traceSide(-1) + stepM;
    if (wTotal >= stepM * 1.5 && wTotal <= 2000) {
      widths.push(wTotal);
    }
  }

  if (widths.length < 2) return undefined;
  widths.sort((a, b) => a - b);
  return Math.round(widths[Math.floor(widths.length * 0.55)]);
}

/** Prunes tiny zigzags, self-crossing micro-loops, and redundant collinear points. */
function pruneTinyLoopsAndZigzags(pts: RiverPathPoint[]): RiverPathPoint[] {
  if (pts.length <= 3) return pts.map((p) => ({ ...p }));

  // 1. Prune short hairpin backtracking loops
  const out: RiverPathPoint[] = [{ ...pts[0] }];
  let i = 0;
  while (i < pts.length - 1) {
    let jumpTo = i + 1;
    const p = pts[i];
    const loopThresh = Math.max(24, p.widthM * 0.9);
    const maxLook = Math.min(pts.length - 1, i + 8);
    for (let k = maxLook; k > i + 2; k--) {
      const q = pts[k];
      if (Math.hypot(q.x - p.x, q.z - p.z) < loopThresh) {
        jumpTo = k;
        break;
      }
    }
    out.push({ ...pts[jumpTo] });
    i = jumpTo;
  }

  // 2. Remove sharp 1-point spike zigzags smaller than width
  if (out.length >= 4) {
    const cleaned: RiverPathPoint[] = [out[0]];
    for (let j = 1; j < out.length - 1; j++) {
      const a = cleaned[cleaned.length - 1];
      const b = out[j];
      const c = out[j + 1];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const bcx = c.x - b.x;
      const bcz = c.z - b.z;
      const lab = Math.hypot(abx, abz);
      const lbc = Math.hypot(bcx, bcz);
      if (lab < 1e-3 || lbc < 1e-3) continue;
      const cosA = (abx * bcx + abz * bcz) / (lab * lbc);
      if (cosA < -0.55 && Math.min(lab, lbc) < Math.max(40, b.widthM * 1.4)) {
        continue; // drop spike reversal
      }
      cleaned.push(b);
    }
    cleaned.push(out[out.length - 1]);
    return cleaned;
  }
  return out;
}

function lerpPoint(a: RiverPathPoint, b: RiverPathPoint, t: number): RiverPathPoint {
  return {
    x: lerp(a.x, b.x, t),
    z: lerp(a.z, b.z, t),
    y: lerp(a.y, b.y, t),
    widthM: lerp(a.widthM, b.widthM, t),
    depthM: lerp(a.depthM, b.depthM, t),
    speed: lerp(a.speed, b.speed, t),
    slope: lerp(a.slope, b.slope, t),
  };
}

/** Resamples a polyline to roughly uniform arc-length spacing while pinning endpoints. */
function resampleUniform(pts: RiverPathPoint[], targetSpacingM: number, maxSegs = 320): RiverPathPoint[] {
  if (pts.length < 2) return pts.map((p) => ({ ...p }));
  const cum = new Float32Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  const totalLen = cum[pts.length - 1];
  if (totalLen < 1e-3) return [pts[0], pts[pts.length - 1]];

  const segs = Math.max(2, Math.min(maxSegs, Math.round(totalLen / Math.max(6, targetSpacingM))));
  const out: RiverPathPoint[] = [{ ...pts[0] }];
  let cursor = 0;
  for (let s = 1; s < segs; s++) {
    const dist = (s / segs) * totalLen;
    while (cursor < pts.length - 2 && cum[cursor + 1] < dist) cursor++;
    const segLen = Math.max(1e-6, cum[cursor + 1] - cum[cursor]);
    const t = clamp((dist - cum[cursor]) / segLen, 0, 1);
    out.push(lerpPoint(pts[cursor], pts[cursor + 1], t));
  }
  out.push({ ...pts[pts.length - 1] });
  return out;
}

/** Optional controls for coarse D8 valley-following river smoothing. */
export interface SmoothRiverOptions {
  /** Max lateral distance (m) to search perpendicular for the local lowland / valley floor (thalweg). 0 disables. */
  thalwegSearchM?: number;
  /** Number of coarse corner-smoothing passes applied BEFORE splining to dissolve D8 stair-steps. */
  coarseSmoothPasses?: number;
  /** Enable slope/ridge-aware curve relaxation so mountain valleys curve smoothly instead of locking to D8 steps. */
  valleyFollowMode?: boolean;
  /** Coarse source grid spacing (m); scales minimum sweeping bend radius to dissolve grid-scale kinks. */
  sourceCellSizeM?: number;
  /** Lower bound on final resampled vertex spacing (m). */
  minSpacingM?: number;
  /** Upper bound on final resampled vertex spacing (m). */
  maxSpacingM?: number;
  /** Inner high-res map half-size (m) for context. */
  innerHalfM?: number;
  /** Optional upstream continuation point (e.g. main stem entering a junction) for C1 tangent continuity. */
  startNeighbor?: { x: number; z: number };
  /** Optional downstream continuation point (e.g. main stem leaving a junction) for C1 tangent continuity. */
  endNeighbor?: { x: number; z: number };
}

/** Checks whether the straight chord from (ax, az) to (bx, bz) crosses a ridge significantly higher than both endpoints. */
function segmentCrossesRidge(
  sampleElev: (wx: number, wz: number) => number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  maxBarrierM: number,
): boolean {
  const ha = sampleElev(ax, az);
  const hb = sampleElev(bx, bz);
  const roof = Math.max(ha, hb) + maxBarrierM;
  for (const t of [0.25, 0.5, 0.75]) {
    if (sampleElev(lerp(ax, bx, t), lerp(az, bz, t)) > roof) return true;
  }
  return false;
}

/**
 * Coarse D8 stair-step dissolution (guarded Laplacian smoothing + Chaikin corner-cutting)
 * applied directly on the raw grid vertices BEFORE uniform resampling, so straight vertical /
 * horizontal / 45° runs and sharp elbows melt into natural sweeping arcs instead of freezing
 * into collinear segments.
 */
function smoothCoarseControlPolyline(
  pts: RiverPathPoint[],
  passes: number,
  sampleElev?: (wx: number, wz: number) => number,
  valleyFollowMode = false,
): RiverPathPoint[] {
  if (pts.length < 3 || passes <= 0) return pts.map((p) => ({ ...p }));
  let work = pts.map((p) => ({ ...p }));

  // 1. Damped Laplacian passes collapse D8 zigzags/stair-steps (E, SE, E, SE -> smooth diagonal arc)
  for (let pass = 0; pass < passes; pass++) {
    const n = work.length;
    if (n < 3) break;
    const nextX = new Float32Array(n);
    const nextZ = new Float32Array(n);
    nextX[0] = work[0].x;
    nextZ[0] = work[0].z;
    nextX[n - 1] = work[n - 1].x;
    nextZ[n - 1] = work[n - 1].z;

    for (let i = 1; i < n - 1; i++) {
      const a = work[i - 1];
      const b = work[i];
      const c = work[i + 1];
      const midX = (a.x + c.x) * 0.5;
      const midZ = (a.z + c.z) * 0.5;
      // Blend toward midpoint; keep endpoints pinned gracefully
      const endFade = n > 6 ? clamp(Math.min(i, n - 1 - i) / 2.2, 0.45, 1.0) : 0.7;
      const alpha = 0.52 * endFade;
      let cx = lerp(b.x, midX, alpha);
      let cz = lerp(b.z, midZ, alpha);

      if (sampleElev) {
        const oldH = sampleElev(b.x, b.z);
        const hA = sampleElev(a.x, a.z);
        const hC = sampleElev(c.x, c.z);
        const avgNbH = (hA + hC) * 0.5;
        const localRelief = Math.max(Math.abs(hA - oldH), Math.abs(hC - oldH), Math.abs(hA - hC));
        const maxClimb = valleyFollowMode
          ? clamp(Math.max(4.5, b.depthM * 1.8, localRelief * 0.28), 4.5, 22)
          : Math.max(1.2, b.depthM * 0.55);
        const ridgeBarrier = valleyFollowMode
          ? clamp(Math.max(6.0, b.depthM * 2.5, localRelief * 0.4), 6.0, 30)
          : Math.max(1.8, b.depthM * 0.8);

        let accepted = false;
        for (const scale of [1.0, 0.65, 0.35]) {
          const tx = lerp(b.x, cx, scale);
          const tz = lerp(b.z, cz, scale);
          const candH = sampleElev(tx, tz);
          if (
            candH <= Math.max(oldH, avgNbH) + maxClimb &&
            !segmentCrossesRidge(sampleElev, a.x, a.z, tx, tz, ridgeBarrier) &&
            !segmentCrossesRidge(sampleElev, tx, tz, c.x, c.z, ridgeBarrier)
          ) {
            cx = tx;
            cz = tz;
            accepted = true;
            break;
          }
        }
        if (!accepted) {
          cx = b.x;
          cz = b.z;
        }
      }
      nextX[i] = cx;
      nextZ[i] = cz;
    }

    for (let i = 1; i < n - 1; i++) {
      work[i].x = nextX[i];
      work[i].z = nextZ[i];
    }
  }

  // 2. Single guarded Chaikin corner-cutting pass rounds sharp remaining 45°/90° D8 bends
  //    into wide C1 arcs while pinning the exact first and last points for clean junctions.
  if (work.length >= 3 && valleyFollowMode) {
    const out: RiverPathPoint[] = [{ ...work[0] }];
    for (let i = 0; i < work.length - 1; i++) {
      const p0 = work[i];
      const p1 = work[i + 1];
      const q = lerpPoint(p0, p1, 0.25);
      const r = lerpPoint(p0, p1, 0.75);
      if (i > 0) out.push(q);
      if (i < work.length - 2) out.push(r);
    }
    out.push({ ...work[work.length - 1] });
    work = out;
  }

  return work;
}

/**
 * Centripetal Catmull-Rom spline (alpha = 0.5) with phantom endpoint tangents.
 * Mathematically eliminates cusps, overshoot loops, and sharp corners across uneven segment lengths.
 */
function evalCentripetalCatmullRom(
  pts: RiverPathPoint[],
  targetStepM: number,
  sampleElev?: (wx: number, wz: number) => number,
  valleyFollowMode = false,
  startNeighbor?: { x: number; z: number },
  endNeighbor?: { x: number; z: number },
): RiverPathPoint[] {
  if (pts.length < 3) return pts.map((p) => ({ ...p }));
  const n = pts.length;
  const out: RiverPathPoint[] = [];

  const evalSeg = (
    p0x: number, p0z: number,
    p1x: number, p1z: number,
    p2x: number, p2z: number,
    p3x: number, p3z: number,
    u: number,
  ): { x: number; z: number } => {
    const d01 = Math.max(1e-3, Math.sqrt(Math.hypot(p1x - p0x, p1z - p0z)));
    const d12 = Math.max(1e-3, Math.sqrt(Math.hypot(p2x - p1x, p2z - p1z)));
    const d23 = Math.max(1e-3, Math.sqrt(Math.hypot(p3x - p2x, p3z - p2z)));
    const t0 = 0;
    const t1 = t0 + d01;
    const t2 = t1 + d12;
    const t3 = t2 + d23;
    const t = lerp(t1, t2, u);

    const a1x = ((t1 - t) / (t1 - t0)) * p0x + ((t - t0) / (t1 - t0)) * p1x;
    const a1z = ((t1 - t) / (t1 - t0)) * p0z + ((t - t0) / (t1 - t0)) * p1z;
    const a2x = ((t2 - t) / (t2 - t1)) * p1x + ((t - t1) / (t2 - t1)) * p2x;
    const a2z = ((t2 - t) / (t2 - t1)) * p1z + ((t - t1) / (t2 - t1)) * p2z;
    const a3x = ((t3 - t) / (t3 - t2)) * p2x + ((t - t2) / (t3 - t2)) * p3x;
    const a3z = ((t3 - t) / (t3 - t2)) * p2z + ((t - t2) / (t3 - t2)) * p3z;

    const b1x = ((t2 - t) / (t2 - t0)) * a1x + ((t - t0) / (t2 - t0)) * a2x;
    const b1z = ((t2 - t) / (t2 - t0)) * a1z + ((t - t0) / (t2 - t0)) * a2z;
    const b2x = ((t3 - t) / (t3 - t1)) * a2x + ((t - t1) / (t3 - t1)) * a3x;
    const b2z = ((t3 - t) / (t3 - t1)) * a2z + ((t - t1) / (t3 - t1)) * a3z;

    const cx = ((t2 - t) / (t2 - t1)) * b1x + ((t - t1) / (t2 - t1)) * b2x;
    const cz = ((t2 - t) / (t2 - t1)) * b1z + ((t - t1) / (t2 - t1)) * b2z;
    return { x: cx, z: cz };
  };

  for (let i = 0; i < n - 1; i++) {
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p0x = i > 0 ? pts[i - 1].x : startNeighbor ? startNeighbor.x : 2 * p1.x - p2.x;
    const p0z = i > 0 ? pts[i - 1].z : startNeighbor ? startNeighbor.z : 2 * p1.z - p2.z;
    const p3x = i + 2 < n ? pts[i + 2].x : endNeighbor ? endNeighbor.x : 2 * p2.x - p1.x;
    const p3z = i + 2 < n ? pts[i + 2].z : endNeighbor ? endNeighbor.z : 2 * p2.z - p1.z;

    const segLen = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    const steps = Math.max(1, Math.min(12, Math.ceil(segLen / Math.max(8, targetStepM))));
    const h1 = sampleElev ? sampleElev(p1.x, p1.z) : 0;
    const h2 = sampleElev ? sampleElev(p2.x, p2.z) : 0;
    const maxRise = valleyFollowMode
      ? clamp(Math.max(4.0, Math.max(p1.depthM, p2.depthM) * 1.8, Math.abs(h2 - h1) * 0.3), 4.0, 20)
      : Math.max(1.2, Math.max(p1.depthM, p2.depthM) * 0.55);

    for (let s = 0; s < steps; s++) {
      const u = s / steps;
      const ev = evalSeg(p0x, p0z, p1.x, p1.z, p2.x, p2.z, p3x, p3z, u);
      let x = ev.x;
      let z = ev.z;
      if (sampleElev && s > 0) {
        const lx = lerp(p1.x, p2.x, u);
        const lz = lerp(p1.z, p2.z, u);
        const baseH = lerp(h1, h2, u);
        const candH = sampleElev(x, z);
        const midH = sampleElev((x + lx) * 0.5, (z + lz) * 0.5);
        if (candH > baseH + maxRise || midH > baseH + maxRise) {
          const allow = candH > baseH ? clamp(maxRise / Math.max(0.01, candH - baseH), 0, 1) * 0.65 : 0;
          x = lerp(lx, x, allow);
          z = lerp(lz, z, allow);
          if (sampleElev(x, z) > baseH + maxRise) {
            x = lx;
            z = lz;
          }
        }
      }
      out.push({
        x,
        z,
        y: lerp(p1.y, p2.y, u),
        widthM: Math.max(1.5, lerp(p1.widthM, p2.widthM, u)),
        depthM: Math.max(0.2, lerp(p1.depthM, p2.depthM, u)),
        speed: lerp(p1.speed, p2.speed, u),
        slope: lerp(p1.slope, p2.slope, u),
      });
    }
  }
  out.push({ ...pts[n - 1] });
  return out;
}

/**
 * Elastic thalweg (valley-floor) relaxation:
 * Gently glides interior points downhill into the true local lowland between mountain legs/spurs
 * while simultaneously resisting sharp kinks via a chord-smoothing term.
 * Never crosses a ridge barrier, keeps flat plains centered, and keeps endpoints strictly pinned.
 */
function relaxIntoValleyFloor(
  pts: RiverPathPoint[],
  sampleElev: (wx: number, wz: number) => number,
  searchRadiusM: number,
  passes: number,
  thalwegWeight = 0.45,
  smoothWeight = 0.25,
  maxStepsPerSide = 5,
): void {
  const n = pts.length;
  if (n < 4 || searchRadiusM <= 1 || passes <= 0) return;

  const tmpX = new Float32Array(n);
  const tmpZ = new Float32Array(n);
  const hCache = new Float32Array(n);
  const cumLen = new Float32Array(n);
  for (let i = 1; i < n; i++) {
    cumLen[i] = cumLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  }
  const totalLen = cumLen[n - 1];
  const fadeLenM = Math.min(totalLen * 0.25, Math.max(80, searchRadiusM * 1.4));
  const stepM = Math.max(10, searchRadiusM / maxStepsPerSide);

  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < n; i++) {
      tmpX[i] = pts[i].x;
      tmpZ[i] = pts[i].z;
      hCache[i] = sampleElev(pts[i].x, pts[i].z);
    }

    for (let i = 1; i < n - 1; i++) {
      const p = pts[i];
      const prev = pts[Math.max(0, i - 2)];
      const next = pts[Math.min(n - 1, i + 2)];
      const tx = next.x - prev.x;
      const tz = next.z - prev.z;
      const tLen = Math.hypot(tx, tz);
      if (tLen < 1e-3) continue;
      const nx = -tz / tLen;
      const nz = tx / tLen;

      const endDist = Math.min(cumLen[i], totalLen - cumLen[i]);
      const endFade = fadeLenM > 1 ? clamp(endDist / fadeLenM, 0, 1) : 1;
      const effFade = endFade * endFade * (3 - 2 * endFade);
      if (effFade < 0.02) continue;

      const h0 = hCache[i];
      // Stop climbing outward once terrain rises past this barrier (prevents jumping over ridges into another valley)
      const barrierM = Math.max(4.5, p.depthM * 1.8);

      let bestOff = 0;
      let bestScore = h0;
      let bestH = h0;
      let bestSign = 0;
      let bestK = 0;
      let bestHL = h0;
      let bestHR = h0;

      for (const sign of [-1, 1]) {
        let localMinH = h0;
        let prevH = h0;
        let lastBestKHere = -1;
        let lastBestHLHere = h0;
        let lastBestHRHere = h0;
        for (let k = 1; k <= maxStepsPerSide; k++) {
          const off = k * stepM * sign;
          const sx = p.x + nx * off;
          const sz = p.z + nz * off;
          const sh = sampleElev(sx, sz);
          if (k - 1 === lastBestKHere) lastBestHRHere = sh;
          if (sh < localMinH) localMinH = sh;
          // Stop marching past a ridge/steep opposite valley wall
          if (sh > Math.min(h0, localMinH) + barrierM) break;
          // Tiny distance penalty keeps rivers centered and smooth on perfectly flat plains
          const distPenalty = (k / maxStepsPerSide) * 0.75;
          const score = sh + distPenalty;
          if (score < bestScore) {
            bestScore = score;
            bestOff = off;
            bestH = sh;
            bestSign = sign;
            bestK = k;
            bestHL = prevH;
            lastBestKHere = k;
            lastBestHLHere = prevH;
            lastBestHRHere = sh;
          }
          prevH = sh;
        }
        if (bestSign === sign && lastBestKHere === bestK) {
          bestHL = lastBestHLHere;
          bestHR = lastBestKHere < maxStepsPerSide ? lastBestHRHere : bestH;
        }
      }

      // Continuous sub-step parabolic refinement removes discrete bucket snapping across V-valleys
      if (bestK > 0 && bestK < maxStepsPerSide) {
        const denom = 2 * (bestHL - 2 * bestH + bestHR);
        if (denom > 1e-4) {
          const frac = clamp((bestHL - bestHR) / denom, -0.5, 0.5);
          const refOff = bestOff + frac * stepM * bestSign;
          const refH = sampleElev(p.x + nx * refOff, p.z + nz * refOff);
          if (refH <= bestH + 0.05) {
            bestOff = refOff;
            bestH = refH;
          }
        }
      }

      // Only pull noticeably laterally when there is genuine lower terrain OR subtle downhill guidance
      const targetX = p.x + nx * bestOff;
      const targetZ = p.z + nz * bestOff;
      const chordX = (pts[i - 1].x + pts[i + 1].x) * 0.5;
      const chordZ = (pts[i - 1].z + pts[i + 1].z) * 0.5;

      // Stronger valley pull when the floor drop is significant
      const dropM = Math.max(0, h0 - bestH);
      const dropBoost = clamp(dropM / 1.5, 0, 1);
      const tw = thalwegWeight * (0.25 + 0.75 * dropBoost) * effFade;
      const sw = smoothWeight * effFade;

      const candX = p.x + (targetX - p.x) * tw + (chordX - p.x) * sw;
      const candZ = p.z + (targetZ - p.z) * tw + (chordZ - p.z) * sw;

      // Reject accidental climb above valley floor caused by chord term on tight spurs
      const candH = sampleElev(candX, candZ);
      const nbAvgH = (hCache[i - 1] + hCache[i + 1]) * 0.5;
      if (candH <= Math.max(h0, nbAvgH) + Math.max(3.0, p.depthM * 1.4)) {
        tmpX[i] = candX;
        tmpZ[i] = candZ;
      } else if (dropM > 0.15) {
        // Pure downhill valley slide when chord pull would climb
        tmpX[i] = lerp(p.x, targetX, tw);
        tmpZ[i] = lerp(p.z, targetZ, tw);
      }
    }

    for (let i = 1; i < n - 1; i++) {
      pts[i].x = tmpX[i];
      pts[i].z = tmpZ[i];
    }
  }
}

/** Computes signed turning curvature (1/m): positive = turning left, negative = turning right. */
export function computePathCurvature(pts: RiverPathPoint[]): void {
  if (pts.length === 0) return;
  pts[0].curvature = 0;
  pts[pts.length - 1].curvature = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const bcx = c.x - b.x;
    const bcz = c.z - b.z;
    const lab = Math.hypot(abx, abz);
    const lbc = Math.hypot(bcx, bcz);
    if (lab < 1e-3 || lbc < 1e-3) {
      b.curvature = 0;
      continue;
    }
    const cross = abx * bcz - abz * bcx;
    const dot = abx * bcx + abz * bcz;
    const turn = Math.atan2(cross, dot); // signed angle [-PI, PI]
    const arc = (lab + lbc) * 0.5;
    b.curvature = clamp(turn / Math.max(1e-3, arc), -0.08, 0.08);
  }
}

/**
 * Checks whether moving a point from (ox, oz) to (cx, cz) climbs a valley wall or crosses a ridge
 * relative to neighbors (ax, az) and (bx, bz).
 */
function moveClimbsTerrainOrRidge(
  sampleElev: (wx: number, wz: number) => number,
  ox: number,
  oz: number,
  cx: number,
  cz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  maxClimbM: number,
  oldH: number,
  hA: number,
  hB: number,
): boolean {
  const candH = sampleElev(cx, cz);
  const refH = Math.max(oldH, Math.min(hA, hB));
  if (candH > oldH + maxClimbM && candH > refH + maxClimbM * 0.5) return true;
  // Midpoint ridge check prevents pulling segments across a steep spur
  const hPrev = sampleElev((ax + cx) * 0.5, (az + cz) * 0.5);
  const hNext = sampleElev((cx + bx) * 0.5, (cz + bz) * 0.5);
  const roof = Math.max(oldH, Math.max(hA, hB)) + maxClimbM * 1.35;
  if (hPrev > roof || hNext > roof) return true;
  return false;
}

/**
 * Full XZ smoothing pipeline:
 * 1. Prune tiny loops & zigzags
 * 2. Optional coarse D8 corner dissolution (before uniform resampling so straight grid runs dissolve!)
 * 3. Fit smooth centripetal Catmull-Rom spline directly on the smoothed coarse nodes (endpoints pinned)
 * 4. Optional elastic thalweg relaxation (glides the curve into the true lowland around mountain legs)
 * 5. Iteratively enforce minimum bend radius >= minBendMult * widthM (ridge-aware in valleyFollowMode)
 * 6. Final light downhill settle pass + compact uniform resample + smooth widths + signed curvature
 * 7. Keep water surface non-increasing (callers should re-sample terrain along finalized XZ after this)
 */
export function smoothRiverPath(
  rawPts: RiverPathPoint[],
  minBendMult = 2.5,
  sampleElev?: (wx: number, wz: number) => number,
  options?: SmoothRiverOptions,
): RiverPathPoint[] {
  if (rawPts.length < 2) return rawPts.map((p) => ({ ...p }));

  const valleyFollowMode = Boolean(options?.valleyFollowMode);
  const thalwegSearchM = options?.thalwegSearchM ?? 0;
  const coarseSmoothPasses = options?.coarseSmoothPasses ?? (valleyFollowMode ? 2 : 0);
  const sourceCellSizeM = options?.sourceCellSizeM ?? 0;
  const minSpacingM = options?.minSpacingM ?? 14;
  const maxSpacingM = options?.maxSpacingM ?? 90;

  const pruned = pruneTinyLoopsAndZigzags(rawPts);
  let maxW = 10;
  for (const p of pruned) {
    if (p.widthM > maxW) maxW = p.widthM;
  }

  // Compute natural target vertex spacing along the finalized curve
  const spacingM = clamp(Math.max(maxW * 0.55, valleyFollowMode ? 22 : 14), minSpacingM, maxSpacingM);

  // 2. Smooth coarse D8 control nodes BEFORE uniform resampling so corners sweep widely
  const coarseControl = coarseSmoothPasses > 0
    ? smoothCoarseControlPolyline(pruned, coarseSmoothPasses, sampleElev, valleyFollowMode)
    : pruned;

  // 3. Fit centripetal Catmull-Rom spline directly on the smoothed control polyline
  const splined = evalCentripetalCatmullRom(
    coarseControl,
    spacingM,
    sampleElev,
    valleyFollowMode,
    options?.startNeighbor,
    options?.endNeighbor,
  );

  // Resample uniformly before elastic relaxation so every vertex has balanced leverage
  const work = resampleUniform(splined, spacingM, 200);

  // 4. First thalweg/valley-floor pass pulls coarse D8 path into the real curving lowland around spurs
  if (sampleElev && thalwegSearchM > 1) {
    relaxIntoValleyFloor(work, sampleElev, thalwegSearchM, 3, 0.48, 0.28, 5);
  }

  // 5. Iterative bend-radius relaxation (Laplacian smoothing triggered wherever R < minR)
  const n = work.length;
  if (n >= 4) {
    const tmpX = new Float32Array(n);
    const tmpZ = new Float32Array(n);
    const hCache = new Float32Array(n);
    const maxPasses = valleyFollowMode ? (maxW > 120 ? 18 : 14) : maxW > 120 ? 18 : 10;

    for (let pass = 0; pass < maxPasses; pass++) {
      let adjusted = false;
      for (let i = 0; i < n; i++) {
        tmpX[i] = work[i].x;
        tmpZ[i] = work[i].z;
        if (sampleElev) hCache[i] = sampleElev(work[i].x, work[i].z);
      }
      for (let i = 1; i < n - 1; i++) {
        const a = work[i - 1];
        const b = work[i];
        const c = work[i + 1];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const bcx = c.x - b.x;
        const bcz = c.z - b.z;
        const lab = Math.hypot(abx, abz);
        const lbc = Math.hypot(bcx, bcz);
        if (lab < 1e-3 || lbc < 1e-3) continue;

        const cosA = clamp((abx * bcx + abz * bcz) / (lab * lbc), -1, 1);
        const turnAngle = Math.acos(cosA);
        const sinHalf = Math.sin(turnAngle * 0.5);
        const arc = (lab + lbc) * 0.5;
        const radius = sinHalf > 1e-4 ? arc / (2 * sinHalf) : Infinity;
        const minR = clamp(
          Math.max(b.widthM * minBendMult, sourceCellSizeM * 0.9),
          8,
          950,
        );

        if (radius < minR) {
          const endFade = clamp(Math.min(i, n - 1 - i) / 3, 0.25, 1.0);
          const alpha = clamp(0.5 * (1 - radius / minR) + 0.18, 0.12, 0.55) * endFade;
          const nx = lerp(b.x, (a.x + c.x) * 0.5, alpha);
          const nz = lerp(b.z, (a.z + c.z) * 0.5, alpha);
          if (sampleElev) {
            const oldH = hCache[i];
            const hA = hCache[i - 1];
            const hC = hCache[i + 1];
            let maxClimb = Math.max(1.0, b.depthM * 0.5);
            if (valleyFollowMode) {
              const localRelief = Math.max(Math.abs(hA - oldH), Math.abs(hC - oldH));
              maxClimb = clamp(Math.max(4.0, b.depthM * 1.6, localRelief * 0.35), 4.0, 22);
            }
            let moved = false;
            for (const scale of [1.0, 0.6, 0.3]) {
              const sx = lerp(b.x, nx, scale);
              const sz = lerp(b.z, nz, scale);
              if (!moveClimbsTerrainOrRidge(sampleElev, b.x, b.z, sx, sz, a.x, a.z, c.x, c.z, maxClimb, oldH, hA, hC)) {
                tmpX[i] = sx;
                tmpZ[i] = sz;
                adjusted = true;
                moved = true;
                break;
              }
            }
            if (!moved) continue;
          } else {
            tmpX[i] = nx;
            tmpZ[i] = nz;
            adjusted = true;
          }
        }
      }
      if (!adjusted) break;
      for (let i = 1; i < n - 1; i++) {
        work[i].x = tmpX[i];
        work[i].z = tmpZ[i];
      }
    }
  }

  // 6. Final light downhill settle keeps rounded bends tucked cleanly inside the valley trough,
  //    followed by a gentle curvature polish so zero discrete snap-kinks can remain.
  if (sampleElev && thalwegSearchM > 1) {
    relaxIntoValleyFloor(work, sampleElev, thalwegSearchM * 0.5, 1, 0.36, 0.24, 3);
  }
  if (valleyFollowMode && work.length >= 4) {
    const fn = work.length;
    const fx = new Float32Array(fn);
    const fz = new Float32Array(fn);
    for (let pass = 0; pass < 3; pass++) {
      fx[0] = work[0].x;
      fz[0] = work[0].z;
      fx[fn - 1] = work[fn - 1].x;
      fz[fn - 1] = work[fn - 1].z;
      for (let i = 1; i < fn - 1; i++) {
        const nx = work[i - 1].x * 0.25 + work[i].x * 0.5 + work[i + 1].x * 0.25;
        const nz = work[i - 1].z * 0.25 + work[i].z * 0.5 + work[i + 1].z * 0.25;
        if (sampleElev && Math.hypot(nx - work[i].x, nz - work[i].z) > 1.0) {
          const oldH = sampleElev(work[i].x, work[i].z);
          const candH = sampleElev(nx, nz);
          const maxRise = Math.max(4.5, work[i].depthM * 1.8);
          if (candH > oldH + maxRise) {
            fx[i] = lerp(work[i].x, nx, 0.35);
            fz[i] = lerp(work[i].z, nz, 0.35);
            continue;
          }
        }
        fx[i] = nx;
        fz[i] = nz;
      }
      for (let i = 1; i < fn - 1; i++) {
        work[i].x = fx[i];
        work[i].z = fz[i];
      }
    }
  }

  // Final compact uniform resample so SDF capsule passes & 2D overlays stay crisp and smooth
  const finalPts = resampleUniform(work, clamp(maxW * 0.5, minSpacingM, maxSpacingM), 200);
  smoothRiverWidths(finalPts, 3);
  computePathCurvature(finalPts);

  // Enforce non-increasing water surface (no artificial trenching on flat plains)
  for (let i = 1; i < finalPts.length; i++) {
    if (finalPts[i].y > finalPts[i - 1].y) {
      finalPts[i].y = finalPts[i - 1].y;
    }
  }
  return finalPts;
}

/** Smooths river width & depth transitions along arc length so channels never jump abruptly. */
export function smoothRiverWidths(pts: RiverPathPoint[], passes = 3): void {
  const n = pts.length;
  if (n < 3 || passes <= 0) return;
  const bufW = new Float32Array(n);
  const bufD = new Float32Array(n);
  for (let pass = 0; pass < passes; pass++) {
    bufW[0] = pts[0].widthM;
    bufD[0] = pts[0].depthM;
    bufW[n - 1] = pts[n - 1].widthM;
    bufD[n - 1] = pts[n - 1].depthM;
    for (let i = 1; i < n - 1; i++) {
      bufW[i] = pts[i - 1].widthM * 0.25 + pts[i].widthM * 0.5 + pts[i + 1].widthM * 0.25;
      bufD[i] = pts[i - 1].depthM * 0.25 + pts[i].depthM * 0.5 + pts[i + 1].depthM * 0.25;
    }
    for (let i = 1; i < n - 1; i++) {
      pts[i].widthM = Math.max(1.5, bufW[i]);
      pts[i].depthM = Math.max(0.2, bufD[i]);
    }
  }
}

export interface RiverProfileResult {
  points: RiverPathPoint[];
  /** Raw sampled center elevation at each final point, for cut-depth detection. */
  rawCenterElev: Float32Array;
  /** Maximum cut (centerElev - waterY) across the reach. */
  maxCutM: number;
}

/**
 * Samples terrain along a finalized river XZ path at center and both banks every <= 8 m
 * (plus intermediate samples for wide rivers up to 2000 m). Sets water level to min(samples) - 0.4 m.
 * Inserts intermediate points wherever steep slopes or dips deviate from linear interpolation
 * so steep reaches follow the slope as rapids with no flat shelves sticking out in the air.
 */
export function sampleRiverProfile(
  pts: ReadonlyArray<RiverPathPoint>,
  sampleElev: (wx: number, wz: number) => number,
  minVisibleWidthM = 8,
  innerHalfM = Infinity,
  sampleStepM = 8,
  bankMarginM = 0,
  clampToExisting = false,
): RiverProfileResult {
  if (pts.length === 0) {
    return { points: [], rawCenterElev: new Float32Array(0), maxCutM: 0 };
  }
  const extraMargin = Math.max(0, Math.min(bankMarginM, 3.0));
  if (pts.length === 1) {
    const p = pts[0];
    const ch = sampleElev(p.x, p.z);
    const y = clampToExisting ? Math.min(p.y, ch - 0.4) : ch - 0.4;
    return {
      points: [{ ...p, y }],
      rawCenterElev: new Float32Array([ch]),
      maxCutM: Math.max(0, ch - y),
    };
  }

  const crossMin = (wx: number, wz: number, nx: number, nz: number, widthM: number): { minH: number; centerH: number } => {
    const hw = Math.max(minVisibleWidthM, widthM) * 0.5 + extraMargin;
    const centerH = sampleElev(wx, wz);
    let minH = centerH;
    // Sample evenly across [-hw, +hw] at <= 25 m spacing (capped at 21 probes total)
    // so wide rivers (200–2000 m) never miss low valley channels or dips between probes.
    const halfSteps = Math.max(1, Math.min(10, Math.ceil(hw / 25)));
    for (let k = 1; k <= halfSteps; k++) {
      const off = (k / halfSteps) * hw;
      const lH = sampleElev(wx + nx * off, wz + nz * off);
      const rH = sampleElev(wx - nx * off, wz - nz * off);
      if (lH < minH) minH = lH;
      if (rH < minH) minH = rH;
    }
    return { minH, centerH };
  };

  const densePts: RiverPathPoint[] = [];
  const rawCenters: number[] = [];
  const padBound = Number.isFinite(innerHalfM) ? innerHalfM + 120 : Infinity;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 1e-4) continue;
    const nx = -dz / segLen;
    const nz = dx / segLen;

    const nearInner =
      Math.max(Math.abs(a.x), Math.abs(b.x)) <= padBound + Math.max(a.widthM, b.widthM) * 0.5 &&
      Math.max(Math.abs(a.z), Math.abs(b.z)) <= padBound + Math.max(a.widthM, b.widthM) * 0.5;
    const step = nearInner ? Math.min(8, Math.max(2, sampleStepM)) : Math.max(32, segLen / 4);
    const numSteps = Math.max(1, Math.ceil(segLen / step));

    // Sample all <= 8 m points along this segment
    const segSamples: Array<{ t: number; y: number; centerH: number }> = [];
    for (let s = 0; s <= numSteps; s++) {
      const t = s / numSteps;
      const wx = lerp(a.x, b.x, t);
      const wz = lerp(a.z, b.z, t);
      const w = lerp(a.widthM, b.widthM, t);
      const { minH, centerH } = crossMin(wx, wz, nx, nz, w);
      const profY = minH - 0.4;
      const y = clampToExisting ? Math.min(lerp(a.y, b.y, t), profY) : profY;
      segSamples.push({ t, y, centerH });
    }

    // Keep endpoints and greedily split wherever interior samples drop below linear or diverge strongly on rapids
    const keepIdx: number[] = [0];
    const splitStack: Array<[number, number]> = [[0, segSamples.length - 1]];

    while (splitStack.length > 0) {
      const [lo, hi] = splitStack.pop()!;
      if (hi - lo <= 1) continue;
      const yLo = segSamples[lo].y;
      const yHi = segSamples[hi].y;
      let worstIdx = -1;
      let worstErr = 0;
      for (let k = lo + 1; k < hi; k++) {
        const u = (k - lo) / (hi - lo);
        const linY = lerp(yLo, yHi, u);
        const err = Math.abs(segSamples[k].y - linY);
        // Stricter when terrain dips below linear chord (prevents water floating over dips/steep drops)
        const threshold = segSamples[k].y < linY ? 0.08 : 0.35;
        if (err > threshold && err > worstErr) {
          worstErr = err;
          worstIdx = k;
        }
      }
      if (worstIdx >= 0) {
        keepIdx.push(worstIdx);
        splitStack.push([lo, worstIdx], [worstIdx, hi]);
      }
    }

    keepIdx.push(segSamples.length - 1);
    keepIdx.sort((p, q) => p - q);

    for (let ki = 0; ki < keepIdx.length; ki++) {
      const k = keepIdx[ki];
      if (i > 0 && ki === 0) {
        // Merge with previous endpoint by taking the lower level
        const prevIdx = densePts.length - 1;
        if (segSamples[k].y < densePts[prevIdx].y) densePts[prevIdx].y = segSamples[k].y;
        if (segSamples[k].centerH < rawCenters[prevIdx]) rawCenters[prevIdx] = segSamples[k].centerH;
        continue;
      }
      const sm = segSamples[k];
      const base = lerpPoint(a, b, sm.t);
      base.y = sm.y;
      const prevH = segSamples[Math.max(0, k - 1)].centerH;
      const nextH = segSamples[Math.min(segSamples.length - 1, k + 1)].centerH;
      base.slope = Math.max(base.slope, Math.abs(nextH - prevH) / Math.max(1e-3, step * 2));
      densePts.push(base);
      rawCenters.push(sm.centerH);
    }
  }

  // Recompute curvature after any rapid subdivisions
  computePathCurvature(densePts);

  let maxCutM = 0;
  for (let i = 0; i < densePts.length; i++) {
    const cut = rawCenters[i] - densePts[i].y;
    if (cut > maxCutM) maxCutM = cut;
  }

  return {
    points: densePts,
    rawCenterElev: Float32Array.from(rawCenters),
    maxCutM,
  };
}
