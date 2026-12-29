import { describe, expect, it } from 'vitest';
import {
  HotbarState,
  MAX_ITEM_STACK,
  MAX_WOOD_STACK,
} from '../world/hotbarState';
import {
  SPECIES_ACACIA,
  SPECIES_ALEPPO_PINE,
  SPECIES_ASPEN,
  SPECIES_BAOBAB,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_CORK_OAK,
  SPECIES_DATE_PALM,
  SPECIES_DEAD_TREE,
  SPECIES_DOUGLAS_FIR,
  SPECIES_DWARF_PINE,
  SPECIES_FAN_PALM,
  SPECIES_JUNGLE_PALM,
  SPECIES_MAPLE,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_OLD_OAK,
  SPECIES_OLIVE_TREE,
  SPECIES_PINE,
  SPECIES_RED_ALDER,
  SPECIES_WESTERN_REDCEDAR,
} from '../world/forestField';
import {
  WOOD_ITEM_IDS,
  resolveLogWoodItemId,
  resolveStumpWoodItemId,
  speciesToWoodItemId,
} from '../world/woodTypes';
import {
  CHOP_BAR_HIDE_DELAY_S,
  CHOP_COOLDOWN_S,
  CHOP_PROGRESS_RESET_S,
  CHOP_REACH_M,
  ChopProgressTracker,
  STONE_AXE_CHOP_COOLDOWN_S,
  STONE_AXE_WOOD_DAMAGE,
  computeFallDirectionXZ,
  computeLogDropCount,
  computeLogMaxHp,
  computeSaplingDropCount,
  computeSaplingMaxHp,
  computeStumpDropCount,
  computeStumpMaxHp,
  computeTreeDropCount,
  computeTreeFallDurationS,
  computeTreeMaxHp,
  evaluateTreeFallCurve,
  getChopCooldownForItem,
  getChopDamageForItem,
  makeLogKey,
  makeSaplingKey,
  makeStoneKey,
  makeStumpKey,
  makeTreeKey,
  raycastChoppableTarget,
} from '../world/woodChoppingState';

describe('Wood chopping scaling & physics math', () => {
  it('scales tree drops and durability with height and trunk thickness', () => {
    const thinShortDrops = computeTreeDropCount(4, 0.14);
    const mediumDrops = computeTreeDropCount(12, 0.30);
    const thickTallDrops = computeTreeDropCount(26, 0.62);

    expect(thinShortDrops).toBeLessThan(mediumDrops);
    expect(mediumDrops).toBeLessThan(thickTallDrops);
    expect(thinShortDrops).toBeGreaterThanOrEqual(2);
    expect(thickTallDrops).toBeLessThanOrEqual(14);

    const thinHp = computeTreeMaxHp(4, 0.14);
    const mediumHp = computeTreeMaxHp(12, 0.30);
    const thickHp = computeTreeMaxHp(26, 0.62);

    expect(thinHp).toBeLessThan(mediumHp);
    expect(mediumHp).toBeLessThan(thickHp);
    expect(thinHp).toBeGreaterThanOrEqual(3);
    expect(thickHp).toBeLessThanOrEqual(12);
  });

  it('scales fallen log and stump drops and durability sensibly', () => {
    expect(computeLogDropCount(1.2, 0.14)).toBeLessThan(computeLogDropCount(4.5, 0.36));
    expect(computeLogMaxHp(1.2, 0.14)).toBeLessThan(computeLogMaxHp(4.5, 0.36));
    expect(computeStumpDropCount(0.4, 0.2)).toBe(1);
    expect(computeStumpDropCount(1.2, 0.55)).toBe(1);
    expect(computeStumpDropCount(2.0, 0.9)).toBe(1);
    expect(computeStumpMaxHp(0.4, 0.2)).toBeLessThanOrEqual(computeStumpMaxHp(1.2, 0.55));
  });

  it('makes saplings easy to break in 1-2 hits and caps drops at 5 sticks max', () => {
    expect(computeSaplingMaxHp(1.4)).toBe(1);
    expect(computeSaplingMaxHp(2.6)).toBe(1);
    expect(computeSaplingMaxHp(3.2)).toBe(2);
    expect(computeSaplingMaxHp(6.0)).toBe(2);

    for (const h of [1.2, 1.9, 2.5, 3.2, 4.0, 5.5, 8.0]) {
      for (const k of ['sapling:0_0', 'sapling:12_34', 'sapling:-55_91', 'tree:42']) {
        const drops = computeSaplingDropCount(h, k);
        expect(drops).toBeGreaterThanOrEqual(1);
        expect(drops).toBeLessThanOrEqual(5);
      }
    }
  });

  it('evaluates smooth accelerating falling curve with tiny heavy settle bounce', () => {
    expect(evaluateTreeFallCurve(0)).toBe(0);
    expect(evaluateTreeFallCurve(0.43)).toBeLessThan(0.3); // starts slow then accelerates
    expect(evaluateTreeFallCurve(0.86)).toBeCloseTo(1.0, 5); // ground impact
    expect(evaluateTreeFallCurve(0.93)).toBeLessThan(1.0); // slight damped rebound
    expect(evaluateTreeFallCurve(0.93)).toBeGreaterThan(0.96);
    expect(evaluateTreeFallCurve(1)).toBeCloseTo(1.0, 5);

    expect(computeTreeFallDurationS(4)).toBeLessThan(computeTreeFallDurationS(24));
  });

  it('computes deterministic unit fall direction generally away from the player', () => {
    const dir = computeFallDirectionXZ(10, 0, 7, 0, 42);
    expect(Math.hypot(dir.dx, dir.dz)).toBeCloseTo(1.0, 5);
    expect(dir.dx).toBeGreaterThan(0.9); // falls roughly +X away from player at x=7
  });
});

describe('Choppable target raycasting', () => {
  it('hits nearest tree trunk, fallen log, or stump within reach and respects reach limit', () => {
    const trees = [
      { id: 101, x: 0, baseY: 0, z: -2.4, heightM: 12, radiusM: 0.3 },
    ];
    const logs = [
      { key: makeLogKey(0, -1.8), ax: -1, ay: 0.2, az: -1.8, bx: 1, by: 0.2, bz: -1.8, radius: 0.2, lengthM: 2.0 },
    ];
    const stumps = [
      { key: makeStumpKey(0, -1.4), x: 0, baseY: 0, z: -1.4, heightM: 0.7, radiusM: 0.28 },
    ];

    // Aim straight ahead at chest height -> hits tree
    const treeHit = raycastChoppableTarget(0, 1.5, 0, 0, 0, -1, trees, logs, stumps, CHOP_REACH_M);
    expect(treeHit?.kind).toBe('tree');
    expect(treeHit?.key).toBe(makeTreeKey(101));

    // Aim down slightly at log
    const logHit = raycastChoppableTarget(0, 1.5, 0, 0, -0.58, -0.81, trees, logs, [], CHOP_REACH_M);
    expect(logHit?.kind).toBe('log');

    // Aim steeper down at stump
    const stumpHit = raycastChoppableTarget(0, 1.5, 0, 0, -0.64, -0.77, trees, [], stumps, CHOP_REACH_M);
    expect(stumpHit?.kind).toBe('stump');

    // Out of reach -> null
    const farHit = raycastChoppableTarget(0, 1.5, 5, 0, 0, -1, trees, logs, stumps, CHOP_REACH_M);
    expect(farHit).toBeNull();

    // Breakable ground stone within reach -> 1 hit breaks immediately with 1 drop and no progress bar
    const stones = [
      { key: makeStoneKey(0, -1.6), x: 0, baseY: 0, z: -1.6, radiusM: 0.34, heightM: 0.45 },
    ];
    const stoneHit = raycastChoppableTarget(0, 1.5, 0, 0, -0.68, -0.73, [], [], [], CHOP_REACH_M, stones);
    expect(stoneHit?.kind).toBe('stone');
    expect(stoneHit?.key).toBe(makeStoneKey(0, -1.6));
    const tracker = new ChopProgressTracker();
    const stoneRes = tracker.applyHit(stoneHit!, 2.0);
    expect(stoneRes.maxHp).toBe(1);
    expect(stoneRes.broken).toBe(true);
    expect(stoneRes.dropCount).toBe(1);
    expect(tracker.getActiveProgress(2.0)).toBeNull();

    // Procedural sapling within reach -> breaks in 1-2 hits with 1..5 sticks
    const saplings = [
      { key: makeSaplingKey(0, -1.9), x: 0, baseY: 0, z: -1.9, radiusM: 0.18, heightM: 3.1 },
    ];
    const saplingHit = raycastChoppableTarget(0, 1.5, 0, 0, 0, -1, [], [], [], CHOP_REACH_M, [], saplings);
    expect(saplingHit?.kind).toBe('sapling');
    expect(saplingHit?.key).toBe(makeSaplingKey(0, -1.9));
    const saplingRes1 = tracker.applyHit(saplingHit!, 4.0);
    expect(saplingRes1.maxHp).toBe(2);
    expect(saplingRes1.broken).toBe(false);
    const saplingRes2 = tracker.applyHit(saplingHit!, 5.0);
    expect(saplingRes2.broken).toBe(true);
    expect(saplingRes2.dropCount).toBeGreaterThanOrEqual(1);
    expect(saplingRes2.dropCount).toBeLessThanOrEqual(5);

    // Baked sapling tree tagged with isSapling -> also resolves as kind: 'sapling'
    const bakedSaplingHit = raycastChoppableTarget(
      0, 1.5, 0, 0, 0, -1,
      [{ id: 303, x: 0, baseY: 0, z: -2.1, heightM: 2.3, radiusM: 0.12, isSapling: true }],
      [],
      [],
      CHOP_REACH_M,
    );
    expect(bakedSaplingHit?.kind).toBe('sapling');
    expect(bakedSaplingHit?.treeId).toBe(303);
    const bakedSaplingRes = tracker.applyHit(bakedSaplingHit!, 7.0);
    expect(bakedSaplingRes.maxHp).toBe(1);
    expect(bakedSaplingRes.broken).toBe(true);
    expect(bakedSaplingRes.dropCount).toBeLessThanOrEqual(5);
  });
});

describe('ChopProgressTracker lifecycle', () => {
  it('enforces cooldown, tracks hit progress until break, hides bar after delay, and resets stale targets', () => {
    const tracker = new ChopProgressTracker();
    const target = raycastChoppableTarget(
      0, 1.5, 0, 0, 0, -1,
      [{ id: 7, x: 0, baseY: 0, z: -2.0, heightM: 4, radiusM: 0.14 }],
      [],
      [],
    )!;
    expect(target).not.toBeNull();

    // Verify noticeably slower bare-hand cooldown vs fast Stone Axe upgrade
    expect(CHOP_COOLDOWN_S).toBeGreaterThanOrEqual(0.85);
    expect(STONE_AXE_CHOP_COOLDOWN_S).toBeLessThan(CHOP_COOLDOWN_S * 0.55);
    expect(STONE_AXE_WOOD_DAMAGE).toBeGreaterThanOrEqual(2);
    expect(getChopCooldownForItem('stone_axe', 'tree')).toBe(STONE_AXE_CHOP_COOLDOWN_S);
    expect(getChopCooldownForItem(null, 'tree')).toBe(CHOP_COOLDOWN_S);
    expect(getChopDamageForItem('stone_axe', 'tree')).toBe(STONE_AXE_WOOD_DAMAGE);
    expect(getChopDamageForItem(null, 'tree')).toBe(1);

    const first = tracker.applyHit(target, 1.0);
    expect(first.broken).toBe(false);
    expect(first.progressRatio).toBeGreaterThan(0);
    expect(tracker.canSwing(1.0 + CHOP_COOLDOWN_S * 0.5)).toBe(false);
    expect(tracker.canSwing(1.0 + CHOP_COOLDOWN_S + 0.01)).toBe(true);
    expect(tracker.canSwing(1.0 + STONE_AXE_CHOP_COOLDOWN_S + 0.01, STONE_AXE_CHOP_COOLDOWN_S)).toBe(true);

    expect(tracker.getActiveProgress(1.5)).not.toBeNull();
    expect(tracker.getActiveProgress(1.0 + CHOP_BAR_HIDE_DELAY_S + 0.1)).toBeNull();

    // After stale reset, hitting again starts from full HP
    tracker.pruneStale(1.0 + CHOP_PROGRESS_RESET_S + 1.0);
    const fresh = tracker.applyHit(target, 20.0);
    expect(fresh.hp).toBe(first.maxHp - 1);

    // Hit until broken
    let res = fresh;
    let t = 20.0 + CHOP_COOLDOWN_S + 0.01;
    while (!res.broken) {
      res = tracker.applyHit(target, t);
      t += CHOP_COOLDOWN_S + 0.01;
    }
    expect(res.dropCount).toBe(computeTreeDropCount(4, 0.14));
    expect(tracker.getActiveProgress(t)).toBeNull();
  });
});

describe('Grouped wood family mappings', () => {
  it('maps tree species into Oak, Spruce/Pine, and Birch wood items and resolves logs & stumps', () => {
    expect(WOOD_ITEM_IDS).toEqual(['wood_pine', 'wood_oak', 'wood_birch']);

    // Pale/white/light bark registers as birch
    expect(speciesToWoodItemId(SPECIES_BIRCH)).toBe('wood_birch');
    expect(speciesToWoodItemId(SPECIES_ASPEN)).toBe('wood_birch');
    expect(speciesToWoodItemId(SPECIES_BEECH)).toBe('wood_birch');
    expect(speciesToWoodItemId(SPECIES_RED_ALDER)).toBe('wood_birch');
    expect(speciesToWoodItemId(SPECIES_OLIVE_TREE)).toBe('wood_birch');
    expect(speciesToWoodItemId(SPECIES_ALEPPO_PINE)).toBe('wood_birch');
    expect(speciesToWoodItemId(SPECIES_BAOBAB)).toBe('wood_birch');

    // Spruce/pine/conifer species register as spruce/pine
    expect(speciesToWoodItemId(SPECIES_PINE)).toBe('wood_pine');
    expect(speciesToWoodItemId(SPECIES_DWARF_PINE)).toBe('wood_pine');
    expect(speciesToWoodItemId(SPECIES_DOUGLAS_FIR)).toBe('wood_pine');
    expect(speciesToWoodItemId(SPECIES_WESTERN_REDCEDAR)).toBe('wood_pine');
    expect(speciesToWoodItemId(SPECIES_CONIFER)).toBe('wood_pine');
    expect(speciesToWoodItemId(SPECIES_MTN_SPRUCE_FULL)).toBe('wood_pine');
    expect(speciesToWoodItemId(SPECIES_MTN_FIR)).toBe('wood_pine');
    expect(speciesToWoodItemId(SPECIES_MTN_DEAD_CONIFER)).toBe('wood_pine');

    // Oak, broadleaf, and remaining variants register as oak
    expect(speciesToWoodItemId(SPECIES_OLD_OAK)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_BROADLEAF)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_MAPLE)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_ACACIA)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_DATE_PALM)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_FAN_PALM)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_JUNGLE_PALM)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_CORK_OAK)).toBe('wood_oak');
    expect(speciesToWoodItemId(SPECIES_DEAD_TREE)).toBe('wood_oak');

    // Fallen logs & stumps
    expect(resolveLogWoodItemId(true, SPECIES_PINE)).toBe('wood_oak');
    expect(resolveLogWoodItemId(false, SPECIES_BIRCH)).toBe('wood_birch');
    expect(resolveLogWoodItemId(false, SPECIES_BEECH)).toBe('wood_birch');
    expect(resolveStumpWoodItemId(true, SPECIES_OLD_OAK)).toBe('wood_oak');
    expect(resolveStumpWoodItemId(false, SPECIES_PINE)).toBe('wood_pine');
    expect(resolveStumpWoodItemId(false, SPECIES_BEECH)).toBe('wood_birch');
  });
});

describe('HotbarState 100-item stacking & overflow across slots 1-9', () => {
  it('stacks different wood types independently to 100, reports held wood, and migrates legacy wood snapshots', () => {
    const hb = new HotbarState(0);
    expect(MAX_ITEM_STACK).toBe(100);
    expect(MAX_WOOD_STACK).toBe(100);

    // Slot 0 has 16 torches -> not holding wood
    expect(hb.getHeldWoodItem()).toBeNull();

    // Oak goes into first free slot (index 1)
    const r1 = hb.addItem('wood_oak', 12);
    expect(r1.added).toBe(12);
    expect(r1.touchedSlots).toEqual([1]);
    expect(hb.slots[1].item).toBe('wood_oak');
    expect(hb.slots[1].count).toBe(12);

    // Overflow oak across slot 1 (cap 100) into slot 2
    const r2 = hb.addItem('wood_oak', 95);
    expect(r2.added).toBe(95);
    expect(r2.touchedSlots).toEqual([1, 2]);
    expect(hb.slots[1].count).toBe(100);
    expect(hb.slots[2].item).toBe('wood_oak');
    expect(hb.slots[2].count).toBe(7);
    expect(hb.getItemCount('wood_oak')).toBe(107);

    // Different wood type (pine) occupies a separate free slot (index 3)
    const rPine = hb.addItem('wood_pine', 18);
    expect(rPine.added).toBe(18);
    expect(rPine.touchedSlots).toEqual([3]);
    expect(hb.slots[3].item).toBe('wood_pine');
    expect(hb.slots[3].count).toBe(18);
    expect(hb.getTotalWoodCount()).toBe(125);

    // Selecting slot 3 reports held wood_pine; selecting slot 1 reports wood_oak
    hb.selectSlot(3);
    expect(hb.getHeldWoodItem()).toBe('wood_pine');
    hb.selectSlot(1);
    expect(hb.getHeldWoodItem()).toBe('wood_oak');

    // Snapshot round-trip preserves exact slots & wood types
    const snap = hb.getSlotsSnapshot();
    const hb2 = new HotbarState(0);
    hb2.loadSlotsSnapshot(snap);
    expect(hb2.getTorchCount()).toBe(16);
    expect(hb2.slots[1].item).toBe('wood_oak');
    expect(hb2.slots[1].count).toBe(100);
    expect(hb2.slots[2].item).toBe('wood_oak');
    expect(hb2.slots[2].count).toBe(7);
    expect(hb2.slots[3].item).toBe('wood_pine');
    expect(hb2.slots[3].count).toBe(18);

    // Legacy wood, plank, and floor snapshots migrate cleanly to Oak or Birch
    const hbLegacy = new HotbarState(0);
    hbLegacy.loadSlotsSnapshot([
      { index: 0, item: 'torch', count: 10 },
      { index: 1, item: 'wood', count: 23 },
      { index: 2, item: 'wood_grey', count: 5 },
      { index: 3, item: 'wood_palm', count: 4 },
      { index: 4, item: 'wood_savanna', count: 3 },
      { index: 5, item: 'wood_dead', count: 2 },
      { index: 6, item: 'plank_grey', count: 6 },
      { index: 7, item: 'plank_palm', count: 7 },
      { index: 8, item: 'floor_savanna', count: 8 },
    ] as Parameters<HotbarState['loadSlotsSnapshot']>[0]);
    expect(hbLegacy.slots[1].item).toBe('wood_oak');
    expect(hbLegacy.slots[1].count).toBe(23);
    expect(hbLegacy.slots[2].item).toBe('wood_birch');
    expect(hbLegacy.slots[2].count).toBe(5);
    expect(hbLegacy.slots[3].item).toBe('wood_oak');
    expect(hbLegacy.slots[4].item).toBe('wood_oak');
    expect(hbLegacy.slots[5].item).toBe('wood_oak');
    expect(hbLegacy.slots[6].item).toBe('plank_birch');
    expect(hbLegacy.slots[7].item).toBe('plank_oak');
    expect(hbLegacy.slots[8].item).toBe('floor_oak');

    // Stone stacks independently up to 100 and reports via getHeldHandItem()
    const rStone = hb.addItem('stone', 5);
    expect(rStone.added).toBe(5);
    expect(rStone.touchedSlots).toEqual([4]);
    hb.selectSlot(4);
    expect(hb.getHeldWoodItem()).toBeNull();
    expect(hb.getHeldHandItem()).toBe('stone');

    // Slots 0..4 hold torch(16), oak(100), oak(7), pine(18), stone(5) -> 4 empty slots (5..8) hold 400 birch
    const fill = hb.addItem('wood_birch', 1000);
    expect(fill.added).toBe(400);
    expect(hb.getTotalWoodCount()).toBe(525);
    expect(hb.addItem('wood_birch', 1).added).toBe(0);
    // Oak can still top off its own partial slot 2 (93 remaining)
    expect(hb.addItem('wood_oak', 200).added).toBe(93);
    // Stone snapshot round-trips cleanly
    const stoneSnap = hb.getSlotsSnapshot();
    const hbStone = new HotbarState(0);
    hbStone.loadSlotsSnapshot(stoneSnap);
    expect(hbStone.getItemCount('stone')).toBe(5);
  });
});
