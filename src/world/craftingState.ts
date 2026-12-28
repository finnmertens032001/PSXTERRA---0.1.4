/**
 * Pure crafting recipe catalog & transaction helpers.
 * Currently exposes ONLY the Campfire Kit recipe (4 Sticks + 4 Stones).
 * All underlying item definitions remain intact in hotbarState/woodTypes/stoneTools.
 * ZERO Three.js or DOM imports so it is directly unit-testable.
 */

import { MAX_ITEM_STACK, type HotbarItemId, type HotbarState } from './hotbarState';

export type IngredientKind = HotbarItemId | 'any_wood' | 'any_plank';
export type RecipeCategory = 'plank' | 'stick' | 'floor' | 'tool' | 'camp';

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

const CAMPFIRE_RECIPE: CraftingRecipe = {
  id: 'craft_campfire',
  category: 'camp',
  title: 'Campfire Kit',
  outputItem: 'campfire',
  outputCount: 1,
  ingredients: [
    { kind: 'stick', label: 'Stick', count: 4 },
    { kind: 'stone', label: 'Stone', count: 4 },
  ],
};

export const CRAFTING_RECIPES: ReadonlyArray<CraftingRecipe> = [CAMPFIRE_RECIPE];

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
