import { describe, expect, it } from 'vitest';
import {
  CRAFTING_RECIPES,
  canCraftRecipe,
  craftRecipe,
  getMaxCraftTimes,
} from '../world/craftingState';
import { BAG_SLOT_COUNT, HotbarState, MAX_ITEM_STACK } from '../world/hotbarState';
import { getCurrentUiTheme, loadUiTheme } from '../ui/theme';

describe('Dark Glass default theme', () => {
  it('defaults to dark when no document/storage override is set', () => {
    expect(loadUiTheme()).toBe('dark');
    expect(getCurrentUiTheme()).toBe('dark');
  });
});

describe('Backpack inventory & slot transfers', () => {
  it('overflows past hotbar 1–9 into the 27-slot backpack and persists planks, sticks, and floors', () => {
    const state = new HotbarState(0, 16);
    const res = state.addItem('wood_oak', 950, MAX_ITEM_STACK, true);
    expect(res.added).toBe(950);
    expect(state.getItemCount('wood_oak')).toBe(800);
    expect(state.getInventoryItemCount('wood_oak')).toBe(950);
    expect(state.bagSlots.length).toBe(BAG_SLOT_COUNT);

    state.bagSlots[2] = { index: 2, item: 'plank_birch', label: 'Birch Plank', count: 15, maxCount: 100 };
    state.bagSlots[3] = { index: 3, item: 'stick', label: 'Stick', count: 25, maxCount: 100 };
    state.bagSlots[4] = { index: 4, item: 'floor_birch', label: 'Birch Floor', count: 4, maxCount: 100 };

    const bagSnap = state.getBagSnapshot();
    const loaded = new HotbarState(0, 16);
    loaded.loadBagSnapshot(bagSnap);
    expect(loaded.bagSlots[2].item).toBe('plank_birch');
    expect(loaded.bagSlots[2].count).toBe(15);
    expect(loaded.bagSlots[3].item).toBe('stick');
    expect(loaded.bagSlots[3].count).toBe(25);
    expect(loaded.bagSlots[4].item).toBe('floor_birch');
    expect(loaded.bagSlots[4].count).toBe(4);
  });

  it('moves, merges partial stacks up to 100, and swaps different items between bag and hotbar', () => {
    const state = new HotbarState(0, 16);
    state.addItem('plank_oak', 60); // hotbar slot 1
    state.bagSlots[0] = { index: 0, item: 'plank_oak', label: 'Oak Plank', count: 70, maxCount: 100 };
    state.bagSlots[1] = { index: 1, item: 'stick', label: 'Stick', count: 12, maxCount: 100 };

    expect(state.moveOrSwapSlot({ section: 'bag', index: 0 }, { section: 'hotbar', index: 1 })).toBe(true);
    expect(state.slots[1].count).toBe(100);
    expect(state.bagSlots[0].count).toBe(30);

    expect(state.moveOrSwapSlot({ section: 'bag', index: 1 }, { section: 'hotbar', index: 1 })).toBe(true);
    expect(state.slots[1].item).toBe('stick');
    expect(state.slots[1].count).toBe(12);
    expect(state.bagSlots[1].item).toBe('plank_oak');
    expect(state.bagSlots[1].count).toBe(100);
  });
});

describe('Crafting recipes (simplified to Campfire Kit only)', () => {
  it('exposes ONLY the Campfire Kit recipe (4 Sticks + 4 Stones)', () => {
    expect(CRAFTING_RECIPES.length).toBe(1);
    const recipe = CRAFTING_RECIPES[0];
    expect(recipe.id).toBe('craft_campfire');
    expect(recipe.title).toBe('Campfire Kit');
    expect(recipe.category).toBe('camp');
    expect(recipe.outputItem).toBe('campfire');
    expect(recipe.outputCount).toBe(1);
    expect(recipe.ingredients).toEqual([
      { kind: 'stick', label: 'Stick', count: 4 },
      { kind: 'stone', label: 'Stone', count: 4 },
    ]);
    expect(CRAFTING_RECIPES.some((r) => r.outputItem === 'stick')).toBe(false);
    expect(CRAFTING_RECIPES.some((r) => r.category === 'plank')).toBe(false);
    expect(CRAFTING_RECIPES.some((r) => r.category === 'floor')).toBe(false);
    expect(CRAFTING_RECIPES.some((r) => r.category === 'tool')).toBe(false);
  });

  it('crafts Campfire Kit consuming sticks and stones across backpack and hotbar', () => {
    const recipe = CRAFTING_RECIPES[0];
    const state = new HotbarState(0, 0);
    state.addItem('stick', 2);
    state.bagSlots[0] = { index: 0, item: 'stick', label: 'Stick', count: 6, maxCount: 100 };
    state.addItem('stone', 8);

    expect(canCraftRecipe(state, recipe)).toBe(true);
    expect(getMaxCraftTimes(state, recipe)).toBe(2);

    const res = craftRecipe(state, recipe, 1);
    expect(res.ok).toBe(true);
    expect(res.craftedCount).toBe(1);
    expect(state.getInventoryItemCount('campfire')).toBe(1);
    expect(state.getInventoryItemCount('stick')).toBe(4);
    expect(state.getInventoryItemCount('stone')).toBe(4);
    // Backpack sticks consumed first
    expect(state.bagSlots[0].count).toBe(2);
  });

  it('retains existing stone tool, plank, floor, and stick item snapshot persistence', () => {
    const state = new HotbarState(0, 0);
    state.addItem('stone_axe', 1);
    state.addItem('floor_oak', 2);
    state.addItem('plank_pine', 3);
    state.addItem('stick', 5);
    const snap = state.getSlotsSnapshot();
    const loaded = new HotbarState(0, 0);
    loaded.loadSlotsSnapshot(snap);
    expect(loaded.getInventoryItemCount('stone_axe')).toBe(1);
    expect(loaded.getInventoryItemCount('floor_oak')).toBe(2);
    expect(loaded.getInventoryItemCount('plank_pine')).toBe(3);
    expect(loaded.getInventoryItemCount('stick')).toBe(5);
  });
});
