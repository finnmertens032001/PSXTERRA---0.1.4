/**
 * Shared PS1-era retro topographic Earth palette, ordered Bayer 4×4 dithering,
 * and real-DEM hillshade styling for BOTH the 3D Earth Globe and Local 3D Terrain Inspector.
 * ZERO Three.js or DOM imports (unit-testable in Node).
 */

import { clamp, lerp } from '../core/math';
import { bayerThreshold } from '../style/dither';

export interface TopoSampleOptions {
  /** Elevation in metres above sea level (AWS Terrarium DEM). */
  elevM: number;
  /** Latitude in degrees [-90, +90] for polar snowline & subtle arid belt tinting. */
  lat: number;
  /** Directional hillshade factor [0.35 .. 1.35] derived from DEM gradients. */
  shade: number;
  /** Surface slope tangent magnitude (|∇h| in m/m), used to expose rock on cliffs. */
  slope?: number;
  /** Pixel X/Y for ordered Bayer 4×4 dithering. */
  px: number;
  py: number;
  /** Quantization levels per channel (lower = crunchier PS1 look, e.g. 14 globe / 28 local). */
  levels?: number;
  /** Bayer dither amplitude [0..28]. */
  ditherStrength?: number;
  /** Draw subtle topographic contour lines every N metres (0 disables). */
  contourStepM?: number;
  /** Optional real-world water probability [0..1] from Esri World Topo (lakes, ponds, rivers). */
  waterMask?: number;
}

/**
 * Classifies an RGB pixel from Esri World_Topo_Map into a water probability [0..1].
 * Empirically matches World_Topo_Map water tints (#B4DDE8 interior, #72A2B1 / #90C6D6 edges)
 * while rejecting neutral land greens/greys (#B6B7B4, #BEC1B9, #C3C4BA) and dark labels (#373737).
 */
export function classifyTopoWaterPixel(r: number, g: number, b: number): number {
  const br = b - r;
  const gr = g - r;
  const bg = b - g;
  if (br < 20 || gr < 10 || b < 135 || r > 212) return 0;
  // Require cyan/sky-blue balance typical of map water rather than purple/dark ink
  if (bg < -12 || bg > 55) return 0;
  const chroma = clamp((br - 20) / 28, 0, 1);
  const tint = clamp((gr - 10) / 18, 0, 1);
  return chroma * tint;
}

/** Rough latitude-adjusted alpine snowline (metres). */
export function estimateTopoSnowLineM(lat: number): number {
  const a = Math.abs(lat);
  if (a >= 74) return 40;
  if (a >= 62) return lerp(1100, 120, (a - 62) / 12);
  if (a >= 38) return lerp(3100, 1100, (a - 38) / 24);
  if (a >= 18) return lerp(4400, 3100, (a - 18) / 20);
  return 4700;
}

function mixRgb(
  ar: number, ag: number, ab: number,
  br: number, bg: number, bb: number,
  t: number,
): [number, number, number] {
  const k = clamp(t, 0, 1);
  return [lerp(ar, br, k), lerp(ag, bg, k), lerp(ab, bb, k)];
}

/**
 * Evaluates a single PS1-era retro topographic RGB pixel from real DEM elevation,
 * latitude, hillshade, slope, and ordered Bayer 4×4 dithering.
 */
export function evaluateRetroTopoRgb(opts: TopoSampleOptions): [number, number, number] {
  const {
    elevM,
    lat,
    shade,
    slope = 0,
    px,
    py,
    levels = 16,
    ditherStrength = 18,
    contourStepM = 0,
    waterMask = 0,
  } = opts;

  const dither = bayerThreshold(px, py);
  const absLat = Math.abs(lat);
  const polarIce = clamp((absLat - 67) / 13, 0, 1);

  let r: number;
  let g: number;
  let b: number;

  if (elevM <= 0.5) {
    // Classic retro PS1 sapphire-cobalt oceans with crisp aqua shoreline shelf
    if (elevM > -40) {
      [r, g, b] = mixRgb(42, 162, 240, 22, 118, 228, clamp(-elevM / 40, 0, 1));
    } else if (elevM > -450) {
      [r, g, b] = mixRgb(22, 118, 228, 12, 68, 206, clamp((-elevM - 40) / 410, 0, 1));
    } else if (elevM > -2600) {
      [r, g, b] = mixRgb(12, 68, 206, 7, 36, 152, clamp((-elevM - 450) / 2150, 0, 1));
    } else {
      [r, g, b] = mixRgb(7, 36, 152, 5, 22, 112, clamp((-elevM - 2600) / 2800, 0, 1));
    }

    // Subtle sea-ice fringe near the poles (resembles classic retro globes)
    if (polarIce > 0.35) {
      const iceT = clamp((polarIce - 0.35) / 0.65, 0, 1) * 0.55;
      [r, g, b] = mixRgb(r, g, b, 190, 220, 242, iceT);
    }

    // Ocean wave/depth shade modulation
    const wShade = clamp(0.84 + (shade - 0.9) * 0.28, 0.72, 1.12);
    r *= wShade;
    g *= wShade;
    b *= wShade;
  } else if (waterMask > 0.38) {
    // Crisp inland lakes, tiny ponds, reservoirs, and rivers (PS1 sapphire with aqua shoreline)
    const shoreT = clamp((waterMask - 0.38) / 0.42, 0, 1);
    [r, g, b] = mixRgb(48, 178, 242, 16, 102, 224, shoreT);
    if (polarIce > 0.45) {
      [r, g, b] = mixRgb(r, g, b, 198, 228, 248, clamp((polarIce - 0.45) / 0.55, 0, 1) * 0.5);
    }
    const wShade = clamp(0.9 + (shade - 0.95) * 0.16, 0.8, 1.08);
    r *= wShade;
    g *= wShade;
    b *= wShade;
  } else {
    const snowLineM = estimateTopoSnowLineM(lat);
    // Dithered elevation jitter gives authentic crisp retro banding at biome transitions
    const bandElev = elevM + dither * 38;

    if (bandElev < 140) {
      [r, g, b] = mixRgb(28, 188, 62, 26, 160, 52, bandElev / 140);
    } else if (bandElev < 580) {
      [r, g, b] = mixRgb(26, 160, 52, 34, 134, 48, (bandElev - 140) / 440);
    } else if (bandElev < 1200) {
      [r, g, b] = mixRgb(34, 134, 48, 108, 146, 74, (bandElev - 580) / 620);
    } else if (bandElev < 2100) {
      [r, g, b] = mixRgb(108, 146, 74, 138, 134, 118, (bandElev - 1200) / 900);
    } else if (bandElev < 3000) {
      [r, g, b] = mixRgb(138, 134, 118, 182, 186, 188, (bandElev - 2100) / 900);
    } else {
      [r, g, b] = mixRgb(182, 186, 188, 232, 240, 248, clamp((bandElev - 3000) / 1100, 0, 1));
    }

    // Expose crisp slate rock on steep slopes/cliffs (makes mountain ridges & valleys pop)
    if (slope > 0.16) {
      const rockT = clamp((slope - 0.16) / 0.34, 0, 0.85);
      [r, g, b] = mixRgb(r, g, b, 118, 116, 112, rockT);
    }

    // Snow caps above latitude-adjusted snowline (unless cliff is very steep)
    const snowStart = snowLineM - 220;
    if (elevM > snowStart) {
      const rawSnow = clamp((elevM - snowStart) / 440, 0, 1);
      const slopeShed = clamp(1 - (slope - 0.38) * 1.4, 0.15, 1);
      const snowT = clamp(rawSnow * slopeShed, 0, 1);
      [r, g, b] = mixRgb(r, g, b, 238, 246, 255, snowT);
    }

    // Polar land frost tint (matches Planet 01 retro globe mood)
    if (polarIce > 0.05) {
      [r, g, b] = mixRgb(r, g, b, 224, 238, 248, polarIce * 0.72);
    }

    // Apply crisp directional DEM hillshade so ridges, peaks, and valleys read clearly
    const s = clamp(shade, 0.36, 1.32);
    r *= s;
    g *= s;
    b *= s;

    // Subtle elevation contour lines for crisp topographic readability on hills & mountains
    if (contourStepM > 0 && elevM > 20) {
      const rem = elevM % contourStepM;
      const distLine = Math.min(rem, contourStepM - rem);
      if (distLine < contourStepM * 0.055) {
        r *= 0.82;
        g *= 0.84;
        b *= 0.86;
      }
    }
  }

  // Ordered Bayer 4×4 dither + retro channel quantization
  const d = dither * ditherStrength;
  const qr = Math.round((clamp(r + d, 0, 255) / 255) * levels) / levels * 255;
  const qg = Math.round((clamp(g + d, 0, 255) / 255) * levels) / levels * 255;
  const qb = Math.round((clamp(b + d, 0, 255) / 255) * levels) / levels * 255;

  return [
    clamp(Math.round(qr), 0, 255),
    clamp(Math.round(qg), 0, 255),
    clamp(Math.round(qb), 0, 255),
  ];
}
