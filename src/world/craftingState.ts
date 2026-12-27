/**
 * Pure crafting recipe catalog & transaction helpers.
 * Contains ONLY the user-specified recipes:
 * - 1 Wood (any color) -> 5 matching Planks
 * - 1 Plank (any color) -> 5 Sticks (single straight dowel stick model)
 * - 3 Planks (any color) -> 1 matching Wooden Floor
 * ZERO Three.js or DOM imports so it is directly unit-testable.
 */

import { MAX_ITEM_STACK, type HotbarItemId, type HotbarState } from './hotbarState';
import {
  FLOOR_ITEM_LABELS,
  PLANK_ITEM_IDS,
  PLANK_ITEM_LABELS,
  PLANK_TO_FLOOR_ID,
  WOOD_ITEM_IDS,
  WOOD_ITEM_LABELS,
  WOOD_TO_PLANK_ID,
} from './woodTypes';

export type IngredientKind = HotbarItemId | 'any_wood' | 'any_plank';
export type RecipeCategory = 'plank' | 'stick' | 'floor' | 'tool';

export interface CraftingIngredient {
  kind: IngredientKind;
  label: string;
  count: number;
}

export interface CraftingRecipe {
  id: string;
  category: RecipeCategory;
  title: string;
  outputItem: HotbarItemId;
  outputCount: number;
  ingredients: ReadonlyArray<CraftingIngredient>;
}

const PLANK_RECIPES: CraftingRecipe[] = WOOD_ITEM_IDS.map((woodId) => {
  const plankId = WOOD_TO_PLANK_ID[woodId];
  return {
    id: `craft_${plankId}`,
    category: 'plank',
    title: PLANK_ITEM_LABELS[plankId],
    outputItem: plankId,
    outputCount: 5,
    ingredients: [{ kind: woodId, label: WOOD_ITEM_LABELS[woodId], count: 1 }],
  };
});

const STICK_RECIPE: CraftingRecipe = {
  id: 'craft_stick',
  category: 'stick',
  title: 'Stick',
  outputItem: 'stick',
  outputCount: 5,
  ingredients: [{ kind: 'any_plank', label: 'Any Plank', count: 1 }],
};

const FLOOR_RECIPES: CraftingRecipe[] = PLANK_ITEM_IDS.map((plankId) => {
  const floorId = PLANK_TO_FLOOR_ID[plankId];
  return {
    id: `craft_${floorId}`,
    category: 'floor',
    title: FLOOR_ITEM_LABELS[floorId],
    outputItem: floorId,
    outputCount: 1,
    ingredients: [{ kind: plankId, label: PLANK_ITEM_LABELS[plankId], count: 3 }],
  };
});

const STONE_TOOL_RECIPES: CraftingRecipe[] = [
  {
    id: 'craft_stone_sword',
    category: 'tool',
    title: 'Stone Sword',
    outputItem: 'stone_sword',
    outputCount: 1,
    ingredients: [
      { kind: 'stick', label: 'Stick', count: 1 },
      { kind: 'stone', label: 'Stone', count: 2 },
    ],
  },
  {
    id: 'craft_stone_axe',
    category: 'tool',
    title: 'Stone Axe',
    outputItem: 'stone_axe',
    outputCount: 1,
    ingredients: [
      { kind: 'stick', label: 'Stick', count: 1 },
      { kind: 'stone', label: 'Stone', count: 3 },
    ],
  },
  {
    id: 'craft_stone_pickaxe',
    category: 'tool',
    title: 'Stone Pickaxe',
    outputItem: 'stone_pickaxe',
    outputCount: 1,
    ingredients: [
      { kind: 'stick', label: 'Stick', count: 1 },
      { kind: 'stone', label: 'Stone', count: 3 },
    ],
  },
];

export const CRAFTING_RECIPES: ReadonlyArray<CraftingRecipe> = [
  ...PLANK_RECIPES,
  STICK_RECIPE,
  ...FLOOR_RECIPES,
  ...STONE_TOOL_RECIPES,
];

export function getIngredientHaveCount(state: HotbarState, ing: CraftingIngredient): number {
  if (ing.kind === 'any_wood') return state.getInventoryTotalWoodCount();
  if (ing.kind === 'any_plank') return state.getInventoryTotalPlankCount();
  return state.getInventoryItemCount(ing.kind);
}

export function getMaxCraftTimes(state: HotbarState, recipe: CraftingRecipe): number {
  let maxByMats = Infinity;
  for (const ing of recipe.ingredients) {
    if (ing.count <= 0) continue;
    const have = getIngredientHaveCount(state, ing);
    maxByMats = Math.min(maxByMats, Math.floor(have / ing.count));
  }
  if (!Number.isFinite(maxByMats) || maxByMats <= 0) return 0;

  const room = state.getAvailableRoom(recipe.outputItem, MAX_ITEM_STACK, true);
  const maxByRoom = Math.floor(room / Math.max(1, recipe.outputCount));
  return Math.max(0, Math.min(maxByMats, maxByRoom));
}

export function canCraftRecipe(state: HotbarState, recipe: CraftingRecipe, times = 1): boolean {
  if (!Number.isFinite(times) || times <= 0) return false;
  return getMaxCraftTimes(state, recipe) >= Math.floor(times);
}

export interface CraftResult {
  ok: boolean;
  craftedCount: number;
  touchedHotbar: number[];
  touchedBag: number[];
  reason?: string;
}

/** Atomically consumes ingredients (bag first, then hotbar) and adds crafted output into hotbar/bag. */
export function craftRecipe(state: HotbarState, recipe: CraftingRecipe, times = 1): CraftResult {
  const batches = Math.floor(times);
  if (!Number.isFinite(batches) || batches <= 0) {
    return { ok: false, craftedCount: 0, touchedHotbar: [], touchedBag: [], reason: 'Invalid quantity.' };
  }

  // Validate material availability
  for (const ing of recipe.ingredients) {
    const need = ing.count * batches;
    if (getIngredientHaveCount(state, ing) < need) {
      return {
        ok: false,
        craftedCount: 0,
        touchedHotbar: [],
        touchedBag: [],
        reason: `Need ${need} ${ing.label}.`,
      };
    }
  }

  // Validate space before consuming anything
  const totalOut = recipe.outputCount * batches;
  if (state.getAvailableRoom(recipe.outputItem, MAX_ITEM_STACK, true) < totalOut) {
    return {
      ok: false,
      craftedCount: 0,
      touchedHotbar: [],
      touchedBag: [],
      reason: 'Inventory is full.',
    };
  }

  const touchedHotbarSet = new Set<number>();
  const touchedBagSet = new Set<number>();

  for (const ing of recipe.ingredients) {
    const need = ing.count * batches;
    if (ing.kind === 'any_wood') {
      const res = state.consumeInventoryAnyWood(need);
      for (const i of res.touchedHotbar) touchedHotbarSet.add(i);
      for (const i of res.touchedBag) touchedBagSet.add(i);
    } else if (ing.kind === 'any_plank') {
      const res = state.consumeInventoryAnyPlank(need);
      for (const i of res.touchedHotbar) touchedHotbarSet.add(i);
      for (const i of res.touchedBag) touchedBagSet.add(i);
    } else {
      const res = state.consumeInventoryItem(ing.kind, need);
      for (const i of res.touchedHotbar) touchedHotbarSet.add(i);
      for (const i of res.touchedBag) touchedBagSet.add(i);
    }
  }

  const added = state.addItem(recipe.outputItem, totalOut, MAX_ITEM_STACK, true);
  for (const i of added.touchedSlots) touchedHotbarSet.add(i);
  for (const i of added.touchedBagSlots) touchedBagSet.add(i);

  return {
    ok: added.added === totalOut,
    craftedCount: added.added,
    touchedHotbar: Array.from(touchedHotbarSet),
    touchedBag: Array.from(touchedBagSet),
  };
}
