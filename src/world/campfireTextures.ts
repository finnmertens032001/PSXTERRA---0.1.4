/**
 * Hand-crafted early-2000s low-resolution PS1/DirectX campfire textures:
 * - Earthy, slightly muddy charred firewood bark & burnt growth-ring end-caps (32x32 / 16x16)
 * - Soot-stained irregular cobble stones (32x32)
 * - Dusty matte wood ash bed & smoldering ember coal bed (32x32)
 * - Two distinct 4-frame Bayer-dithered pixel flame strips (asymmetric licking tongues,
 *   dirty brick-red -> burnt amber -> ochre -> muted cream heart; zero neon)
 * - Subtle low-res smoke wisp & dim warm ground glow sprites
 * - Crisp 24x24 pixelated Campfire Kit hotbar icon
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import { hash2D } from '../core/noise';
import { bayerThreshold } from '../style/dither';

function makeNearestTex(canvas: HTMLCanvasElement, repeat = false): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx };
}

/** Earthy 32x32 charred firewood bark (dark muddy brown + grey ash smears + scorched base). */
export function buildFirewoodBarkTexture(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const ramp: ReadonlyArray<readonly [number, number, number]> = [
    [24, 18, 15], // soot black-brown
    [40, 29, 22], // deep char
    [62, 43, 30], // dark damp bark
    [82, 57, 38], // muddy brown
    [102, 72, 48], // weathered wood ridge
    [72, 66, 60], // pale ash smear
  ];

  for (let y = 0; y < s; y++) {
    const ny = y / (s - 1);
    for (let x = 0; x < s; x++) {
      const colBias = hash2D(x, 0, 193) * 0.45;
      const streak = hash2D(x, Math.floor(y / 3), 577) * 0.4;
      const knot = hash2D(Math.floor(x / 4), Math.floor(y / 5), 1103) > 0.9 ? -0.35 : 0;
      const fine = (hash2D(x, y, 811) - 0.5) * 0.25;
      // Scorch one end (near the fire core) darker with faint grey ash dust
      const scorch = clamp((ny - 0.52) / 0.48, 0, 1);
      const ashRoll = hash2D(Math.floor(x / 2), Math.floor(y / 2), 1481);

      let col: readonly [number, number, number];
      if (scorch > 0.45 && ashRoll > 0.72) {
        col = ramp[5];
      } else if (scorch > 0.3 && hash2D(x, y, 1723) < scorch * 0.65) {
        col = ramp[hash2D(x, y, 2003) > 0.45 ? 0 : 1];
      } else {
        const v = clamp(colBias + streak + fine + knot + 0.14 - scorch * 0.28, 0, 0.99);
        col = ramp[Math.floor(v * 5)];
      }

      const p = (y * s + x) * 4;
      const dither = (bayerThreshold(x, y) - 0.5) * 8;
      d[p] = clamp(Math.round(col[0] + dither), 0, 255);
      d[p + 1] = clamp(Math.round(col[1] + dither), 0, 255);
      d[p + 2] = clamp(Math.round(col[2] + dither), 0, 255);
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTex(canvas, true);
}

/** 16x16 rough burnt log end-cap with muted cracked rings and soot rim. */
export function buildFirewoodCapTexture(): THREE.CanvasTexture {
  const s = 16;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const half = (s - 1) * 0.5;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = x - half;
      const dy = y - half;
      const r = Math.hypot(dx, dy) / half;
      const n = (hash2D(x, y, 643) - 0.5) * 0.18;
      const ring = Math.sin((r + n * 0.4) * 16);
      const crack = Math.abs(Math.atan2(dy, dx) - 0.7) < 0.12 && r > 0.22;
      let col: readonly [number, number, number];
      if (r > 0.8 || crack) col = [30, 22, 18];
      else if (ring > 0.25) col = [122, 92, 62];
      else if (ring > -0.25) col = [92, 68, 44];
      else col = [64, 46, 30];
      const grain = (hash2D(x, y, 991) - 0.5) * 14;
      const p = (y * s + x) * 4;
      d[p] = clamp(Math.round(col[0] + grain), 0, 255);
      d[p + 1] = clamp(Math.round(col[1] + grain), 0, 255);
      d[p + 2] = clamp(Math.round(col[2] + grain), 0, 255);
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTex(canvas, false);
}

/** 32x32 soot-darkened muddy grey-olive fire-ring stone. */
export function buildFireStoneTexture(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const ramp: ReadonlyArray<readonly [number, number, number]> = [
    [34, 32, 29],   // soot / deep crack
    [54, 52, 46],   // dark slate soot
    [76, 73, 64],   // muddy dark cobble
    [98, 94, 83],   // warm grey-taupe
    [118, 112, 98], // dusty sunlit stone
    [134, 128, 112],// pale grit fleck
  ];

  for (let y = 0; y < s; y++) {
    const ny = y / (s - 1);
    for (let x = 0; x < s; x++) {
      const mottle = hash2D(Math.floor(x / 3), Math.floor(y / 3), 263) * 0.45;
      const mid = hash2D(Math.floor(x / 2), Math.floor(y / 2), 691) * 0.3;
      const grain = hash2D(x, y, 1307) * 0.25;
      const vein = Math.sin(x * 0.27 - y * 0.31 + mottle * 2.2);
      const soot = clamp((1 - ny) * 0.28 + (hash2D(x, y, 1663) > 0.8 ? 0.14 : 0), 0, 0.42);
      let idx = (mottle + mid + grain) * 5.2 - soot * 3.0;
      if (vein < -0.78 && grain > 0.25) idx = 0;
      const col = ramp[clamp(Math.floor(idx), 0, ramp.length - 1)];
      const p = (y * s + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTex(canvas, true);
}

export const CAMPFIRE_FLAME_FRAME_COUNT = 16;

/**
 * Generates a seamless 16-frame Minecraft-style pixel-art campfire flame animation
 * (each frame 16x24 NearestFilter, hard alpha cutout, earthy early-2000s palette).
 * Every octave advances by an integer multiple of 2*PI per loop so frame 15 flows
 * seamlessly into frame 0 while rising tongues pinch off into small drifting embers.
 */
export function buildAnimatedFireFrames(): THREE.CanvasTexture[] {
  const w = 16;
  const h = 24;
  const frames = CAMPFIRE_FLAME_FRAME_COUNT;
  const textures: THREE.CanvasTexture[] = [];

  // Authentic muted early-2000s campfire palette (indexed, zero smooth gradients, zero neon)
  const palette: ReadonlyArray<readonly [number, number, number]> = [
    [142, 42, 18],  // 1: deep brick-red outer edge / cooling tip
    [194, 72, 24],  // 2: burnt rust-orange body
    [222, 120, 36], // 3: warm dirty orange mid-flame
    [236, 168, 58], // 4: muted amber-ochre hot tongue
    [244, 218, 134],// 5: warm cream-yellow base heart
  ];

  const TAU = Math.PI * 2;
  for (let f = 0; f < frames; f++) {
    const t = f / frames; // 0..1 seamless loop phase
    const { canvas, ctx } = makeCanvas(w, h);
    const img = ctx.createImageData(w, h);
    const d = img.data;

    for (let y = 0; y < h; y++) {
      // ny = 0 at bottom (inside logs/coals), 1 at top tip
      const ny = 1 - y / (h - 1);
      for (let x = 0; x < w; x++) {
        // u in [-1, 1] horizontally centered on flame column
        const u = ((x + 0.5) / w) * 2 - 1;
        const au = Math.abs(u);

        // Seamless rising harmonic turbulence (integer multiples of TAU over t in [0,1))
        const rise1 = Math.sin(u * 3.1 + ny * 6.5 - t * TAU * 2);
        const rise2 = Math.sin(u * -4.7 + ny * 9.2 - t * TAU * 3 + 1.4);
        const rise3 = Math.cos(u * 6.3 + ny * 12.0 - t * TAU * 4 + 2.8);
        const sway = Math.sin(ny * 4.2 - t * TAU + 0.7) * 0.14 * ny;
        const grain = (hash2D(x, Math.floor((y + f * 3) % h), 733) - 0.5) * 0.14;

        // Three overlapping rising pixel flame tongues across the X-card width
        const centerDist = Math.abs(u - sway);
        const centerWidth = Math.max(0.08, 0.86 * Math.pow(1 - ny, 0.62) + Math.sin(ny * 5.0 - t * TAU * 2) * 0.08 * ny);
        const centerHeat = (1 - centerDist / centerWidth) * (1 - ny * 0.56);

        const leftX = -0.44 + Math.sin(ny * 4.6 - t * TAU * 2 + 0.5) * 0.11;
        const leftWidth = Math.max(0.05, 0.44 * Math.pow(Math.max(0, 1 - ny / 0.78), 0.72));
        const leftHeat = ny < 0.78 ? (1 - Math.abs(u - leftX) / leftWidth) * (0.86 - ny * 0.62) : -1;

        const rightX = 0.42 + Math.cos(ny * 4.9 - t * TAU * 2 + 2.1) * 0.11;
        const rightWidth = Math.max(0.05, 0.42 * Math.pow(Math.max(0, 1 - ny / 0.74), 0.72));
        const rightHeat = ny < 0.74 ? (1 - Math.abs(u - rightX) / rightWidth) * (0.84 - ny * 0.60) : -1;

        let heat = Math.max(centerHeat, leftHeat, rightHeat);

        // Taper very bottom corners inward so flame doesn't look like a boxy rectangle on the logs
        const bottomRound = ny < 0.14 ? (1 - Math.max(0, au - 0.55) / 0.45) * (0.65 + (ny / 0.14) * 0.35) : 1;
        heat = heat * bottomRound + (rise1 * 0.14 + rise2 * 0.10 + rise3 * 0.06) * (0.35 + ny * 0.75) + grain;

        // Rising detached blocky pixel ember-licks pinching off near top of card
        const emberA_y = ((t * 1.0 + 0.15) % 1.0) * 0.52 + 0.46;
        const emberA_x = Math.sin((t + 0.15) * TAU * 2) * 0.28;
        if (Math.abs(u - emberA_x) < 0.13 && Math.abs(ny - emberA_y) < 0.055 && emberA_y < 0.94) {
          heat = Math.max(heat, 0.44);
        }
        const emberB_y = ((t * 1.0 + 0.62) % 1.0) * 0.48 + 0.48;
        const emberB_x = Math.cos((t + 0.62) * TAU * 2 + 1.1) * 0.34;
        if (Math.abs(u - emberB_x) < 0.11 && Math.abs(ny - emberB_y) < 0.05 && emberB_y < 0.92) {
          heat = Math.max(heat, 0.36);
        }

        // Solid low fuel base core inside logs (fading neatly toward sides)
        if (ny < 0.16 && au < 0.62) {
          heat = Math.max(heat, (1 - au / 0.78) * 0.92);
        }

        const idx = (y * w + x) * 4;
        if (heat < 0.19 || ny > 0.96) {
          d[idx + 3] = 0;
          continue;
        }

        // Quantize directly to crisp Minecraft/PS1 indexed color bands
        let colIdx = 0;
        if (heat > 0.74 && ny < 0.38) colIdx = 4;      // cream-yellow core
        else if (heat > 0.54 && ny < 0.64) colIdx = 3; // muted amber-ochre
        else if (heat > 0.38) colIdx = 2;              // warm dirty orange
        else if (heat > 0.26) colIdx = 1;              // burnt rust-orange
        else colIdx = 0;                               // deep brick-red tip/edge

        const col = palette[colIdx];
        d[idx] = col[0];
        d[idx + 1] = col[1];
        d[idx + 2] = col[2];
        d[idx + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    textures.push(makeNearestTex(canvas, false));
  }

  return textures;
}

/**
 * 32x32 glowing coal & ember bed texture (swapped onto the inner coal mound when lit,
 * kept dark & ashy when unlit).
 */
export function buildEmberBedTexture(lit: boolean): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const half = (s - 1) * 0.5;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dist = Math.hypot(x - half, y - half) / half;
      const chunk = hash2D(Math.floor(x / 2), Math.floor(y / 2), 827);
      const grain = hash2D(x, y, 1559);
      const fissure = Math.abs(Math.sin((x * 0.45 + chunk * 2.1)) * Math.cos((y * 0.41 + grain * 1.6)));
      let r = 28;
      let g = 24;
      let b = 22;

      if (lit && dist < 0.85) {
        const heat = clamp((1 - dist * 0.78) * (chunk * 0.65 + grain * 0.35), 0, 1);
        if (fissure > 0.68 && heat > 0.34) {
          r = 228; g = 112; b = 34;
        } else if (fissure > 0.52 && heat > 0.24) {
          r = 166; g = 58; b = 18;
        } else if (grain > 0.82 && heat > 0.42) {
          r = 238; g = 152; b = 52;
        } else {
          const ash = Math.round(22 + chunk * 30);
          r = ash + 12;
          g = ash + 4;
          b = ash;
        }
      } else {
        const v = Math.round(24 + chunk * 32 + (grain - 0.5) * 14);
        r = v + 2;
        g = v;
        b = Math.max(12, v - 3);
      }

      const p = (y * s + x) * 4;
      d[p] = clamp(r, 0, 255);
      d[p + 1] = clamp(g, 0, 255);
      d[p + 2] = clamp(b, 0, 255);
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTex(canvas, false);
}

/**
 * Builds an intentionally low-res 4-frame Bayer-dithered pixel flame strip
 * with irregular, asymmetric licking flame tongues (distinct silhouette per frame,
 * earthy brick-red -> burnt amber -> ochre -> muted cream core).
 */
export function buildCampfireFlameSheet(variant: 'main' | 'tongue'): THREE.CanvasTexture {
  const fw = variant === 'main' ? 24 : 16;
  const fh = variant === 'main' ? 32 : 24;
  const frames = 4;
  const { canvas, ctx } = makeCanvas(fw * frames, fh);
  const img = ctx.createImageData(fw * frames, fh);
  const data = img.data;
  const seed = variant === 'main' ? 313 : 977;

  // Hand-biased asymmetric lean / twin-lick offsets per frame so it never looks like a clean sine loop
  const frameLeans = variant === 'main'
    ? [-0.14, 0.22, -0.05, 0.16]
    : [0.24, -0.18, 0.12, -0.26];
  const frameHeights = variant === 'main'
    ? [0.94, 0.84, 1.0, 0.88]
    : [0.88, 0.98, 0.8, 0.94];
  const sideLickSign = variant === 'main' ? [1, -1, 1, -1] : [-1, 1, -1, 1];

  for (let f = 0; f < frames; f++) {
    const lean = frameLeans[f];
    const hMax = frameHeights[f];
    const lickSide = sideLickSign[f];
    const phase = f * 1.67 + seed * 0.1;

    for (let y = 0; y < fh; y++) {
      // ny = 0 at bottom base (anchored in wood), 1 at top tip
      const ny = 1 - y / (fh - 1);
      for (let x = 0; x < fw; x++) {
        const u = (x + 0.5) / fw - 0.5;
        // Main irregular crooked spine
        const curve = lean * ny * ny + Math.sin(ny * 5.2 + phase) * 0.11 * ny;
        const dx = (u * 2.0) - curve;

        const baseSpread = variant === 'main' ? 0.98 : 0.84;
        const taper = Math.max(0.02, Math.pow(Math.max(0, 1 - ny / hMax), 0.72) * baseSpread);
        const coreDist = Math.abs(dx) / taper;
        let density = clamp((1 - coreDist * coreDist) * (0.94 - ny * 0.35), 0, 1);

        // Add asymmetric side licking flamelet branching off one side
        const lickY = (ny - 0.14) / 0.58;
        if (lickY > 0 && lickY < 1) {
          const lickCenter = lickSide * (0.28 + lickY * 0.32 + Math.sin(lickY * 4.0 + f) * 0.08);
          const lickW = Math.max(0.04, (1 - lickY) * 0.42);
          const lDist = Math.abs(u * 2.0 - lickCenter) / lickW;
          const lickD = clamp((1 - lDist * lDist) * Math.sin(lickY * Math.PI) * 0.82, 0, 1);
          density = Math.max(density, lickD);
        }

        // Detached tiny floating upper flame fleck on alternating frames
        const fleckY = 0.78 + (f % 2) * 0.06;
        const fleckX = lean * 0.75 + lickSide * 0.08;
        const fDist = Math.hypot((u * 2.0 - fleckX) * 2.4, (ny - fleckY) * 4.8);
        if (fDist < 0.75 && f !== 2) {
          density = Math.max(density, 0.42 * (1 - fDist));
        }

        // Taper smoothly into the bottom ember bed so there's no harsh floating straight edge
        const baseMask = ny < 0.12 ? 0.55 + (ny / 0.12) * 0.45 : 1.0;
        // Rough pixel breakup at outer rim (classic PS1 cutout silhouette)
        const grit = (hash2D(x + f * 17, y, seed + 51) - 0.5) * 0.24;
        density = density * baseMask + grit * (ny > 0.18 ? 1 : 0.35);

        const b = bayerThreshold(x + f * 3, y);
        const px = f * fw + x;
        const idx = (y * fw * frames + px) * 4;
        if (density + b * 0.24 < 0.34 || ny > hMax + 0.08) {
          data[idx + 3] = 0;
          continue;
        }

        // Warm, slightly dirty early-2000s fire ramp (NOT neon orange/magenta!)
        const heat = clamp(density * 1.06 - ny * 0.54 + (b - 0.5) * 0.16, 0, 1);
        let r = 178;
        let g = 58;
        let bl = 20;
        if (heat > 0.74) {
          r = 246; g = 224; bl = 148; // muted warm cream heart
        } else if (heat > 0.54) {
          r = 236; g = 176; bl = 66;  // warm ochre yellow
        } else if (heat > 0.32) {
          r = 216; g = 108; bl = 30;  // burnt amber orange
        } else {
          r = 166; g = 54; bl = 18;   // deep brick-rust outer tip
        }

        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = bl;
        data[idx + 3] = 255;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = makeNearestTex(canvas, false);
  tex.repeat.set(1 / frames, 1);
  return tex;
}

/** 16x16 subtle dusty grey-warm smoke wisp with Bayer dithering (low density). */
export function buildSmokeWispTexture(): THREE.CanvasTexture {
  const s = 16;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  const d = img.data;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = ((x + 0.5) / s - 0.5) * 2.0;
      const dy = ((y + 0.5) / s - 0.5) * 2.0;
      const r = Math.hypot(dx * 0.92, dy * 1.08);
      const puff = (hash2D(Math.floor(x / 2), Math.floor(y / 2), 617) - 0.5) * 0.28;
      const a = clamp(1 - (r + puff), 0, 1);
      const b = bayerThreshold(x, y);
      const idx = (y * s + x) * 4;
      if (a < 0.22 + b * 0.22) {
        d[idx + 3] = 0;
        continue;
      }
      const shade = Math.round(92 + a * 38);
      d[idx] = shade + 4;
      d[idx + 1] = shade + 1;
      d[idx + 2] = shade - 4;
      d[idx + 3] = Math.round(clamp(a * 0.42, 0, 0.34) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTex(canvas, false);
}

/** 32x32 dim warm dirty-orange radial glow billboard tucked into the campfire core. */
export function buildCampfireGlowTexture(): THREE.CanvasTexture {
  const s = 32;
  const { canvas, ctx } = makeCanvas(s, s);
  const img = ctx.createImageData(s, s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = ((x + 0.5) / s) * 2 - 1;
      const dy = ((y + 0.5) / s) * 2 - 1;
      const r = Math.hypot(dx, dy);
      const a = r < 1 ? Math.pow(1 - r, 2.3) : 0;
      const dither = (bayerThreshold(x, y) - 0.5) * 0.04;
      const idx = (y * s + x) * 4;
      img.data[idx] = 228;
      img.data[idx + 1] = 118;
      img.data[idx + 2] = 44;
      img.data[idx + 3] = Math.round(clamp(a * 0.56 + dither, 0, 1) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTex(canvas, false);
}

/**
 * Generates a crisp 24x24 pixelated PS1 Campfire Kit hotbar icon matching the
 * existing stone/wood/stick icon style (stone ring + crossed charred logs + warm ember glint).
 */
export function makeCampfireIconDataUrl(): string {
  const s = 24;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const mask = new Uint8Array(s * s);

  const put = (x: number, y: number, r: number, g: number, b: number, a = 255) => {
    if (x < 0 || y < 0 || x >= s || y >= s) return;
    const p = (y * s + x) * 4;
    d[p] = r;
    d[p + 1] = g;
    d[p + 2] = b;
    d[p + 3] = a;
    if (a > 120) mask[y * s + x] = 1;
  };

  // Subtle dark contact shadow under the ring
  for (let y = 17; y < 22; y++) {
    for (let x = 3; x < 21; x++) {
      const dist = Math.pow((x - 11.5) / 8.5, 2) + Math.pow((y - 19.3) / 2.2, 2);
      if (dist <= 1) {
        const p = (y * s + x) * 4;
        d[p] = 8; d[p + 1] = 10; d[p + 2] = 12;
        d[p + 3] = dist < 0.45 ? 112 : 52;
      }
    }
  }

  // Dark ash bed inside stone ring
  for (let y = 14; y < 19; y++) {
    for (let x = 5; x < 19; x++) {
      const dist = Math.pow((x - 11.5) / 6.2, 2) + Math.pow((y - 16.5) / 2.2, 2);
      if (dist <= 1) {
        const n = hash2D(x, y, 71);
        put(x, y, n > 0.65 ? 74 : 46, n > 0.65 ? 68 : 42, n > 0.65 ? 60 : 38);
      }
    }
  }

  // Crossed rough firewood logs resting in the pit (angled tipi silhouette)
  const drawLog = (x0: number, y0: number, x1: number, y1: number, dark: boolean) => {
    const steps = 20;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const lx = Math.round(x0 + (x1 - x0) * t);
      const ly = Math.round(y0 + (y1 - y0) * t);
      const cA = dark ? [62, 43, 29] : [92, 64, 41];
      const cB = dark ? [40, 28, 20] : [68, 46, 30];
      put(lx, ly, cA[0], cA[1], cA[2]);
      put(lx, ly + 1, cB[0], cB[1], cB[2]);
      put(lx + 1, ly, cB[0], cB[1], cB[2]);
    }
  };
  drawLog(5, 16, 15, 7, true);
  drawLog(18, 16, 8, 8, false);
  drawLog(7, 17, 17, 13, false);

  // Small muted orange-amber flame lick peeking out between the logs (signals Campfire Kit clearly)
  const flamePx: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [11, 13, 228, 134, 42], [12, 13, 214, 102, 28], [10, 12, 198, 78, 24],
    [11, 12, 246, 206, 104], [12, 12, 232, 146, 48], [13, 12, 184, 68, 22],
    [11, 11, 244, 198, 92], [12, 11, 236, 134, 42],
    [11, 10, 214, 96, 28], [12, 10, 176, 58, 20],
    [11, 9, 192, 74, 22], [12, 8, 212, 112, 34],
  ];
  for (const [x, y, r, g, b] of flamePx) put(x, y, r, g, b);

  // Irregular ring of 5 chunky front/side cobble stones
  const stones: ReadonlyArray<{ cx: number; cy: number; rx: number; ry: number; shade: number }> = [
    { cx: 4.5, cy: 16.5, rx: 1.9, ry: 1.5, shade: 0 },
    { cx: 7.8, cy: 18.2, rx: 2.1, ry: 1.5, shade: 14 },
    { cx: 11.9, cy: 18.6, rx: 2.0, ry: 1.4, shade: 8 },
    { cx: 15.8, cy: 18.1, rx: 2.1, ry: 1.5, shade: -6 },
    { cx: 18.8, cy: 16.4, rx: 1.9, ry: 1.5, shade: -12 },
  ];
  for (const st of stones) {
    for (let y = Math.floor(st.cy - st.ry); y <= Math.ceil(st.cy + st.ry); y++) {
      for (let x = Math.floor(st.cx - st.rx); x <= Math.ceil(st.cx + st.rx); x++) {
        const dx = (x - st.cx) / st.rx;
        const dy = (y - st.cy) / st.ry;
        if (dx * dx + dy * dy <= 1.0) {
          const top = dy < 0 ? 18 : -16;
          const n = (hash2D(x, y, 401) - 0.5) * 18;
          put(
            x, y,
            clamp(Math.round(108 + st.shade + top + n), 44, 178),
            clamp(Math.round(104 + st.shade + top + n), 42, 172),
            clamp(Math.round(92 + st.shade + top + n), 36, 158),
          );
        }
      }
    }
  }

  // Crisp 1px dark outer contour pass
  for (let y = 1; y < s - 1; y++) {
    for (let x = 1; x < s - 1; x++) {
      if (mask[y * s + x]) continue;
      const touches =
        mask[y * s + x - 1] || mask[y * s + x + 1] || mask[(y - 1) * s + x] || mask[(y + 1) * s + x];
      if (touches) {
        const p = (y * s + x) * 4;
        d[p] = 30; d[p + 1] = 26; d[p + 2] = 22; d[p + 3] = 228;
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}
