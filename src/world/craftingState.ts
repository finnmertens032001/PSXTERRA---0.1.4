/**
 * Pure crafting recipe catalog & transaction helpers.
 * Uses only real playable items (torch, any wood type, stone).
 * ZERO Three.js or DOM imports so it is directly unit-testable.
 */

import { MAX_ITEM_STACK, type HotbarItemId, type HotbarState } from './hotbarState';

export type IngredientKind = HotbarItemId | 'any_wood';

export interface CraftingIngredient {
  kind: IngredientKind;
  label: string;
  count: number;
}

export interface CraftingRecipe {
  id: string;
  title: string;
  subtitle: string;
  outputItem: HotbarItemId;
  outputCount: number;
  ingredients: ReadonlyArray<CraftingIngredient>;
}

export const CRAFTING_RECIPES: ReadonlyArray<CraftingRecipe> = [
  {
    id: 'torch_bundle',
    title: 'Torch',
    subtitle: 'Efficient struck-stone torch for long night walks.',
    outputItem: 'torch',
    outputCount: 4,
    ingredients: [
      { kind: 'any_wood', label: 'Any Wood', count: 1 },
      { kind: 'stone', label: 'Stone', count: 1 },
    ],
  },
  {
    id: 'torch_quick',
    title: 'Camp Torch',
    subtitle: 'Simple wood-only torch when stone is scarce.',
    outputItem: 'torch',
    outputCount: 2,
    ingredients: [
      { kind: 'any_wood', label: 'Any Wood', count: 3 },
    ],
  },
  {
    id: 'torch_pack',
    title: 'Torch Pack',
    subtitle: 'Batch craft sixteen torches for deep forest treks.',
    outputItem: 'torch',
    outputCount: 16,
    ingredients: [
      { kind: 'any_wood', label: 'Any Wood', count: 4 },
      { kind: 'stone', label: 'Stone', count: 4 },
    ],
  },
];

export function getIngredientHaveCount(state: HotbarState, ing: CraftingIngredient): number {
  if (ing.kind === 'any_wood') return state.getInventoryTotalWoodCount();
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
