/**
 * Shared procedural PS1 wood textures (32x32 NearestFilter bark + concentric growth rings),
 * 8x8 pixelated 2D particle sprites for tree-hitting chips, and 16x16 pixelated hotbar icons
 * for all grouped wood families.
 * Reused across WoodChoppingSystem (world drops & 2D sprites) and HeldItemSystem (first-person hand).
 */

import * as THREE from 'three';
import { hash2D } from '../core/noise';
import { WOOD_ITEM_IDS, WOOD_VISUAL_SPECS, type WoodItemId, type WoodVisualSpec } from './woodTypes';

export interface WoodTextureEntry {
  barkTex: THREE.CanvasTexture;
  endCapTex: THREE.CanvasTexture;
  materials: [THREE.MeshLambertMaterial, THREE.MeshLambertMaterial, THREE.MeshLambertMaterial];
  plankTex: THREE.CanvasTexture;
  plankMat: THREE.MeshLambertMaterial;
  floorTopTex: THREE.CanvasTexture;
  floorSideTex: THREE.CanvasTexture;
  floorMaterials: THREE.MeshLambertMaterial[];
  splinterSpriteTexA: THREE.CanvasTexture;
  splinterSpriteTexB: THREE.CanvasTexture;
  splinterSpriteMatA: THREE.SpriteMaterial;
  splinterSpriteMatB: THREE.SpriteMaterial;
}

export interface WoodTextureLibrary {
  entries: Record<WoodItemId, WoodTextureEntry>;
  logGeo: THREE.BufferGeometry;
  plankGeo: THREE.BufferGeometry;
  floorGeo: THREE.BufferGeometry;
  stickGeo: THREE.BufferGeometry;
  stickTex: THREE.CanvasTexture;
  stickCapTex: THREE.CanvasTexture;
  stickMaterials: [THREE.MeshLambertMaterial, THREE.MeshLambertMaterial, THREE.MeshLambertMaterial];
  stoneGeo: THREE.BufferGeometry;
  stoneTex: THREE.CanvasTexture;
  stoneMat: THREE.MeshLambertMaterial;
  stoneSpriteTexA: THREE.CanvasTexture;
  stoneSpriteTexB: THREE.CanvasTexture;
  stoneSpriteMatA: THREE.SpriteMaterial;
  stoneSpriteMatB: THREE.SpriteMaterial;
  dispose: () => void;
}

function makeBarkTexture(spec: WoodVisualSpec): THREE.CanvasTexture {
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const ramp = spec.barkRamp;
  const seed = spec.id.charCodeAt(5) * 97 + spec.id.charCodeAt(spec.id.length - 1) * 31;

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      let col: readonly [number, number, number];
      if (spec.pattern === 'birch') {
        // Papery pale white-grey bark with crisp horizontal dark lenticel dashes
        const baseRoll = hash2D(Math.floor(x / 2), y, seed + 19);
        let idx = baseRoll > 0.72 ? 5 : baseRoll > 0.35 ? 4 : baseRoll > 0.14 ? 3 : 2;
        const band = y % 7;
        const dashHit = hash2D(Math.floor(x / 4), y, seed + 401);
        const isDash = (band === 2 || band === 5) && dashHit > 0.62 && hash2D(x, y, seed + 887) > 0.2;
        const isKnot = hash2D(Math.floor(x / 5), Math.floor(y / 5), seed + 1301) > 0.91 && (y % 5 === 2 || y % 5 === 3);
        if (isKnot) idx = 0;
        else if (isDash) idx = hash2D(x, y, seed + 223) > 0.45 ? 0 : 1;
        col = ramp[idx];
      } else if (spec.pattern === 'palm') {
        // Horizontal ringed fiber bands typical of palm trunks
        const ringBand = y % 5;
        const wave = Math.sin(y * 1.25 + hash2D(x, 0, seed + 11) * 0.6) * 0.6;
        const fine = hash2D(x, y, seed + 613) * 1.4;
        let idx = Math.floor(((ringBand === 0 ? 0.6 : 2.3) + wave + fine) / 4.4 * ramp.length);
        if (ringBand === 0 && hash2D(x, y, seed + 911) < 0.55) idx = Math.max(0, idx - 1);
        idx = Math.max(0, Math.min(ramp.length - 1, idx));
        col = ramp[idx];
      } else if (spec.pattern === 'smooth') {
        // Smooth cool ash-grey bark (Beech, Red Alder, Olive, Aleppo) with faint vertical mottling
        const colBias = hash2D(Math.floor(x / 2), 0, seed + 251) * 1.1;
        const mottle = hash2D(Math.floor(x / 2), Math.floor(y / 3), seed + 593) * 1.3;
        const fine = hash2D(x, y, seed + 811) * 0.7;
        const isFaintStreak = hash2D(x, Math.floor(y / 4), seed + 971) > 0.90;
        let idx = isFaintStreak ? 0 : Math.floor(((1.3 + colBias + mottle + fine) / 4.4) * ramp.length);
        idx = Math.max(0, Math.min(ramp.length - 1, idx));
        col = ramp[idx];
      } else if (spec.pattern === 'dry') {
        // Weathered cracked grey-brown bark with sharp deep fissures
        const colBias = hash2D(x, 0, seed + 173) * 2.1;
        const streak = hash2D(x, Math.floor(y / 4), seed + 509) * 1.6;
        const crack = (x % 6 === 0 && hash2D(x, Math.floor(y / 3), seed + 773) > 0.45);
        let idx = crack ? 0 : Math.floor(((colBias + streak + hash2D(x, y, seed + 997) * 0.9) / 4.7) * ramp.length);
        idx = Math.max(0, Math.min(ramp.length - 1, idx));
        col = ramp[idx];
      } else {
        // Classic Image 3 furrowed vertical wood bark
        const colBias = hash2D(x, 0, seed + 913) * 2.2;
        const streak = hash2D(x, Math.floor(y / 3), seed + 431) * 1.4;
        const fine = hash2D(x, y, seed + 727) * 1.2;
        const band = Math.sin(x * 1.15 + Math.floor(y / 4) * 0.45) * 0.7;
        let idx = Math.floor(((colBias + streak + fine + band) / 5.4) * ramp.length);
        idx = Math.max(0, Math.min(ramp.length - 1, idx));
        if (hash2D(x, y, seed + 1609) < 0.09) idx = Math.max(0, idx - 2);
        col = ramp[idx];
      }

      const p = (y * s + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function makeEndCapTexture(spec: WoodVisualSpec): THREE.CanvasTexture {
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const seed = spec.id.charCodeAt(5) * 131;

  const half = (s - 1) * 0.5;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = x - half;
      const dy = y - half;
      const rNorm = Math.hypot(dx, dy) / half;
      const jitter = (hash2D(x, y, seed + 521) - 0.5) * 0.045;
      const r = rNorm + jitter;

      let col: readonly [number, number, number];
      if (rNorm >= 0.87) {
        col = hash2D(x, y, seed + 311) < 0.35 ? spec.barkRamp[0] : spec.barkOuter;
      } else if (spec.pattern === 'palm') {
        // Fibrous speckled palm core instead of sharp conifer rings
        const speck = hash2D(x, y, seed + 677);
        if (speck > 0.78) col = spec.ringDark;
        else if (speck > 0.36) col = spec.ringMid;
        else col = spec.ringLight;
      } else if (rNorm < 0.11) {
        col = spec.pith;
      } else {
        const ringWave = Math.sin(r * 34.0);
        if (ringWave < -0.22) col = spec.ringDark;
        else if (ringWave > 0.35) col = spec.ringLight;
        else col = spec.ringMid;
      }
      const n = (hash2D(x, y, seed + 887) - 0.5) * 12;
      const p = (y * s + x) * 4;
      d[p] = Math.max(0, Math.min(255, Math.round(col[0] + n)));
      d[p + 1] = Math.max(0, Math.min(255, Math.round(col[1] + n)));
      d[p + 2] = Math.max(0, Math.min(255, Math.round(col[2] + n)));
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function darkenHex(hex: number, mult: number): string {
  const r = Math.max(0, Math.min(255, Math.round(((hex >> 16) & 255) * mult)));
  const g = Math.max(0, Math.min(255, Math.round(((hex >> 8) & 255) * mult)));
  const b = Math.max(0, Math.min(255, Math.round((hex & 255) * mult)));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function makePixelSplinterTexture(
  edgeHex: number,
  darkHex: number,
  lightHex: number,
  variant: 'shard' | 'chunk',
): THREE.CanvasTexture {
  const s = 8;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  // Muted gritty PS1 tones (no bright cartoon highlights)
  const edge = darkenHex(edgeHex, 0.72);
  const dark = darkenHex(darkHex, 0.74);
  const light = darkenHex(lightHex, 0.68);

  const px = (x: number, y: number, col: string) => {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, 1, 1);
  };

  if (variant === 'shard') {
    // Diagonal chunky PS1 wood chip shard with crisp dark outline
    const rows = [
      '......e.',
      '.....ele',
      '....elke',
      '...elkde',
      '..elkde.',
      '.edkde..',
      '.edke...',
      '..ee....',
    ];
    for (let y = 0; y < s; y++) {
      const r = rows[y];
      for (let x = 0; x < s; x++) {
        const ch = r[x];
        if (ch === 'e') px(x, y, edge);
        else if (ch === 'd') px(x, y, dark);
        else if (ch === 'l' || ch === 'k') px(x, y, ch === 'l' ? light : dark);
      }
    }
  } else {
    // Compact blocky PS1 bark/wood chip flake
    const rows = [
      '........',
      '..eeee..',
      '.edllde.',
      '.edllke.',
      '..ekde..',
      '..edee..',
      '...e....',
      '........',
    ];
    for (let y = 0; y < s; y++) {
      const r = rows[y];
      for (let x = 0; x < s; x++) {
        const ch = r[x];
        if (ch === 'e') px(x, y, edge);
        else if (ch === 'd' || ch === 'k') px(x, y, dark);
        else if (ch === 'l') px(x, y, light);
      }
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Builds a faceted asymmetric low-poly PS1 stone nugget matching the reference cobble. */
function buildFacetedStoneGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.112, 0.098, 0.29, 7, 2, false);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const r = Math.hypot(x, z);
    const ang = Math.atan2(z, x);
    // Taper end caps cleanly into flat angled facets like an irregular river cobble
    const isEnd = Math.abs(y) > 0.135;
    if (isEnd) {
      x *= 0.82;
      z *= 0.76;
    } else {
      // Slight irregular bulge around the belly
      const facet = 1.0 + Math.sin(ang * 2.0 + 0.7) * 0.11 + Math.cos(ang * 3.0 - 0.5) * 0.08;
      x *= facet * 1.14;
      z *= facet * 0.98;
    }
    // Mild asymmetric skew along length so it reads like a natural rock, not a barrel
    y += Math.sin(ang + 1.1) * 0.012 * (r > 0.01 ? 1 : 0);
    pos.setXYZ(i, x, y, z);
  }
  geo.rotateZ(Math.PI * 0.5);
  geo.rotateY(0.28);
  geo.computeVertexNormals();
  return geo;
}

/** Crisp 32x32 NearestFilter mottled grey / olive-taupe / dark-veined PS1 stone texture. */
function makeStoneTexture(): THREE.CanvasTexture {
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  // Matches the user's mottled grey/taupe/charcoal cobble palette
  const ramp: ReadonlyArray<readonly [number, number, number]> = [
    [52, 50, 46],   // deep charcoal vein
    [72, 70, 63],   // dark slate
    [92, 89, 80],   // cool dark stone
    [114, 110, 98], // mid grey-taupe
    [136, 130, 115],// warm stone face
    [152, 146, 130],// subtle pale mineral fleck
  ];

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      // Diagonal banded mineral marbling + coarse PS1 grain
      const band = Math.sin((x * 0.34 + y * 0.24) + hash2D(Math.floor(x / 3), Math.floor(y / 3), 401) * 1.4);
      const patch = hash2D(Math.floor(x / 2), Math.floor(y / 2), 919);
      const grain = hash2D(x, y, 1777);
      let idx = 2.6 + band * 1.35 + (patch - 0.5) * 2.1 + (grain - 0.5) * 1.3;
      if (band < -0.68 && grain > 0.25) idx = 0;
      else if (grain > 0.88) idx = Math.min(ramp.length - 1, idx + 1);
      const col = ramp[Math.max(0, Math.min(ramp.length - 1, Math.floor(idx)))];
      const p = (y * s + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function mixRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): [number, number, number] {
  return [
    Math.max(0, Math.min(255, Math.round(a[0] + (b[0] - a[0]) * t))),
    Math.max(0, Math.min(255, Math.round(a[1] + (b[1] - a[1]) * t))),
    Math.max(0, Math.min(255, Math.round(a[2] + (b[2] - a[2]) * t))),
  ];
}

function makePlankTexture(spec: WoodVisualSpec): THREE.CanvasTexture {
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const seed = spec.id.charCodeAt(5) * 73 + 211;
  const dark = spec.ringDark;
  const mid = spec.ringMid;
  const light = spec.ringLight;

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      // Crisp longitudinal grain stripes running along Z/Y matching Image 1
      const stripe = hash2D(x, 0, seed + 17);
      const streak = hash2D(x, Math.floor(y / 4), seed + 307);
      const fine = hash2D(x, y, seed + 701);
      const v = stripe * 0.42 + streak * 0.36 + fine * 0.22;
      const col = v < 0.34 ? dark : v < 0.72 ? mid : light;
      const shade = x === 0 || x === s - 1 ? 0.8 : 1.0;
      const p = (y * s + x) * 4;
      d[p] = Math.round(col[0] * shade);
      d[p + 1] = Math.round(col[1] * shade);
      d[p + 2] = Math.round(col[2] * shade);
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makeFloorTopTexture(spec: WoodVisualSpec): THREE.CanvasTexture {
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const seed = spec.id.charCodeAt(5) * 149 + 503;
  const seam = mixRgb(spec.ringDark, [28, 22, 16], 0.52);
  const nail = mixRgb(spec.ringDark, [38, 36, 34], 0.68);
  const joints = [10, 22, 14, 24];

  for (let y = 0; y < s; y++) {
    const boardIdx = Math.floor(y / 8); // 4 parallel nailed boards
    const localY = y % 8;
    const isSeamH = localY === 0 || y === s - 1;
    const jointX = joints[boardIdx];
    const boardTone = (hash2D(boardIdx, 1, seed) - 0.5) * 0.24;

    for (let x = 0; x < s; x++) {
      const isSeamV = x === jointX;
      let col: [number, number, number];
      if (isSeamH || isSeamV) {
        col = seam;
      } else {
        const grain =
          hash2D(Math.floor(x / 3), y, seed + 41) * 0.5 +
          hash2D(x, y, seed + 193) * 0.5 +
          boardTone;
        const base = grain < 0.35 ? spec.ringDark : grain < 0.72 ? spec.ringMid : spec.ringLight;
        col = [base[0], base[1], base[2]];
        // Subtle bevel shade right beneath seam
        if (localY === 1) {
          col = mixRgb(col, seam, 0.22);
        }
      }

      // Iron nail heads near panel edges and staggered board joints (Image 3 style)
      const isEdgeNail = (x === 2 || x === s - 3) && (localY === 2 || localY === 6);
      const isJointNail = (x === jointX - 2 || x === jointX + 2) && (localY === 2 || localY === 6);
      if (!isSeamH && !isSeamV && (isEdgeNail || isJointNail)) {
        col = nail;
      }

      const p = (y * s + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makeFloorSideTexture(spec: WoodVisualSpec): THREE.CanvasTexture {
  const w = 32;
  const h = 8;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const seed = spec.id.charCodeAt(5) * 61 + 887;
  const dark = mixRgb(spec.ringDark, [24, 18, 12], 0.35);
  const mid = mixRgb(spec.ringMid, spec.ringDark, 0.45);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const seam = x % 8 === 0;
      const g = hash2D(x, y, seed);
      const col = seam ? dark : g > 0.45 ? mid : dark;
      const p = (y * w + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makeStickTexture(): THREE.CanvasTexture {
  const w = 16;
  const h = 32;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const d = img.data;
  // Pale natural straight dowel stick palette matching leftmost stick in Image 2
  const ramp: ReadonlyArray<readonly [number, number, number]> = [
    [122, 95, 62],
    [152, 121, 80],
    [178, 145, 98],
    [198, 168, 118],
    [214, 186, 136],
  ];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const grain = hash2D(x, Math.floor(y / 3), 311) * 0.65 + hash2D(x, y, 719) * 0.35;
      const col = ramp[Math.max(0, Math.min(ramp.length - 1, Math.floor(grain * ramp.length)))];
      const p = (y * w + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makeStickCapTexture(): THREE.CanvasTexture {
  const s = 16;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const half = (s - 1) * 0.5;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const r = Math.hypot(x - half, y - half) / half;
      const col: readonly [number, number, number] =
        r > 0.78 ? [146, 114, 74] : r > 0.42 ? [208, 182, 132] : [176, 144, 98];
      const p = (y * s + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function createWoodTextureLibrary(): WoodTextureLibrary {
  // Shared chunky 8-sided octagonal log geometry (Image 3 style: no side twigs)
  const logGeo = new THREE.CylinderGeometry(0.145, 0.145, 0.44, 8, 1, false);
  logGeo.rotateZ(Math.PI * 0.5);

  // Shared wooden plank board (Image 1), straight stick dowel (Image 2 left), and thin square floor slab (Image 3)
  const plankGeo = new THREE.BoxGeometry(0.14, 0.042, 0.44);
  const floorGeo = new THREE.BoxGeometry(0.38, 0.04, 0.38);
  const stickGeo = new THREE.CylinderGeometry(0.022, 0.026, 0.44, 6, 1, false);
  const stickTex = makeStickTexture();
  const stickCapTex = makeStickCapTexture();
  const stickSideMat = new THREE.MeshLambertMaterial({ map: stickTex });
  const stickCapMat = new THREE.MeshLambertMaterial({ map: stickCapTex });

  // Shared faceted PS1 stone geometry & gritty mottled texture
  const stoneGeo = buildFacetedStoneGeometry();
  const stoneTex = makeStoneTexture();
  const stoneMat = new THREE.MeshLambertMaterial({ map: stoneTex, flatShading: true });
  const stoneSpriteTexA = makePixelSplinterTexture(0x3a3834, 0x625f56, 0x8e897b, 'shard');
  const stoneSpriteTexB = makePixelSplinterTexture(0x32302c, 0x57544c, 0x827d70, 'chunk');
  const stoneSpriteMatA = new THREE.SpriteMaterial({
    map: stoneSpriteTexA,
    alphaTest: 0.5,
    fog: true,
    color: 0xffffff,
  });
  const stoneSpriteMatB = new THREE.SpriteMaterial({
    map: stoneSpriteTexB,
    alphaTest: 0.5,
    fog: true,
    color: 0xffffff,
  });

  const entries = {} as Record<WoodItemId, WoodTextureEntry>;
  for (const id of WOOD_ITEM_IDS) {
    const spec = WOOD_VISUAL_SPECS[id];
    const barkTex = makeBarkTexture(spec);
    const endCapTex = makeEndCapTexture(spec);
    const barkMat = new THREE.MeshLambertMaterial({ map: barkTex });
    const endCapMat = new THREE.MeshLambertMaterial({ map: endCapTex });

    const plankTex = makePlankTexture(spec);
    const plankMat = new THREE.MeshLambertMaterial({ map: plankTex });

    const floorTopTex = makeFloorTopTexture(spec);
    const floorSideTex = makeFloorSideTexture(spec);
    const floorTopMat = new THREE.MeshLambertMaterial({ map: floorTopTex });
    const floorSideMat = new THREE.MeshLambertMaterial({ map: floorSideTex });
    const floorMaterials: THREE.MeshLambertMaterial[] = [
      floorSideMat,
      floorSideMat,
      floorTopMat,
      floorSideMat,
      floorSideMat,
      floorSideMat,
    ];

    const edgeHex = spec.barkRamp[0][0] * 65536 + spec.barkRamp[0][1] * 256 + spec.barkRamp[0][2];
    const splinterSpriteTexA = makePixelSplinterTexture(edgeHex, spec.splinterDarkHex, spec.splinterLightHex, 'shard');
    const splinterSpriteTexB = makePixelSplinterTexture(edgeHex, spec.splinterDarkHex, spec.splinterLightHex, 'chunk');
    const splinterSpriteMatA = new THREE.SpriteMaterial({
      map: splinterSpriteTexA,
      alphaTest: 0.5,
      fog: true,
      color: 0xffffff,
    });
    const splinterSpriteMatB = new THREE.SpriteMaterial({
      map: splinterSpriteTexB,
      alphaTest: 0.5,
      fog: true,
      color: 0xffffff,
    });
    entries[id] = {
      barkTex,
      endCapTex,
      materials: [barkMat, endCapMat, endCapMat],
      plankTex,
      plankMat,
      floorTopTex,
      floorSideTex,
      floorMaterials,
      splinterSpriteTexA,
      splinterSpriteTexB,
      splinterSpriteMatA,
      splinterSpriteMatB,
    };
  }

  return {
    entries,
    logGeo,
    plankGeo,
    floorGeo,
    stickGeo,
    stickTex,
    stickCapTex,
    stickMaterials: [stickSideMat, stickCapMat, stickCapMat],
    stoneGeo,
    stoneTex,
    stoneMat,
    stoneSpriteTexA,
    stoneSpriteTexB,
    stoneSpriteMatA,
    stoneSpriteMatB,
    dispose: () => {
      logGeo.dispose();
      plankGeo.dispose();
      floorGeo.dispose();
      stickGeo.dispose();
      stickTex.dispose();
      stickCapTex.dispose();
      stickSideMat.dispose();
      stickCapMat.dispose();
      stoneGeo.dispose();
      stoneTex.dispose();
      stoneMat.dispose();
      stoneSpriteTexA.dispose();
      stoneSpriteTexB.dispose();
      stoneSpriteMatA.dispose();
      stoneSpriteMatB.dispose();
      for (const id of WOOD_ITEM_IDS) {
        const e = entries[id];
        e.barkTex.dispose();
        e.endCapTex.dispose();
        e.materials[0].dispose();
        e.materials[1].dispose();
        e.plankTex.dispose();
        e.plankMat.dispose();
        e.floorTopTex.dispose();
        e.floorSideTex.dispose();
        e.floorMaterials[0].dispose();
        e.floorMaterials[2].dispose();
        e.splinterSpriteTexA.dispose();
        e.splinterSpriteTexB.dispose();
        e.splinterSpriteMatA.dispose();
        e.splinterSpriteMatB.dispose();
      }
    },
  };
}

/** Generates a crisp 16x16 pixelated angled octagonal log hotbar icon matched to the wood type. */
export function makeWoodIconDataUrl(woodId: WoodItemId): string {
  const spec = WOOD_VISUAL_SPECS[woodId];
  const s = 16;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const px = (x: number, y: number, col: string) => {
    ctx.fillStyle = col;
    ctx.fillRect(x, y, 1, 1);
  };

  // Subtle dark contact shadow under the angled log
  const shadow: Array<[number, number, string]> = [
    [5, 13, 'rgba(0,0,0,0.35)'], [6, 13, 'rgba(0,0,0,0.42)'],
    [7, 13, 'rgba(0,0,0,0.42)'], [8, 13, 'rgba(0,0,0,0.32)'],
    [9, 13, 'rgba(0,0,0,0.22)'],
  ];
  for (const [x, y, col] of shadow) px(x, y, col);

  const D = spec.iconBarkDark;
  const A = spec.iconBarkAccent;
  const M = spec.iconBarkMid;
  const L = spec.iconBarkLight;
  const O = spec.iconRingOuter;
  const RD = spec.iconRingDark;
  const RL = spec.iconRingLight;

  // Clean chunky octagonal PS1 log bark body (Image 3 silhouette, no side twigs)
  const bark: Array<[number, number, string]> = [
    [9, 2, A], [10, 2, M], [11, 2, A],
    [8, 3, A], [9, 3, L], [10, 3, L], [11, 3, M], [12, 3, D],
    [7, 4, A], [8, 4, L], [9, 4, spec.pattern === 'birch' ? D : L], [10, 4, M], [11, 4, spec.pattern === 'birch' ? D : M], [12, 4, A], [13, 4, D],
    [6, 5, A], [7, 5, M], [8, 5, spec.pattern === 'palm' ? A : M], [9, 5, L], [10, 5, M], [11, 5, M], [12, 5, A], [13, 5, D],
    [5, 6, A], [6, 6, M], [7, 6, spec.pattern === 'birch' ? D : L], [8, 6, M], [9, 6, A], [10, 6, spec.pattern === 'palm' ? D : M], [11, 6, A], [12, 6, D], [13, 6, D],
    [6, 7, M], [7, 7, A], [8, 7, M], [9, 7, M], [10, 7, A], [11, 7, D], [12, 7, D],
    [7, 8, M], [8, 8, spec.pattern === 'birch' ? D : A], [9, 8, M], [10, 8, A], [11, 8, D],
    [8, 9, A], [9, 9, A], [10, 9, D],
    [8, 10, D], [9, 10, D],
  ];
  for (const [x, y, col] of bark) px(x, y, col);

  // Concentric growth-ring end-cap facing lower-left
  const cap: Array<[number, number, string]> = [
    [3, 7, O], [4, 7, O], [5, 7, O],
    [2, 8, O], [3, 8, RL], [4, 8, RD], [5, 8, RL], [6, 8, O],
    [2, 9, O], [3, 9, RD], [4, 9, RL], [5, 9, RD], [6, 9, RL], [7, 9, O],
    [2, 10, O], [3, 10, RL], [4, 10, RD], [5, 10, RL], [6, 10, RD], [7, 10, D],
    [3, 11, O], [4, 11, RL], [5, 11, RD], [6, 11, RL], [7, 11, D],
    [4, 12, D], [5, 12, D], [6, 12, D],
  ];
  for (const [x, y, col] of cap) px(x, y, col);

  return c.toDataURL('image/png');
}

/** Generates a crisp 24x24 pixelated PS1 faceted cobble stone icon matching the reference image. */
export function makeStoneIconDataUrl(): string {
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;

  // Integer pixel polygon helper (zero anti-aliasing for sharp PS1 pixel art)
  const inPoly = (px: number, py: number, pts: ReadonlyArray<readonly [number, number]>): boolean => {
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
  };

  // Faceted low-poly cobble planes matching the reference image orientation:
  // lower-left front bevel cap, lit top-left facet, warm-grey upper body, shaded lower-right belly.
  const frontCap: ReadonlyArray<readonly [number, number]> = [
    [4.0, 11.2], [7.2, 10.6], [10.4, 13.0], [10.8, 16.4], [8.6, 18.8], [5.2, 17.8], [3.4, 14.6],
  ];
  const topFacet: ReadonlyArray<readonly [number, number]> = [
    [4.0, 11.2], [7.8, 6.2], [14.6, 4.4], [18.8, 6.8], [13.2, 10.6], [7.2, 10.6],
  ];
  const midSideFacet: ReadonlyArray<readonly [number, number]> = [
    [7.2, 10.6], [13.2, 10.6], [18.8, 6.8], [20.4, 11.4], [16.8, 15.8], [10.8, 16.4], [10.4, 13.0],
  ];
  const botFacet: ReadonlyArray<readonly [number, number]> = [
    [8.6, 18.8], [10.8, 16.4], [16.8, 15.8], [19.4, 14.0], [16.8, 17.6], [12.4, 19.0],
  ];
  const rightBevel: ReadonlyArray<readonly [number, number]> = [
    [18.8, 6.8], [20.8, 10.6], [19.4, 14.0], [16.8, 15.8], [20.4, 11.4],
  ];

  const mask = new Uint8Array(s * s);
  const putPx = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || y < 0 || x >= s || y >= s) return;
    const p = (y * s + x) * 4;
    d[p] = r;
    d[p + 1] = g;
    d[p + 2] = b;
    d[p + 3] = a;
  };

  // Subtle pixelated oval contact shadow under the cobble
  for (let y = 19; y < 23; y++) {
    for (let x = 5; x < 19; x++) {
      const dx = (x - 11.5) / 6.2;
      const dy = (y - 20.8) / 1.5;
      const dist = dx * dx + dy * dy;
      if (dist <= 1.0) {
        const alpha = dist < 0.35 ? 105 : dist < 0.7 ? 72 : 38;
        putPx(x, y, 8, 10, 14, alpha);
      }
    }
  }

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      let face = 0;
      if (inPoly(cx, cy, frontCap)) face = 1;
      else if (inPoly(cx, cy, topFacet)) face = 2;
      else if (inPoly(cx, cy, botFacet)) face = 4;
      else if (inPoly(cx, cy, rightBevel)) face = 5;
      else if (inPoly(cx, cy, midSideFacet)) face = 3;
      if (face === 0) continue;

      mask[y * s + x] = 1;
      // Clean mottled rock texture + diagonal charcoal mineral vein matching the reference cobble
      const grain = (hash2D(x, y, 313) - 0.5) * 18;
      const mottle = (hash2D(Math.floor(x / 2), Math.floor(y / 2), 907) - 0.5) * 16;
      const bandCoord = x * 0.62 - y * 0.52 + (hash2D(Math.floor(x / 2), Math.floor(y / 2), 401) - 0.5) * 1.1;
      const isVein =
        (face === 2 || face === 3) &&
        (Math.abs(bandCoord - 2.6) < 0.72 || Math.abs(bandCoord - 6.8) < 0.58);
      const isFlecks = hash2D(x, y, 773) > 0.87;

      let r = 132;
      let g = 128;
      let b = 116;

      if (face === 1) {
        // Front bevel cap (cool mid-grey with subtle concentric mineral flecking)
        const dCap = Math.hypot(cx - 7.1, cy - 14.8);
        const capDark = dCap < 1.8 ? -10 : 0;
        r = 128 + grain * 0.9 + mottle * 0.8 + capDark;
        g = 124 + grain * 0.9 + mottle * 0.8 + capDark;
        b = 112 + grain * 0.8 + mottle * 0.7 + capDark;
        if (hash2D(x, y, 1217) > 0.82) {
          r -= 20; g -= 19; b -= 17;
        }
      } else if (face === 2) {
        // Top sunlit flat plane
        r = 166 + grain * 0.65 + mottle * 0.6;
        g = 160 + grain * 0.65 + mottle * 0.6;
        b = 144 + grain * 0.6 + mottle * 0.5;
        if (isFlecks) { r += 12; g += 11; b += 9; }
      } else if (face === 3) {
        // Main side facet (warm olive-taupe/grey)
        r = 138 + grain * 0.75 + mottle * 0.75;
        g = 133 + grain * 0.75 + mottle * 0.7;
        b = 118 + grain * 0.65 + mottle * 0.65;
      } else if (face === 4) {
        // Lower underside shadow plane
        r = 84 + grain * 0.6 + mottle * 0.5;
        g = 81 + grain * 0.6 + mottle * 0.5;
        b = 73 + grain * 0.55 + mottle * 0.45;
      } else if (face === 5) {
        // Right receding bevel plane
        r = 104 + grain * 0.65 + mottle * 0.5;
        g = 100 + grain * 0.65 + mottle * 0.5;
        b = 89 + grain * 0.55 + mottle * 0.45;
      }

      if (isVein) {
        r -= 46;
        g -= 44;
        b -= 39;
      }

      putPx(
        x,
        y,
        Math.max(38, Math.min(205, Math.round(r))),
        Math.max(36, Math.min(198, Math.round(g))),
        Math.max(32, Math.min(182, Math.round(b))),
        255,
      );
    }
  }

  // Crisp subtle 1px dark outer contour pass (keeps interior faces clean and readable)
  for (let y = 1; y < s - 1; y++) {
    for (let x = 1; x < s - 1; x++) {
      if (mask[y * s + x] === 1) continue;
      const touches =
        mask[y * s + (x - 1)] === 1 ||
        mask[y * s + (x + 1)] === 1 ||
        mask[(y - 1) * s + x] === 1 ||
        mask[(y + 1) * s + x] === 1;
      if (touches) {
        putPx(x, y, 42, 40, 36, 232);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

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

/** Generates a crisp 24x24 pixelated angled wooden plank icon matched to the tree wood color (Image 1). */
export function makePlankIconDataUrl(woodId: WoodItemId): string {
  const spec = WOOD_VISUAL_SPECS[woodId];
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const mask = new Uint8Array(s * s);
  const seed = woodId.charCodeAt(5) * 89 + 41;

  const topFace: ReadonlyArray<readonly [number, number]> = [
    [3.0, 14.0], [14.5, 4.0], [20.5, 7.2], [9.0, 17.2],
  ];
  const frontEnd: ReadonlyArray<readonly [number, number]> = [
    [3.0, 14.0], [9.0, 17.2], [9.0, 19.6], [3.0, 16.4],
  ];
  const sideEdge: ReadonlyArray<readonly [number, number]> = [
    [9.0, 17.2], [20.5, 7.2], [20.5, 9.6], [9.0, 19.6],
  ];

  const putPx = (x: number, y: number, col: readonly [number, number, number], a = 255) => {
    const p = (y * s + x) * 4;
    d[p] = col[0];
    d[p + 1] = col[1];
    d[p + 2] = col[2];
    d[p + 3] = a;
  };

  // Subtle oval contact shadow
  for (let y = 19; y < 23; y++) {
    for (let x = 6; x < 19; x++) {
      const dist = Math.pow((x - 12.2) / 5.8, 2) + Math.pow((y - 20.8) / 1.4, 2);
      if (dist <= 1) putPx(x, y, [8, 10, 14], dist < 0.4 ? 95 : 46);
    }
  }

  const endCol = mixRgb(spec.ringDark, [30, 22, 16], 0.25);
  const sideCol = mixRgb(spec.ringDark, [26, 20, 14], 0.36);
  const outlineCol = mixRgb(spec.ringDark, [18, 14, 10], 0.65);

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (pointInPoly(cx, cy, topFace)) {
        mask[y * s + x] = 1;
        // Grain aligned diagonally along the plank axis
        const across = Math.round((cx * 0.72 + cy * 0.69) * 1.15);
        const along = Math.floor((cx * 0.69 - cy * 0.72) * 0.5);
        const g = hash2D(across, along, seed) * 0.6 + hash2D(across, 0, seed + 17) * 0.4;
        const col = g < 0.34 ? spec.ringDark : g < 0.72 ? spec.ringMid : spec.ringLight;
        putPx(x, y, col);
      } else if (pointInPoly(cx, cy, frontEnd)) {
        mask[y * s + x] = 1;
        putPx(x, y, hash2D(x, y, seed + 91) > 0.5 ? endCol : spec.ringDark);
      } else if (pointInPoly(cx, cy, sideEdge)) {
        mask[y * s + x] = 1;
        putPx(x, y, hash2D(x, y, seed + 131) > 0.55 ? sideCol : mixRgb(sideCol, [22, 16, 12], 0.22));
      }
    }
  }

  // Clean 1px contour
  for (let y = 1; y < s - 1; y++) {
    for (let x = 1; x < s - 1; x++) {
      if (mask[y * s + x]) continue;
      if (
        mask[y * s + x - 1] ||
        mask[y * s + x + 1] ||
        mask[(y - 1) * s + x] ||
        mask[(y + 1) * s + x]
      ) {
        putPx(x, y, outlineCol, 225);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

/** Generates a crisp 24x24 pixelated straight dowel stick icon (leftmost model from Image 2). */
export function makeStickIconDataUrl(): string {
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const mask = new Uint8Array(s * s);

  const stickBody: ReadonlyArray<readonly [number, number]> = [
    [4.6, 17.8], [16.8, 3.6], [19.4, 5.2], [7.2, 19.4],
  ];
  const putPx = (x: number, y: number, col: readonly [number, number, number], a = 255) => {
    const p = (y * s + x) * 4;
    d[p] = col[0];
    d[p + 1] = col[1];
    d[p + 2] = col[2];
    d[p + 3] = a;
  };

  // Subtle oval contact shadow
  for (let y = 20; y < 23; y++) {
    for (let x = 5; x < 18; x++) {
      const dist = Math.pow((x - 11.5) / 5.4, 2) + Math.pow((y - 21.2) / 1.2, 2);
      if (dist <= 1) putPx(x, y, [8, 10, 14], dist < 0.45 ? 92 : 42);
    }
  }

  const dark: [number, number, number] = [132, 104, 68];
  const mid: [number, number, number] = [178, 147, 100];
  const light: [number, number, number] = [212, 184, 134];
  const cap: [number, number, number] = [224, 200, 152];
  const outline: [number, number, number] = [68, 52, 34];

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (!pointInPoly(cx, cy, stickBody)) continue;
      mask[y * s + x] = 1;
      // Top cut end-cap
      if (cx > 16.5 && cy < 5.7) {
        putPx(x, y, cap);
        continue;
      }
      // Cylindrical highlight on upper-left edge, shaded lower-right edge
      const cross = (cx - 5.9) * 0.76 + (cy - 18.6) * 0.65;
      const grain = (hash2D(x, y, 523) - 0.5) * 0.5;
      const col = cross + grain < -0.15 ? light : cross + grain < 0.75 ? mid : dark;
      putPx(x, y, col);
    }
  }

  // Clean 1px contour
  for (let y = 1; y < s - 1; y++) {
    for (let x = 1; x < s - 1; x++) {
      if (mask[y * s + x]) continue;
      if (
        mask[y * s + x - 1] ||
        mask[y * s + x + 1] ||
        mask[(y - 1) * s + x] ||
        mask[(y + 1) * s + x]
      ) {
        putPx(x, y, outline, 220);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

/** Generates a crisp 24x24 pixelated isometric wooden floor tile icon matched to the tree color (Image 3). */
export function makeFloorIconDataUrl(woodId: WoodItemId): string {
  const spec = WOOD_VISUAL_SPECS[woodId];
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const mask = new Uint8Array(s * s);
  const seed = woodId.charCodeAt(5) * 131 + 317;

  const topFace: ReadonlyArray<readonly [number, number]> = [
    [12.0, 4.0], [21.2, 10.6], [12.0, 17.2], [2.8, 10.6],
  ];
  const leftEdge: ReadonlyArray<readonly [number, number]> = [
    [2.8, 10.6], [12.0, 17.2], [12.0, 19.3], [2.8, 12.7],
  ];
  const rightEdge: ReadonlyArray<readonly [number, number]> = [
    [12.0, 17.2], [21.2, 10.6], [21.2, 12.7], [12.0, 19.3],
  ];

  const putPx = (x: number, y: number, col: readonly [number, number, number], a = 255) => {
    const p = (y * s + x) * 4;
    d[p] = col[0];
    d[p + 1] = col[1];
    d[p + 2] = col[2];
    d[p + 3] = a;
  };

  // Subtle oval shadow under the floating isometric floor tile
  for (let y = 19; y < 23; y++) {
    for (let x = 5; x < 19; x++) {
      const dist = Math.pow((x - 12.0) / 6.2, 2) + Math.pow((y - 20.9) / 1.4, 2);
      if (dist <= 1) putPx(x, y, [8, 10, 14], dist < 0.4 ? 95 : 42);
    }
  }

  const seamCol = mixRgb(spec.ringDark, [24, 18, 12], 0.56);
  const nailCol = mixRgb(spec.ringDark, [30, 28, 26], 0.72);
  const leftCol = mixRgb(spec.ringDark, [24, 18, 12], 0.25);
  const rightCol = mixRgb(spec.ringDark, [20, 14, 10], 0.42);
  const outlineCol = mixRgb(spec.ringDark, [16, 12, 8], 0.68);

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (pointInPoly(cx, cy, topFace)) {
        mask[y * s + x] = 1;
        // Convert screen coord into tile UV [0..1] for clean parallel nailed boards
        const dx = (cx - 12.0) / 9.2;
        const dy = (cy - 10.6) / 6.6;
        const u = (dx + dy) * 0.5 + 0.5;
        const v = (dy - dx) * 0.5 + 0.5;
        const boardF = v * 4.0;
        const boardIdx = Math.floor(boardF);
        const fracV = boardF - boardIdx;
        const isSeam = fracV < 0.14 || Math.abs(u - (boardIdx % 2 === 0 ? 0.62 : 0.36)) < 0.045;
        const isNail =
          (Math.abs(u - 0.12) < 0.06 || Math.abs(u - 0.88) < 0.06 || Math.abs(u - (boardIdx % 2 === 0 ? 0.62 : 0.36) - 0.09) < 0.05) &&
          Math.abs(fracV - 0.56) < 0.16;

        if (isSeam) {
          putPx(x, y, seamCol);
        } else if (isNail) {
          putPx(x, y, nailCol);
        } else {
          const g = hash2D(Math.floor(u * 10), boardIdx, seed) * 0.55 + hash2D(x, y, seed + 53) * 0.45;
          const col = g < 0.34 ? spec.ringDark : g < 0.72 ? spec.ringMid : spec.ringLight;
          putPx(x, y, col);
        }
      } else if (pointInPoly(cx, cy, leftEdge)) {
        mask[y * s + x] = 1;
        putPx(x, y, leftCol);
      } else if (pointInPoly(cx, cy, rightEdge)) {
        mask[y * s + x] = 1;
        putPx(x, y, rightCol);
      }
    }
  }

  // Clean 1px contour
  for (let y = 1; y < s - 1; y++) {
    for (let x = 1; x < s - 1; x++) {
      if (mask[y * s + x]) continue;
      if (
        mask[y * s + x - 1] ||
        mask[y * s + x + 1] ||
        mask[(y - 1) * s + x] ||
        mask[(y + 1) * s + x]
      ) {
        putPx(x, y, outlineCol, 228);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}
