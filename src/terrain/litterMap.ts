/**
 * Pure baked-tree-to-ground-litter texture builder (ZERO Three.js or DOM imports).
 * Stamps real baked tree positions & species into a compact 256x256 RGBA lookup buffer:
 *   R = broadleaf/birch/autumn/willow leaf litter
 *   G = conifer/pine/dwarf-pine needle litter
 *   B = canopy shade & damp moss accumulation
 *   A = combined litter strength (early-out mask in terrain fragment shader)
 */

import { clamp } from '../core/math';
import {
  SPECIES_ALDER,
  SPECIES_ASPEN,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_DEAD_TREE,
  SPECIES_DWARF_PINE,
  SPECIES_LARCH,
  SPECIES_MAPLE,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_OLD_OAK,
  SPECIES_PINE,
  SPECIES_WILLOW,
} from '../world/forestField';
import { isMediterraneanBroadleaf, isMediterraneanConifer } from '../world/mediterraneanData';
import { isWarmBroadleafSpecies, isWarmPalmSpecies, SPECIES_CANOPY_TREE } from '../world/warmBiomeData';
import { isPnwSpecies, isRegionalBroadleaf, isRegionalConifer } from '../world/regionalEcology';
import type { BakedTreeData } from './mapTypes';

export const LITTER_TEX_SIZE = 256;

export interface LitterMapResult {
  size: number;
  rgba: Uint8Array;
  hasAny: boolean;
}

function hash01(seed: number, salt: number): number {
  let h = (seed ^ (salt * 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Computes a soft RGBA litter & moss map directly from the map's baked tree cells.
 * Runs once per map load in a few milliseconds with zero extra objects or draw calls.
 *
 * Each living tree stamps a deterministic, organically lobed, slightly elliptical
 * footprint whose radius and deposit strength scale with tree height so lone/sparse
 * trees stay subtle while overlapping trees in dense stands blend seamlessly.
 */
export function buildTreeLitterMap(
  bakedTrees: BakedTreeData | null | undefined,
  sizeM: number,
  halfM: number,
  texSize = LITTER_TEX_SIZE,
): LitterMapResult {
  const total = texSize * texSize;
  const rgba = new Uint8Array(total * 4);
  if (!bakedTrees || !bakedTrees.cells || bakedTrees.cells.length === 0 || sizeM <= 1) {
    return { size: texSize, rgba, hasAny: false };
  }

  const leaf = new Float32Array(total);
  const needle = new Float32Array(total);
  const moss = new Float32Array(total);

  const cellSizeM = bakedTrees.cellSizeM;
  const invSize = (texSize - 1) / sizeM;
  const metersPerTexel = sizeM / Math.max(1, texSize - 1);
  let stamped = 0;

  for (let cIdx = 0; cIdx < bakedTrees.cells.length; cIdx++) {
    const cell = bakedTrees.cells[cIdx];
    const originX = cell.cx * cellSizeM;
    const originZ = cell.cz * cellSizeM;
    const count = cell.count;

    for (let i = 0; i < count; i++) {
      const sp = cell.species[i];
      if (sp === SPECIES_DEAD_TREE || sp === SPECIES_MTN_DEAD_CONIFER) continue;

      const wx = originX + (cell.localX[i] / 65535) * cellSizeM;
      const wz = originZ + (cell.localZ[i] / 65535) * cellSizeM;
      const hFrac = cell.size[i] / 65535;
      const heightM = 2.0 + hFrac * 43.0;
      const txBase = (wx + halfM) * invSize;
      const tzBase = (wz + halfM) * invSize;
      if (txBase < -6 || txBase > texSize + 5 || tzBase < -6 || tzBase > texSize + 5) continue;

      const isConifer =
        sp === SPECIES_CONIFER ||
        sp === SPECIES_PINE ||
        sp === SPECIES_LARCH ||
        sp === SPECIES_DWARF_PINE ||
        sp === SPECIES_MTN_SPRUCE_NARROW ||
        sp === SPECIES_MTN_SPRUCE_FULL ||
        sp === SPECIES_MTN_FIR ||
        sp === SPECIES_MTN_PINE ||
        sp === SPECIES_MTN_SAPLING ||
        isMediterraneanConifer(sp) ||
        isRegionalConifer(sp);
      const isBroad =
        !isWarmPalmSpecies(sp) &&
        (sp === SPECIES_BROADLEAF ||
          sp === SPECIES_BEECH ||
          sp === SPECIES_MAPLE ||
          sp === SPECIES_OLD_OAK ||
          sp === SPECIES_BIRCH ||
          sp === SPECIES_ASPEN ||
          sp === SPECIES_ALDER ||
          sp === SPECIES_AUTUMN_BROADLEAF ||
          sp === SPECIES_WILLOW ||
          isMediterraneanBroadleaf(sp) ||
          isWarmBroadleafSpecies(sp) ||
          isRegionalBroadleaf(sp));
      if (!isConifer && !isBroad) continue;

      const treeSeed = (cell.id[i] || ((cIdx * 73856093) ^ (i * 19349663))) >>> 0;
      const hScale = clamp(heightM / 22.0, 0.30, 1.45);
      // True world-space litter drift radius scaled by species & tree height with per-tree variation
      const crownRadiusM = clamp(
        heightM * (isConifer ? 0.30 : sp === SPECIES_OLD_OAK ? 0.48 : 0.40),
        2.0,
        15.0,
      );
      const radVar = 0.80 + hash01(treeSeed, 11) * 0.48;
      const baseRadM = crownRadiusM * radVar;
      const radTex = clamp(baseRadM / Math.max(0.5, metersPerTexel), 0.92, 6.0);
      // Attenuate weight when a small tree's natural radius is smaller than one texel
      // so sparse young trees never stamp oversized dark patches at coarse map scales.
      const areaScale = clamp(baseRadM / Math.max(0.5, metersPerTexel * 0.95), 0.22, 1.0);
      const heightWeight = clamp(0.32 + hScale * 0.68, 0.32, 1.15) * areaScale;

      // Deterministic per-tree irregular elliptical shape, multi-lobe wobble, and slight wind drift
      const rot = hash01(treeSeed, 23) * Math.PI * 2;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const aspect = 0.78 + hash01(treeSeed, 31) * 0.46;
      const invAspect = 1.0 / aspect;
      const p2 = hash01(treeSeed, 41) * Math.PI * 2;
      const p3 = hash01(treeSeed, 53) * Math.PI * 2;
      const ph2c = Math.cos(p2);
      const ph2s = Math.sin(p2);
      const ph3c = Math.cos(p3);
      const ph3s = Math.sin(p3);
      const amp2 = 0.08 + hash01(treeSeed, 61) * 0.14;
      const amp3 = 0.06 + hash01(treeSeed, 71) * 0.12;
      // Keep center offset bounded so the texel directly under the trunk always receives litter
      const driftAngle = hash01(treeSeed, 83) * Math.PI * 2;
      const driftTex = radTex * 0.14 * hash01(treeSeed, 97);
      const tx = txBase + Math.cos(driftAngle) * driftTex;
      const tz = tzBase + Math.sin(driftAngle) * driftTex;

      const maxReach = radTex * Math.max(aspect, invAspect) * (1.0 + amp2 + amp3);
      const rCeil = Math.ceil(Math.min(7, maxReach));
      const ix0 = Math.max(0, Math.floor(tx) - rCeil);
      const ix1 = Math.min(texSize - 1, Math.floor(tx) + rCeil);
      const iz0 = Math.max(0, Math.floor(tz) - rCeil);
      const iz1 = Math.min(texSize - 1, Math.floor(tz) + rCeil);

      // Tuned per-species boosts encode floor type inside existing RGB channels (zero extra GPU samplers!):
      //   Birch/Aspen: low B/R (~0.31) -> warm tan-ochre birch leaf litter
      //   Oak/Beech/Maple: mid B/R (~0.56-0.60) -> rich chestnut-brown leaf litter
      //   Alder/Willow: high B/R (~1.16) -> damp mossy riparian litter
      //   Pine: low B/G (~0.26) -> dry copper-straw pine needles & sandy soil
      //   Spruce/Fir/PNW conifers: high B/G (~0.92-1.22) -> dark mossy spruce duff & roots
      const leafBoost = isBroad
        ? (sp === SPECIES_AUTUMN_BROADLEAF || sp === SPECIES_MAPLE
            ? 0.84
            : sp === SPECIES_BEECH || sp === SPECIES_OLD_OAK || sp === SPECIES_BROADLEAF
              ? 0.80
              : sp === SPECIES_BIRCH || sp === SPECIES_ASPEN
                ? 0.64
                : sp === SPECIES_ALDER || sp === SPECIES_WILLOW || isRegionalBroadleaf(sp)
                  ? 0.48
                  : 0.66) * heightWeight
        : 0;
      const needleBoost = isConifer
        ? (sp === SPECIES_PINE || sp === SPECIES_MTN_PINE
            ? 0.62
            : sp === SPECIES_LARCH
              ? 0.46
              : sp === SPECIES_MTN_SAPLING
                ? 0.26
                : isPnwSpecies(sp)
                  ? 0.56
                  : 0.50) * heightWeight
        : 0;
      const mossBoost =
        (isPnwSpecies(sp) && isConifer
          ? 0.68
          : sp === SPECIES_PINE || sp === SPECIES_MTN_PINE
            ? 0.16
            : sp === SPECIES_BIRCH || sp === SPECIES_ASPEN
              ? 0.20
              : sp === SPECIES_LARCH
                ? 0.22
                : sp === SPECIES_WILLOW || sp === SPECIES_ALDER
                  ? 0.56
                  : sp === SPECIES_CONIFER || sp === SPECIES_MTN_SPRUCE_FULL || sp === SPECIES_MTN_FIR
                    ? 0.48
                    : sp === SPECIES_MTN_SPRUCE_NARROW
                      ? 0.44
                      : sp === SPECIES_OLD_OAK || sp === SPECIES_BEECH || sp === SPECIES_CANOPY_TREE
                        ? 0.48
                        : sp === SPECIES_BROADLEAF || sp === SPECIES_MAPLE || sp === SPECIES_AUTUMN_BROADLEAF
                          ? 0.44
                          : sp === SPECIES_MTN_SAPLING
                            ? 0.14
                            : 0.30) * heightWeight;

      const invR2 = 1 / Math.max(0.25, radTex * radTex);
      for (let pz = iz0; pz <= iz1; pz++) {
        const dz = pz - tz;
        const row = pz * texSize;
        for (let px = ix0; px <= ix1; px++) {
          const dx = px - tx;
          // Rotate into tree-local ellipse frame and evaluate Chebyshev harmonics (no trig per pixel)
          const lx = (dx * cosR + dz * sinR) * invAspect;
          const lz = (-dx * sinR + dz * cosR) * aspect;
          const rawR2 = lx * lx + lz * lz;
          let lobe = 1.0;
          if (rawR2 > 1e-4) {
            const invR = 1.0 / Math.sqrt(rawR2);
            const c1 = lx * invR;
            const s1 = lz * invR;
            const c2 = c1 * c1 - s1 * s1;
            const s2 = 2.0 * c1 * s1;
            const c3 = c2 * c1 - s2 * s1;
            const s3 = s2 * c1 + c2 * s1;
            lobe = clamp(1.0 + amp2 * (c2 * ph2c + s2 * ph2s) + amp3 * (c3 * ph3c + s3 * ph3s), 0.58, 1.42);
          }
          const d2 = (rawR2 * invR2) / (lobe * lobe);
          if (d2 >= 1.0) continue;
          const t = 1.0 - d2;
          const w = t * t;
          const idx = row + px;
          if (leafBoost > 0) leaf[idx] += w * leafBoost;
          if (needleBoost > 0) needle[idx] += w * needleBoost;
          moss[idx] += w * mossBoost;
        }
      }
      stamped++;
    }
  }

  if (stamped === 0) {
    return { size: texSize, rgba, hasAny: false };
  }

  // Density-honest saturating curve: lone/sparse trees stay subtle under their own crown,
  // while overlapping trees inside dense stands blend into rich continuous forest floor.
  for (let i = 0; i < total; i++) {
    const l = 1.0 - Math.exp(-leaf[i] * 0.72);
    const n = 1.0 - Math.exp(-needle[i] * 0.72);
    const m = 1.0 - Math.exp(-moss[i] * 0.64);
    const a = Math.max(l, n, m);
    const o = i * 4;
    rgba[o] = Math.round(clamp(l, 0, 1) * 255);
    rgba[o + 1] = Math.round(clamp(n, 0, 1) * 255);
    rgba[o + 2] = Math.round(clamp(m, 0, 1) * 255);
    rgba[o + 3] = Math.round(clamp(a, 0, 1) * 255);
  }

  return { size: texSize, rgba, hasAny: true };
}
