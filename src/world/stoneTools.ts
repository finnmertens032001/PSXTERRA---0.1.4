/**
 * Single-mesh low-poly PS1 stone tools with unified 64x64 NearestFilter texture atlases:
 * - Each tool is ONE single BufferGeometry + ONE single THREE.Mesh (zero floating rope boxes)
 * - Rope X-lashing, leather grip wrap, dark wood bark, wood growth-ring cap, and mottled stone
 *   are all painted directly into the crisp pixel atlas.
 * - Local space convention (matches Three.js first-person camera):
 *     +Y = up (blade tip / handle stump)
 *     -Z = forward (axe cutting edge / front pick spike / front sword edge)
 *     +X = right
 * - Also exports crisp 24x24 pixelated hotbar icons.
 */

import * as THREE from 'three';
import { hash2D } from '../core/noise';

type Vec3 = readonly [number, number, number];
type Vec2 = readonly [number, number];

export interface StoneToolLibrary {
  swordMesh: THREE.Mesh;
  axeMesh: THREE.Mesh;
  pickaxeMesh: THREE.Mesh;
  dispose: () => void;
}

const ATLAS_SIZE = 64;
const QUAD_SIZE = 32;

// Quadrant coordinates (qx, qy) where qy=0 is bottom (v: 0..0.5), qy=1 is top (v: 0.5..1.0)
const QUAD_STONE: readonly [number, number] = [0, 0];
const QUAD_STONE_ROPE: readonly [number, number] = [1, 0];
const QUAD_HANDLE: readonly [number, number] = [0, 1];
const QUAD_CAP: readonly [number, number] = [1, 1];

/** Maps local quadrant UV [0..1] into the 64x64 atlas with a 1px safety inset to prevent NearestFilter bleeding. */
function atlasUv(u01: number, v01: number, quad: readonly [number, number]): Vec2 {
  const cu = Math.max(0, Math.min(1, u01));
  const cv = Math.max(0, Math.min(1, v01));
  return [
    (quad[0] * QUAD_SIZE + 1 + cu * (QUAD_SIZE - 2)) / ATLAS_SIZE,
    (quad[1] * QUAD_SIZE + 1 + cv * (QUAD_SIZE - 2)) / ATLAS_SIZE,
  ];
}

function writeQuadPixel(
  data: Uint8ClampedArray,
  quad: readonly [number, number],
  lx: number,
  ly: number,
  r: number,
  g: number,
  b: number,
): void {
  const cx = quad[0] * QUAD_SIZE + lx;
  // Three.js default flipY=true maps v=0 to canvas bottom (y=63) and v=1 to canvas top (y=0)
  const cy = ATLAS_SIZE - 1 - (quad[1] * QUAD_SIZE + ly);
  const p = (cy * ATLAS_SIZE + cx) * 4;
  data[p] = Math.max(0, Math.min(255, Math.round(r)));
  data[p + 1] = Math.max(0, Math.min(255, Math.round(g)));
  data[p + 2] = Math.max(0, Math.min(255, Math.round(b)));
  data[p + 3] = 255;
}

function stoneColorAt(lx: number, ly: number, seed: number): readonly [number, number, number] {
  const ramp: ReadonlyArray<readonly [number, number, number]> = [
    [66, 64, 58],
    [90, 88, 79],
    [114, 111, 100],
    [138, 134, 121],
    [160, 156, 141],
    [182, 178, 162],
  ];
  const coarse = hash2D(Math.floor(lx / 3), Math.floor(ly / 3), seed);
  const mid = hash2D(Math.floor(lx / 2), Math.floor(ly / 2), seed + 397);
  const fine = hash2D(lx, ly, seed + 1091);
  const band = Math.sin(lx * 0.28 + ly * 0.19 + coarse * 1.8) * 0.3;
  const val = coarse * 0.36 + mid * 0.34 + fine * 0.30 + band * 0.22;
  const idx = Math.max(0, Math.min(ramp.length - 1, Math.floor(val * ramp.length)));
  return ramp[idx];
}

function paintStoneQuad(data: Uint8ClampedArray, quad: readonly [number, number], seed: number, withRopeX: boolean): void {
  for (let ly = 0; ly < QUAD_SIZE; ly++) {
    for (let lx = 0; lx < QUAD_SIZE; lx++) {
      let [r, g, b] = stoneColorAt(lx, ly, seed);

      if (withRopeX) {
        // Crisp diagonal braided tan rope X-lashing painted directly onto the stone socket texture
        const cx = lx - 15.5;
        const cy = ly - 15.5;
        const dA = Math.abs(cx - cy);
        const dB = Math.abs(cx + cy);
        const isRopeA = dA <= 3.1;
        const isRopeB = dB <= 3.1;
        const isEdgeA = dA > 3.1 && dA <= 4.3;
        const isEdgeB = dB > 3.1 && dB <= 4.3;

        if (isRopeA || isRopeB) {
          // Rope B crosses over Rope A at the center for tactile woven depth
          const over = isRopeB ? dB : dA;
          const weave = ((lx + ly) % 3 === 0 ? -16 : 8) + (hash2D(lx, ly, seed + 557) - 0.5) * 18;
          const core = over < 1.3 ? 18 : over > 2.2 ? -24 : 0;
          r = 152 + core + weave;
          g = 114 + (core + weave) * 0.78;
          b = 69 + (core + weave) * 0.52;
        } else if (isEdgeA || isEdgeB) {
          // Crisp dark contact shadow under the painted rope
          r *= 0.58;
          g *= 0.56;
          b *= 0.54;
        }
      }

      writeQuadPixel(data, quad, lx, ly, r, g, b);
    }
  }
}

function paintHandleBarkQuad(data: Uint8ClampedArray, quad: readonly [number, number], seed: number, isSwordGrip: boolean): void {
  const ramp: ReadonlyArray<readonly [number, number, number]> = [
    [48, 31, 18],
    [70, 46, 28],
    [92, 62, 37],
    [116, 80, 47],
    [138, 100, 60],
  ];

  for (let ly = 0; ly < QUAD_SIZE; ly++) {
    for (let lx = 0; lx < QUAD_SIZE; lx++) {
      if (isSwordGrip) {
        // Dark brown wrapped leather grip with diagonal cord bindings
        const seam = ly % 6 === 0;
        const wrapA = (lx + ly) % 8 === 0 || (lx + ly) % 8 === 1;
        const wrapB = (lx - ly + 64) % 8 === 0;
        const grain = (hash2D(lx, ly, seed + 41) - 0.5) * 20;
        let r = 98;
        let g = 68;
        let b = 40;
        if (seam) {
          r = 52; g = 34; b = 19;
        } else if (wrapA) {
          r = 132; g = 96; b = 56;
        } else if (wrapB) {
          r = 72; g = 49; b = 28;
        }
        writeQuadPixel(data, quad, lx, ly, r + grain, g + grain * 0.75, b + grain * 0.5);
      } else {
        // Rough vertical dark brown wooden handle bark matching reference image
        const colBias = hash2D(Math.floor(lx / 2), 0, seed + 331) * 0.36;
        const streak = hash2D(lx, Math.floor(ly / 3), seed + 787) * 0.44;
        const knot = hash2D(Math.floor(lx / 4), Math.floor(ly / 5), seed + 1153) > 0.88 ? -0.32 : 0;
        const fine = (hash2D(lx, ly, seed + 1607) - 0.5) * 0.28;
        const v = Math.max(0, Math.min(0.999, colBias + streak + fine + knot + 0.16));
        const col = ramp[Math.floor(v * ramp.length)];
        writeQuadPixel(data, quad, lx, ly, col[0], col[1], col[2]);
      }
    }
  }
}

function paintCapRingsQuad(data: Uint8ClampedArray, quad: readonly [number, number], seed: number): void {
  const half = (QUAD_SIZE - 1) * 0.5;
  for (let ly = 0; ly < QUAD_SIZE; ly++) {
    for (let lx = 0; lx < QUAD_SIZE; lx++) {
      const r = Math.hypot(lx - half, ly - half) / half;
      const jitter = (hash2D(lx, ly, seed + 449) - 0.5) * 0.08;
      const rr = r + jitter;
      let col: readonly [number, number, number];
      if (r > 0.82) col = [64, 42, 24];
      else if (rr > 0.62) col = [148, 108, 66];
      else if (rr > 0.44) col = [108, 74, 42];
      else if (rr > 0.24) col = [164, 124, 78];
      else col = [96, 64, 34];
      writeQuadPixel(data, quad, lx, ly, col[0], col[1], col[2]);
    }
  }
}

function makeToolAtlasTexture(seed: number, isSword: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = ATLAS_SIZE;
  c.height = ATLAS_SIZE;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(ATLAS_SIZE, ATLAS_SIZE);
  const d = img.data;

  paintStoneQuad(d, QUAD_STONE, seed, false);
  paintStoneQuad(d, QUAD_STONE_ROPE, seed + 17, true);
  paintHandleBarkQuad(d, QUAD_HANDLE, seed + 91, isSword);
  paintCapRingsQuad(d, QUAD_CAP, seed + 153);

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Simple single-mesh geometry accumulator (one non-indexed flat-shaded BufferGeometry per tool). */
class SingleMeshBuilder {
  private readonly positions: number[] = [];
  private readonly uvs: number[] = [];

  private centroid(ring: ReadonlyArray<Vec3>): Vec3 {
    let x = 0, y = 0, z = 0;
    for (const v of ring) { x += v[0]; y += v[1]; z += v[2]; }
    const inv = 1 / ring.length;
    return [x * inv, y * inv, z * inv];
  }

  /** Emits a triangle with normal guaranteed outward relative to `refInside`. */
  tri(a: Vec3, b: Vec3, c: Vec3, ua: Vec2, ub: Vec2, uc: Vec2, refInside: Vec3): void {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
    const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2];
    const nrmX = aby * acz - abz * acy;
    const nrmY = abz * acx - abx * acz;
    const nrmZ = abx * acy - aby * acx;
    const mx = (a[0] + b[0] + c[0]) / 3 - refInside[0];
    const my = (a[1] + b[1] + c[1]) / 3 - refInside[1];
    const mz = (a[2] + b[2] + c[2]) / 3 - refInside[2];
    const flip = nrmX * mx + nrmY * my + nrmZ * mz < 0;

    if (flip) {
      this.positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
      this.uvs.push(ua[0], ua[1], uc[0], uc[1], ub[0], ub[1]);
    } else {
      this.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      this.uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
    }
  }

  /** Adds a lofted faceted tube/blade into the same single geometry, with optional per-segment atlas quadrant. */
  addLoft(
    rings: ReadonlyArray<ReadonlyArray<Vec3>>,
    quadForSegment: (segIdx: number) => readonly [number, number],
    options?: {
      capStart?: boolean;
      capEnd?: boolean;
      startCapQuad?: readonly [number, number];
      endCapQuad?: readonly [number, number];
      tileV?: number;
      /** When true, maps each segment face directly [0..1]x[0..1] (ideal for painted X-rope socket). */
      stretchSegmentUv?: (segIdx: number) => boolean;
    },
  ): void {
    const centroids = rings.map((r) => this.centroid(r));
    const capStart = options?.capStart ?? true;
    const capEnd = options?.capEnd ?? true;
    const startCapQuad = options?.startCapQuad ?? quadForSegment(0);
    const endCapQuad = options?.endCapQuad ?? quadForSegment(Math.max(0, rings.length - 2));
    const tileV = options?.tileV ?? 1;

    for (let s = 0; s < rings.length - 1; s++) {
      const r0 = rings[s];
      const r1 = rings[s + 1];
      const n = r0.length;
      const quad = quadForSegment(s);
      const stretch = options?.stretchSegmentUv?.(s) ?? false;
      const cMid: Vec3 = [
        (centroids[s][0] + centroids[s + 1][0]) * 0.5,
        (centroids[s][1] + centroids[s + 1][1]) * 0.5,
        (centroids[s][2] + centroids[s + 1][2]) * 0.5,
      ];

      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const a = r0[i];
        const b = r0[next];
        const c = r1[next];
        const d = r1[i];

        const u0 = stretch ? 0 : i / n;
        const u1 = stretch ? 1 : (i + 1) / n;
        const v0 = stretch ? 0 : ((s / Math.max(1, rings.length - 1)) * tileV) % 1;
        const v1 = stretch ? 1 : (((s + 1) / Math.max(1, rings.length - 1)) * tileV);
        const vv1 = stretch ? 1 : v1 > 1 ? 1 : v1;

        const ua = atlasUv(u0, v0, quad);
        const ub = atlasUv(u1, v0, quad);
        const uc = atlasUv(u1, vv1, quad);
        const ud = atlasUv(u0, vv1, quad);

        this.tri(a, b, c, ua, ub, uc, cMid);
        this.tri(a, c, d, ua, uc, ud, cMid);
      }
    }

    if (capStart && rings.length >= 2) {
      const r0 = rings[0];
      const c0 = centroids[0];
      const refIn = centroids[1];
      const n = r0.length;
      const uc = atlasUv(0.5, 0.5, startCapQuad);
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const ang0 = (i / n) * Math.PI * 2;
        const ang1 = (next / n) * Math.PI * 2;
        const ua = atlasUv(0.5 + Math.cos(ang0) * 0.45, 0.5 + Math.sin(ang0) * 0.45, startCapQuad);
        const ub = atlasUv(0.5 + Math.cos(ang1) * 0.45, 0.5 + Math.sin(ang1) * 0.45, startCapQuad);
        this.tri(c0, r0[next], r0[i], uc, ub, ua, refIn);
      }
    }

    if (capEnd && rings.length >= 2) {
      const last = rings.length - 1;
      const rl = rings[last];
      const cl = centroids[last];
      const refIn = centroids[last - 1];
      const n = rl.length;
      const uc = atlasUv(0.5, 0.5, endCapQuad);
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const ang0 = (i / n) * Math.PI * 2;
        const ang1 = (next / n) * Math.PI * 2;
        const ua = atlasUv(0.5 + Math.cos(ang0) * 0.45, 0.5 + Math.sin(ang0) * 0.45, endCapQuad);
        const ub = atlasUv(0.5 + Math.cos(ang1) * 0.45, 0.5 + Math.sin(ang1) * 0.45, endCapQuad);
        this.tri(cl, rl[i], rl[next], uc, ua, ub, refIn);
      }
    }
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geo.computeVertexNormals();
    return geo;
  }
}

/** Generates a 6-sided slightly organic wooden shaft ring along Y. */
function makeHandleRings(
  yMin: number,
  yMax: number,
  rBot: number,
  rTop: number,
  steps = 4,
): Vec3[][] {
  const segs = 6;
  const rings: Vec3[][] = [];
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const y = yMin + (yMax - yMin) * t;
    const flare = t === 0 ? 1.1 : 1.0;
    const r = (rBot + (rTop - rBot) * t) * flare;
    const bendZ = Math.sin(t * Math.PI) * 0.008;
    const ring: Vec3[] = [];
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      ring.push([Math.cos(ang) * r, y, Math.sin(ang) * r + bendZ]);
    }
    rings.push(ring);
  }
  return rings;
}

/**
 * Single-mesh PS1 Stone Sword.
 * Local blade edge faces forward (-Z) and back (+Z), flat faces face left/right (+/-X), tip points UP (+Y).
 */
function buildSingleMeshSword(): THREE.BufferGeometry {
  const b = new SingleMeshBuilder();

  // 1) Wrapped grip along Y
  b.addLoft(makeHandleRings(-0.145, -0.006, 0.021, 0.023, 2), () => QUAD_HANDLE, {
    capStart: false,
    capEnd: false,
  });

  // 2) Chunky faceted stone pommel at bottom of grip
  const pommelRings: Vec3[][] = [
    [[-0.015, -0.185, -0.018], [0.015, -0.185, -0.018], [0.020, -0.185, 0.0], [0.015, -0.185, 0.018], [-0.015, -0.185, 0.018], [-0.020, -0.185, 0.0]],
    [[-0.024, -0.165, -0.032], [0.024, -0.165, -0.032], [0.030, -0.165, 0.0], [0.024, -0.165, 0.032], [-0.024, -0.165, 0.032], [-0.030, -0.165, 0.0]],
    [[-0.016, -0.142, -0.020], [0.016, -0.142, -0.020], [0.022, -0.142, 0.0], [0.016, -0.142, 0.020], [-0.016, -0.142, 0.020], [-0.022, -0.142, 0.0]],
  ];
  b.addLoft(pommelRings, () => QUAD_STONE, { startCapQuad: QUAD_STONE, endCapQuad: QUAD_STONE });

  // 3) Chamfered stone crossguard running along Z (center segment has painted X-rope lashing)
  const makeGuardRing = (z: number, xH: number, yLo: number, yHi: number): Vec3[] => [
    [-xH, yHi, z],
    [0, yHi + 0.008, z],
    [xH, yHi, z],
    [xH, yLo, z],
    [0, yLo - 0.006, z],
    [-xH, yLo, z],
  ];
  const guardRings: Vec3[][] = [
    makeGuardRing(-0.098, 0.019, -0.020, 0.018),
    makeGuardRing(-0.038, 0.028, -0.022, 0.022),
    makeGuardRing(0.038, 0.028, -0.022, 0.022),
    makeGuardRing(0.098, 0.019, -0.020, 0.018),
  ];
  b.addLoft(guardRings, (seg) => (seg === 1 ? QUAD_STONE_ROPE : QUAD_STONE), {
    startCapQuad: QUAD_STONE,
    endCapQuad: QUAD_STONE,
    stretchSegmentUv: (seg) => seg === 1,
  });

  // 4) Broad diamond-section faceted stone blade rising along +Y (sharp edges at -Z and +Z)
  const bladeRings: Vec3[][] = [
    [[0.0, 0.012, -0.056], [0.024, 0.012, 0.0], [0.0, 0.012, 0.056], [-0.024, 0.012, 0.0]],
    [[0.0, 0.165, -0.062], [0.022, 0.165, 0.0], [0.0, 0.165, 0.062], [-0.022, 0.165, 0.0]],
    [[0.0, 0.305, -0.052], [0.017, 0.305, 0.0], [0.0, 0.305, 0.052], [-0.017, 0.305, 0.0]],
    [[0.0, 0.382, -0.030], [0.010, 0.382, 0.0], [0.0, 0.382, 0.030], [-0.010, 0.382, 0.0]],
    [[0.0, 0.440, -0.002], [0.002, 0.440, 0.0], [0.0, 0.440, 0.002], [-0.002, 0.440, 0.0]],
  ];
  b.addLoft(bladeRings, () => QUAD_STONE, { capStart: false, capEnd: true, endCapQuad: QUAD_STONE });

  return b.build();
}

/**
 * Single-mesh PS1 Stone Axe.
 * Cutting wedge faces STRAIGHT FORWARD (-Z) toward the tree; blunt poll faces back (+Z).
 */
function buildSingleMeshAxe(): THREE.BufferGeometry {
  const b = new SingleMeshBuilder();

  // 1) Rough dark wood handle with protruding top stump showing concentric wood rings
  b.addLoft(makeHandleRings(-0.22, 0.245, 0.025, 0.021, 4), () => QUAD_HANDLE, {
    startCapQuad: QUAD_CAP,
    endCapQuad: QUAD_CAP,
  });

  // 2) Chunky faceted stone head lofted along Z:
  //    sharp forward chopping edge (-Z) -> socket with painted X-rope -> blunt rear poll (+Z)
  const makeAxeRing = (
    z: number,
    yLo: number,
    yHi: number,
    xHalf: number,
    crestY: number,
  ): Vec3[] => [
    [-xHalf, yHi, z],
    [0, crestY, z],
    [xHalf, yHi, z],
    [xHalf, yLo, z],
    [0, yLo - 0.010, z],
    [-xHalf, yLo, z],
  ];

  const axeRings: Vec3[][] = [
    makeAxeRing(-0.205, 0.052, 0.212, 0.002, 0.220), // sharp front cutting edge (-Z)
    makeAxeRing(-0.140, 0.072, 0.206, 0.024, 0.218), // forward bevel cheek
    makeAxeRing(-0.045, 0.105, 0.198, 0.036, 0.214), // front of socket (rope starts)
    makeAxeRing(0.045, 0.108, 0.198, 0.036, 0.214),  // back of socket (rope ends)
    makeAxeRing(0.095, 0.125, 0.190, 0.022, 0.204),  // blunt rear poll (+Z)
  ];

  b.addLoft(axeRings, (seg) => (seg === 2 ? QUAD_STONE_ROPE : QUAD_STONE), {
    startCapQuad: QUAD_STONE,
    endCapQuad: QUAD_STONE,
    stretchSegmentUv: (seg) => seg === 2,
  });

  return b.build();
}

/**
 * Single-mesh PS1 Stone Pickaxe.
 * Front curved pick spike points STRAIGHT FORWARD-DOWN (-Z); rear spike curves BACK-DOWN (+Z).
 */
function buildSingleMeshPickaxe(): THREE.BufferGeometry {
  const b = new SingleMeshBuilder();

  // 1) Rough dark wood handle with protruding top stump showing concentric wood rings
  b.addLoft(makeHandleRings(-0.22, 0.245, 0.025, 0.021, 4), () => QUAD_HANDLE, {
    startCapQuad: QUAD_CAP,
    endCapQuad: QUAD_CAP,
  });

  // 2) Dual-pointed arched diamond-section stone pick head along Z
  const makePickRing = (z: number, y: number, yHalf: number, xHalf: number): Vec3[] => [
    [0, y + yHalf, z],
    [xHalf, y, z],
    [0, y - yHalf, z],
    [-xHalf, y, z],
  ];

  const pickRings: Vec3[][] = [
    makePickRing(-0.215, 0.095, 0.004, 0.004), // sharp front tip (-Z)
    makePickRing(-0.145, 0.150, 0.023, 0.019),
    makePickRing(-0.075, 0.180, 0.036, 0.030),
    makePickRing(-0.035, 0.188, 0.042, 0.036), // center socket start (painted X-rope)
    makePickRing(0.035, 0.188, 0.042, 0.036),  // center socket end
    makePickRing(0.075, 0.180, 0.036, 0.030),
    makePickRing(0.145, 0.150, 0.023, 0.019),
    makePickRing(0.215, 0.095, 0.004, 0.004),  // sharp rear tip (+Z)
  ];

  b.addLoft(pickRings, (seg) => (seg === 3 ? QUAD_STONE_ROPE : QUAD_STONE), {
    startCapQuad: QUAD_STONE,
    endCapQuad: QUAD_STONE,
    stretchSegmentUv: (seg) => seg === 3,
  });

  return b.build();
}

export function createStoneToolLibrary(): StoneToolLibrary {
  const swordTex = makeToolAtlasTexture(313, true);
  const axeTex = makeToolAtlasTexture(577, false);
  const pickTex = makeToolAtlasTexture(829, false);

  const swordMat = new THREE.MeshLambertMaterial({ map: swordTex, flatShading: true });
  const axeMat = new THREE.MeshLambertMaterial({ map: axeTex, flatShading: true });
  const pickMat = new THREE.MeshLambertMaterial({ map: pickTex, flatShading: true });

  const swordGeo = buildSingleMeshSword();
  const axeGeo = buildSingleMeshAxe();
  const pickGeo = buildSingleMeshPickaxe();

  const swordMesh = new THREE.Mesh(swordGeo, swordMat);
  swordMesh.name = 'stone_sword';
  const axeMesh = new THREE.Mesh(axeGeo, axeMat);
  axeMesh.name = 'stone_axe';
  const pickaxeMesh = new THREE.Mesh(pickGeo, pickMat);
  pickaxeMesh.name = 'stone_pickaxe';

  return {
    swordMesh,
    axeMesh,
    pickaxeMesh,
    dispose: () => {
      swordGeo.dispose();
      axeGeo.dispose();
      pickGeo.dispose();
      swordTex.dispose();
      axeTex.dispose();
      pickTex.dispose();
      swordMat.dispose();
      axeMat.dispose();
      pickMat.dispose();
    },
  };
}

// ============================================================================
// Crisp 24x24 pixelated PS1 hotbar icons matching the reference tools
// ============================================================================

function pointInPoly(px: number, py: number, pts: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function addContour(
  d: Uint8ClampedArray,
  mask: Uint8Array,
  s: number,
  col: readonly [number, number, number] = [38, 34, 29],
  alpha = 232,
): void {
  for (let y = 1; y < s - 1; y++) {
    for (let x = 1; x < s - 1; x++) {
      if (mask[y * s + x]) continue;
      if (
        mask[y * s + x - 1] ||
        mask[y * s + x + 1] ||
        mask[(y - 1) * s + x] ||
        mask[(y + 1) * s + x]
      ) {
        const p = (y * s + x) * 4;
        d[p] = col[0];
        d[p + 1] = col[1];
        d[p + 2] = col[2];
        d[p + 3] = alpha;
      }
    }
  }
}

function addShadowOval(d: Uint8ClampedArray, s: number, cx: number, cy: number, rx: number, ry: number): void {
  for (let y = 18; y < s; y++) {
    for (let x = 2; x < s - 2; x++) {
      const dist = Math.pow((x - cx) / rx, 2) + Math.pow((y - cy) / ry, 2);
      if (dist <= 1) {
        const p = (y * s + x) * 4;
        d[p] = 8;
        d[p + 1] = 10;
        d[p + 2] = 14;
        d[p + 3] = dist < 0.35 ? 105 : dist < 0.7 ? 68 : 34;
      }
    }
  }
}

function sampleMottledStone(x: number, y: number, shadeDelta: number, seed: number): [number, number, number] {
  const mottle = (hash2D(Math.floor(x / 2), Math.floor(y / 2), seed) - 0.5) * 32;
  const grain = (hash2D(x, y, seed + 173) - 0.5) * 24;
  const r = Math.max(46, Math.min(208, Math.round(138 + shadeDelta + mottle + grain)));
  const g = Math.max(44, Math.min(202, Math.round(134 + shadeDelta + mottle + grain)));
  const b = Math.max(38, Math.min(186, Math.round(120 + shadeDelta + mottle * 0.9 + grain * 0.9)));
  return [r, g, b];
}

function sampleDarkWood(x: number, y: number, shadeDelta: number, seed: number): [number, number, number] {
  const grain = (hash2D(x, y, seed) - 0.5) * 26;
  const streak = (hash2D(Math.floor(x / 2), Math.floor(y / 2), seed + 97) - 0.5) * 24;
  const r = Math.max(36, Math.min(170, Math.round(92 + shadeDelta + grain + streak)));
  const g = Math.max(24, Math.min(126, Math.round(63 + shadeDelta * 0.75 + grain * 0.7 + streak * 0.7)));
  const b = Math.max(14, Math.min(82, Math.round(37 + shadeDelta * 0.45 + grain * 0.45 + streak * 0.45)));
  return [r, g, b];
}

/** Generates a crisp 24x24 pixelated PS1 Stone Sword icon. */
export function makeStoneSwordIconDataUrl(): string {
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const mask = new Uint8Array(s * s);

  const put = (x: number, y: number, col: readonly [number, number, number], a = 255) => {
    const p = (y * s + x) * 4;
    d[p] = col[0]; d[p + 1] = col[1]; d[p + 2] = col[2]; d[p + 3] = a;
  };

  addShadowOval(d, s, 11.5, 21.1, 6.2, 1.3);

  const bladeLeft: ReadonlyArray<readonly [number, number]> = [
    [7.2, 12.6], [16.2, 3.2], [19.4, 2.6], [10.4, 14.2],
  ];
  const bladeRight: ReadonlyArray<readonly [number, number]> = [
    [10.4, 14.2], [19.4, 2.6], [19.2, 6.8], [11.6, 15.8],
  ];
  const guard: ReadonlyArray<readonly [number, number]> = [
    [5.2, 11.2], [7.2, 9.8], [14.6, 16.4], [12.8, 18.2],
  ];
  const grip: ReadonlyArray<readonly [number, number]> = [
    [4.4, 16.4], [8.0, 12.8], [10.2, 14.8], [6.6, 18.4],
  ];
  const pommel: ReadonlyArray<readonly [number, number]> = [
    [2.6, 17.6], [4.6, 16.4], [6.8, 18.2], [5.8, 20.6], [3.2, 20.2],
  ];
  const lashA: ReadonlyArray<readonly [number, number]> = [
    [8.2, 12.4], [10.8, 11.8], [11.4, 15.2], [8.8, 15.8],
  ];

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (pointInPoly(cx, cy, bladeLeft)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, 24, 307));
      } else if (pointInPoly(cx, cy, bladeRight)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, -16, 307));
      } else if (pointInPoly(cx, cy, grip)) {
        mask[y * s + x] = 1;
        const wrap = (x + y) % 3 === 0 ? -18 : 10;
        put(x, y, sampleDarkWood(x, y, wrap, 521));
      } else if (pointInPoly(cx, cy, pommel)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, cx + cy < 23.5 ? 12 : -22, 619));
      }
      if (pointInPoly(cx, cy, guard)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, cy - cx < 4 ? 18 : -18, 709));
      }
      if (pointInPoly(cx, cy, lashA)) {
        const d1 = Math.abs((cx - 9.8) - (cy - 13.8));
        const d2 = Math.abs((cx - 9.8) + (cy - 13.8));
        if (d1 < 0.72 || d2 < 0.72) {
          mask[y * s + x] = 1;
          put(x, y, (x + y) % 2 === 0 ? [154, 114, 68] : [116, 82, 48]);
        }
      }
    }
  }

  addContour(d, mask, s);
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

/** Generates a crisp 24x24 pixelated PS1 Stone Axe icon. */
export function makeStoneAxeIconDataUrl(): string {
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const mask = new Uint8Array(s * s);

  const put = (x: number, y: number, col: readonly [number, number, number], a = 255) => {
    const p = (y * s + x) * 4;
    d[p] = col[0]; d[p + 1] = col[1]; d[p + 2] = col[2]; d[p + 3] = a;
  };

  addShadowOval(d, s, 11.8, 21.1, 6.4, 1.3);

  const handle: ReadonlyArray<readonly [number, number]> = [
    [3.2, 18.0], [13.2, 3.8], [16.2, 5.2], [6.4, 19.6],
  ];
  const stumpCap: ReadonlyArray<readonly [number, number]> = [
    [12.4, 4.4], [14.6, 2.8], [16.8, 4.2], [15.0, 5.8],
  ];
  const poll: ReadonlyArray<readonly [number, number]> = [
    [8.2, 7.6], [10.8, 4.8], [14.0, 6.6], [10.8, 10.6],
  ];
  const bladeTop: ReadonlyArray<readonly [number, number]> = [
    [12.2, 7.6], [17.4, 5.4], [21.4, 10.4], [16.0, 12.2],
  ];
  const bladeBot: ReadonlyArray<readonly [number, number]> = [
    [11.8, 10.4], [16.0, 12.2], [21.4, 10.4], [17.8, 15.6],
  ];

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (pointInPoly(cx, cy, handle)) {
        mask[y * s + x] = 1;
        const sideShade = (cx - 4.8) * 0.8 + (cy - 18.8) * 0.65 < 0 ? 18 : -16;
        put(x, y, sampleDarkWood(x, y, sideShade, 433));
      }
      if (pointInPoly(cx, cy, stumpCap)) {
        mask[y * s + x] = 1;
        const r = Math.hypot(cx - 14.6, cy - 4.3);
        put(x, y, r < 0.85 ? [112, 78, 44] : r < 1.55 ? [168, 126, 78] : [92, 62, 34]);
      }
      if (pointInPoly(cx, cy, poll)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, cy < 7.8 ? 16 : -14, 881));
      }
      if (pointInPoly(cx, cy, bladeTop)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, cx > 18.2 ? 28 : 12, 881));
      } else if (pointInPoly(cx, cy, bladeBot)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, cx > 18.4 ? -8 : -26, 881));
      }
      if (cx >= 10.2 && cx <= 15.8 && cy >= 5.2 && cy <= 10.6) {
        const d1 = Math.abs((cx - 13.0) - (cy - 7.9));
        const d2 = Math.abs((cx - 13.0) + (cy - 7.9));
        if (d1 < 0.72 || d2 < 0.72) {
          mask[y * s + x] = 1;
          put(x, y, (x + y) % 2 === 0 ? [162, 120, 72] : [118, 84, 48]);
        }
      }
    }
  }

  addContour(d, mask, s);
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

/** Generates a crisp 24x24 pixelated PS1 Stone Pickaxe icon. */
export function makeStonePickaxeIconDataUrl(): string {
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const mask = new Uint8Array(s * s);

  const put = (x: number, y: number, col: readonly [number, number, number], a = 255) => {
    const p = (y * s + x) * 4;
    d[p] = col[0]; d[p + 1] = col[1]; d[p + 2] = col[2]; d[p + 3] = a;
  };

  addShadowOval(d, s, 11.8, 21.1, 6.4, 1.3);

  const handle: ReadonlyArray<readonly [number, number]> = [
    [3.6, 18.2], [13.4, 4.2], [16.2, 5.8], [6.6, 19.6],
  ];
  const stumpCap: ReadonlyArray<readonly [number, number]> = [
    [12.6, 4.6], [14.8, 3.0], [17.0, 4.4], [15.2, 6.0],
  ];
  const leftPick: ReadonlyArray<readonly [number, number]> = [
    [4.0, 6.2], [10.4, 4.8], [14.2, 5.6], [12.4, 8.6], [8.8, 7.2],
  ];
  const rightPick: ReadonlyArray<readonly [number, number]> = [
    [14.2, 5.6], [17.6, 7.4], [21.0, 12.6], [21.2, 16.4], [17.4, 11.2], [13.4, 8.8],
  ];

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (pointInPoly(cx, cy, handle)) {
        mask[y * s + x] = 1;
        const sideShade = (cx - 5.2) * 0.8 + (cy - 18.9) * 0.65 < 0 ? 18 : -16;
        put(x, y, sampleDarkWood(x, y, sideShade, 647));
      }
      if (pointInPoly(cx, cy, stumpCap)) {
        mask[y * s + x] = 1;
        const r = Math.hypot(cx - 14.8, cy - 4.5);
        put(x, y, r < 0.85 ? [112, 78, 44] : r < 1.55 ? [168, 126, 78] : [92, 62, 34]);
      }
      if (pointInPoly(cx, cy, leftPick)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, cy < 6.4 ? 22 : -14, 919));
      }
      if (pointInPoly(cx, cy, rightPick)) {
        mask[y * s + x] = 1;
        put(x, y, sampleMottledStone(x, y, cx - cy > 6 ? 18 : -22, 919));
      }
      if (cx >= 11.2 && cx <= 16.4 && cy >= 5.0 && cy <= 10.2) {
        const d1 = Math.abs((cx - 13.8) - (cy - 7.6));
        const d2 = Math.abs((cx - 13.8) + (cy - 7.6));
        if (d1 < 0.72 || d2 < 0.72) {
          mask[y * s + x] = 1;
          put(x, y, (x + y) % 2 === 0 ? [162, 120, 72] : [118, 84, 48]);
        }
      }
    }
  }

  addContour(d, mask, s);
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}
