/**
 * Simplified PS1 wood item types, tree-species mapping, and visual palettes.
 * Keeps ONLY 3 wood families (Oak, Spruce/Pine, Birch) so the hotbar stays clean:
 *   - Pale / white / light-bark tree variants register as Birch (wood_birch)
 *   - Spruce / pine / conifer variants register as Spruce/Pine (wood_pine)
 *   - Oak, broadleaf, and all other tree variants register as Oak (wood_oak)
 * ZERO Three.js or DOM imports so mapping & inventory rules are directly unit-testable.
 */

import {
  SPECIES_ALEPPO_PINE,
  SPECIES_ASPEN,
  SPECIES_BAOBAB,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_CONIFER,
  SPECIES_CYPRESS,
  SPECIES_DOUGLAS_FIR,
  SPECIES_DWARF_PINE,
  SPECIES_LARCH,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_OLIVE_TREE,
  SPECIES_PINE,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
  SPECIES_SITKA_SPRUCE,
  SPECIES_UMBRELLA_PINE,
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_WESTERN_REDCEDAR,
  type ForestSpeciesCode,
} from './forestField';

export type WoodItemId = 'wood_pine' | 'wood_oak' | 'wood_birch';

export const WOOD_ITEM_IDS: ReadonlyArray<WoodItemId> = [
  'wood_pine',
  'wood_oak',
  'wood_birch',
];

export const WOOD_ITEM_LABELS: Readonly<Record<WoodItemId, string>> = {
  wood_pine: 'Spruce/Pine Wood',
  wood_oak: 'Oak Wood',
  wood_birch: 'Birch Wood',
};

export type PlankItemId = 'plank_pine' | 'plank_oak' | 'plank_birch';

export const PLANK_ITEM_IDS: ReadonlyArray<PlankItemId> = [
  'plank_pine',
  'plank_oak',
  'plank_birch',
];

export const PLANK_ITEM_LABELS: Readonly<Record<PlankItemId, string>> = {
  plank_pine: 'Spruce/Pine Plank',
  plank_oak: 'Oak Plank',
  plank_birch: 'Birch Plank',
};

export type FloorItemId = 'floor_pine' | 'floor_oak' | 'floor_birch';

export const FLOOR_ITEM_IDS: ReadonlyArray<FloorItemId> = [
  'floor_pine',
  'floor_oak',
  'floor_birch',
];

export const FLOOR_ITEM_LABELS: Readonly<Record<FloorItemId, string>> = {
  floor_pine: 'Spruce/Pine Floor',
  floor_oak: 'Oak Floor',
  floor_birch: 'Birch Floor',
};

export const WOOD_TO_PLANK_ID: Readonly<Record<WoodItemId, PlankItemId>> = {
  wood_pine: 'plank_pine',
  wood_oak: 'plank_oak',
  wood_birch: 'plank_birch',
};

export const PLANK_TO_WOOD_ID: Readonly<Record<PlankItemId, WoodItemId>> = {
  plank_pine: 'wood_pine',
  plank_oak: 'wood_oak',
  plank_birch: 'wood_birch',
};

export const PLANK_TO_FLOOR_ID: Readonly<Record<PlankItemId, FloorItemId>> = {
  plank_pine: 'floor_pine',
  plank_oak: 'floor_oak',
  plank_birch: 'floor_birch',
};

export const FLOOR_TO_WOOD_ID: Readonly<Record<FloorItemId, WoodItemId>> = {
  floor_pine: 'wood_pine',
  floor_oak: 'wood_oak',
  floor_birch: 'wood_birch',
};

export function isPlankItemId(value: unknown): value is PlankItemId {
  return value === 'plank_pine' || value === 'plank_oak' || value === 'plank_birch';
}

export function isFloorItemId(value: unknown): value is FloorItemId {
  return value === 'floor_pine' || value === 'floor_oak' || value === 'floor_birch';
}

export interface WoodVisualSpec {
  id: WoodItemId;
  label: string;
  pattern: 'furrowed' | 'birch';
  /** 7-tone dark-to-light bark ramp (RGB 0..255). */
  barkRamp: ReadonlyArray<readonly [number, number, number]>;
  /** End-cap concentric ring colors. */
  barkOuter: readonly [number, number, number];
  ringDark: readonly [number, number, number];
  ringMid: readonly [number, number, number];
  ringLight: readonly [number, number, number];
  pith: readonly [number, number, number];
  /** Splinter chip hex colors when hitting/breaking this wood type. */
  splinterDarkHex: number;
  splinterLightHex: number;
  /** Icon hex stops matching 3D bark & ring colors. */
  iconBarkDark: string;
  iconBarkMid: string;
  iconBarkLight: string;
  iconBarkAccent: string;
  iconRingOuter: string;
  iconRingDark: string;
  iconRingLight: string;
}

export const WOOD_VISUAL_SPECS: Readonly<Record<WoodItemId, WoodVisualSpec>> = {
  wood_pine: {
    id: 'wood_pine',
    label: 'Spruce/Pine Wood',
    pattern: 'furrowed',
    barkRamp: [
      [40, 25, 17],
      [62, 39, 25],
      [84, 52, 32],
      [108, 69, 41],
      [128, 84, 50],
      [146, 99, 60],
      [96, 62, 38],
    ],
    barkOuter: [78, 48, 29],
    ringDark: [132, 95, 58],
    ringMid: [176, 138, 88],
    ringLight: [208, 176, 120],
    pith: [138, 98, 58],
    splinterDarkHex: 0x7c4e30,
    splinterLightHex: 0xcfaa72,
    iconBarkDark: '#3f2719',
    iconBarkMid: '#72482c',
    iconBarkLight: '#96633d',
    iconBarkAccent: '#583620',
    iconRingOuter: '#50321e',
    iconRingDark: '#946a40',
    iconRingLight: '#d2b27c',
  },
  wood_oak: {
    id: 'wood_oak',
    label: 'Oak Wood',
    pattern: 'furrowed',
    barkRamp: [
      [30, 22, 16],
      [52, 36, 24],
      [76, 52, 33],
      [98, 69, 44],
      [118, 86, 55],
      [138, 102, 66],
      [88, 64, 42],
    ],
    barkOuter: [68, 46, 29],
    ringDark: [110, 80, 50],
    ringMid: [148, 114, 74],
    ringLight: [184, 150, 104],
    pith: [122, 88, 54],
    splinterDarkHex: 0x6b472a,
    splinterLightHex: 0xb69160,
    iconBarkDark: '#362417',
    iconBarkMid: '#63442a',
    iconBarkLight: '#926a44',
    iconBarkAccent: '#4b3320',
    iconRingOuter: '#4a3320',
    iconRingDark: '#855f3a',
    iconRingLight: '#c9aa76',
  },
  wood_birch: {
    id: 'wood_birch',
    label: 'Birch Wood',
    pattern: 'birch',
    barkRamp: [
      [42, 40, 36], // dark lenticel mark
      [116, 112, 104],
      [168, 164, 154],
      [188, 184, 174],
      [204, 200, 190],
      [218, 214, 204],
      [150, 146, 136],
    ],
    barkOuter: [142, 136, 126],
    ringDark: [152, 128, 96],
    ringMid: [192, 170, 132],
    ringLight: [216, 198, 162],
    pith: [144, 116, 84],
    splinterDarkHex: 0x7c766c,
    splinterLightHex: 0xd8c6a2,
    iconBarkDark: '#3a3630',
    iconBarkMid: '#b8b4aa',
    iconBarkLight: '#d8d4ca',
    iconBarkAccent: '#58524a',
    iconRingOuter: '#8d877c',
    iconRingDark: '#9e8260',
    iconRingLight: '#d8c49e',
  },
};

export function isWoodItemId(value: unknown): value is WoodItemId {
  return value === 'wood_pine' || value === 'wood_oak' || value === 'wood_birch';
}

/**
 * Maps all 39 tree species into only 3 wood item families:
 *   - Pale/white/light-bark variants (Birch, Aspen, Beech, Red Alder, Olive, Aleppo Pine, Baobab) -> wood_birch
 *   - Spruce/pine/conifer variants -> wood_pine
 *   - Oak, broadleaf, and all other tree variants -> wood_oak
 */
export function speciesToWoodItemId(species: ForestSpeciesCode): WoodItemId {
  switch (species) {
    // Pale / white / light-bark variants registered as birch
    case SPECIES_BIRCH:
    case SPECIES_ASPEN:
    case SPECIES_BEECH:
    case SPECIES_RED_ALDER:
    case SPECIES_OLIVE_TREE:
    case SPECIES_ALEPPO_PINE:
    case SPECIES_BAOBAB:
      return 'wood_birch';

    // Spruce / pine / conifer variants
    case SPECIES_CONIFER:
    case SPECIES_PINE:
    case SPECIES_DWARF_PINE:
    case SPECIES_MTN_PINE:
    case SPECIES_MTN_SAPLING:
    case SPECIES_MTN_SPRUCE_NARROW:
    case SPECIES_MTN_SPRUCE_FULL:
    case SPECIES_MTN_FIR:
    case SPECIES_MTN_DEAD_CONIFER:
    case SPECIES_LARCH:
    case SPECIES_UMBRELLA_PINE:
    case SPECIES_DOUGLAS_FIR:
    case SPECIES_WESTERN_REDCEDAR:
    case SPECIES_WESTERN_HEMLOCK:
    case SPECIES_SITKA_SPRUCE:
    case SPECIES_SIBERIAN_SPRUCE:
    case SPECIES_CYPRESS:
      return 'wood_pine';

    // Oak, broadleaf, and all remaining variants
    default:
      return 'wood_oak';
  }
}

/** Chooses matching wood family for procedural fallen logs. */
export function resolveLogWoodItemId(isDryLog: boolean, species: ForestSpeciesCode): WoodItemId {
  if (isDryLog) return 'wood_oak';
  return speciesToWoodItemId(species);
}

/** Chooses matching wood family for procedural tree stumps & snags. */
export function resolveStumpWoodItemId(isSnag: boolean, species: ForestSpeciesCode): WoodItemId {
  if (isSnag) return 'wood_oak';
  return speciesToWoodItemId(species);
}
