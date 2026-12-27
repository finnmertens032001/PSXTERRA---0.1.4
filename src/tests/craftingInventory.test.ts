import { describe, expect, it } from 'vitest';
import {
  CRAFTING_RECIPES,
  canCraftRecipe,
  craftRecipe,
  getMaxCraftTimes,
} from '../world/craftingState';
import { BAG_SLOT_COUNT, HotbarState, MAX_ITEM_STACK } from '../world/hotbarState';
import {
  PLANK_ITEM_IDS,
  PLANK_TO_FLOOR_ID,
  WOOD_ITEM_IDS,
  WOOD_TO_PLANK_ID,
} from '../world/woodTypes';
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

describe('Crafting recipes (exact user list only)', () => {
  it('contains 3 plank recipes, 1 stick recipe, 3 wooden floor recipes, and 3 stone tool recipes', () => {
    expect(CRAFTING_RECIPES.length).toBe(10);
    expect(CRAFTING_RECIPES.some((r) => r.outputItem === 'torch')).toBe(false);
    expect(CRAFTING_RECIPES.filter((r) => r.category === 'plank').length).toBe(3);
    expect(CRAFTING_RECIPES.filter((r) => r.category === 'stick').length).toBe(1);
    expect(CRAFTING_RECIPES.filter((r) => r.category === 'floor').length).toBe(3);
    expect(CRAFTING_RECIPES.filter((r) => r.category === 'tool').length).toBe(3);
  });

  it('crafts 1 wood into 5 matching planks for every tree color', () => {
    for (const woodId of WOOD_ITEM_IDS) {
      const plankId = WOOD_TO_PLANK_ID[woodId];
      const recipe = CRAFTING_RECIPES.find((r) => r.outputItem === plankId)!;
      expect(recipe).toBeDefined();
      expect(recipe.outputCount).toBe(5);
      expect(recipe.ingredients).toEqual([{ kind: woodId, label: expect.any(String), count: 1 }]);

      const state = new HotbarState(0, 0);
      state.addItem(woodId, 2);
      expect(getMaxCraftTimes(state, recipe)).toBe(2);
      const res = craftRecipe(state, recipe, 1);
      expect(res.ok).toBe(true);
      expect(res.craftedCount).toBe(5);
      expect(state.getInventoryItemCount(woodId)).toBe(1);
      expect(state.getInventoryItemCount(plankId)).toBe(5);
    }
  });

  it('crafts 1 any plank into 5 sticks, consuming backpack first', () => {
    const stickRecipe = CRAFTING_RECIPES.find((r) => r.outputItem === 'stick')!;
    expect(stickRecipe.outputCount).toBe(5);

    const state = new HotbarState(0, 0);
    state.addItem('plank_pine', 1);
    state.bagSlots[0] = { index: 0, item: 'plank_birch', label: 'Birch Plank', count: 2, maxCount: 100 };

    expect(canCraftRecipe(state, stickRecipe)).toBe(true);
    expect(getMaxCraftTimes(state, stickRecipe)).toBe(3);

    const res = craftRecipe(state, stickRecipe, 1);
    expect(res.ok).toBe(true);
    expect(res.craftedCount).toBe(5);
    expect(state.getInventoryItemCount('stick')).toBe(5);
    // Backpack plank consumed first
    expect(state.bagSlots[0].count).toBe(1);
    expect(state.slots[1].count).toBe(1);
  });

  it('crafts 3 matching planks into 1 wooden floor for every tree color', () => {
    for (const plankId of PLANK_ITEM_IDS) {
      const floorId = PLANK_TO_FLOOR_ID[plankId];
      const recipe = CRAFTING_RECIPES.find((r) => r.outputItem === floorId)!;
      expect(recipe).toBeDefined();
      expect(recipe.outputCount).toBe(1);
      expect(recipe.ingredients).toEqual([{ kind: plankId, label: expect.any(String), count: 3 }]);

      const state = new HotbarState(0, 0);
      state.addItem(plankId, 5);
      expect(getMaxCraftTimes(state, recipe)).toBe(1);

      const res = craftRecipe(state, recipe, 1);
      expect(res.ok).toBe(true);
      expect(res.craftedCount).toBe(1);
      expect(state.getInventoryItemCount(plankId)).toBe(2);
      expect(state.getInventoryItemCount(floorId)).toBe(1);
      expect(canCraftRecipe(state, recipe)).toBe(false);
    }
  });

  it('crafts stone sword (1 stick + 2 stones), stone axe (1 stick + 3 stones), and stone pickaxe (1 stick + 3 stones)', () => {
    const specs = [
      { id: 'stone_sword' as const, stones: 2 },
      { id: 'stone_axe' as const, stones: 3 },
      { id: 'stone_pickaxe' as const, stones: 3 },
    ];

    for (const spec of specs) {
      const recipe = CRAFTING_RECIPES.find((r) => r.outputItem === spec.id)!;
      expect(recipe).toBeDefined();
      expect(recipe.category).toBe('tool');
      expect(recipe.outputCount).toBe(1);
      expect(recipe.ingredients).toEqual([
        { kind: 'stick', label: 'Stick', count: 1 },
        { kind: 'stone', label: 'Stone', count: spec.stones },
      ]);

      const state = new HotbarState(0, 0);
      state.addItem('stick', 1);
      state.addItem('stone', spec.stones - 1);
      expect(canCraftRecipe(state, recipe)).toBe(false);

      state.addItem('stone', 1);
      expect(canCraftRecipe(state, recipe)).toBe(true);
      const res = craftRecipe(state, recipe, 1);
      expect(res.ok).toBe(true);
      expect(res.craftedCount).toBe(1);
      expect(state.getInventoryItemCount('stick')).toBe(0);
      expect(state.getInventoryItemCount('stone')).toBe(0);
      expect(state.getInventoryItemCount(spec.id)).toBe(1);

      // Snapshot round-trip preserves stone tool
      const snap = state.getSlotsSnapshot();
      const loaded = new HotbarState(0, 0);
      loaded.loadSlotsSnapshot(snap);
      expect(loaded.getInventoryItemCount(spec.id)).toBe(1);
    }
  });
});
