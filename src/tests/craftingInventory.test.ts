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
  it('overflows past hotbar 1–9 into the 27-slot backpack when includeBag=true', () => {
    const state = new HotbarState(0, 16);
    // Fill remaining 8 hotbar slots with 800 oak + 150 spilling into bag (2 bag slots)
    const res = state.addItem('wood_oak', 950, MAX_ITEM_STACK, true);
    expect(res.added).toBe(950);
    expect(state.getItemCount('wood_oak')).toBe(800);
    expect(state.getInventoryItemCount('wood_oak')).toBe(950);
    expect(state.bagSlots.length).toBe(BAG_SLOT_COUNT);
    expect(state.bagSlots[0].item).toBe('wood_oak');
    expect(state.bagSlots[0].count).toBe(100);
    expect(state.bagSlots[1].item).toBe('wood_oak');
    expect(state.bagSlots[1].count).toBe(50);

    // Snapshot round-trip preserves backpack items cleanly
    const bagSnap = state.getBagSnapshot();
    const loaded = new HotbarState(0, 16);
    loaded.loadBagSnapshot(bagSnap);
    expect(loaded.bagSlots[0].item).toBe('wood_oak');
    expect(loaded.bagSlots[0].count).toBe(100);
    expect(loaded.bagSlots[1].item).toBe('wood_oak');
    expect(loaded.bagSlots[1].count).toBe(50);
  });

  it('moves, merges partial stacks up to 100, and swaps different items between bag and hotbar', () => {
    const state = new HotbarState(0, 16);
    state.addItem('wood_birch', 60); // hotbar slot 1
    state.bagSlots[0] = { index: 0, item: 'wood_birch', label: 'Birch Wood', count: 70, maxCount: 100 };
    state.bagSlots[1] = { index: 1, item: 'stone', label: 'Stone', count: 12, maxCount: 100 };

    // Merge birch from bag[0] into hotbar[1]: 60 + 40 = 100, 30 left in bag[0]
    expect(state.moveOrSwapSlot({ section: 'bag', index: 0 }, { section: 'hotbar', index: 1 })).toBe(true);
    expect(state.slots[1].count).toBe(100);
    expect(state.bagSlots[0].count).toBe(30);

    // Swap stone (bag[1]) with full birch (hotbar[1])
    expect(state.moveOrSwapSlot({ section: 'bag', index: 1 }, { section: 'hotbar', index: 1 })).toBe(true);
    expect(state.slots[1].item).toBe('stone');
    expect(state.slots[1].count).toBe(12);
    expect(state.bagSlots[1].item).toBe('wood_birch');
    expect(state.bagSlots[1].count).toBe(100);

    // Move stone to empty hotbar[2]
    expect(state.moveOrSwapSlot({ section: 'hotbar', index: 1 }, { section: 'hotbar', index: 2 })).toBe(true);
    expect(state.slots[1].item).toBeNull();
    expect(state.slots[2].item).toBe('stone');
    expect(state.slots[2].count).toBe(12);
  });
});

describe('Crafting recipes & atomic consumption', () => {
  const torchBundle = CRAFTING_RECIPES.find((r) => r.id === 'torch_bundle')!;
  const torchQuick = CRAFTING_RECIPES.find((r) => r.id === 'torch_quick')!;

  it('crafts torches using any wood type + stone, consuming backpack slots first', () => {
    const state = new HotbarState(0, 10);
    state.addItem('wood_pine', 2); // hotbar slot 1
    state.addItem('stone', 1); // hotbar slot 2
    state.bagSlots[0] = { index: 0, item: 'wood_birch', label: 'Birch Wood', count: 3, maxCount: 100 };
    state.bagSlots[1] = { index: 1, item: 'stone', label: 'Stone', count: 2, maxCount: 100 };

    expect(canCraftRecipe(state, torchBundle)).toBe(true);
    expect(getMaxCraftTimes(state, torchBundle)).toBe(3);

    const res = craftRecipe(state, torchBundle, 1);
    expect(res.ok).toBe(true);
    expect(res.craftedCount).toBe(4);
    expect(state.getTorchCount()).toBe(14);
    // Backpack consumed first, leaving hotbar untouched
    expect(state.bagSlots[0].count).toBe(2);
    expect(state.bagSlots[1].count).toBe(1);
    expect(state.slots[1].count).toBe(2);
    expect(state.slots[2].count).toBe(1);
  });

  it('supports wood-only Camp Torch when stone is unavailable and rejects impossible crafts', () => {
    const state = new HotbarState(0, 0);
    state.addItem('wood_grey', 5);

    expect(canCraftRecipe(state, torchBundle)).toBe(false);
    expect(craftRecipe(state, torchBundle, 1).ok).toBe(false);
    expect(state.getInventoryTotalWoodCount()).toBe(5);

    expect(canCraftRecipe(state, torchQuick)).toBe(true);
    expect(getMaxCraftTimes(state, torchQuick)).toBe(1);

    const res = craftRecipe(state, torchQuick, 1);
    expect(res.ok).toBe(true);
    expect(res.craftedCount).toBe(2);
    expect(state.getTorchCount()).toBe(2);
    expect(state.getInventoryTotalWoodCount()).toBe(2);
  });
});
