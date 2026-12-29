/**
 * Procedural gritty ground textures & neutral tiling grime detail overlay.
 * Variants (grass, dirt, mud, gravel, snow, rock, sand) derive from shared noise
 * generators + palette tints so startup stays well under 1 second.
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../core/noise';
import { EARTHY_TERRAIN_PALETTE, LIMESTONE_SHORE_PALETTE, STONE_PALETTE, type RGB } from '../style/palettes';
import { fillGroundBiomeBuffer, GROUND_BIOME_PRESETS, type GroundBiomeId } from './groundData';
import { applyGrime, finalizePixelTexture, makeCanvas, makeNearestTexture } from './texUtils';

export interface GroundTextureSet {
  grimeOverlay: THREE.CanvasTexture;
  forestCanopy: THREE.CanvasTexture;
  forestFloor: THREE.CanvasTexture;
  leafLitterFloor: THREE.CanvasTexture;
  spruceNeedleFloor: THREE.CanvasTexture;
  pineNeedleFloor: THREE.CanvasTexture;
  mossLichenFloor: THREE.CanvasTexture;
  birchLitterFloor: THREE.CanvasTexture;
  forestRootFloor: THREE.CanvasTexture;
  grass: THREE.CanvasTexture;
  dirt: THREE.CanvasTexture;
  mud: THREE.CanvasTexture;
  gravel: THREE.CanvasTexture;
  snow: THREE.CanvasTexture;
  rock: THREE.CanvasTexture;
  sand: THREE.CanvasTexture;
  stoneFloor: THREE.CanvasTexture;
  dispose: () => void;
}

function buildGrimeOverlay(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const coarse = tileableNoise2D((x / size) * 6, (y / size) * 6, 6, 6, 201);
      const med = tileableNoise2D((x / size) * 16, (y / size) * 16, 16, 16, 307);
      const fine = hash2D(x, y, 409);
      const crack = Math.abs(tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 511) - 0.5) < 0.03 ? -0.18 : 0;
      const lum = Math.max(0.56, Math.min(1.0, 0.8 + (coarse - 0.5) * 0.24 + (med - 0.5) * 0.2 + (fine - 0.5) * 0.14 + crack));
      d[idx] = Math.round(lum * 244);
      d[idx + 1] = Math.round(lum * 249);
      d[idx + 2] = Math.round(lum * 242);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, true, true, { keepSize: true });
}

function buildBiomeGround(biome: GroundBiomeId, size = 128): THREE.CanvasTexture {
  const preset = GROUND_BIOME_PRESETS[biome];
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  fillGroundBiomeBuffer(img.data, size, biome);
  if (biome === 'snow' || biome === 'grass') {
    // Preserve crisp pixel-art grass waves / white blossom flecks and cool snow recesses directly
    ctx.putImageData(img, 0, 0);
    return makeNearestTexture(canvas, true, true, { keepSize: true });
  }
  const palette =
    biome === 'rock' || biome === 'gravel'
      ? LIMESTONE_SHORE_PALETTE
      : preset.useStonePalette
        ? STONE_PALETTE
        : EARTHY_TERRAIN_PALETTE;
  const grimeAmt = biome === 'rock' || biome === 'gravel' ? 0.18 : 0.3;
  applyGrime(img.data, size, size, preset.seed + 71, grimeAmt);
  ctx.putImageData(img, 0, 0);
  const ditherAmt = biome === 'rock' || biome === 'gravel' ? 0.28 : 0.45;
  return finalizePixelTexture(canvas, ctx, palette, ditherAmt, 42, true, true);
}

function buildStoneFloor(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const tile = 32;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const gx = Math.floor(x / tile);
      const gy = Math.floor(y / tile);
      const lx = x % tile;
      const ly = y % tile;
      const edge = lx < 2 || ly < 2 || lx > tile - 2 || ly > tile - 2;
      const mossMask = tileableNoise2D((x / size) * 8, (y / size) * 8, 8, 8, 601);
      const slabVar = (hash2D(gx, gy, 613) - 0.5) * 24;
      const grit = (tileableNoise2D((x / size) * 16, (y / size) * 16, 16, 16, 619) - 0.5) * 32;
      const bevel = (lx < 4 || ly < 4) && !edge ? 16 : (lx > tile - 5 || ly > tile - 5) && !edge ? -18 : 0;
      const base = edge ? 30 : 78 + slabVar + grit + bevel;
      const moss = edge && mossMask > 0.48 ? 22 : mossMask > 0.72 ? 12 : 0;
      d[idx] = Math.max(0, Math.min(255, base - moss * 0.4));
      d[idx + 1] = Math.max(0, Math.min(255, base - 4 + moss));
      d[idx + 2] = Math.max(0, Math.min(255, base - 10 - moss * 0.5));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 631, 0.35);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, STONE_PALETTE, 0.5, 40, true, true);
}

function buildForestCanopyTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  // Deep self-shadowed canopy base
  ctx.fillStyle = 'rgb(20, 32, 16)';
  ctx.fillRect(0, 0, size, size);

  // Tileable overlapping tree crowns (3x3 wrapped stamps) with upper highlight & lower shadow relief
  const crownCount = 96;
  for (let i = 0; i < crownCount; i++) {
    const cx = hash2D(i, 1, 7411) * size;
    const cy = hash2D(i, 2, 7417) * size;
    const rad = 5 + hash2D(i, 3, 7433) * 7;
    const tint = hash2D(i, 4, 7451);
    const darkR = Math.round(20 + tint * 14);
    const darkG = Math.round(42 + tint * 24);
    const darkB = Math.round(18 + tint * 10);
    const litR = Math.round(38 + tint * 22);
    const litG = Math.round(74 + tint * 30);
    const litB = Math.round(28 + tint * 12);

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = cx + ox * size;
        const py = cy + oy * size;
        if (px < -rad * 2 || px > size + rad * 2 || py < -rad * 2 || py > size + rad * 2) continue;
        // Shadow drop underneath crown for vertical fake relief
        ctx.fillStyle = 'rgb(14, 22, 11)';
        ctx.beginPath();
        ctx.arc(px + 1.5, py + 2.5, rad * 1.05, 0, Math.PI * 2);
        ctx.fill();
        // Crown body
        ctx.fillStyle = `rgb(${darkR},${darkG},${darkB})`;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
        // Sunlit top-left tuft highlight
        ctx.fillStyle = `rgb(${litR},${litG},${litB})`;
        ctx.beginPath();
        ctx.arc(px - rad * 0.22, py - rad * 0.25, rad * 0.56, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  const img = ctx.getImageData(0, 0, size, size);
  applyGrime(img.data, size, size, 7477, 0.28);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, EARTHY_TERRAIN_PALETTE, 0.35, 24, true, true);
}

function buildForestFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const humus = tileableNoise2D((x / size) * 5, (y / size) * 5, 5, 5, 7507);
      const soilMed = tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 7511);
      const moss = tileableNoise2D((x / size) * 8, (y / size) * 8, 8, 8, 7517);
      const mossEdge = tileableNoise2D((x / size) * 20, (y / size) * 20, 20, 20, 7521);
      const litter = tileableNoise2D((x / size) * 7, (y / size) * 7, 7, 7, 7529);
      const grain = hash2D(x, y, 7523);
      // Ordered 4x4 Bayer threshold for organic PS1 patch dithering right inside the tile
      const bx = x & 3;
      const by = y & 3;
      const bayer = (((bx ^ by) & 1) * 8 + (by & 1) * 4 + ((bx ^ by) & 2) + (by & 2) * 0.5) / 16;

      const mossScore = moss * 0.72 + mossEdge * 0.28;
      const leafScore = litter * 0.75 + soilMed * 0.25;
      const isMoss = mossScore > 0.36 + (bayer - 0.5) * 0.14;
      const isLeafBed = !isMoss && leafScore > 0.62 + (bayer - 0.5) * 0.14;
      const isDampHollow = !isMoss && !isLeafBed && humus < 0.38;

      let r: number;
      let g: number;
      let b: number;
      if (isMoss) {
        // Muted damp woodland moss harmonized with olive-sage meadow grass
        const mLit = mossEdge * 0.65 + grain * 0.35;
        r = 36 + mLit * 26 + humus * 8;
        g = 56 + mLit * 34 + humus * 10;
        b = 24 + mLit * 12;
      } else if (isLeafBed) {
        // Distinct warm russet-brown leaf & needle humus mat
        const lVar = soilMed * 0.6 + grain * 0.4;
        r = 68 + lVar * 34 + litter * 12;
        g = 52 + lVar * 24 + humus * 6;
        b = 24 + lVar * 12;
      } else if (isDampHollow) {
        // Deep dark damp peat / humus
        r = 32 + soilMed * 16 + grain * 8;
        g = 30 + soilMed * 14 + grain * 8;
        b = 18 + soilMed * 8 + grain * 6;
      } else {
        // Earthy mossy forest loam
        r = 46 + humus * 20 + soilMed * 12 + (grain - 0.5) * 10;
        g = 46 + humus * 18 + soilMed * 10 + (grain - 0.5) * 10;
        b = 24 + humus * 8 + soilMed * 6 + (grain - 0.5) * 6;
      }
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const drawWrapped = (cx: number, cy: number, pad: number, fn: (px: number, py: number) => void) => {
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = cx + ox * size;
        const py = cy + oy * size;
        if (px < -pad || px > size + pad || py < -pad || py > size + pad) continue;
        fn(px, py);
      }
    }
  };

  // Exposed gnarly surface roots weaving seamlessly across the floor
  ctx.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const rx = hash2D(i, 1, 7603) * size;
    const ry = hash2D(i, 2, 7607) * size;
    const ang = hash2D(i, 3, 7621) * Math.PI * 2;
    const len = 12 + hash2D(i, 4, 7639) * 18;
    const bend = (hash2D(i, 5, 7643) - 0.5) * 8;
    const dx = Math.cos(ang) * len;
    const dy = Math.sin(ang) * len;
    const nx = -Math.sin(ang) * bend;
    const ny = Math.cos(ang) * bend;
    drawWrapped(rx, ry, 24, (px, py) => {
      // Dark crevice shadow under root
      ctx.strokeStyle = 'rgb(28,20,14)';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(px + 1, py + 1);
      ctx.quadraticCurveTo(px + dx * 0.5 + nx + 1, py + dy * 0.5 + ny + 1, px + dx + 1, py + dy + 1);
      ctx.stroke();
      // Bark-toned root ridge
      ctx.strokeStyle = i % 2 === 0 ? 'rgb(86,62,38)' : 'rgb(70,52,32)';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.quadraticCurveTo(px + dx * 0.5 + nx, py + dy * 0.5 + ny, px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Scattered fallen broadleaf leaves (muted russet, ochre, chestnut, faded gold, olive)
  for (let i = 0; i < 230; i++) {
    const lx = hash2D(i, 1, 7541) * size;
    const ly = hash2D(i, 2, 7547) * size;
    const ang = hash2D(i, 3, 7559) * Math.PI * 2;
    const tone = hash2D(i, 4, 7561);
    const sz = 2.4 + hash2D(i, 5, 7573) * 2.4;
    const col =
      tone > 0.84
        ? 'rgb(138,104,44)' // faded ochre-yellow leaf
        : tone > 0.64
          ? 'rgb(122,74,38)' // muted russet leaf
          : tone > 0.42
            ? 'rgb(96,64,34)' // chestnut dead leaf
            : tone > 0.22
              ? 'rgb(74,56,30)' // dark decayed leaf
              : 'rgb(68,84,36)'; // damp olive leaf
    drawWrapped(lx, ly, 6, (px, py) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgb(30,22,14)';
      ctx.fillRect(-sz * 0.5 + 0.6, -sz * 0.28 + 0.6, sz, sz * 0.56);
      ctx.fillStyle = col;
      ctx.fillRect(-sz * 0.5, -sz * 0.28, sz, sz * 0.56);
      ctx.restore();
    });
  }

  // Criss-crossed fine conifer pine needles (warm dry copper-brown to grey-olive)
  for (let i = 0; i < 220; i++) {
    const nx = hash2D(i, 1, 7703) * size;
    const ny = hash2D(i, 2, 7717) * size;
    const ang = hash2D(i, 3, 7723) * Math.PI;
    const len = 3 + hash2D(i, 4, 7727) * 4.2;
    const tone = hash2D(i, 5, 7741);
    ctx.strokeStyle = tone > 0.68 ? 'rgb(112,80,44)' : tone > 0.30 ? 'rgb(84,62,34)' : 'rgb(58,56,30)';
    ctx.lineWidth = 1.05;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(nx, ny, 8, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Fallen twigs & small woody sticks
  for (let i = 0; i < 42; i++) {
    const tx = hash2D(i, 1, 7817) * size;
    const ty = hash2D(i, 2, 7823) * size;
    const ang = hash2D(i, 3, 7829) * Math.PI;
    const len = 5 + hash2D(i, 4, 7841) * 7;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(tx, ty, 10, (px, py) => {
      ctx.strokeStyle = 'rgb(28,22,16)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px - dx + 0.5, py - dy + 0.8);
      ctx.lineTo(px + dx + 0.5, py + dy + 0.8);
      ctx.stroke();
      ctx.strokeStyle = i % 3 === 0 ? 'rgb(104,80,52)' : 'rgb(78,58,38)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Small rounded forest pebbles & grit flecks
  for (let i = 0; i < 58; i++) {
    const sx = hash2D(i, 1, 7901) * size;
    const sy = hash2D(i, 2, 7907) * size;
    const r = 1.0 + hash2D(i, 3, 7919) * 1.4;
    const tone = hash2D(i, 4, 7927);
    const col = tone > 0.6 ? 'rgb(112,106,92)' : tone > 0.25 ? 'rgb(86,82,70)' : 'rgb(64,62,54)';
    drawWrapped(sx, sy, 4, (px, py) => {
      ctx.fillStyle = 'rgb(26,22,18)';
      ctx.fillRect(px - r * 0.5 + 0.6, py - r * 0.4 + 0.6, r * 1.2, r);
      ctx.fillStyle = col;
      ctx.fillRect(px - r * 0.5, py - r * 0.4, r * 1.2, r);
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 7537, 0.20);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, EARTHY_TERRAIN_PALETTE, 0.24, 20, true, true);
}

function makeWrapDrawer(ctx: CanvasRenderingContext2D, size: number) {
  return (cx: number, cy: number, pad: number, fn: (px: number, py: number) => void) => {
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const px = cx + ox * size;
        const py = cy + oy * size;
        if (px < -pad || px > size + pad || py < -pad || py > size + pad) continue;
        fn(px, py);
      }
    }
  };
}

function orderedBayer4(x: number, y: number): number {
  const bx = x & 3;
  const by = y & 3;
  return (((bx ^ by) & 1) * 8 + (by & 1) * 4 + ((bx ^ by) & 2) + (by & 2) * 0.5) / 16;
}

// Dedicated muted PS1 palettes for forest-floor tiles so warm chestnut/russet/amber leaf browns
// and olive woodland moss never quantize to gray limestone in EARTHY_TERRAIN_PALETTE.
const LEAF_LITTER_PALETTE: ReadonlyArray<RGB> = [
  [30, 22, 13],
  [44, 30, 18],
  [58, 40, 22],
  [72, 48, 26],
  [86, 56, 28],
  [98, 64, 32],
  [112, 74, 36],
  [124, 84, 40],
  [136, 98, 48],
  [102, 76, 42],
  [78, 60, 38],
  [50, 38, 24],
];

const BIRCH_LITTER_PALETTE: ReadonlyArray<RGB> = [
  [36, 28, 17],
  [52, 40, 24],
  [68, 52, 30],
  [84, 62, 34],
  [98, 74, 40],
  [112, 86, 46],
  [126, 100, 54],
  [140, 114, 64],
  [96, 80, 50],
  [76, 66, 42],
  [58, 56, 30],
];

const SPRUCE_FLOOR_PALETTE: ReadonlyArray<RGB> = [
  [26, 20, 14],
  [36, 28, 18],
  [48, 36, 22],
  [62, 46, 26],
  [76, 56, 32],
  [92, 66, 38],
  [40, 54, 24],
  [54, 70, 30],
  [66, 82, 36],
  [70, 54, 36],
];

const PINE_FLOOR_PALETTE: ReadonlyArray<RGB> = [
  [32, 24, 16],
  [50, 36, 22],
  [68, 48, 28],
  [86, 60, 34],
  [104, 74, 40],
  [120, 86, 48],
  [136, 102, 58],
  [110, 90, 62],
  [90, 74, 52],
  [72, 60, 44],
];

// Strictly muted olive-moss & dark humus palette — NO bright stone/limestone grays!
const MOSS_FLOOR_PALETTE: ReadonlyArray<RGB> = [
  [28, 26, 18],
  [38, 34, 22],
  [34, 48, 22],
  [42, 60, 26],
  [52, 72, 30],
  [64, 84, 36],
  [76, 94, 42],
  [58, 66, 34],
  [72, 78, 46],
  [84, 88, 56],
];

/** Seamless oak/beech broadleaf litter bed: rich continuous chestnut, russet, umber & amber fallen leaves with small twigs. */
function buildLeafLitterFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const macro = tileableNoise2D((x / size) * 5, (y / size) * 5, 5, 5, 8101);
      const med = tileableNoise2D((x / size) * 11, (y / size) * 11, 11, 11, 8111);
      const fine = tileableNoise2D((x / size) * 24, (y / size) * 24, 24, 24, 8123);
      const grain = hash2D(x, y, 8147);
      const bayer = orderedBayer4(x, y);
      const soilPatch = macro * 0.62 + med * 0.38;
      let r: number;
      let g: number;
      let b: number;
      if (soilPatch < 0.22 + (bayer - 0.5) * 0.12) {
        // Modest dark leaf-mold / humus pockets peeking between overlapping leaves
        r = 46 + med * 16 + grain * 8;
        g = 32 + med * 12 + grain * 6;
        b = 18 + med * 7 + grain * 4;
      } else if (soilPatch > 0.56 + (bayer - 0.5) * 0.14) {
        // Rich warm accumulated dry oak/beech brown leaf mat
        const v = fine * 0.58 + grain * 0.42;
        r = 98 + v * 32 + macro * 8;
        g = 66 + v * 22 + macro * 5;
        b = 30 + v * 12;
      } else {
        // Deep chestnut-russet decomposed leaf layer
        const v = med * 0.55 + fine * 0.45;
        r = 76 + v * 26 + (grain - 0.5) * 10;
        g = 52 + v * 18 + (grain - 0.5) * 8;
        b = 26 + v * 10 + (grain - 0.5) * 5;
      }
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const drawWrapped = makeWrapDrawer(ctx, size);

  // Small dark woody twigs
  ctx.lineCap = 'round';
  for (let i = 0; i < 36; i++) {
    const tx = hash2D(i, 1, 8209) * size;
    const ty = hash2D(i, 2, 8219) * size;
    const ang = hash2D(i, 3, 8221) * Math.PI;
    const len = 5 + hash2D(i, 4, 8231) * 9;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(tx, ty, 12, (px, py) => {
      ctx.strokeStyle = 'rgb(28,20,12)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px - dx + 0.6, py - dy + 0.7);
      ctx.lineTo(px + dx + 0.6, py + dy + 0.7);
      ctx.stroke();
      ctx.strokeStyle = i % 3 === 0 ? 'rgb(96,72,44)' : 'rgb(72,52,32)';
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Dense overlapping crisp broadleaf flakes matching the user's warm brown leaf-patch reference
  for (let i = 0; i < 720; i++) {
    const lx = hash2D(i, 1, 8233) * size;
    const ly = hash2D(i, 2, 8237) * size;
    // Keep only occasional tiny organic humus gaps
    const coverN = tileableNoise2D((lx / size) * 5, (ly / size) * 5, 5, 5, 8101);
    if (coverN < 0.18 && hash2D(i, 7, 8243) > 0.35) continue;
    const ang = hash2D(i, 3, 8263) * Math.PI * 2;
    const tone = hash2D(i, 4, 8269);
    const len = 3.2 + hash2D(i, 5, 8273) * 2.8;
    const wid = 1.8 + hash2D(i, 6, 8287) * 1.6;
    const col =
      tone > 0.84
        ? 'rgb(134,98,48)' // warm dry beech ochre-brown
        : tone > 0.60
          ? 'rgb(122,80,38)' // rich russet-brown leaf
          : tone > 0.36
            ? 'rgb(102,66,34)' // chestnut oak/beech leaf
            : tone > 0.16
              ? 'rgb(82,54,28)' // dark weathered leaf
              : 'rgb(62,42,22)'; // deep decayed brown leaf
    drawWrapped(lx, ly, 8, (px, py) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgb(30,22,13)';
      ctx.fillRect(-len * 0.5 + 0.5, -wid * 0.5 + 0.6, len, wid);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(-len * 0.56, 0);
      ctx.quadraticCurveTo(0, -wid * 0.78, len * 0.56, 0);
      ctx.quadraticCurveTo(0, wid * 0.78, -len * 0.56, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 8291, 0.12);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, LEAF_LITTER_PALETTE, 0.18, 16, true, true);
}

/** Seamless dark damp spruce/fir needle duff: peaty soil, short dark needles, bark chips, subtle muted moss flecks (no broadleaf leaves). */
function buildSpruceNeedleFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const macro = tileableNoise2D((x / size) * 5, (y / size) * 5, 5, 5, 8311);
      const med = tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 8317);
      const mossN = tileableNoise2D((x / size) * 8, (y / size) * 8, 8, 8, 8329);
      const grain = hash2D(x, y, 8353);
      const bayer = orderedBayer4(x, y);
      let r: number;
      let g: number;
      let b: number;
      if (mossN > 0.62 + (bayer - 0.5) * 0.14) {
        // Subtle damp spruce moss flecks
        const mv = med * 0.6 + grain * 0.4;
        r = 34 + mv * 20;
        g = 52 + mv * 28;
        b = 22 + mv * 10;
      } else if (macro < 0.42 + (bayer - 0.5) * 0.12) {
        // Deep peaty damp duff
        r = 32 + med * 16 + grain * 6;
        g = 28 + med * 12 + grain * 6;
        b = 18 + med * 8 + grain * 4;
      } else {
        // Dark brown spruce needle loam
        r = 48 + med * 22 + (grain - 0.5) * 10;
        g = 38 + med * 16 + (grain - 0.5) * 8;
        b = 22 + med * 10 + (grain - 0.5) * 6;
      }
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const drawWrapped = makeWrapDrawer(ctx, size);

  // Dark bark chips & tiny woody debris
  for (let i = 0; i < 65; i++) {
    const bx = hash2D(i, 1, 8363) * size;
    const by = hash2D(i, 2, 8369) * size;
    const ang = hash2D(i, 3, 8377) * Math.PI * 2;
    const bw = 2.0 + hash2D(i, 4, 8387) * 3.0;
    const bh = 1.0 + hash2D(i, 5, 8389) * 1.4;
    drawWrapped(bx, by, 6, (px, py) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.fillStyle = i % 2 === 0 ? 'rgb(58,42,26)' : 'rgb(74,54,34)';
      ctx.fillRect(-bw * 0.5, -bh * 0.5, bw, bh);
      ctx.restore();
    });
  }

  // Fine twigs
  ctx.lineCap = 'round';
  for (let i = 0; i < 40; i++) {
    const tx = hash2D(i, 1, 8419) * size;
    const ty = hash2D(i, 2, 8423) * size;
    const ang = hash2D(i, 3, 8429) * Math.PI;
    const len = 4 + hash2D(i, 4, 8431) * 8;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(tx, ty, 10, (px, py) => {
      ctx.strokeStyle = 'rgb(26,20,14)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px - dx + 0.5, py - dy + 0.6);
      ctx.lineTo(px + dx + 0.5, py + dy + 0.6);
      ctx.stroke();
      ctx.strokeStyle = i % 3 === 0 ? 'rgb(86,66,44)' : 'rgb(62,48,32)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Dense short dark spruce/fir needles
  for (let i = 0; i < 520; i++) {
    const nx = hash2D(i, 1, 8443) * size;
    const ny = hash2D(i, 2, 8447) * size;
    const ang = hash2D(i, 3, 8461) * Math.PI;
    const len = 2.0 + hash2D(i, 4, 8467) * 3.0;
    const tone = hash2D(i, 5, 8501);
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    ctx.strokeStyle =
      tone > 0.72
        ? 'rgb(88,64,36)'
        : tone > 0.36
          ? 'rgb(62,46,26)'
          : tone > 0.16
            ? 'rgb(44,36,22)'
            : 'rgb(52,58,28)'; // occasional damp green fallen spruce needle
    ctx.lineWidth = 0.95;
    drawWrapped(nx, ny, 6, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 8513, 0.22);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, SPRUCE_FLOOR_PALETTE, 0.18, 16, true, true);
}

/** Seamless dry pine needle bed: copper-tan/straw long pine needles over pale sandy mineral soil, twigs & small cone flecks. */
function buildPineNeedleFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const macro = tileableNoise2D((x / size) * 5, (y / size) * 5, 5, 5, 8521);
      const med = tileableNoise2D((x / size) * 13, (y / size) * 13, 13, 13, 8527);
      const grain = hash2D(x, y, 8537);
      const bayer = orderedBayer4(x, y);
      let r: number;
      let g: number;
      let b: number;
      if (macro < 0.38 + (bayer - 0.5) * 0.14) {
        // Pale dry sandy/mineral soil peeking between needles
        r = 92 + med * 28 + (grain - 0.5) * 14;
        g = 78 + med * 22 + (grain - 0.5) * 12;
        b = 54 + med * 16 + (grain - 0.5) * 10;
      } else {
        // Warm muted copper-straw pine needle underlay
        r = 76 + med * 26 + (grain - 0.5) * 10;
        g = 56 + med * 20 + (grain - 0.5) * 8;
        b = 32 + med * 12 + (grain - 0.5) * 6;
      }
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const drawWrapped = makeWrapDrawer(ctx, size);

  // Small weathered grey-brown pine twigs
  ctx.lineCap = 'round';
  for (let i = 0; i < 34; i++) {
    const tx = hash2D(i, 1, 8539) * size;
    const ty = hash2D(i, 2, 8543) * size;
    const ang = hash2D(i, 3, 8563) * Math.PI;
    const len = 5 + hash2D(i, 4, 8573) * 10;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(tx, ty, 12, (px, py) => {
      ctx.strokeStyle = 'rgb(34,26,18)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(px - dx + 0.5, py - dy + 0.6);
      ctx.lineTo(px + dx + 0.5, py + dy + 0.6);
      ctx.stroke();
      ctx.strokeStyle = i % 2 === 0 ? 'rgb(112,96,74)' : 'rgb(88,72,54)';
      ctx.lineWidth = 1.05;
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Long criss-crossed dry copper-tan / straw pine needles
  for (let i = 0; i < 560; i++) {
    const nx = hash2D(i, 1, 8581) * size;
    const ny = hash2D(i, 2, 8597) * size;
    const sandGap = tileableNoise2D((nx / size) * 5, (ny / size) * 5, 5, 5, 8521);
    if (sandGap < 0.24 && hash2D(i, 8, 8599) > 0.35) continue;
    const ang = hash2D(i, 3, 8609) * Math.PI;
    const len = 3.8 + hash2D(i, 4, 8623) * 5.2;
    const tone = hash2D(i, 5, 8627);
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    ctx.strokeStyle =
      tone > 0.78
        ? 'rgb(142,108,62)' // sunlit straw needle
        : tone > 0.45
          ? 'rgb(118,82,46)' // dry copper-tan needle
          : tone > 0.18
            ? 'rgb(88,62,36)' // weathered brown needle
            : 'rgb(68,52,32)'; // darker aged needle
    ctx.lineWidth = 0.92;
    drawWrapped(nx, ny, 10, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Small subtle pine cones nestled into needles (kept small and weathered, never oversized!)
  for (let i = 0; i < 9; i++) {
    const cx = hash2D(i, 1, 8629) * size;
    const cy = hash2D(i, 2, 8641) * size;
    const ang = hash2D(i, 3, 8647) * Math.PI;
    drawWrapped(cx, cy, 8, (px, py) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgb(30,22,15)';
      ctx.beginPath();
      ctx.ellipse(0.6, 0.7, 2.8, 1.7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = i % 2 === 0 ? 'rgb(96,78,60)' : 'rgb(76,60,44)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 2.6, 1.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgb(122,100,76)';
      ctx.fillRect(-1.2, -0.6, 1.0, 1.2);
      ctx.fillRect(0.4, -0.6, 1.0, 1.2);
      ctx.restore();
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 8663, 0.18);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, PINE_FLOOR_PALETTE, 0.18, 16, true, true);
}

/** Seamless muted olive woodland moss blended with pale sage-grey lichen crusts and dark loam crevices. */
function buildMossLichenFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const mossM = tileableNoise2D((x / size) * 6, (y / size) * 6, 6, 6, 8669);
      const lichM = tileableNoise2D((x / size) * 9, (y / size) * 9, 9, 9, 8677);
      const fine = tileableNoise2D((x / size) * 20, (y / size) * 20, 20, 20, 8681);
      const grain = hash2D(x, y, 8689);
      const bayer = orderedBayer4(x, y);
      let r: number;
      let g: number;
      let b: number;
      if (lichM > 0.72 + (bayer - 0.5) * 0.12 && mossM < 0.62) {
        // Subtle muted dusty olive-sage moss variation (never bright stone gray)
        const lv = fine * 0.55 + grain * 0.45;
        r = 62 + lv * 22;
        g = 72 + lv * 20;
        b = 38 + lv * 16;
      } else if (mossM > 0.32 + (bayer - 0.5) * 0.14) {
        // Muted damp olive moss cushion
        const mv = fine * 0.60 + grain * 0.40;
        r = 40 + mv * 28;
        g = 58 + mv * 34;
        b = 24 + mv * 14;
      } else {
        // Dark loam crevices between moss tufts
        r = 32 + fine * 14 + grain * 6;
        g = 28 + fine * 12 + grain * 6;
        b = 18 + fine * 8 + grain * 4;
      }
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const drawWrapped = makeWrapDrawer(ctx, size);

  // Tiny moss pixel tufts + scattered fine needles
  for (let i = 0; i < 120; i++) {
    const nx = hash2D(i, 1, 8693) * size;
    const ny = hash2D(i, 2, 8699) * size;
    const ang = hash2D(i, 3, 8707) * Math.PI;
    const len = 2.5 + hash2D(i, 4, 8713) * 3.5;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(88,64,38)' : 'rgb(68,52,30)';
    ctx.lineWidth = 0.85;
    drawWrapped(nx, ny, 6, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 8719, 0.14);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, MOSS_FLOOR_PALETTE, 0.18, 16, true, true);
}

/** Seamless paler birch/aspen leaf litter: smaller faded ochre/grey-brown leaves over open earthy soil with subtle grass flecks. */
function buildBirchLitterFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const macro = tileableNoise2D((x / size) * 5, (y / size) * 5, 5, 5, 8731);
      const med = tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 8737);
      const grain = hash2D(x, y, 8741);
      const bayer = orderedBayer4(x, y);
      let r: number;
      let g: number;
      let b: number;
      if (macro > 0.66 + (bayer - 0.5) * 0.14) {
        // Warm golden-ochre fallen birch leaf accumulation
        r = 96 + med * 26 + grain * 8;
        g = 72 + med * 18 + grain * 6;
        b = 34 + med * 10 + grain * 4;
      } else if (macro < 0.24 + (bayer - 0.5) * 0.12) {
        // Warm dark brown woodland leaf mold peeking between leaves
        r = 56 + med * 18 + grain * 8;
        g = 40 + med * 14 + grain * 6;
        b = 22 + med * 8 + grain * 4;
      } else {
        // Warm tan-brown birch leaf litter base
        r = 82 + med * 22 + (grain - 0.5) * 10;
        g = 60 + med * 16 + (grain - 0.5) * 8;
        b = 30 + med * 10 + (grain - 0.5) * 5;
      }
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const drawWrapped = makeWrapDrawer(ctx, size);

  // Small weathered twigs
  ctx.lineCap = 'round';
  for (let i = 0; i < 32; i++) {
    const tx = hash2D(i, 1, 8747) * size;
    const ty = hash2D(i, 2, 8753) * size;
    const ang = hash2D(i, 3, 8761) * Math.PI;
    const len = 4 + hash2D(i, 4, 8779) * 8;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    drawWrapped(tx, ty, 10, (px, py) => {
      ctx.strokeStyle = i % 3 === 0 ? 'rgb(104,84,56)' : 'rgb(76,58,38)';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Dense overlapping warm brown & faded ochre birch/aspen leaves
  for (let i = 0; i < 620; i++) {
    const lx = hash2D(i, 1, 8783) * size;
    const ly = hash2D(i, 2, 8803) * size;
    const ang = hash2D(i, 3, 8807) * Math.PI * 2;
    const tone = hash2D(i, 4, 8819);
    const sz = 2.6 + hash2D(i, 5, 8821) * 2.4;
    const col =
      tone > 0.78
        ? 'rgb(138,110,60)' // warm faded ochre birch leaf
        : tone > 0.50
          ? 'rgb(116,86,46)' // warm tan-brown leaf
          : tone > 0.24
            ? 'rgb(94,68,36)' // chestnut-brown leaf
            : 'rgb(72,50,28)'; // darker decayed brown leaf
    drawWrapped(lx, ly, 6, (px, py) => {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(ang);
      ctx.fillStyle = 'rgb(34,24,14)';
      ctx.fillRect(-sz * 0.48 + 0.4, -sz * 0.34 + 0.5, sz, sz * 0.68);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.ellipse(0, 0, sz * 0.54, sz * 0.40, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 8831, 0.12);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, BIRCH_LITTER_PALETTE, 0.18, 16, true, true);
}

/** Seamless exposed surface roots weaving through dark shaded loam, damp needles, and clinging moss strips. */
function buildForestRootFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const macro = tileableNoise2D((x / size) * 5, (y / size) * 5, 5, 5, 8837);
      const med = tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 8839);
      const grain = hash2D(x, y, 8849);
      const r = 38 + macro * 18 + med * 12 + (grain - 0.5) * 8;
      const g = 34 + macro * 16 + med * 10 + (grain - 0.5) * 8;
      const b = 20 + macro * 8 + med * 6 + (grain - 0.5) * 6;
      d[idx] = Math.max(0, Math.min(255, Math.round(r)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const drawWrapped = makeWrapDrawer(ctx, size);

  // Subtle scattered fine needles in soil crevices
  for (let i = 0; i < 190; i++) {
    const nx = hash2D(i, 1, 8861) * size;
    const ny = hash2D(i, 2, 8863) * size;
    const ang = hash2D(i, 3, 8867) * Math.PI;
    const len = 2.4 + hash2D(i, 4, 8887) * 3.4;
    const dx = Math.cos(ang) * len * 0.5;
    const dy = Math.sin(ang) * len * 0.5;
    ctx.strokeStyle = i % 2 === 0 ? 'rgb(84,60,34)' : 'rgb(58,44,26)';
    ctx.lineWidth = 0.9;
    drawWrapped(nx, ny, 6, (px, py) => {
      ctx.beginPath();
      ctx.moveTo(px - dx, py - dy);
      ctx.lineTo(px + dx, py + dy);
      ctx.stroke();
    });
  }

  // Prominent gnarled bark-toned surface roots with shadow crevices & clinging moss flecks
  ctx.lineCap = 'round';
  for (let i = 0; i < 14; i++) {
    const rx = hash2D(i, 1, 8893) * size;
    const ry = hash2D(i, 2, 8923) * size;
    const ang = hash2D(i, 3, 8929) * Math.PI * 2;
    const len = 18 + hash2D(i, 4, 8933) * 26;
    const bend = (hash2D(i, 5, 8941) - 0.5) * 14;
    const width = 2.0 + hash2D(i, 6, 8951) * 2.2;
    const dx = Math.cos(ang) * len;
    const dy = Math.sin(ang) * len;
    const nx = -Math.sin(ang) * bend;
    const ny = Math.cos(ang) * bend;
    drawWrapped(rx, ry, 34, (px, py) => {
      // Deep shadow along lower side of root
      ctx.strokeStyle = 'rgb(20,16,10)';
      ctx.lineWidth = width + 1.8;
      ctx.beginPath();
      ctx.moveTo(px + 1.2, py + 1.4);
      ctx.quadraticCurveTo(px + dx * 0.5 + nx + 1.2, py + dy * 0.5 + ny + 1.4, px + dx + 1.2, py + dy + 1.4);
      ctx.stroke();
      // Bark root body
      ctx.strokeStyle = i % 2 === 0 ? 'rgb(88,68,44)' : 'rgb(72,56,36)';
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.quadraticCurveTo(px + dx * 0.5 + nx, py + dy * 0.5 + ny, px + dx, py + dy);
      ctx.stroke();
      // Top bark ridge highlight
      ctx.strokeStyle = 'rgb(112,88,58)';
      ctx.lineWidth = Math.max(0.8, width * 0.36);
      ctx.beginPath();
      ctx.moveTo(px - 0.4, py - 0.5);
      ctx.quadraticCurveTo(px + dx * 0.5 + nx - 0.4, py + dy * 0.5 + ny - 0.5, px + dx - 0.4, py + dy - 0.5);
      ctx.stroke();
      // Clinging muted olive moss flecks along half the roots
      if (i % 2 === 0) {
        ctx.strokeStyle = 'rgb(62,88,34)';
        ctx.lineWidth = Math.max(1.0, width * 0.55);
        ctx.beginPath();
        ctx.moveTo(px + dx * 0.28 + nx * 0.65, py + dy * 0.28 + ny * 0.65);
        ctx.lineTo(px + dx * 0.56 + nx * 0.90, py + dy * 0.56 + ny * 0.90);
        ctx.stroke();
      }
    });
  }

  const out = ctx.getImageData(0, 0, size, size);
  applyGrime(out.data, size, size, 8963, 0.22);
  ctx.putImageData(out, 0, 0);
  return finalizePixelTexture(canvas, ctx, SPRUCE_FLOOR_PALETTE, 0.18, 16, true, true);
}

function enableGroundMipmaps(tex: THREE.CanvasTexture): THREE.CanvasTexture {
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function createGroundTextures(): GroundTextureSet {
  const grimeOverlay = enableGroundMipmaps(buildGrimeOverlay(128));
  const forestCanopy = enableGroundMipmaps(buildForestCanopyTexture(128));
  const forestFloor = enableGroundMipmaps(buildForestFloorTexture(128));
  const leafLitterFloor = enableGroundMipmaps(buildLeafLitterFloorTexture(128));
  const spruceNeedleFloor = enableGroundMipmaps(buildSpruceNeedleFloorTexture(128));
  const pineNeedleFloor = enableGroundMipmaps(buildPineNeedleFloorTexture(128));
  const mossLichenFloor = enableGroundMipmaps(buildMossLichenFloorTexture(128));
  const birchLitterFloor = enableGroundMipmaps(buildBirchLitterFloorTexture(128));
  const forestRootFloor = enableGroundMipmaps(buildForestRootFloorTexture(128));
  const grass = enableGroundMipmaps(buildBiomeGround('grass'));
  const dirt = enableGroundMipmaps(buildBiomeGround('dirt'));
  const mud = enableGroundMipmaps(buildBiomeGround('mud'));
  const gravel = enableGroundMipmaps(buildBiomeGround('gravel'));
  const snow = enableGroundMipmaps(buildBiomeGround('snow'));
  const rock = enableGroundMipmaps(buildBiomeGround('rock'));
  const sand = enableGroundMipmaps(buildBiomeGround('sand'));
  const stoneFloor = enableGroundMipmaps(buildStoneFloor(128));

  return {
    grimeOverlay,
    forestCanopy,
    forestFloor,
    leafLitterFloor,
    spruceNeedleFloor,
    pineNeedleFloor,
    mossLichenFloor,
    birchLitterFloor,
    forestRootFloor,
    grass,
    dirt,
    mud,
    gravel,
    snow,
    rock,
    sand,
    stoneFloor,
    dispose: () => {
      grimeOverlay.dispose();
      forestCanopy.dispose();
      forestFloor.dispose();
      leafLitterFloor.dispose();
      spruceNeedleFloor.dispose();
      pineNeedleFloor.dispose();
      mossLichenFloor.dispose();
      birchLitterFloor.dispose();
      forestRootFloor.dispose();
      grass.dispose();
      dirt.dispose();
      mud.dispose();
      gravel.dispose();
      snow.dispose();
      rock.dispose();
      sand.dispose();
      stoneFloor.dispose();
    },
  };
}
