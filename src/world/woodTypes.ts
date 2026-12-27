/**
 * Grouped PS1 wood item types, tree-species mapping, and visual palettes.
 * ZERO Three.js or DOM imports so mapping & inventory rules are directly unit-testable.
 */

import {
  SPECIES_ACACIA,
  SPECIES_ALDER,
  SPECIES_ALEPPO_PINE,
  SPECIES_ASPEN,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_BAOBAB,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CANOPY_TREE,
  SPECIES_CONIFER,
  SPECIES_CORK_OAK,
  SPECIES_CYPRESS,
  SPECIES_DATE_PALM,
  SPECIES_DEAD_TREE,
  SPECIES_DOUGLAS_FIR,
  SPECIES_DWARF_PINE,
  SPECIES_FAN_PALM,
  SPECIES_HOLM_OAK,
  SPECIES_JUNGLE_PALM,
  SPECIES_LARCH,
  SPECIES_MAPLE,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_OLD_OAK,
  SPECIES_OLIVE_TREE,
  SPECIES_ORANGE_TREE,
  SPECIES_PINE,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
  SPECIES_SITKA_SPRUCE,
  SPECIES_UMBRELLA_PINE,
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_WESTERN_REDCEDAR,
  SPECIES_WILLOW,
  type ForestSpeciesCode,
} from './forestField';

export type WoodItemId =
  | 'wood_pine'
  | 'wood_oak'
  | 'wood_birch'
  | 'wood_grey'
  | 'wood_palm'
  | 'wood_savanna'
  | 'wood_dead';

export const WOOD_ITEM_IDS: ReadonlyArray<WoodItemId> = [
  'wood_pine',
  'wood_oak',
  'wood_birch',
  'wood_grey',
  'wood_palm',
  'wood_savanna',
  'wood_dead',
];

export const WOOD_ITEM_LABELS: Readonly<Record<WoodItemId, string>> = {
  wood_pine: 'Pine Wood',
  wood_oak: 'Oak Wood',
  wood_birch: 'Birch Wood',
  wood_grey: 'Grey Wood',
  wood_palm: 'Palm Wood',
  wood_savanna: 'Tan Wood',
  wood_dead: 'Dry Wood',
};

export type PlankItemId =
  | 'plank_pine'
  | 'plank_oak'
  | 'plank_birch'
  | 'plank_grey'
  | 'plank_palm'
  | 'plank_savanna'
  | 'plank_dead';

export const PLANK_ITEM_IDS: ReadonlyArray<PlankItemId> = [
  'plank_pine',
  'plank_oak',
  'plank_birch',
  'plank_grey',
  'plank_palm',
  'plank_savanna',
  'plank_dead',
];

export const PLANK_ITEM_LABELS: Readonly<Record<PlankItemId, string>> = {
  plank_pine: 'Pine Plank',
  plank_oak: 'Oak Plank',
  plank_birch: 'Birch Plank',
  plank_grey: 'Grey Plank',
  plank_palm: 'Palm Plank',
  plank_savanna: 'Tan Plank',
  plank_dead: 'Dry Plank',
};

export type FloorItemId =
  | 'floor_pine'
  | 'floor_oak'
  | 'floor_birch'
  | 'floor_grey'
  | 'floor_palm'
  | 'floor_savanna'
  | 'floor_dead';

export const FLOOR_ITEM_IDS: ReadonlyArray<FloorItemId> = [
  'floor_pine',
  'floor_oak',
  'floor_birch',
  'floor_grey',
  'floor_palm',
  'floor_savanna',
  'floor_dead',
];

export const FLOOR_ITEM_LABELS: Readonly<Record<FloorItemId, string>> = {
  floor_pine: 'Pine Floor',
  floor_oak: 'Oak Floor',
  floor_birch: 'Birch Floor',
  floor_grey: 'Grey Floor',
  floor_palm: 'Palm Floor',
  floor_savanna: 'Tan Floor',
  floor_dead: 'Dry Floor',
};

export const WOOD_TO_PLANK_ID: Readonly<Record<WoodItemId, PlankItemId>> = {
  wood_pine: 'plank_pine',
  wood_oak: 'plank_oak',
  wood_birch: 'plank_birch',
  wood_grey: 'plank_grey',
  wood_palm: 'plank_palm',
  wood_savanna: 'plank_savanna',
  wood_dead: 'plank_dead',
};

export const PLANK_TO_WOOD_ID: Readonly<Record<PlankItemId, WoodItemId>> = {
  plank_pine: 'wood_pine',
  plank_oak: 'wood_oak',
  plank_birch: 'wood_birch',
  plank_grey: 'wood_grey',
  plank_palm: 'wood_palm',
  plank_savanna: 'wood_savanna',
  plank_dead: 'wood_dead',
};

export const PLANK_TO_FLOOR_ID: Readonly<Record<PlankItemId, FloorItemId>> = {
  plank_pine: 'floor_pine',
  plank_oak: 'floor_oak',
  plank_birch: 'floor_birch',
  plank_grey: 'floor_grey',
  plank_palm: 'floor_palm',
  plank_savanna: 'floor_savanna',
  plank_dead: 'floor_dead',
};

export const FLOOR_TO_WOOD_ID: Readonly<Record<FloorItemId, WoodItemId>> = {
  floor_pine: 'wood_pine',
  floor_oak: 'wood_oak',
  floor_birch: 'wood_birch',
  floor_grey: 'wood_grey',
  floor_palm: 'wood_palm',
  floor_savanna: 'wood_savanna',
  floor_dead: 'wood_dead',
};

export function isPlankItemId(value: unknown): value is PlankItemId {
  return (
    value === 'plank_pine' ||
    value === 'plank_oak' ||
    value === 'plank_birch' ||
    value === 'plank_grey' ||
    value === 'plank_palm' ||
    value === 'plank_savanna' ||
    value === 'plank_dead'
  );
}

export function isFloorItemId(value: unknown): value is FloorItemId {
  return (
    value === 'floor_pine' ||
    value === 'floor_oak' ||
    value === 'floor_birch' ||
    value === 'floor_grey' ||
    value === 'floor_palm' ||
    value === 'floor_savanna' ||
    value === 'floor_dead'
  );
}

export interface WoodVisualSpec {
  id: WoodItemId;
  label: string;
  pattern: 'furrowed' | 'birch' | 'smooth' | 'palm' | 'dry';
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
    label: 'Pine Wood',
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
  wood_grey: {
    id: 'wood_grey',
    label: 'Grey Wood',
    pattern: 'smooth',
    barkRamp: [
      [58, 56, 52],
      [78, 76, 70],
      [98, 95, 89],
      [118, 114, 108],
      [136, 132, 125],
      [152, 148, 140],
      [108, 104, 98],
    ],
    barkOuter: [98, 94, 88],
    ringDark: [130, 122, 108],
    ringMid: [164, 155, 138],
    ringLight: [192, 184, 166],
    pith: [118, 110, 96],
    splinterDarkHex: 0x6f6c66,
    splinterLightHex: 0xc2baa8,
    iconBarkDark: '#484642',
    iconBarkMid: '#8a867e',
    iconBarkLight: '#b0aba2',
    iconBarkAccent: '#66635e',
    iconRingOuter: '#6e6a64',
    iconRingDark: '#8c8374',
    iconRingLight: '#c8bfa9',
  },
  wood_palm: {
    id: 'wood_palm',
    label: 'Palm Wood',
    pattern: 'palm',
    barkRamp: [
      [58, 43, 28],
      [82, 62, 40],
      [104, 80, 52],
      [126, 98, 64],
      [144, 114, 76],
      [162, 130, 88],
      [94, 72, 46],
    ],
    barkOuter: [94, 70, 44],
    ringDark: [122, 92, 56],
    ringMid: [164, 130, 84],
    ringLight: [194, 162, 110],
    pith: [130, 96, 58],
    splinterDarkHex: 0x7c5e3a,
    splinterLightHex: 0xc8a46e,
    iconBarkDark: '#4a3622',
    iconBarkMid: '#7d603f',
    iconBarkLight: '#a68255',
    iconBarkAccent: '#5c442c',
    iconRingOuter: '#5f462c',
    iconRingDark: '#8c663c',
    iconRingLight: '#c8a670',
  },
  wood_savanna: {
    id: 'wood_savanna',
    label: 'Tan Wood',
    pattern: 'furrowed',
    barkRamp: [
      [58, 44, 34],
      [82, 64, 48],
      [108, 84, 62],
      [130, 102, 76],
      [148, 118, 88],
      [164, 132, 100],
      [96, 76, 56],
    ],
    barkOuter: [96, 74, 54],
    ringDark: [138, 104, 72],
    ringMid: [176, 140, 102],
    ringLight: [204, 172, 132],
    pith: [122, 90, 62],
    splinterDarkHex: 0x7c6048,
    splinterLightHex: 0xcfb08a,
    iconBarkDark: '#473628',
    iconBarkMid: '#8a6b50',
    iconBarkLight: '#b38d6a',
    iconBarkAccent: '#664e39',
    iconRingOuter: '#664d38',
    iconRingDark: '#9e7652',
    iconRingLight: '#d4b38c',
  },
  wood_dead: {
    id: 'wood_dead',
    label: 'Dry Wood',
    pattern: 'dry',
    barkRamp: [
      [38, 35, 32],
      [58, 53, 47],
      [78, 72, 64],
      [98, 90, 80],
      [116, 106, 94],
      [134, 123, 109],
      [68, 62, 56],
    ],
    barkOuter: [72, 66, 58],
    ringDark: [96, 86, 72],
    ringMid: [128, 116, 98],
    ringLight: [154, 141, 120],
    pith: [82, 72, 60],
    splinterDarkHex: 0x5c554c,
    splinterLightHex: 0x9e907a,
    iconBarkDark: '#302c28',
    iconBarkMid: '#645c52',
    iconBarkLight: '#887c6e',
    iconBarkAccent: '#48423a',
    iconRingOuter: '#48423a',
    iconRingDark: '#6f6454',
    iconRingLight: '#a2947e',
  },
};

export function isWoodItemId(value: unknown): value is WoodItemId {
  return (
    value === 'wood_pine' ||
    value === 'wood_oak' ||
    value === 'wood_birch' ||
    value === 'wood_grey' ||
    value === 'wood_palm' ||
    value === 'wood_savanna' ||
    value === 'wood_dead'
  );
}

/**
 * Maps all 39 tree species by their ACTUAL rendered bark RGB palette
 * (audited directly against src/textures/*):
 *   - White/cream speckled bark (Birch, Aspen)           -> wood_birch
 *   - Smooth pale silver/ash-grey bark (Beech, Red Alder,
 *     Olive, Aleppo Pine)                                -> wood_grey
 *   - Warm reddish-amber bark (Pine, Umbrella Pine,
 *     Douglas Fir, Redcedar, Larch)                      -> wood_pine
 *   - Warm golden-tan ringed bark (Date/Fan/Jungle Palm) -> wood_palm
 *   - Warm pale tan/ochre bark (Baobab, Cork Oak)        -> wood_savanna
 *   - Weathered desaturated dead bark (Dead Tree, Snag)  -> wood_dead
 *   - Classic dark/medium brown bark (Oak, Maple, Alder,
 *     Willow, Spruce, Hemlock, Fir, Acacia, Holm Oak...) -> wood_oak
 */
export function speciesToWoodItemId(species: ForestSpeciesCode): WoodItemId {
  switch (species) {
    // Bright white/cream papery bark
    case SPECIES_BIRCH:
    case SPECIES_ASPEN:
      return 'wood_birch';

    // Cool pale/silver-grey bark
    case SPECIES_BEECH:
    case SPECIES_RED_ALDER:
    case SPECIES_OLIVE_TREE:
    case SPECIES_ALEPPO_PINE:
      return 'wood_grey';

    // Dead & weathered dry timber
    case SPECIES_DEAD_TREE:
    case SPECIES_MTN_DEAD_CONIFER:
      return 'wood_dead';

    // Ringed fibrous golden-tan palm trunks
    case SPECIES_DATE_PALM:
    case SPECIES_FAN_PALM:
    case SPECIES_JUNGLE_PALM:
      return 'wood_palm';

    // Warm pale ochre/tan bark
    case SPECIES_BAOBAB:
    case SPECIES_CORK_OAK:
      return 'wood_savanna';

    // Reddish-amber conifer/pine bark
    case SPECIES_PINE:
    case SPECIES_DWARF_PINE:
    case SPECIES_MTN_PINE:
    case SPECIES_MTN_SAPLING:
    case SPECIES_LARCH:
    case SPECIES_UMBRELLA_PINE:
    case SPECIES_DOUGLAS_FIR:
    case SPECIES_WESTERN_REDCEDAR:
      return 'wood_pine';

    // Dark/medium brown furrowed bark
    case SPECIES_CONIFER:
    case SPECIES_MTN_SPRUCE_NARROW:
    case SPECIES_MTN_SPRUCE_FULL:
    case SPECIES_MTN_FIR:
    case SPECIES_WESTERN_HEMLOCK:
    case SPECIES_SITKA_SPRUCE:
    case SPECIES_SIBERIAN_SPRUCE:
    case SPECIES_BROADLEAF:
    case SPECIES_WILLOW:
    case SPECIES_AUTUMN_BROADLEAF:
    case SPECIES_MAPLE:
    case SPECIES_ALDER:
    case SPECIES_OLD_OAK:
    case SPECIES_HOLM_OAK:
    case SPECIES_ORANGE_TREE:
    case SPECIES_CANOPY_TREE:
    case SPECIES_ACACIA:
    case SPECIES_CYPRESS:
    default:
      return 'wood_oak';
  }
}

/** Chooses matching wood family for procedural fallen logs. */
export function resolveLogWoodItemId(isDryLog: boolean, species: ForestSpeciesCode): WoodItemId {
  if (isDryLog) return 'wood_savanna';
  return speciesToWoodItemId(species);
}

/** Chooses matching wood family for procedural tree stumps & snags. */
export function resolveStumpWoodItemId(isSnag: boolean, species: ForestSpeciesCode): WoodItemId {
  if (isSnag) return 'wood_dead';
  return speciesToWoodItemId(species);
}
