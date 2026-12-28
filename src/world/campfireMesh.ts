/**
 * Authentic 1999-2003 handmade low-poly campfire geometry builders:
 * - Irregular dirt/ash base mound tucked slightly below y=0 (zero air gaps on slopes)
 * - 9 asymmetric soot-stained cobble stones merged into ONE BufferGeometry (1 draw call)
 * - 2 crooked base logs + 4 uneven leaning firewood logs + 2 smaller kindling sticks
 *   split into bark sides & burnt growth-ring end-caps (2 draw calls total)
 * - Lumpy irregular coal/ember mound sitting squarely inside the crossed logs
 * - 7 curved, pinched low-poly flame blade geometries nested deep inside the wood
 * - Compact tied stick-and-stone Campfire Kit bundle mesh for first-person viewmodel
 */

import * as THREE from 'three';
import { hash2D } from '../core/noise';

/** Lightweight non-indexed BufferGeometry merger matching PSX flat-shaded conventions. */
function mergeGeometries(parts: ReadonlyArray<THREE.BufferGeometry>): THREE.BufferGeometry {
  let totalVerts = 0;
  for (const p of parts) {
    const g = p.index ? p.toNonIndexed() : p;
    totalVerts += g.attributes.position.count;
  }

  const pos = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  let cursor = 0;

  for (const raw of parts) {
    const g = raw.index ? raw.toNonIndexed() : raw;
    const pAttr = g.attributes.position as THREE.BufferAttribute;
    const uAttr = g.attributes.uv as THREE.BufferAttribute | undefined;
    pos.set(pAttr.array as Float32Array, cursor * 3);
    if (uAttr) {
      uv.set(uAttr.array as Float32Array, cursor * 2);
    }
    cursor += pAttr.count;
    if (g !== raw) g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeVertexNormals();
  return out;
}

/**
 * 8 individual irregular flat low-poly charcoal chunks scattered loosely between
 * the base logs directly on terrain (y = 0..0.032m). Zero raised circular platform!
 */
export function buildEmberChunksGeometry(): THREE.BufferGeometry {
  const specs: ReadonlyArray<{
    x: number; z: number; sx: number; sy: number; sz: number; yaw: number; tiltX: number; tiltZ: number;
  }> = [
    { x: 0.00, z: 0.01, sx: 1.25, sy: 0.72, sz: 1.05, yaw: 0.3, tiltX: 0.08, tiltZ: -0.06 },
    { x: -0.10, z: 0.07, sx: 0.92, sy: 0.65, sz: 1.15, yaw: 1.4, tiltX: -0.10, tiltZ: 0.07 },
    { x: 0.11, z: -0.06, sx: 1.05, sy: 0.68, sz: 0.88, yaw: 2.2, tiltX: 0.06, tiltZ: 0.11 },
    { x: -0.06, z: -0.11, sx: 0.86, sy: 0.58, sz: 0.96, yaw: 0.9, tiltX: -0.05, tiltZ: -0.09 },
    { x: 0.08, z: 0.11, sx: 0.82, sy: 0.62, sz: 0.90, yaw: 2.7, tiltX: 0.12, tiltZ: -0.04 },
    { x: -0.16, z: -0.02, sx: 0.72, sy: 0.55, sz: 0.78, yaw: 1.8, tiltX: -0.08, tiltZ: 0.05 },
    { x: 0.16, z: 0.03, sx: 0.68, sy: 0.52, sz: 0.75, yaw: 0.5, tiltX: 0.05, tiltZ: -0.11 },
    { x: 0.01, z: -0.17, sx: 0.65, sy: 0.50, sz: 0.72, yaw: 2.1, tiltX: -0.07, tiltZ: 0.06 },
  ];

  const chunks: THREE.BufferGeometry[] = [];
  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    const segs = 5 + (i % 2);
    const geo = new THREE.CylinderGeometry(0.052, 0.068, 0.048, segs, 1, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      let x = pos.getX(v);
      let y = pos.getY(v);
      let z = pos.getZ(v);
      const n = hash2D(i * 11 + v, Math.round(y * 100) + 3, 521);
      const ang = Math.atan2(z, x);
      const wobble = 0.82 + Math.sin(ang * 2 + i * 1.9) * 0.18 + n * 0.16;
      x *= wobble * sp.sx;
      z *= wobble * sp.sz;
      y *= sp.sy;
      if (y > 0) y += (n - 0.5) * 0.012;
      pos.setXYZ(v, x, y, z);
    }
    const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(sp.tiltX, sp.yaw, sp.tiltZ));
    // Sink bottom slightly below y=0 so every coal rests tightly in the ground
    m.setPosition(sp.x, 0.008 * sp.sy, sp.z);
    geo.applyMatrix4(m);
    chunks.push(geo);
  }

  const merged = mergeGeometries(chunks);
  for (const c of chunks) c.dispose();
  return merged;
}

export interface PackedStoneSector {
  index: number;
  /** Disjoint inclusive-exclusive angular span [angStart, angEnd] strictly inside [0, 2*PI). */
  angStart: number;
  angEnd: number;
  rInner: number;
  rOuter: number;
  topY: number;
  midY: number;
  bottomY: number;
  archetype: 'slab' | 'boulder' | 'cobble' | 'wedge' | 'ridge';
}

/**
 * Pure analytical layout for 14 tightly packed, strongly varied natural stones.
 * Mixes big chunky boulders, medium cobbles, flat slabs, and smaller filler rocks,
 * each strictly inside its own disjoint angular sector (~0.007 rad ≈ 3.2mm seam)
 * so neighbors sit snugly with ZERO clipping and ZERO wide gaps.
 */
export function computePackedStoneRingSectors(): PackedStoneSector[] {
  const specs: ReadonlyArray<{
    w: number;
    rIn: number;
    rOut: number;
    topY: number;
    midFrac: number;
    /** Hand-placed radial push (+) or pull (-) relative to the base ring. */
    radShift: number;
    /** Subtle vertical grounding offset so rocks sit unevenly on the dirt. */
    baseOff: number;
    archetype: PackedStoneSector['archetype'];
  }> = [
    { w: 1.48, rIn: 0.398, rOut: 0.598, topY: 0.138, midFrac: 0.42, radShift: 0.028, baseOff: 0.004, archetype: 'boulder' },
    { w: 0.66, rIn: 0.415, rOut: 0.506, topY: 0.060, midFrac: 0.58, radShift: -0.018, baseOff: -0.006, archetype: 'slab' },
    { w: 1.14, rIn: 0.396, rOut: 0.568, topY: 0.102, midFrac: 0.48, radShift: 0.044, baseOff: 0.006, archetype: 'ridge' },
    { w: 0.74, rIn: 0.422, rOut: 0.538, topY: 0.084, midFrac: 0.52, radShift: -0.024, baseOff: -0.004, archetype: 'cobble' },
    { w: 1.54, rIn: 0.402, rOut: 0.624, topY: 0.122, midFrac: 0.38, radShift: 0.056, baseOff: 0.008, archetype: 'wedge' },
    { w: 0.62, rIn: 0.424, rOut: 0.498, topY: 0.054, midFrac: 0.60, radShift: 0.008, baseOff: -0.008, archetype: 'cobble' },
    { w: 1.22, rIn: 0.396, rOut: 0.584, topY: 0.144, midFrac: 0.40, radShift: -0.004, baseOff: 0.005, archetype: 'boulder' },
    { w: 0.88, rIn: 0.418, rOut: 0.524, topY: 0.068, midFrac: 0.56, radShift: 0.036, baseOff: -0.005, archetype: 'slab' },
    { w: 1.38, rIn: 0.404, rOut: 0.616, topY: 0.110, midFrac: 0.44, radShift: 0.062, baseOff: 0.007, archetype: 'wedge' },
    { w: 0.70, rIn: 0.420, rOut: 0.514, topY: 0.090, midFrac: 0.50, radShift: -0.020, baseOff: 0.002, archetype: 'ridge' },
    { w: 1.28, rIn: 0.398, rOut: 0.576, topY: 0.074, midFrac: 0.54, radShift: 0.026, baseOff: -0.006, archetype: 'slab' },
    { w: 0.64, rIn: 0.418, rOut: 0.522, topY: 0.118, midFrac: 0.44, radShift: -0.016, baseOff: 0.004, archetype: 'cobble' },
    { w: 1.40, rIn: 0.400, rOut: 0.612, topY: 0.130, midFrac: 0.41, radShift: 0.048, baseOff: 0.006, archetype: 'ridge' },
    { w: 0.80, rIn: 0.414, rOut: 0.530, topY: 0.064, midFrac: 0.55, radShift: -0.012, baseOff: -0.004, archetype: 'wedge' },
  ];

  const weightSum = specs.reduce((acc, s) => acc + s.w, 0);
  const seamAng = 0.007; // ~3.2mm physical seam at r=0.46m (tight contact, zero clipping)
  const sectors: PackedStoneSector[] = [];

  let cursor = 0.18; // off-axis natural rotation
  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    const span = (sp.w / weightSum) * (Math.PI * 2);
    const aMid = cursor + span * 0.5;
    // Slight lopsided elliptical pit shape + per-stone hand-placed radial nudge
    const ellip = 0.032 * Math.cos(2 * aMid - 0.62) + 0.016 * Math.sin(3 * aMid + 0.45);
    const rShift = sp.radShift + ellip;
    // Keep inner edge >= 0.392m so firewood bases stay comfortably tucked inside the pit
    const rInner = Math.max(0.392, sp.rIn + rShift * 0.65);
    const rOuter = Math.max(rInner + 0.082, sp.rOut + rShift * 1.15);
    const topY = Math.max(0.046, sp.topY + sp.baseOff);
    sectors.push({
      index: i,
      angStart: cursor + seamAng * 0.5,
      angEnd: cursor + span - seamAng * 0.5,
      rInner,
      rOuter,
      topY,
      midY: topY * sp.midFrac,
      bottomY: -0.052,
      archetype: sp.archetype,
    });
    cursor += span;
  }
  return sectors;
}

/** Subtle muted earthy rock color palette (cool slate, muddy taupe, dusty olive-grey, dark soot). */
const STONE_TINTS: ReadonlyArray<readonly [number, number, number]> = [
  [0.88, 0.87, 0.86], // cool neutral grey
  [0.98, 0.91, 0.81], // warm dusty sandstone-taupe
  [0.74, 0.72, 0.69], // dark weathered slate
  [0.86, 0.87, 0.77], // subtle mossy olive-grey
  [0.92, 0.82, 0.73], // muted iron-clay brown
  [1.04, 1.00, 0.94], // pale dry limestone fleck
  [0.68, 0.65, 0.62], // deep charcoal-tinted cobble
];

/** Pushes a single vertex with position, uv, and subtle vertex color. */
function pushColoredVert(
  pos: number[],
  uv: number[],
  col: number[],
  x: number, y: number, z: number,
  u: number, v: number,
  r: number, g: number, b: number,
): void {
  pos.push(x, y, z);
  uv.push(u, v);
  col.push(r, g, b);
}

/**
 * Tightly packed handmade ring of 14 distinct, irregular 8-sided low-poly rocks.
 * Every stone uses a per-stone archetype (slab, boulder, cobble, wedge, ridge)
 * with off-center crests, strong height/depth/width variation, faceted rock noses,
 * and subtle earthy vertex colors — while keeping all base/shoulder vertices
 * strictly inside disjoint angular sectors (zero clipping, zero gaps).
 */
export function buildStoneRingGeometry(): THREE.BufferGeometry {
  const sectors = computePackedStoneRingSectors();
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];

  for (const s of sectors) {
    const i = s.index;
    const span = s.angEnd - s.angStart;
    const aL = s.angStart;
    const aR = s.angEnd;
    const aMid = (aL + aR) * 0.5;
    const depth = s.rOuter - s.rInner;

    const n0 = hash2D(i, 1, 131);
    const n1 = hash2D(i, 2, 277);
    const n2 = hash2D(i, 3, 463);
    const n3 = hash2D(i, 4, 691);
    const n4 = hash2D(i, 5, 919);

    // Base tint + gentle soot darkening near the fire-facing bottom rim
    const tint = STONE_TINTS[(i * 3 + Math.floor(n0 * 3)) % STONE_TINTS.length];
    const sideDark = (k: number, isTop: boolean): [number, number, number] => {
      const fireSide = k === 0 || k === 1 || k === 2 ? 0.80 : 1.0;
      const elev = isTop ? 1.04 : 0.86;
      const m = fireSide * elev;
      return [
        Math.min(1, tint[0] * m),
        Math.min(1, tint[1] * m),
        Math.min(1, tint[2] * m),
      ];
    };

    // Archetype-specific top crown bevel, peak height, and slope tilt
    const crownSkewA =
      s.archetype === 'wedge'
        ? (i % 2 === 0 ? 0.24 : -0.24) * span
        : (n1 - 0.5) * 0.30 * span;
    const crownBiasR =
      s.archetype === 'slab'
        ? 0.0
        : s.archetype === 'ridge'
          ? (i % 2 === 0 ? 0.025 : -0.022)
          : (n2 - 0.5) * 0.036;

    const peakAdd =
      s.archetype === 'boulder' ? 0.030 + n3 * 0.018 :
      s.archetype === 'ridge' ? 0.024 + n3 * 0.016 :
      s.archetype === 'cobble' ? 0.018 + n3 * 0.012 :
      s.archetype === 'wedge' ? 0.014 + n3 * 0.016 :
      0.005 + n3 * 0.006; // flat slab

    const tiltAcross =
      s.archetype === 'slab' ? (n4 - 0.5) * 0.020 :
      s.archetype === 'wedge' ? (i % 2 === 0 ? 0.036 : -0.036) :
      (n4 - 0.5) * 0.044;
    const tiltRadial = (n0 - 0.48) * (s.archetype === 'slab' ? 0.018 : 0.038);

    // 8-point irregular polar polygon ring (verified outward winding matching 4-point ring!)
    const makeRing8 = (
      angInsetL: number,
      angInsetR: number,
      rInBase: number,
      rOutBase: number,
      yLevel: number,
      yJit: number,
      outLobeMul: number,
      inLobeMul: number,
      cornerCut: number,
    ): ReadonlyArray<[number, number, number]> => {
      const iL = Math.min(span * 0.34, angInsetL);
      const iR = Math.min(span * 0.34, angInsetR);
      const al = aL + iL;
      const ar = aR - iR;
      const sp = Math.max(0.02, ar - al);

      // Irregular angular placements strictly inside [al, ar]
      const aInMid = al + sp * (0.34 + n1 * 0.32);
      const aOutR = ar - sp * Math.min(0.28, cornerCut + n2 * 0.09);
      const aOutL = al + sp * Math.min(0.28, cornerCut + n3 * 0.09);
      const aOutMid = al + sp * (0.30 + n0 * 0.40);

      // Irregular radial sculpted profile per archetype
      const noseExtra =
        (s.archetype === 'wedge' ? 0.038 :
         s.archetype === 'boulder' ? 0.026 :
         s.archetype === 'ridge' ? 0.022 :
         s.archetype === 'cobble' ? 0.016 : 0.008) * outLobeMul;

      const rInMid = rInBase + ((n4 - 0.46) * 0.026) * inLobeMul;
      const rMidSideR = rInBase + depth * (0.44 + n1 * 0.16);
      const rMidSideL = rInBase + depth * (0.40 + n2 * 0.18);
      const rOutR = rOutBase - cornerCut * depth * (0.35 + n3 * 0.35);
      const rOutL = rOutBase - cornerCut * depth * (0.35 + n4 * 0.35);
      const rOutMid = rOutBase + noseExtra;

      const angs = [al, aInMid, ar, ar, aOutR, aOutMid, aOutL, al];
      const rads = [rInBase, rInMid, rInBase, rMidSideR, rOutR, rOutMid, rOutL, rMidSideL];
      const pts: [number, number, number][] = [];

      for (let k = 0; k < 8; k++) {
        const a = angs[k];
        const r = rads[k];
        const uAcross = (a - aMid) / Math.max(0.01, span * 0.5); // -1..1
        const vRad = (r - (s.rInner + depth * 0.5)) / Math.max(0.01, depth * 0.5); // -1..1
        const j = (hash2D(i * 13 + k, 7, 503) - 0.5) * yJit;
        const y = yLevel + uAcross * tiltAcross * (yJit > 0 ? 1 : 0) + vRad * tiltRadial * (yJit > 0 ? 1 : 0) + j;
        pts.push([Math.cos(a) * r, y, Math.sin(a) * r]);
      }
      return pts;
    };

    const topInsetBase =
      s.archetype === 'cobble' ? span * 0.18 :
      s.archetype === 'boulder' ? span * 0.14 :
      s.archetype === 'ridge' ? span * 0.16 :
      s.archetype === 'wedge' ? span * 0.13 :
      span * 0.08; // wide flat slab

    const b = makeRing8(span * 0.03, span * 0.03, s.rInner + 0.008, s.rOuter - 0.010, s.bottomY, 0, 0.3, 0.2, 0.08);
    // Mid-height chunky shoulder touches adjacent stones closely (strictly [angStart, angEnd])
    const m = makeRing8(0, 0, s.rInner, s.rOuter, s.midY, 0.014, 1.0, 0.9, s.archetype === 'cobble' ? 0.16 : 0.10);
    // Asymmetric sculpted rock crown — strongly distinct across every neighbor
    const tL = Math.max(span * 0.05, topInsetBase + (i % 2 === 0 ? 0.014 : -0.008));
    const tR = Math.max(span * 0.05, topInsetBase + (i % 2 === 0 ? -0.008 : 0.016));
    const t = makeRing8(
      tL,
      tR,
      s.rInner + (s.archetype === 'slab' ? 0.012 : 0.028),
      s.rOuter - (s.archetype === 'slab' ? 0.014 : 0.038),
      s.topY,
      s.archetype === 'slab' ? 0.008 : 0.022,
      s.archetype === 'wedge' ? 0.85 : 0.55,
      0.55,
      s.archetype === 'cobble' ? 0.20 : 0.14,
    );

    const uOff = (i * 0.29) % 1;
    const addBand8 = (
      lo: ReadonlyArray<[number, number, number]>,
      hi: ReadonlyArray<[number, number, number]>,
      v0: number,
      v1: number,
      hiTop: boolean,
    ) => {
      for (let k = 0; k < 8; k++) {
        const kn = (k + 1) % 8;
        const p0 = lo[k];
        const p1 = lo[kn];
        const p2 = hi[kn];
        const p3 = hi[k];
        const cLo0 = sideDark(k, false);
        const cLo1 = sideDark(kn, false);
        const cHi0 = sideDark(k, hiTop);
        const cHi1 = sideDark(kn, hiTop);
        const u0 = uOff + k * 0.18;
        const u1 = u0 + 0.18;
        // Outward-facing CCW winding: (p0, p1, p2) & (p0, p2, p3)
        pushColoredVert(pos, uv, col, p0[0], p0[1], p0[2], u0, v0, cLo0[0], cLo0[1], cLo0[2]);
        pushColoredVert(pos, uv, col, p1[0], p1[1], p1[2], u1, v0, cLo1[0], cLo1[1], cLo1[2]);
        pushColoredVert(pos, uv, col, p2[0], p2[1], p2[2], u1, v1, cHi1[0], cHi1[1], cHi1[2]);
        pushColoredVert(pos, uv, col, p0[0], p0[1], p0[2], u0, v0, cLo0[0], cLo0[1], cLo0[2]);
        pushColoredVert(pos, uv, col, p2[0], p2[1], p2[2], u1, v1, cHi1[0], cHi1[1], cHi1[2]);
        pushColoredVert(pos, uv, col, p3[0], p3[1], p3[2], u0, v1, cHi0[0], cHi0[1], cHi0[2]);
      }
    };

    addBand8(b, m, 0.0, 0.48, false);
    addBand8(m, t, 0.48, 0.90, true);

    // Asymmetric off-center domed/ridged top cap (8 upward-facing crisp low-poly rock facets)
    const ca = aMid + crownSkewA;
    const cr = s.rInner + depth * 0.5 + crownBiasR;
    const cx = Math.cos(ca) * cr;
    const cz = Math.sin(ca) * cr;
    const cy = s.topY + peakAdd;
    const cTop: [number, number, number] = [
      Math.min(1, tint[0] * 1.12),
      Math.min(1, tint[1] * 1.12),
      Math.min(1, tint[2] * 1.12),
    ];

    for (let k = 0; k < 8; k++) {
      const kn = (k + 1) % 8;
      const p0 = t[k];
      const p1 = t[kn];
      const c0 = sideDark(k, true);
      const c1 = sideDark(kn, true);
      pushColoredVert(pos, uv, col, p0[0], p0[1], p0[2], uOff + k * 0.14, 0.88, c0[0], c0[1], c0[2]);
      pushColoredVert(pos, uv, col, p1[0], p1[1], p1[2], uOff + (k + 1) * 0.14, 0.88, c1[0], c1[1], c1[2]);
      pushColoredVert(pos, uv, col, cx, cy, cz, uOff + 0.5, 0.45, cTop[0], cTop[1], cTop[2]);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.computeVertexNormals();
  return out;
}

interface LogSpec {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  rA: number; rB: number;
  sides: number;
  bend: number;
}

/** Splits a slightly crooked tapered log into separate side-bark and end-cap geometries. */
function makeSingleLogParts(
  spec: LogSpec,
  seed: number,
): { bark: THREE.BufferGeometry; caps: THREE.BufferGeometry } {
  const dir = new THREE.Vector3(spec.bx - spec.ax, spec.by - spec.ay, spec.bz - spec.az);
  const len = dir.length();
  const base = new THREE.CylinderGeometry(spec.rB, spec.rA, len, spec.sides, 2, false);
  const pos = base.attributes.position as THREE.BufferAttribute;

  // Give each log subtle handmade crook and uneven bark pinch along its middle ring
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    const t = (y / len) + 0.5; // 0..1
    const mid = Math.sin(t * Math.PI);
    const ang = Math.atan2(z, x);
    const rough = 0.92 + Math.sin(ang * 2 + seed * 1.9 + t * 2.1) * 0.11;
    x = x * rough + mid * spec.bend;
    z = z * rough + mid * spec.bend * 0.45 * (seed % 2 === 0 ? 1 : -1);
    pos.setXYZ(i, x, y, z);
  }

  // Place cylinder from A to B
  const midPt = new THREE.Vector3(
    (spec.ax + spec.bx) * 0.5,
    (spec.ay + spec.by) * 0.5,
    (spec.az + spec.bz) * 0.5,
  );
  const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  const mat = new THREE.Matrix4().compose(midPt, quat, new THREE.Vector3(1, 1, 1));
  base.applyMatrix4(mat);

  // Split by material group into bark (group 0) and end-caps (groups 1 & 2)
  const nonIdx = base.toNonIndexed();
  const fullPos = nonIdx.attributes.position as THREE.BufferAttribute;
  const fullUv = nonIdx.attributes.uv as THREE.BufferAttribute;
  const sideVerts = spec.sides * 2 * 2 * 3; // 2 height segments × sides × 2 tris × 3 verts

  const barkPos: number[] = [];
  const barkUv: number[] = [];
  const capPos: number[] = [];
  const capUv: number[] = [];

  for (let i = 0; i < fullPos.count; i++) {
    if (i < sideVerts) {
      barkPos.push(fullPos.getX(i), fullPos.getY(i), fullPos.getZ(i));
      barkUv.push(fullUv.getX(i), fullUv.getY(i));
    } else {
      capPos.push(fullPos.getX(i), fullPos.getY(i), fullPos.getZ(i));
      capUv.push(fullUv.getX(i), fullUv.getY(i));
    }
  }

  base.dispose();
  nonIdx.dispose();

  const bark = new THREE.BufferGeometry();
  bark.setAttribute('position', new THREE.Float32BufferAttribute(barkPos, 3));
  bark.setAttribute('uv', new THREE.Float32BufferAttribute(barkUv, 2));

  const caps = new THREE.BufferGeometry();
  caps.setAttribute('position', new THREE.Float32BufferAttribute(capPos, 3));
  caps.setAttribute('uv', new THREE.Float32BufferAttribute(capUv, 2));

  return { bark, caps };
}

/**
 * Believable imperfect campfire wood pile resting DIRECTLY on the ground (y = 0)
 * and tucked cleanly inside the packed stone ring (inner radius >= 0.395m) so
 * logs never clip into any stone:
 * - 2 thicker base fuel logs laid slightly crooked directly on terrain
 * - 4 uneven leaning logs meeting loosely over the center coals
 * - 2 thin rough kindling sticks tucked between the larger logs
 */
export function buildFirewoodStackGeometries(): { barkGeo: THREE.BufferGeometry; capGeo: THREE.BufferGeometry } {
  const logs: LogSpec[] = [
    // Two thicker base cradle logs resting directly on the ground inside stone ring
    { ax: -0.30, ay: 0.032, az: -0.05, bx: 0.27, by: 0.038, bz: 0.12, rA: 0.048, rB: 0.041, sides: 6, bend: 0.011 },
    { ax: 0.08, ay: 0.042, az: -0.28, bx: -0.12, by: 0.056, bz: 0.29, rA: 0.046, rB: 0.040, sides: 6, bend: -0.013 },
    // Four uneven leaning logs forming a slightly lopsided handmade tipi
    { ax: -0.25, ay: 0.008, az: 0.20, bx: 0.07, by: 0.30, bz: -0.05, rA: 0.043, rB: 0.030, sides: 6, bend: 0.015 },
    { ax: 0.25, ay: 0.006, az: -0.19, bx: -0.06, by: 0.33, bz: 0.08, rA: 0.044, rB: 0.029, sides: 6, bend: -0.012 },
    { ax: 0.21, ay: 0.008, az: 0.23, bx: -0.05, by: 0.28, bz: -0.04, rA: 0.038, rB: 0.026, sides: 5, bend: 0.013 },
    { ax: -0.19, ay: 0.008, az: -0.24, bx: 0.04, by: 0.26, bz: 0.03, rA: 0.040, rB: 0.028, sides: 5, bend: -0.011 },
    // Two thinner rough kindling sticks tucked low against the base
    { ax: -0.31, ay: 0.004, az: 0.08, bx: 0.11, by: 0.135, bz: -0.03, rA: 0.020, rB: 0.015, sides: 5, bend: 0.012 },
    { ax: 0.16, ay: 0.004, az: 0.26, bx: -0.08, by: 0.165, bz: 0.05, rA: 0.019, rB: 0.013, sides: 5, bend: -0.010 },
  ];

  const barkParts: THREE.BufferGeometry[] = [];
  const capParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < logs.length; i++) {
    const p = makeSingleLogParts(logs[i], i + 3);
    barkParts.push(p.bark);
    capParts.push(p.caps);
  }

  const barkGeo = mergeGeometries(barkParts);
  const capGeo = mergeGeometries(capParts);
  for (const p of barkParts) p.dispose();
  for (const p of capParts) p.dispose();
  return { barkGeo, capGeo };
}

/**
 * Classic stable crossed X-plane fire geometry matching PSXterra's tree cards
 * (`buildCrossedTreeCardGeometry`) and classic voxel campfires:
 * - Two flat, rigid perpendicular vertical quads intersecting cleanly at (0, y, 0)
 * - Base anchored at y = 0, top at y = height, width spanning [-width/2, width/2]
 * - Zero vertex deformation / zero cloth motion — animation comes purely from the
 *   animated pixel texture flipping cleanly across frames.
 */
export function buildCrossedFireGeometry(width: number, height: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const positions = new Float32Array([
    // Plane 1 (facing ±Z)
    -hw, 0, 0, hw, 0, 0, -hw, height, 0,
    hw, 0, 0, hw, height, 0, -hw, height, 0,
    // Plane 2 (rotated 90° around Y, facing ±X)
    0, 0, -hw, 0, 0, hw, 0, height, -hw,
    0, 0, hw, 0, height, hw, 0, height, -hw,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a compact handheld Campfire Kit bundle mesh (crossed sticks + 3 small cobbles)
 * for the first-person HeldItemSystem viewmodel.
 */
export function buildHeldCampfireKitGroup(
  barkMat: THREE.Material,
  capMat: THREE.Material,
  stoneMat: THREE.Material,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'held-campfire-kit';

  const stickA = new THREE.CylinderGeometry(0.018, 0.022, 0.34, 5, 1, false);
  const stickB = new THREE.CylinderGeometry(0.016, 0.020, 0.32, 5, 1, false);
  const stickC = new THREE.CylinderGeometry(0.015, 0.019, 0.30, 5, 1, false);
  const stickMats = [barkMat, capMat, capMat];

  const mA = new THREE.Mesh(stickA, stickMats);
  mA.rotation.set(0.18, 0.2, 0.32);
  mA.position.set(-0.02, 0.02, 0);

  const mB = new THREE.Mesh(stickB, stickMats);
  mB.rotation.set(-0.14, 0.4, -0.28);
  mB.position.set(0.02, 0.01, 0.01);

  const mC = new THREE.Mesh(stickC, stickMats);
  mC.rotation.set(0.28, -0.25, -0.06);
  mC.position.set(0.0, 0.0, -0.025);

  const cobGeo = new THREE.CylinderGeometry(0.042, 0.052, 0.056, 6, 1, false);
  const c1 = new THREE.Mesh(cobGeo, stoneMat);
  c1.position.set(-0.065, -0.10, 0.03);
  c1.rotation.set(0.2, 0.8, 0.15);

  const c2 = new THREE.Mesh(cobGeo, stoneMat);
  c2.scale.set(0.9, 0.85, 1.08);
  c2.position.set(0.01, -0.11, 0.05);
  c2.rotation.set(-0.18, 2.1, -0.12);

  const c3 = new THREE.Mesh(cobGeo, stoneMat);
  c3.scale.set(0.85, 0.92, 0.88);
  c3.position.set(0.07, -0.095, 0.02);
  c3.rotation.set(0.1, 1.2, 0.25);

  group.add(mA, mB, mC, c1, c2, c3);
  // Store cleanup references via userData so dispose() is clean and complete
  group.userData.geometries = [stickA, stickB, stickC, cobGeo];
  return group;
}
