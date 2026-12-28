import { describe, expect, it } from 'vitest';
import {
  canCutAtFraction,
  computeSegmentLengthM,
  computeSegmentWoodYield,
  createPhysicalLogFromProcedural,
  deriveLogDimensionsFromSpecies,
  deriveLogDimensionsFromTree,
  isCollectibleLogSegment,
  PHYSICAL_LOG_COLLECTIBLE_LEN_M,
  PHYSICAL_LOG_MIN_LEN_M,
  raycastPhysicalLog,
  sampleTrunkSpine,
  sanitizeSavedPhysicalLogs,
  segmentEndpointsWorld,
  splitPhysicalLogAt,
  type SavedPhysicalLog,
} from '../world/physicalLogState';
import { SPECIES_BIRCH, SPECIES_BROADLEAF, SPECIES_CONIFER } from '../world/forestField';
import { HotbarState } from '../world/hotbarState';
import { CAMPFIRE_WOOD_FUEL_S, chooseCampfireFuelItem } from '../world/campfireState';

function makeTestLog(overrides: Partial<SavedPhysicalLog> = {}): SavedPhysicalLog {
  return {
    id: 'test-log',
    woodItem: 'wood_oak',
    species: SPECIES_BROADLEAF,
    x: 0,
    y: 0.3,
    z: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    lengthM: 4.0,
    baseRadiusM: 0.30,
    tipRadiusM: 0.20,
    bendX: 0.12,
    bendY: 0.04,
    seed: 0.42,
    u0: 0,
    u1: 1,
    ...overrides,
  };
}

describe('physicalLogState — dimensions & tree-size scaling', () => {
  it('scales fallen log length and thickness proportionally to tree size', () => {
    const small = deriveLogDimensionsFromTree('wood_oak', 4.2, 0.14, 0.3);
    const large = deriveLogDimensionsFromTree('wood_oak', 15.0, 0.42, 0.3);
    expect(large.lengthM).toBeGreaterThan(small.lengthM * 2.0);
    expect(large.baseRadiusM).toBeGreaterThan(small.baseRadiusM * 2.2);
    expect(small.lengthM).toBeLessThan(2.6);
    expect(small.baseRadiusM).toBeLessThan(0.2);
  });

  it('produces longer straighter pine trunks and thicker curvier oak trunks', () => {
    const pine = deriveLogDimensionsFromTree('wood_pine', 12.0, 0.28, 0.77);
    const oak = deriveLogDimensionsFromTree('wood_oak', 12.0, 0.36, 0.77);
    const birch = deriveLogDimensionsFromTree('wood_birch', 10.0, 0.20, 0.77);

    expect(pine.lengthM).toBeGreaterThan(oak.lengthM);
    expect(Math.abs(pine.bendX)).toBeLessThanOrEqual(Math.abs(oak.bendX) + 0.05);
    expect(oak.baseRadiusM).toBeGreaterThan(birch.baseRadiusM);
    expect(pine.sides).toBeGreaterThanOrEqual(7);
    expect(pine.sides).toBeLessThanOrEqual(9);
  });

  it('varies procedural log sizes across species and seeds', () => {
    const a = deriveLogDimensionsFromSpecies(SPECIES_CONIFER, 0.11);
    const b = deriveLogDimensionsFromSpecies(SPECIES_CONIFER, 0.87);
    const c = deriveLogDimensionsFromSpecies(SPECIES_BIRCH, 0.11);
    expect(Math.abs(a.lengthM - b.lengthM)).toBeGreaterThan(0.1);
    expect(c.baseRadiusM).toBeLessThan(deriveLogDimensionsFromSpecies(SPECIES_BROADLEAF, 0.5).baseRadiusM + 0.25);
  });
});

describe('physicalLogState — freeform arbitrary cutting', () => {
  it('cuts a log cleanly at arbitrary off-center fractions preserving exact trunk continuity', () => {
    const parent = makeTestLog();
    const res = splitPhysicalLogAt(parent, 0.25, 'seg-a', 'seg-b');
    expect(res).not.toBeNull();
    const { a, b } = res!;

    expect(computeSegmentLengthM(a)).toBeCloseTo(1.0, 5);
    expect(computeSegmentLengthM(b)).toBeCloseTo(3.0, 5);
    expect(a.u0).toBe(0);
    expect(a.u1).toBeCloseTo(0.25, 6);
    expect(b.u0).toBeCloseTo(0.25, 6);
    expect(b.u1).toBe(1);

    // Exact curve, taper, seed, and species identity preserved on both segments
    for (const seg of [a, b]) {
      expect(seg.lengthM).toBe(parent.lengthM);
      expect(seg.baseRadiusM).toBe(parent.baseRadiusM);
      expect(seg.tipRadiusM).toBe(parent.tipRadiusM);
      expect(seg.bendX).toBe(parent.bendX);
      expect(seg.bendY).toBe(parent.bendY);
      expect(seg.seed).toBe(parent.seed);
      expect(seg.woodItem).toBe(parent.woodItem);
    }

    // Shared cut-face diameter must match identically on both newly created ends
    const rAEnd = sampleTrunkSpine(a, a.u1).radius;
    const rBStart = sampleTrunkSpine(b, b.u0).radius;
    expect(rAEnd).toBeCloseTo(rBStart, 8);
  });

  it('supports repeated recursive cutting into multiple independent segments', () => {
    const root = makeTestLog({ lengthM: 4.0 });
    const cut1 = splitPhysicalLogAt(root, 0.5, 'a', 'b')!;
    const cut2 = splitPhysicalLogAt(cut1.a, 0.35, 'a1', 'a2')!;
    const cut3 = splitPhysicalLogAt(cut1.b, 0.65, 'b1', 'b2')!;

    const totalLen =
      computeSegmentLengthM(cut2.a) +
      computeSegmentLengthM(cut2.b) +
      computeSegmentLengthM(cut3.a) +
      computeSegmentLengthM(cut3.b);
    expect(totalLen).toBeCloseTo(4.0, 5);
    expect(cut2.a.u1).toBeCloseTo(cut2.b.u0, 6);
    expect(cut2.b.u1).toBeCloseTo(cut3.a.u0, 6);
    expect(cut3.a.u1).toBeCloseTo(cut3.b.u0, 6);
  });

  it('rejects cuts that would create a segment shorter than the minimum length', () => {
    const parent = makeTestLog({ lengthM: 2.0 });
    expect(canCutAtFraction(2.0, 0.05)).toBe(false);
    expect(canCutAtFraction(2.0, 0.95)).toBe(false);
    expect(splitPhysicalLogAt(parent, 0.05, 'x', 'y')).toBeNull();

    const tiny = makeTestLog({ lengthM: PHYSICAL_LOG_MIN_LEN_M * 1.5 });
    expect(splitPhysicalLogAt(tiny, 0.5, 'x', 'y')).toBeNull();
  });

  it('places split world endpoints accurately along rotated & pitched trunks', () => {
    const log = makeTestLog({
      x: 10,
      y: 2,
      z: -5,
      yaw: Math.PI * 0.35,
      pitch: 0.18,
      roll: 0.12,
      bendX: 0,
      bendY: 0,
    });
    const res = splitPhysicalLogAt(log, 0.4, 'a', 'b', 0)!;
    const epA = segmentEndpointsWorld(res.a);
    const epB = segmentEndpointsWorld(res.b);
    // Seam point B.start equals A.end when separation gap = 0
    expect(Math.hypot(epA.bx - epB.ax, epA.by - epB.ay, epA.bz - epB.az)).toBeLessThan(1e-4);
  });
});

describe('physicalLogState — raycasting & cutting guide alignment', () => {
  it('returns the exact longitudinal fraction along a straight log under raycast', () => {
    const log = makeTestLog({ lengthM: 4.0, bendX: 0, bendY: 0, yaw: 0, pitch: 0, roll: 0 });
    // Ray aimed perpendicular to log at z = +1.0 (which is 3.0m out of 4.0m -> t01 = 0.75)
    const hit = raycastPhysicalLog(2.5, 0.3, 1.0, -1, 0, 0, log, 4.5);
    expect(hit).not.toBeNull();
    expect(hit!.t01).toBeCloseTo(0.75, 2);
    expect(hit!.spineZ).toBeCloseTo(1.0, 2);
    expect(hit!.canCut).toBe(true);
    expect(Math.abs(hit!.tangentZ)).toBeGreaterThan(0.99);
  });

  it('flags very-end hits as un-cuttable while still returning valid pickup hit', () => {
    const log = makeTestLog({ lengthM: 4.0, bendX: 0, bendY: 0 });
    const hit = raycastPhysicalLog(2.5, 0.3, 1.92, -1, 0, 0, log, 4.5);
    expect(hit).not.toBeNull();
    expect(hit!.canCut).toBe(false);
  });

  it('misses rays aimed far away from the log', () => {
    const log = makeTestLog({ lengthM: 4.0 });
    const hit = raycastPhysicalLog(0, 2, 10, 0, 0, -1, log, 4.5);
    expect(hit).toBeNull();
  });
});

describe('physicalLogState — procedural promotion & save sanitization', () => {
  it('converts a procedural fallen log descriptor without losing species or position', () => {
    const p = createPhysicalLogFromProcedural(
      'proc_1',
      0, 1, 0,
      0, 1, 3.5,
      0.24,
      3.5,
      'wood_pine',
      SPECIES_CONIFER,
      0.61,
    );
    expect(p.woodItem).toBe('wood_pine');
    expect(p.species).toBe(SPECIES_CONIFER);
    expect(p.z).toBeCloseTo(1.75, 5);
    expect(p.u0).toBe(0);
    expect(p.u1).toBe(1);
  });

  it('sanitizes persisted physical logs safely and drops corrupt or duplicate entries', () => {
    const valid = makeTestLog({ id: 'keep-1' });
    const dup = makeTestLog({ id: 'keep-1' });
    const badPos = makeTestLog({ id: 'bad-pos', x: Number.NaN });
    const tooTiny = makeTestLog({ id: 'tiny', lengthM: 0.1, u0: 0, u1: 1 });
    const clean = sanitizeSavedPhysicalLogs([valid, dup, badPos, tooTiny, null, 'junk']);
    expect(clean).toHaveLength(1);
    expect(clean[0].id).toBe('keep-1');
  });
});

describe('physicalLogState — cut-to-wood resource harvesting & system compatibility', () => {
  it('flags short segments as collectible wood resources while keeping full logs physical', () => {
    expect(isCollectibleLogSegment(0.45)).toBe(true);
    expect(isCollectibleLogSegment(PHYSICAL_LOG_COLLECTIBLE_LEN_M)).toBe(true);
    expect(isCollectibleLogSegment(PHYSICAL_LOG_COLLECTIBLE_LEN_M + 0.05)).toBe(false);
    expect(isCollectibleLogSegment(3.5)).toBe(false);

    const shortLog = makeTestLog({ lengthM: 0.52, bendX: 0, bendY: 0, yaw: 0 });
    const shortHit = raycastPhysicalLog(2.0, 0.3, 0, -1, 0, 0, shortLog, 4.5);
    expect(shortHit).not.toBeNull();
    expect(shortHit!.canCut).toBe(false);
    expect(shortHit!.canHarvest).toBe(true);

    const longLog = makeTestLog({ lengthM: 4.0, bendX: 0, bendY: 0, yaw: 0 });
    const longHit = raycastPhysicalLog(2.0, 0.3, 0, -1, 0, 0, longLog, 4.5);
    expect(longHit).not.toBeNull();
    expect(longHit!.canCut).toBe(true);
    expect(longHit!.canHarvest).toBe(false);

    // Very-end miss on a long log should NOT harvest the whole trunk by mistake
    const endHit = raycastPhysicalLog(2.5, 0.3, 1.92, -1, 0, 0, longLog, 4.5);
    expect(endHit).not.toBeNull();
    expect(endHit!.canCut).toBe(false);
    expect(endHit!.canHarvest).toBe(false);
  });

  it('yields 1 wood item per short cut slice regardless of trunk thickness', () => {
    const thinBirch = makeTestLog({
      woodItem: 'wood_birch',
      lengthM: 0.42,
      baseRadiusM: 0.10,
      tipRadiusM: 0.09,
    });
    const chunkyBirch = makeTestLog({
      woodItem: 'wood_birch',
      lengthM: 0.72,
      baseRadiusM: 0.18,
      tipRadiusM: 0.17,
    });
    const thickOakSlice = makeTestLog({
      woodItem: 'wood_oak',
      lengthM: 0.65,
      baseRadiusM: 0.30,
      tipRadiusM: 0.28,
    });
    const longerSegment = makeTestLog({
      woodItem: 'wood_oak',
      lengthM: 1.8,
      baseRadiusM: 0.26,
      tipRadiusM: 0.24,
    });

    expect(computeSegmentWoodYield(thinBirch)).toBe(1);
    expect(computeSegmentWoodYield(chunkyBirch)).toBe(1);
    expect(computeSegmentWoodYield(thickOakSlice)).toBe(1);
    expect(computeSegmentWoodYield(longerSegment)).toBeGreaterThan(1);

    // Cutting a long 4.0 m trunk in half leaves two 2.0 m physical logs (no collectible drops)
    const longCut = splitPhysicalLogAt(makeTestLog({ lengthM: 4.0 }), 0.5, 'l1', 'l2')!;
    expect(isCollectibleLogSegment(computeSegmentLengthM(longCut.a))).toBe(false);
    expect(isCollectibleLogSegment(computeSegmentLengthM(longCut.b))).toBe(false);
  });

  it('yields existing wood_* inventory items compatible with log chairs and campfire fueling', () => {
    const chunk = makeTestLog({ woodItem: 'wood_oak', lengthM: 0.55, baseRadiusM: 0.24, tipRadiusM: 0.22 });
    const count = computeSegmentWoodYield(chunk);
    const hb = new HotbarState(0);
    const added = hb.addItem(chunk.woodItem, count, undefined, true);
    expect(added.added).toBe(count);

    // Select harvested wood -> available for log chair placement
    hb.selectSlot(added.touchedSlots[0]);
    expect(hb.getHeldWoodItem()).toBe('wood_oak');

    // Available as campfire fuel (+240s per wood item)
    const fuel = chooseCampfireFuelItem(hb);
    expect(fuel).not.toBeNull();
    expect(fuel!.item).toBe('wood_oak');
    expect(fuel!.seconds).toBe(CAMPFIRE_WOOD_FUEL_S);
  });
});
