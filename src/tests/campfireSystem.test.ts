import { describe, expect, it } from 'vitest';
import {
  addFuelToCampfire,
  CAMPFIRE_DYING_WINDOW_S,
  CAMPFIRE_INITIAL_FUEL_S,
  CAMPFIRE_MAX_FUEL_S,
  CAMPFIRE_MAX_HP,
  CAMPFIRE_STICK_FUEL_S,
  CAMPFIRE_WOOD_FUEL_S,
  chooseCampfireFuelItem,
  computeCampfireBreakDrops,
  computeCampfireBurnFactor,
  computeCampfireLightFlicker,
  evaluateCampfireFlameLayer,
  evaluateCampfireFlameVertexOffset,
  evaluateCampfirePlacement,
  formatCampfireFuel,
  raycastPlacedCampfire,
  stepCampfireFuel,
  stepCampfireRotation,
} from '../world/campfireState';
import { CRAFTING_RECIPES, canCraftRecipe, craftRecipe } from '../world/craftingState';
import { HotbarState } from '../world/hotbarState';
import { sanitizePlacedCampfires, sanitizePlacedLogStools } from '../storage/mapStore';
import type { RaycastWorldQuery } from '../world/torchPlacement';
import {
  evaluateLogStoolPlacement,
  LOG_STOOL_MAX_HP,
  LOG_STOOL_VARIANT_COUNT,
  raycastPlacedLogStool,
  resolveLogStoolVariation,
} from '../world/logStoolState';
import {
  ChopProgressTracker,
  computeTargetMaxHp,
  computeTreeStickDropCount,
  getChopDamageForItem,
  type ChopTargetHit,
} from '../world/woodChoppingState';
import { computePackedStoneRingSectors } from '../world/campfireMesh';

function makeFlatQuery(overrides: Partial<RaycastWorldQuery> = {}): RaycastWorldQuery {
  return {
    mapHalfM: 50,
    heightAt: () => 0,
    normalAt: (_x, _z, out) => {
      out.x = 0;
      out.y = 1;
      out.z = 0;
      return true;
    },
    isWaterAt: () => false,
    trees: [],
    logs: [],
    stumps: [],
    rocks: [],
    ...overrides,
  };
}

describe('Campfire crafting & inventory', () => {
  it('crafts Campfire Kit from 4 Sticks + 4 Stones and persists hotbar snapshot', () => {
    const recipe = CRAFTING_RECIPES.find((r) => r.outputItem === 'campfire')!;
    expect(recipe).toBeDefined();
    expect(recipe.title).toBe('Campfire Kit');
    expect(recipe.category).toBe('camp');
    expect(recipe.outputCount).toBe(1);
    expect(recipe.ingredients).toEqual([
      { kind: 'stick', label: 'Stick', count: 4 },
      { kind: 'stone', label: 'Stone', count: 4 },
    ]);

    const state = new HotbarState(0, 0);
    state.addItem('stick', 4);
    state.addItem('stone', 3);
    expect(canCraftRecipe(state, recipe)).toBe(false);

    state.addItem('stone', 1);
    expect(canCraftRecipe(state, recipe)).toBe(true);
    const res = craftRecipe(state, recipe, 1);
    expect(res.ok).toBe(true);
    expect(res.craftedCount).toBe(1);
    expect(state.getInventoryItemCount('stick')).toBe(0);
    expect(state.getInventoryItemCount('stone')).toBe(0);
    expect(state.getInventoryItemCount('campfire')).toBe(1);

    // Hotbar snapshot round-trip
    const snap = state.getSlotsSnapshot();
    const loaded = new HotbarState(0, 0);
    loaded.loadSlotsSnapshot(snap);
    expect(loaded.getInventoryItemCount('campfire')).toBe(1);
  });

  it('tracks isCampfireHeld and getHeldHandItem cleanly', () => {
    const state = new HotbarState(1, 0);
    expect(state.isCampfireHeld()).toBe(false);
    state.addItem('campfire', 2);
    expect(state.isCampfireHeld()).toBe(true);
    expect(state.getHeldHandItem()).toBe('campfire');
    state.consumeInventoryItem('campfire', 2);
    expect(state.isCampfireHeld()).toBe(false);
    expect(state.getHeldHandItem()).toBeNull();
  });
});

describe('Campfire placement validation', () => {
  it('accepts flat dry ground and gentle slopes, steps rotation by 45 deg', () => {
    const q = makeFlatQuery();
    const ev = evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, q, []);
    expect(ev).not.toBeNull();
    expect(ev!.valid).toBe(true);
    expect(ev!.y).toBeCloseTo(0, 3);

    const rot = stepCampfireRotation(0, 1);
    expect(rot).toBeCloseTo(Math.PI / 4, 4);
  });

  it('rejects water, perimeter water, steep slopes, uneven ground, and map border', () => {
    const waterQ = makeFlatQuery({ isWaterAt: () => true });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, waterQ, [])?.reason).toBe('water');

    const edgeWaterQ = makeFlatQuery({ isWaterAt: (x) => x > 0.3 });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, edgeWaterQ, [])?.reason).toBe('water');

    const steepQ = makeFlatQuery({
      normalAt: (_x, _z, out) => {
        out.x = 0.7;
        out.y = 0.7;
        out.z = 0;
        return true;
      },
    });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, steepQ, [])?.reason).toBe('steep');

    const unevenQ = makeFlatQuery({
      heightAt: (x) => (x > 0.25 ? 0.55 : 0),
    });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, unevenQ, [])?.reason).toBe('uneven');

    const borderQ = makeFlatQuery({ mapHalfM: 2.2 });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, borderQ, [])?.reason).toBe('border');
  });

  it('rejects trees, fallen logs, stumps, rocks, and overlapping campfires', () => {
    const qBase = makeFlatQuery();
    const hit = evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, qBase, [])!;
    expect(hit.valid).toBe(true);

    const treeQ = makeFlatQuery({ trees: [{ id: 1, x: hit.x, z: hit.z, baseY: 0, heightM: 8, radiusM: 0.35 }] });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, treeQ, [])?.reason).toBe('tree');

    const logQ = makeFlatQuery({ logs: [{ ax: hit.x - 1, ay: 0, az: hit.z, bx: hit.x + 1, by: 0, bz: hit.z, radius: 0.25 }] });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, logQ, [])?.reason).toBe('log');

    const stumpQ = makeFlatQuery({ stumps: [{ x: hit.x, z: hit.z, baseY: 0, heightM: 0.5, radiusM: 0.3 }] });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, stumpQ, [])?.reason).toBe('stump');

    const rockQ = makeFlatQuery({ rocks: [{ x: hit.x, y: 0, z: hit.z, heightM: 0.8, radiusM: 0.45 }] });
    expect(evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, rockQ, [])?.reason).toBe('rock');

    const dup = evaluateCampfirePlacement(0, 1.6, 0, 0, -0.65, -0.76, qBase, [{ x: hit.x + 0.5, y: 0, z: hit.z }]);
    expect(dup?.reason).toBe('campfire');
  });

  it('raycasts placed campfires cleanly for E/F targeting', () => {
    const fires = [
      { id: 'cf_1', x: 0, y: 0, z: -2.0 },
      { id: 'cf_2', x: 3.0, y: 0, z: -2.0 },
    ];
    const hit = raycastPlacedCampfire(0, 1.4, 0, 0, -0.58, -0.81, fires);
    expect(hit).not.toBeNull();
    expect(hit!.campfire.id).toBe('cf_1');
  });
});

describe('Campfire fuel, timing, dying fade, and auto-extinguish', () => {
  it('prefers active slot fuel, uses 4m default / +4m wood / +2m stick, and caps at 20m', () => {
    expect(CAMPFIRE_INITIAL_FUEL_S).toBe(240);
    expect(CAMPFIRE_WOOD_FUEL_S).toBe(240);
    expect(CAMPFIRE_STICK_FUEL_S).toBe(120);
    expect(CAMPFIRE_MAX_FUEL_S).toBe(1200);
    expect(CAMPFIRE_DYING_WINDOW_S).toBe(60);

    const state = new HotbarState(1, 0);
    state.addItem('wood_pine', 1); // slot 1 (active)
    state.addItem('stick', 2); // slot 2
    expect(chooseCampfireFuelItem(state)?.item).toBe('wood_pine');
    expect(chooseCampfireFuelItem(state)?.seconds).toBe(CAMPFIRE_WOOD_FUEL_S);

    state.selectSlot(0); // torch slot (not fuel)
    expect(chooseCampfireFuelItem(state)?.item).toBe('stick');
    expect(chooseCampfireFuelItem(state)?.seconds).toBe(CAMPFIRE_STICK_FUEL_S);

    const fire = { fuel: CAMPFIRE_MAX_FUEL_S - 10 };
    expect(addFuelToCampfire(fire, CAMPFIRE_WOOD_FUEL_S)).toBe(10);
    expect(fire.fuel).toBe(CAMPFIRE_MAX_FUEL_S);
    expect(addFuelToCampfire(fire, CAMPFIRE_STICK_FUEL_S)).toBe(0);
  });

  it('drains only on dtSim > 0 (paused freezes fuel) and auto-extinguishes at 0', () => {
    const fire = { fuel: CAMPFIRE_INITIAL_FUEL_S, lit: true };
    const paused = stepCampfireFuel(fire, 0);
    expect(paused.changed).toBe(false);
    expect(fire.fuel).toBe(CAMPFIRE_INITIAL_FUEL_S);
    expect(formatCampfireFuel(fire.fuel)).toBe('4:00');

    const burn = stepCampfireFuel(fire, 20);
    expect(burn.changed).toBe(true);
    expect(burn.extinguished).toBe(false);
    expect(fire.fuel).toBe(220);
    expect(formatCampfireFuel(fire.fuel)).toBe('3:40');

    const out = stepCampfireFuel(fire, 250);
    expect(out.extinguished).toBe(true);
    expect(fire.fuel).toBe(0);
    expect(fire.lit).toBe(false);
  });

  it('stays at full burn strength above 60s and shrinks smoothly to 0 in the last minute', () => {
    expect(computeCampfireBurnFactor(240)).toBe(1);
    expect(computeCampfireBurnFactor(60)).toBe(1);
    expect(computeCampfireBurnFactor(30)).toBeCloseTo(0.5, 4);
    expect(computeCampfireBurnFactor(10)).toBeLessThan(0.2);
    expect(computeCampfireBurnFactor(0)).toBe(0);
    expect(computeCampfireBurnFactor(-5)).toBe(0);
  });
});

describe('Campfire breaking & salvaged drops', () => {
  it('breaks in max 2 hits bare-hand (1 hit with stone axe) and drops 2-3 sticks and 3-4 stones', () => {
    expect(CAMPFIRE_MAX_HP).toBe(2);
    const cfHit: ChopTargetHit = {
      kind: 'campfire',
      key: 'cf:cf_1',
      label: 'Campfire',
      dist: 1.5,
      x: 0,
      y: 0.2,
      z: -1.5,
      nx: 0,
      ny: 1,
      nz: 0,
      originX: 0,
      originY: 0,
      originZ: -1.5,
      heightM: 0.5,
      radiusM: 0.56,
    };
    expect(computeTargetMaxHp(cfHit)).toBe(2);

    const tracker = new ChopProgressTracker();
    const hit1 = tracker.applyHit(cfHit, 1.0, getChopDamageForItem(null, 'campfire'));
    expect(hit1.broken).toBe(false);
    expect(hit1.hp).toBe(1);
    expect(hit1.maxHp).toBe(2);

    const hit2 = tracker.applyHit(cfHit, 2.0, getChopDamageForItem(null, 'campfire'));
    expect(hit2.broken).toBe(true);

    const axeHit = tracker.applyHit(cfHit, 3.0, getChopDamageForItem('stone_axe', 'campfire'));
    expect(axeHit.broken).toBe(true);

    const low = computeCampfireBreakDrops(() => 0.1);
    const high = computeCampfireBreakDrops(() => 0.9);
    expect(low).toEqual({ sticks: 2, stones: 3 });
    expect(high).toEqual({ sticks: 3, stones: 4 });
  });
});

describe('Campfire organic flame animation & save sanitization', () => {
  it('produces non-synchronous bounded motion and warm irregular flicker', () => {
    const a = evaluateCampfireFlameLayer(1.25, 0.3, 0, 1);
    const b = evaluateCampfireFlameLayer(1.25, 0.3, 3, 1);
    expect(a.scaleY).toBeGreaterThan(0.3);
    expect(a.scaleY).toBeLessThan(1.6);
    expect(a.frame).toBeGreaterThanOrEqual(0);
    expect(a.frame).toBeLessThanOrEqual(3);
    expect(Math.abs(a.leanX - b.leanX) + Math.abs(a.scaleY - b.scaleY)).toBeGreaterThan(0.01);

    const fl = computeCampfireLightFlicker(3.7, 0.9, 0.8);
    expect(fl.intensityMult).toBeGreaterThanOrEqual(0.45);
    expect(fl.intensityMult).toBeLessThanOrEqual(1.22);
    expect(fl.warmthMix).toBeGreaterThanOrEqual(0);
    expect(fl.warmthMix).toBeLessThanOrEqual(1);
  });

  it('deduplicates IDs, clamps fuel, and forces lit=false when fuel <= 0 on load', () => {
    const cleaned = sanitizePlacedCampfires([
      { id: 'cf_1', x: 1, y: 2, z: 3, nx: 0, ny: 2, nz: 0, yawOffset: 0.5, fuel: 9999, lit: true },
      { id: 'cf_1', x: 9, y: 9, z: 9, nx: 0, ny: 1, nz: 0, yawOffset: 0, fuel: 10, lit: true },
      { id: 'cf_2', x: 4, y: 0, z: -2, nx: 0, ny: 1, nz: 0, yawOffset: 0, fuel: 0, lit: true },
      { id: 'bad', x: NaN, y: 0, z: 0, nx: 0, ny: 1, nz: 0, yawOffset: 0, fuel: 30, lit: false },
    ]);
    expect(cleaned.length).toBe(2);
    expect(cleaned[0].id).toBe('cf_1');
    expect(cleaned[0].ny).toBeCloseTo(1, 4);
    expect(cleaned[0].fuel).toBe(CAMPFIRE_MAX_FUEL_S);
    expect(cleaned[0].lit).toBe(true);
    expect(cleaned[1].id).toBe('cf_2');
    expect(cleaned[1].fuel).toBe(0);
    expect(cleaned[1].lit).toBe(false);
  });

  it('keeps 3D flame base vertices anchored at y=0 while deforming upper vertices asynchronously', () => {
    const outBase = { x: 0, y: 0, z: 0 };
    evaluateCampfireFlameVertexOffset(0.08, 0, -0.04, 0.44, 2.3, 0.5, 0, 1, outBase);
    expect(outBase.x).toBe(0.08);
    expect(outBase.y).toBe(0);
    expect(outBase.z).toBe(-0.04);

    const outA = { x: 0, y: 0, z: 0 };
    const outB = { x: 0, y: 0, z: 0 };
    const outLater = { x: 0, y: 0, z: 0 };
    evaluateCampfireFlameVertexOffset(0.03, 0.36, 0.02, 0.44, 1.4, 0.7, 0, 1, outA);
    evaluateCampfireFlameVertexOffset(0.03, 0.36, 0.02, 0.44, 1.4, 0.7, 4, 1, outB);
    evaluateCampfireFlameVertexOffset(0.03, 0.36, 0.02, 0.44, 2.2, 0.7, 0, 1, outLater);

    expect(Math.abs(outA.x - outB.x) + Math.abs(outA.y - outB.y) + Math.abs(outA.z - outB.z)).toBeGreaterThan(0.005);
    expect(Math.abs(outA.x - outLater.x) + Math.abs(outA.y - outLater.y)).toBeGreaterThan(0.005);
    expect(outA.y).toBeGreaterThan(0.1);
    expect(outA.y).toBeLessThan(0.65);
  });
});

describe('Proportional tree stick drops', () => {
  it('drops 3-5 sticks scaled from small (3) to medium (4) to tall/thick (5)', () => {
    expect(computeTreeStickDropCount(4.0, 0.14)).toBe(3);
    expect(computeTreeStickDropCount(9.5, 0.28)).toBe(4);
    expect(computeTreeStickDropCount(14.5, 0.38)).toBe(5);
    expect(computeTreeStickDropCount(28.0, 0.75)).toBe(5);
  });
});

describe('Organic hand-placed zero-clipping campfire stone ring', () => {
  it('places 14 distinct varied stones with organic radial offset, tight seams, and log clearance', () => {
    const sectors = computePackedStoneRingSectors();
    expect(sectors.length).toBe(14);

    let minH = Infinity;
    let maxH = -Infinity;
    let minIn = Infinity;
    let maxIn = -Infinity;
    let minOut = Infinity;
    let maxOut = -Infinity;
    let minSpan = Infinity;
    let maxSpan = -Infinity;
    const archetypes = new Set<string>();

    for (let i = 0; i < sectors.length; i++) {
      const a = sectors[i];
      const b = sectors[(i + 1) % sectors.length];
      const span = a.angEnd - a.angStart;
      expect(span).toBeGreaterThan(0);
      expect(a.rInner).toBeGreaterThanOrEqual(0.39);
      expect(a.bottomY).toBeLessThan(0);

      minH = Math.min(minH, a.topY);
      maxH = Math.max(maxH, a.topY);
      minIn = Math.min(minIn, a.rInner);
      maxIn = Math.max(maxIn, a.rInner);
      minOut = Math.min(minOut, a.rOuter);
      maxOut = Math.max(maxOut, a.rOuter);
      minSpan = Math.min(minSpan, span);
      maxSpan = Math.max(maxSpan, span);
      archetypes.add(a.archetype);

      // Compute exact wrap-safe seam gap between stone i and stone i+1
      let gap = b.angStart - a.angEnd;
      if (i === sectors.length - 1) gap += Math.PI * 2;
      expect(gap).toBeGreaterThan(0);        // ZERO clipping / overlap
      expect(gap).toBeLessThanOrEqual(0.010); // Tightly seated (~3.2mm seam, zero visible gaps)
    }

    // Confirm genuine visual diversity and non-circular hand-placed radial offsets
    expect(archetypes.size).toBe(5);
    expect(maxH - minH).toBeGreaterThan(0.08);
    expect(maxIn - minIn).toBeGreaterThan(0.05);
    expect(maxOut - minOut).toBeGreaterThan(0.14);
    expect(maxSpan / minSpan).toBeGreaterThan(1.9);
  });
});

describe('Placeable wood log stools', () => {
  it('allows placement beside campfires, blocks inside fire/overlap/water/steep', () => {
    const q = makeFlatQuery();
    const hit = evaluateLogStoolPlacement(0, 1.6, 0, 0, -0.65, -0.76, q, [], []);
    expect(hit).not.toBeNull();
    expect(hit!.valid).toBe(true);

    // Near campfire ring (~1.05m from center) is valid for seating
    const besideFire = evaluateLogStoolPlacement(
      0, 1.6, 0, 0, -0.65, -0.76, q,
      [{ x: hit!.x + 1.05, y: 0, z: hit!.z }],
      [],
    );
    expect(besideFire?.valid).toBe(true);

    // Inside campfire (< 0.78m) is blocked
    const insideFire = evaluateLogStoolPlacement(
      0, 1.6, 0, 0, -0.65, -0.76, q,
      [{ x: hit!.x + 0.35, y: 0, z: hit!.z }],
      [],
    );
    expect(insideFire?.reason).toBe('campfire');

    // Overlapping existing stool is blocked
    const onStool = evaluateLogStoolPlacement(
      0, 1.6, 0, 0, -0.65, -0.76, q,
      [],
      [{ x: hit!.x + 0.25, y: 0, z: hit!.z }],
    );
    expect(onStool?.reason).toBe('stool');

    // Placing two stools flush next to each other (~0.56m apart, no 10-20cm gap) is valid
    const flushStool = evaluateLogStoolPlacement(
      0, 1.6, 0, 0, -0.65, -0.76, q,
      [],
      [{ x: hit!.x + 0.56, y: 0, z: hit!.z }],
    );
    expect(flushStool?.valid).toBe(true);

    // Water and steep ground are blocked
    expect(evaluateLogStoolPlacement(0, 1.6, 0, 0, -0.65, -0.76, makeFlatQuery({ isWaterAt: () => true }), [], [])?.reason).toBe('water');
    expect(
      evaluateLogStoolPlacement(
        0, 1.6, 0, 0, -0.65, -0.76,
        makeFlatQuery({ normalAt: (_x, _z, out) => { out.x = 0.7; out.y = 0.7; out.z = 0; return true; } }),
        [],
        [],
      )?.reason,
    ).toBe('steep');
  });

  it('produces varied stool shapes, targets cleanly with raycast, breaks in 2 hits, and sanitizes saves', () => {
    expect(LOG_STOOL_VARIANT_COUNT).toBe(5);
    expect(LOG_STOOL_MAX_HP).toBe(2);

    const a = resolveLogStoolVariation(0, 12.3);
    const b = resolveLogStoolVariation(1, 77.8);
    const c = resolveLogStoolVariation(3, 41.2);
    expect(a.seatHeightM).not.toBeCloseTo(b.seatHeightM, 3);
    expect(c.variant).toBe(3);

    const stools = [
      { id: 'ls_1', x: 0, y: 0, z: -1.8, variant: 0, seed: 1.2, woodItem: 'wood_oak' as const },
      { id: 'ls_2', x: 2.2, y: 0, z: -1.8, variant: 3, seed: 5.7, woodItem: 'wood_birch' as const },
    ];
    const aimed = raycastPlacedLogStool(0, 1.4, 0, 0, -0.56, -0.82, stools);
    expect(aimed?.stool.id).toBe('ls_1');

    const hit: ChopTargetHit = {
      kind: 'log_stool',
      key: 'ls:ls_1',
      label: 'Log Seat',
      dist: 1.5,
      x: 0, y: 0.25, z: -1.8,
      nx: 0, ny: 1, nz: 0,
      originX: 0, originY: 0, originZ: -1.8,
      heightM: 0.48, radiusM: 0.23,
    };
    const tracker = new ChopProgressTracker();
    expect(tracker.applyHit(hit, 1, getChopDamageForItem(null, 'log_stool')).broken).toBe(false);
    expect(tracker.applyHit(hit, 2, getChopDamageForItem(null, 'log_stool')).broken).toBe(true);

    const cleaned = sanitizePlacedLogStools([
      { id: 'ls_1', x: 1, y: 0, z: 2, nx: 0, ny: 2, nz: 0, yawOffset: 0.5, woodItem: 'wood_pine', variant: 7, seed: 3.1 },
      { id: 'ls_1', x: 9, y: 9, z: 9, nx: 0, ny: 1, nz: 0, yawOffset: 0, woodItem: 'wood_oak', variant: 0, seed: 1 },
      { id: 'bad', x: NaN, y: 0, z: 0, nx: 0, ny: 1, nz: 0, yawOffset: 0, woodItem: 'wood_oak', variant: 0, seed: 1 },
    ]);
    expect(cleaned.length).toBe(1);
    expect(cleaned[0].woodItem).toBe('wood_pine');
    expect(cleaned[0].variant).toBe(2);
    expect(cleaned[0].ny).toBeCloseTo(1, 4);
  });
});
