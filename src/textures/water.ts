/**
 * Procedural scrolling dithered pixel water & shoreline foam textures (64x64 NearestFilter).
 */

import * as THREE from 'three';
import { tileableNoise2D } from '../core/noise';
import { bayerThreshold } from '../style/dither';
import { makeCanvas, makeNearestTexture } from './texUtils';

export interface WaterTextureSet {
  surface: THREE.CanvasTexture;
  foam: THREE.CanvasTexture;
  dispose: () => void;
}

function buildWaterSurface(size = 64): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  // Calm classic PS1/PS2 4-step retro water palette (even mid-blue body, crisp light-cyan wavelets, zero oily dark blobs)
  const palette: ReadonlyArray<readonly [number, number, number]> = [
    [46, 104, 128],
    [60, 124, 148],
    [78, 146, 170],
    [118, 184, 202],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      // Soft rolling multi-scale noise (no thick Voronoi cell walls)
      const n1 = tileableNoise2D(u * 4, v * 6, 4, 6, 3201);
      const n2 = tileableNoise2D(u * 8, v * 12, 8, 12, 3217);
      // Gentle staggered horizontal retro pixel wavelets (Crash Bandicoot / MediEvil / Mu Online style)
      const waveY = Math.sin((v * 8 + n1 * 0.65) * Math.PI * 2) * 0.5 + 0.5;
      const dashX = Math.sin((u * 6 + v * 2 + n1 * 0.85) * Math.PI * 2) * 0.5 + 0.5;
      const wavelet = Math.pow(waveY, 3.0) * (0.45 + dashX * 0.55);
      const val = n1 * 0.38 + n2 * 0.24 + wavelet * 0.42 + (bayerThreshold(x, y) - 0.5) * 0.12;
      let band = 0;
      if (val > 0.72) band = 3;
      else if (val > 0.52) band = 2;
      else if (val > 0.35) band = 1;
      const c = palette[band];
      d[idx] = c[0];
      d[idx + 1] = c[1];
      d[idx + 2] = c[2];
      d[idx + 3] = 224;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, true, true);
}

function buildFoamTexture(size = 64): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const edge = 1 - Math.abs(u * 2 - 1);
      const scallop = Math.sin(v * Math.PI * 4) * 0.10 + Math.cos(v * Math.PI * 6 + 1.1) * 0.06;
      const n1 = tileableNoise2D(u * 6, v * 6, 6, 6, 3301);
      const n2 = tileableNoise2D(u * 12, v * 12, 12, 12, 3313);
      const score = edge * 0.78 + scallop + n1 * 0.34 + n2 * 0.18 + (bayerThreshold(x, y) - 0.5) * 0.22;
      const idx = (y * size + x) * 4;
      if (score > 0.90) {
        d[idx] = 228;
        d[idx + 1] = 244;
        d[idx + 2] = 246;
        d[idx + 3] = 225;
      } else if (score > 0.76) {
        d[idx] = 186;
        d[idx + 1] = 218;
        d[idx + 2] = 226;
        d[idx + 3] = 155;
      } else {
        d[idx] = 164;
        d[idx + 1] = 200;
        d[idx + 2] = 212;
        d[idx + 3] = 0;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, true, true);
}

export function createWaterTextures(): WaterTextureSet {
  const surface = buildWaterSurface(64);
  const foam = buildFoamTexture(64);
  return {
    surface,
    foam,
    dispose: () => {
      surface.dispose();
      foam.dispose();
    },
  };
}
