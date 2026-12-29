/**
 * Procedural low-poly PS1 natural fallen log geometry builder.
 *
 * Produces slightly irregular 7-to-9-sided organic tree trunk sections with:
 *   - Subtle longitudinal taper and gentle root flare near the butt end
 *   - Mild organic curvature & bark bulge driven deterministically by trunk seed
 *   - Continuous world-scaled bark UVs (zero stretching or jumping when cut)
 *   - Properly sealed circular/irregular concentric wood-ring end caps (zero holes)
 *
 * Dynamic physical logs use a 2-group BufferGeometry compatible directly with
 * `woodLib.entries[woodItem].materials` (`[barkMat, endCapMat]`) — zero material cloning!
 */

import * as THREE from 'three';
import {
  computeSegmentLengthM,
  getTrunkSideCount,
  logHash,
  sampleTrunkRadialWobble,
  sampleTrunkSpine,
  type SavedPhysicalLog,
} from './physicalLogState';

interface RingPoint {
  x: number;
  y: number;
  z: number;
  cos: number;
  sin: number;
}

/** Ensures a triangle winds outward relative to `outDir`. */
function pushTriOut(
  positions: number[],
  uvs: number[],
  colors: number[] | null,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  uax: number, uay: number,
  ubx: number, uby: number,
  ucx: number, ucy: number,
  cax: number, cay: number, caz: number,
  cbx: number, cby: number, cbz: number,
  ccx: number, ccy: number, ccz: number,
  ox: number, oy: number, oz: number,
): void {
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const flip = nx * ox + ny * oy + nz * oz < 0;

  if (!flip) {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    uvs.push(uax, uay, ubx, uby, ucx, ucy);
    if (colors) colors.push(cax, cay, caz, cbx, cby, cbz, ccx, ccy, ccz);
  } else {
    positions.push(ax, ay, az, cx, cy, cz, bx, by, bz);
    uvs.push(uax, uay, ucx, ucy, ubx, uby);
    if (colors) colors.push(cax, cay, caz, ccx, ccy, ccz, cbx, cby, cbz);
  }
}

/** Builds an orthonormal local cross-section basis perpendicular to tangent `(tx, ty, tz)`. */
function tangentBasis(tx: number, ty: number, tz: number): {
  rx: number; ry: number; rz: number;
  ux: number; uy: number; uz: number;
} {
  // Reference up = (0, 1, 0) unless tangent is nearly vertical
  const refX = Math.abs(ty) > 0.9 ? 1 : 0;
  const refY = Math.abs(ty) > 0.9 ? 0 : 1;
  const refZ = 0;

  // right = ref x tangent
  let rx = refY * tz - refZ * ty;
  let ry = refZ * tx - refX * tz;
  let rz = refX * ty - refY * tx;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  // up = tangent x right
  const ux = ty * rz - tz * ry;
  const uy = tz * rx - tx * rz;
  const uz = tx * ry - ty * rx;
  return { rx, ry, rz, ux, uy, uz };
}

const _natRingPool: RingPoint[][] = [];
const _natSpineScratch: Array<{ x: number; y: number; z: number; tx: number; ty: number; tz: number; u: number }> = [];

function getScratchRing(s: number, sides: number): RingPoint[] {
  let ring = _natRingPool[s];
  if (!ring) {
    ring = [];
    _natRingPool[s] = ring;
  }
  while (ring.length < sides) {
    ring.push({ x: 0, y: 0, z: 0, cos: 1, sin: 0 });
  }
  return ring;
}

/**
 * Builds an exact, watertight, low-poly PS1 natural trunk geometry for a SavedPhysicalLog.
 *
 * Groups:
 *   0 — Bark sides (material index 0 -> `barkMat`)
 *   1 — Wood-ring end caps (material index 1 -> `endCapMat`)
 */
export function buildNaturalLogGeometry(log: SavedPhysicalLog): THREE.BufferGeometry {
  const segLen = Math.max(0.18, computeSegmentLengthM(log));
  const sides = getTrunkSideCount(log.seed);
  // Axial subdivisions proportional to length so gentle bends & taper read smoothly yet stay low-poly
  const axialSegs = Math.max(2, Math.min(5, Math.ceil(segLen / 1.15)));
  const twistOffset = logHash(log.seed, 307) * Math.PI * 2;
  const vScale = 0.72; // continuous world-scaled bark tiling along full parent trunk

  for (let s = 0; s <= axialSegs; s++) {
    const frac = s / axialSegs;
    const u = log.u0 + (log.u1 - log.u0) * frac;
    const sp = sampleTrunkSpine(log, u);
    const basis = tangentBasis(sp.tx, sp.ty, sp.tz);
    let spDst = _natSpineScratch[s];
    if (!spDst) {
      spDst = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 1, u: 0 };
      _natSpineScratch[s] = spDst;
    }
    spDst.x = sp.x;
    spDst.y = sp.y;
    spDst.z = sp.z;
    spDst.tx = sp.tx;
    spDst.ty = sp.ty;
    spDst.tz = sp.tz;
    spDst.u = u;

    const ring = getScratchRing(s, sides);
    for (let i = 0; i < sides; i++) {
      const ang = (i / sides) * Math.PI * 2 + twistOffset;
      const wobble = sampleTrunkRadialWobble(log.seed, u, ang);
      const r = sp.radius * wobble;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const pt = ring[i];
      pt.x = sp.x + (basis.rx * ca + basis.ux * sa) * r;
      pt.y = sp.y + (basis.ry * ca + basis.uy * sa) * r;
      pt.z = sp.z + (basis.rz * ca + basis.uz * sa) * r;
      pt.cos = ca;
      pt.sin = sa;
    }
  }
  const rings = _natRingPool;
  const ringSpine = _natSpineScratch;

  // Pre-allocate exact vertex buffers (zero dynamic array resizing/GC during repeated cutting!)
  const barkVertCount = axialSegs * sides * 6;
  const capVertCount = sides * 6;
  const totalVertCount = barkVertCount + capVertCount;
  const positions = new Float32Array(totalVertCount * 3);
  const uvs = new Float32Array(totalVertCount * 2);
  let pOff = 0;
  let uOff = 0;

  const writeTriOut = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    uax: number, uay: number,
    ubx: number, uby: number,
    ucx: number, ucy: number,
    ox: number, oy: number, oz: number,
  ) => {
    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    positions[pOff] = ax;
    positions[pOff + 1] = ay;
    positions[pOff + 2] = az;
    uvs[uOff] = uax;
    uvs[uOff + 1] = uay;
    if (nx * ox + ny * oy + nz * oz >= 0) {
      positions[pOff + 3] = bx;
      positions[pOff + 4] = by;
      positions[pOff + 5] = bz;
      positions[pOff + 6] = cx;
      positions[pOff + 7] = cy;
      positions[pOff + 8] = cz;
      uvs[uOff + 2] = ubx;
      uvs[uOff + 3] = uby;
      uvs[uOff + 4] = ucx;
      uvs[uOff + 5] = ucy;
    } else {
      positions[pOff + 3] = cx;
      positions[pOff + 4] = cy;
      positions[pOff + 5] = cz;
      positions[pOff + 6] = bx;
      positions[pOff + 7] = by;
      positions[pOff + 8] = bz;
      uvs[uOff + 2] = ucx;
      uvs[uOff + 3] = ucy;
      uvs[uOff + 4] = ubx;
      uvs[uOff + 5] = uby;
    }
    pOff += 9;
    uOff += 6;
  };

  // Group 0: Bark side surface
  for (let s = 0; s < axialSegs; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    const sp0 = ringSpine[s];
    const sp1 = ringSpine[s + 1];
    const v0 = sp0.u * log.lengthM * vScale;
    const v1 = sp1.u * log.lengthM * vScale;
    const midSX = (sp0.x + sp1.x) * 0.5;
    const midSY = (sp0.y + sp1.y) * 0.5;
    const midSZ = (sp0.z + sp1.z) * 0.5;

    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const a = r0[i];
      const b = r0[j];
      const c = r1[i];
      const d = r1[j];
      const u0 = (i / sides) * 1.5;
      const u1 = ((i + 1) / sides) * 1.5;
      const midX = (a.x + b.x + c.x + d.x) * 0.25 - midSX;
      const midY = (a.y + b.y + c.y + d.y) * 0.25 - midSY;
      const midZ = (a.z + b.z + c.z + d.z) * 0.25 - midSZ;

      writeTriOut(
        a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z,
        u0, v0, u1, v0, u0, v1,
        midX, midY, midZ,
      );
      writeTriOut(
        b.x, b.y, b.z, d.x, d.y, d.z, c.x, c.y, c.z,
        u1, v0, u1, v1, u0, v1,
        midX, midY, midZ,
      );
    }
  }

  // Group 1: Sealed concentric wood-ring end caps
  const pushEndCap = (ring: RingPoint[], sp: typeof ringSpine[number], sign: -1 | 1) => {
    const ox = sp.tx * sign;
    const oy = sp.ty * sign;
    const oz = sp.tz * sign;
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const p0 = ring[i];
      const p1 = ring[j];
      writeTriOut(
        sp.x, sp.y, sp.z,
        p0.x, p0.y, p0.z,
        p1.x, p1.y, p1.z,
        0.5, 0.5,
        0.5 + p0.cos * 0.47, 0.5 + p0.sin * 0.47,
        0.5 + p1.cos * 0.47, 0.5 + p1.sin * 0.47,
        ox, oy, oz,
      );
    }
  };
  pushEndCap(rings[0], ringSpine[0], -1);
  pushEndCap(rings[axialSegs], ringSpine[axialSegs], 1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.addGroup(0, barkVertCount, 0);
  geo.addGroup(barkVertCount, capVertCount, 1);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds natural low-poly procedural fallen log variants for `vegetation.ts` instanced rendering.
 * Matches `buildNaturalLogGeometry`'s 2-group layout (`0`: bark sides, `1`: wood-ring end-caps)
 * and UV scale so procedural fallen logs and promoted dynamic logs render 100% identically
 * with zero texture or color pop when touched or cut.
 * Local Z spans [-0.5, +0.5], unit radius ~1.0 at base tapering naturally toward tip.
 */
export function buildProceduralNaturalLogGeometry(variant: 0 | 1 | 2): THREE.BufferGeometry {
  const seed = variant === 0 ? 1.37 : variant === 1 ? 4.81 : 9.13;
  const sides = variant === 2 ? 7 : 8;
  const axialSegs = 3;
  const baseR = variant === 1 ? 1.04 : 1.0;
  const tipR = variant === 0 ? 0.78 : variant === 1 ? 0.84 : 0.72;
  const bendX = variant === 0 ? 0.08 : variant === 1 ? -0.10 : 0.14;
  const bendY = variant === 1 ? 0.03 : 0.04;
  const twist = variant * 0.73;

  const rings: RingPoint[][] = [];
  const centers: Array<[number, number, number]> = [];

  for (let s = 0; s <= axialSegs; s++) {
    const u = s / axialSegs;
    const z = u - 0.5;
    const arch = 4 * u * (1 - u);
    const cx = bendX * arch;
    const cy = bendY * arch;
    centers.push([cx, cy, z]);

    const buttFlare = Math.pow(Math.max(0, 1 - u / 0.28), 2) * 0.14;
    const rBase = (baseR + (tipR - baseR) * u) * (1 + buttFlare);
    const flattenY = variant === 1 ? 0.92 : 0.97;

    const ring: RingPoint[] = [];
    for (let i = 0; i < sides; i++) {
      const ang = (i / sides) * Math.PI * 2 + twist;
      const wobble = sampleTrunkRadialWobble(seed, u, ang);
      const r = rBase * wobble;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      ring.push({
        x: cx + ca * r,
        y: cy + sa * r * flattenY,
        z,
        cos: ca,
        sin: sa,
      });
    }
    rings.push(ring);
  }

  const barkPositions: number[] = [];
  const barkUvs: number[] = [];
  const capPositions: number[] = [];
  const capUvs: number[] = [];

  for (let s = 0; s < axialSegs; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    // Match buildNaturalLogGeometry bark tiling scale along circumference & typical ~3m log length
    const v0 = (s / axialSegs) * 2.16;
    const v1 = ((s + 1) / axialSegs) * 2.16;
    const cMidX = (centers[s][0] + centers[s + 1][0]) * 0.5;
    const cMidY = (centers[s][1] + centers[s + 1][1]) * 0.5;

    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const a = r0[i];
      const b = r0[j];
      const c = r1[i];
      const d = r1[j];
      const u0 = (i / sides) * 1.5;
      const u1 = ((i + 1) / sides) * 1.5;
      const ox = (a.x + b.x + c.x + d.x) * 0.25 - cMidX;
      const oy = (a.y + b.y + c.y + d.y) * 0.25 - cMidY;

      pushTriOut(
        barkPositions, barkUvs, null,
        a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z,
        u0, v0, u1, v0, u0, v1,
        1, 1, 1, 1, 1, 1, 1, 1, 1,
        ox, oy, 0,
      );
      pushTriOut(
        barkPositions, barkUvs, null,
        b.x, b.y, b.z, d.x, d.y, d.z, c.x, c.y, c.z,
        u1, v0, u1, v1, u0, v1,
        1, 1, 1, 1, 1, 1, 1, 1, 1,
        ox, oy, 0,
      );
    }
  }

  // Sealed concentric wood-ring end-caps (group 1)
  const pushCap = (ring: RingPoint[], center: [number, number, number], sign: -1 | 1) => {
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const p0 = ring[i];
      const p1 = ring[j];
      pushTriOut(
        capPositions, capUvs, null,
        center[0], center[1], center[2],
        p0.x, p0.y, p0.z,
        p1.x, p1.y, p1.z,
        0.5, 0.5,
        0.5 + p0.cos * 0.47, 0.5 + p0.sin * 0.47,
        0.5 + p1.cos * 0.47, 0.5 + p1.sin * 0.47,
        1, 1, 1, 1, 1, 1, 1, 1, 1,
        0, 0, sign,
      );
    }
  };
  pushCap(rings[0], centers[0], -1);
  pushCap(rings[axialSegs], centers[axialSegs], 1);

  // Variant 2 adds one modest stubby broken side branch knot for organic forest silhouette variety
  if (variant === 2) {
    const bs = 5;
    const bx0 = 0.48;
    const by0 = 0.36;
    const bz0 = -0.06;
    const bx1 = 1.12;
    const by1 = 0.88;
    const bz1 = 0.01;
    const r0 = 0.28;
    const r1 = 0.14;
    const br0: Array<[number, number, number]> = [];
    const br1: Array<[number, number, number]> = [];
    for (let i = 0; i < bs; i++) {
      const a = (i / bs) * Math.PI * 2;
      const dx = -Math.cos(a) * 0.6;
      const dy = Math.cos(a) * 0.65;
      const dz = Math.sin(a) * 0.85;
      br0.push([bx0 + dx * r0, by0 + dy * r0, bz0 + dz * r0]);
      br1.push([bx1 + dx * r1, by1 + dy * r1, bz1 + dz * r1]);
    }
    for (let i = 0; i < bs; i++) {
      const j = (i + 1) % bs;
      const mx = (br0[i][0] + br1[j][0]) * 0.5 - (bx0 + bx1) * 0.5;
      const my = (br0[i][1] + br1[j][1]) * 0.5 - (by0 + by1) * 0.5;
      const mz = (br0[i][2] + br1[j][2]) * 0.5 - (bz0 + bz1) * 0.5;
      pushTriOut(
        barkPositions, barkUvs, null,
        br0[i][0], br0[i][1], br0[i][2],
        br0[j][0], br0[j][1], br0[j][2],
        br1[i][0], br1[i][1], br1[i][2],
        i / bs, 0, (i + 1) / bs, 0, i / bs, 0.8,
        1, 1, 1, 1, 1, 1, 1, 1, 1,
        mx, my, mz,
      );
      pushTriOut(
        barkPositions, barkUvs, null,
        br0[j][0], br0[j][1], br0[j][2],
        br1[j][0], br1[j][1], br1[j][2],
        br1[i][0], br1[i][1], br1[i][2],
        (i + 1) / bs, 0, (i + 1) / bs, 0.8, i / bs, 0.8,
        1, 1, 1, 1, 1, 1, 1, 1, 1,
        mx, my, mz,
      );
      // Small wood-ring snapped tip in cap group
      pushTriOut(
        capPositions, capUvs, null,
        bx1, by1, bz1,
        br1[i][0], br1[i][1], br1[i][2],
        br1[j][0], br1[j][1], br1[j][2],
        0.5, 0.5, 0.3, 0.3, 0.7, 0.3,
        1, 1, 1, 1, 1, 1, 1, 1, 1,
        bx1 - bx0, by1 - by0, bz1 - bz0,
      );
    }
  }

  const barkVertCount = barkPositions.length / 3;
  const capVertCount = capPositions.length / 3;
  const positions = new Float32Array(barkPositions.length + capPositions.length);
  positions.set(barkPositions, 0);
  positions.set(capPositions, barkPositions.length);

  const uvs = new Float32Array(barkUvs.length + capUvs.length);
  uvs.set(barkUvs, 0);
  uvs.set(capUvs, barkUvs.length);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.addGroup(0, barkVertCount, 0);
  geo.addGroup(barkVertCount, capVertCount, 1);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}
