import { describe, expect, it } from 'vitest';
import {
  HotbarState,
  MAX_ITEM_STACK,
  MAX_WOOD_STACK,
} from '../world/hotbarState';
import {
  CHOP_BAR_HIDE_DELAY_S,
  CHOP_COOLDOWN_S,
  CHOP_PROGRESS_RESET_S,
  CHOP_REACH_M,
  ChopProgressTracker,
  computeFallDirectionXZ,
  computeLogDropCount,
  computeLogMaxHp,
  computeStumpDropCount,
  computeStumpMaxHp,
  computeTreeDropCount,
  computeTreeFallDurationS,
  computeTreeMaxHp,
  evaluateTreeFallCurve,
  makeLogKey,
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
    expect(computeStumpDropCount(0.4, 0.2)).toBeLessThanOrEqual(computeStumpDropCount(1.2, 0.55));
    expect(computeStumpMaxHp(0.4, 0.2)).toBeLessThanOrEqual(computeStumpMaxHp(1.2, 0.55));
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

    const first = tracker.applyHit(target, 1.0);
    expect(first.broken).toBe(false);
    expect(first.progressRatio).toBeGreaterThan(0);
    expect(tracker.canSwing(1.0 + CHOP_COOLDOWN_S * 0.5)).toBe(false);
    expect(tracker.canSwing(1.0 + CHOP_COOLDOWN_S + 0.01)).toBe(true);

    expect(tracker.getActiveProgress(1.5)).not.toBeNull();
    expect(tracker.getActiveProgress(1.0 + CHOP_BAR_HIDE_DELAY_S + 0.1)).toBeNull();

    // After stale reset, hitting again starts from full HP
    tracker.pruneStale(1.0 + CHOP_PROGRESS_RESET_S + 1.0);
    const fresh = tracker.applyHit(target, 20.0);
    expect(fresh.hp).toBe(first.maxHp - 1);

    // Hit until broken
    let res = fresh;
    let t = 20.5;
    while (!res.broken) {
      res = tracker.applyHit(target, t);
      t += 0.5;
    }
    expect(res.dropCount).toBe(computeTreeDropCount(4, 0.14));
    expect(tracker.getActiveProgress(t)).toBeNull();
  });
});

describe('HotbarState 100-item stacking & overflow across slots 1-9', () => {
  it('adds picked-up wood into free slots, stacks to 100, overflows into subsequent slots, and round-trips snapshots', () => {
    const hb = new HotbarState(0);
    expect(MAX_ITEM_STACK).toBe(100);
    expect(MAX_WOOD_STACK).toBe(100);

    // Slot 0 has 16 torches; wood goes into first free slot (index 1)
    const r1 = hb.addItem('wood', 12);
    expect(r1.added).toBe(12);
    expect(r1.touchedSlots).toEqual([1]);
    expect(hb.slots[1].item).toBe('wood');
    expect(hb.slots[1].count).toBe(12);

    // Overflow across slot 1 (cap 100) into slot 2
    const r2 = hb.addItem('wood', 95);
    expect(r2.added).toBe(95);
    expect(r2.touchedSlots).toEqual([1, 2]);
    expect(hb.slots[1].count).toBe(100);
    expect(hb.slots[2].item).toBe('wood');
    expect(hb.slots[2].count).toBe(7);
    expect(hb.getItemCount('wood')).toBe(107);

    // Snapshot round-trip preserves exact slots & stacks
    const snap = hb.getSlotsSnapshot();
    const hb2 = new HotbarState(0);
    hb2.loadSlotsSnapshot(snap);
    expect(hb2.getTorchCount()).toBe(16);
    expect(hb2.slots[1].item).toBe('wood');
    expect(hb2.slots[1].count).toBe(100);
    expect(hb2.slots[2].item).toBe('wood');
    expect(hb2.slots[2].count).toBe(7);

    // Filling remaining slots caps at 9 * 100 total items (slot 0 reserved by 16 torches)
    const fill = hb.addItem('wood', 1000);
    expect(fill.added).toBe(693); // 800 - 107 = 693 remaining capacity in slots 1..8
    expect(hb.getItemCount('wood')).toBe(800);
    expect(hb.addItem('wood', 1).added).toBe(0);
  });
});
