import { describe, expect, it } from 'vitest';
import type { SavedPhysicalLog } from '../terrain/mapTypes';
import {
  clampLogAboveTerrain,
  closestPointsBetweenSegments,
  computeLogCarryResponsiveness,
  computeLogMassKg,
  createPhysicalLogBody,
  getDroppedItemPhysicsSpec,
  ITEM_DENSITY_KG_M3,
  projectPointOntoDropSurface,
  resolveItemItemCollision,
  resolveItemLogCollision,
  resolveItemTreeCollision,
  resolveLogLogCollision,
  resolveLogTreeCollision,
  stepDroppedItemBody,
  stepPhysicalLogBody,
  type DroppedItemBody,
} from '../world/physicsState';
import { segmentEndpointsWorld } from '../world/physicalLogState';
import type { DropItemId } from '../world/woodChoppingState';

function makeLog(overrides: Partial<SavedPhysicalLog> = {}): SavedPhysicalLog {
  return {
    id: overrides.id ?? 'log-1',
    woodItem: overrides.woodItem ?? 'wood_oak',
    species: overrides.species ?? 1,
    x: overrides.x ?? 0,
    y: overrides.y ?? 1,
    z: overrides.z ?? 0,
    yaw: overrides.yaw ?? 0,
    pitch: overrides.pitch ?? 0,
    roll: overrides.roll ?? 0,
    lengthM: overrides.lengthM ?? 4.5,
    baseRadiusM: overrides.baseRadiusM ?? 0.25,
    tipRadiusM: overrides.tipRadiusM ?? 0.20,
    bendX: overrides.bendX ?? 0,
    bendY: overrides.bendY ?? 0,
    u0: overrides.u0 ?? 0,
    u1: overrides.u1 ?? 1,
    seed: overrides.seed ?? 0.42,
  };
}

function makeDrop(woodItem: DropItemId, overrides: Partial<DroppedItemBody> = {}): DroppedItemBody {
  const spec = getDroppedItemPhysicsSpec(woodItem);
  return {
    active: true,
    woodItem,
    x: overrides.x ?? 0,
    y: overrides.y ?? spec.radiusM,
    z: overrides.z ?? 0,
    groundY: overrides.groundY ?? 0,
    vx: overrides.vx ?? 0,
    vy: overrides.vy ?? 0,
    vz: overrides.vz ?? 0,
    wx: overrides.wx ?? 0,
    wy: overrides.wy ?? 0,
    wz: overrides.wz ?? 0,
    rotX: overrides.rotX ?? 0,
    rotY: overrides.rotY ?? 0,
    rotZ: overrides.rotZ ?? (woodItem === 'stick' ? Math.PI * 0.5 : 0),
    spec,
    grounded: overrides.grounded ?? false,
    inWater: overrides.inWater ?? false,
    sleeping: overrides.sleeping ?? false,
    sleepTimer: overrides.sleepTimer ?? 0,
  };
}

describe('item & log realistic mass and density', () => {
  it('computes far greater mass for a full trunk than a 40 cm cut log', () => {
    const bigOak = makeLog({ woodItem: 'wood_oak', lengthM: 4.5, baseRadiusM: 0.26, tipRadiusM: 0.21, u0: 0, u1: 1 });
    const cutOak = makeLog({
      woodItem: 'wood_oak',
      lengthM: 4.5,
      baseRadiusM: 0.26,
      tipRadiusM: 0.21,
      u0: 0.45,
      u1: 0.45 + 0.4 / 4.5,
    });
    const bigMass = computeLogMassKg(bigOak);
    const cutMass = computeLogMassKg(cutOak);
    expect(bigMass).toBeGreaterThan(cutMass * 8);
    expect(cutMass).toBeGreaterThan(5);
    expect(bigMass).toBeGreaterThan(400);
  });

  it('orders wood family densities (oak > birch > pine) and item masses (log > stone > stick)', () => {
    expect(ITEM_DENSITY_KG_M3.wood_oak).toBeGreaterThan(ITEM_DENSITY_KG_M3.wood_birch);
    expect(ITEM_DENSITY_KG_M3.wood_birch).toBeGreaterThan(ITEM_DENSITY_KG_M3.wood_pine);
    expect(ITEM_DENSITY_KG_M3.stone).toBeGreaterThan(1000);
    expect(ITEM_DENSITY_KG_M3.wood_oak).toBeLessThan(1000);

    const oak = getDroppedItemPhysicsSpec('wood_oak');
    const stone = getDroppedItemPhysicsSpec('stone');
    const stick = getDroppedItemPhysicsSpec('stick');
    expect(oak.massKg).toBeGreaterThan(stone.massKg);
    expect(stone.massKg).toBeGreaterThan(stick.massKg);
  });

  it('gives heavy trunks noticeably lower carry responsiveness than short cut logs', () => {
    const heavyResp = computeLogCarryResponsiveness(650);
    const lightResp = computeLogCarryResponsiveness(15);
    expect(heavyResp).toBeLessThan(lightResp);
    expect(heavyResp).toBeGreaterThanOrEqual(0.32);
    expect(lightResp).toBeLessThanOrEqual(1.0);
  });
});

describe('physical log rigid-body simulation & collisions', () => {
  it('separates overlapping logs cleanly and gives the lighter log a much larger velocity change', () => {
    const heavy = createPhysicalLogBody(makeLog({ id: 'heavy', x: 0, y: 1, z: 0, lengthM: 4.5, baseRadiusM: 0.25, tipRadiusM: 0.25 }));
    const light = createPhysicalLogBody(
      makeLog({
        id: 'light',
        x: 0.12,
        y: 1,
        z: 0.18,
        lengthM: 4.0,
        baseRadiusM: 0.15,
        tipRadiusM: 0.15,
        u0: 0,
        u1: 0.1,
      }),
    );
    light.vx = -2.0;
    light.vz = -2.0;

    for (let i = 0; i < 8; i++) {
      resolveLogLogCollision(heavy, light);
    }

    const epA = segmentEndpointsWorld(heavy.data);
    const epB = segmentEndpointsWorld(light.data);
    const cp = closestPointsBetweenSegments(
      epA.ax, epA.ay, epA.az, epA.bx, epA.by, epA.bz,
      epB.ax, epB.ay, epB.az, epB.bx, epB.by, epB.bz,
    );
    const rA = epA.radiusA + (epA.radiusB - epA.radiusA) * cp.s;
    const rB = epB.radiusA + (epB.radiusB - epB.radiusA) * cp.t;
    expect(Math.sqrt(cp.distSq)).toBeGreaterThanOrEqual(rA + rB - 0.01);

    const heavyDeltaV = Math.hypot(heavy.vx, heavy.vz);
    const lightDeltaV = Math.hypot(light.vx + 2.0, light.vz + 2.0);
    expect(lightDeltaV).toBeGreaterThan(heavyDeltaV * 8);
  });

  it('rolls a log sideways downhill on a steep slope with exact right-hand-rule spin sign and grips gentle slopes', () => {
    const steepPosX = (wx: number) => 20 - wx * 0.45; // downhill toward +X
    const logPosX = createPhysicalLogBody(
      makeLog({
        x: 0,
        y: steepPosX(0) + 0.35,
        z: 0,
        yaw: 0, // longitudinal axis along +Z, so +X is sideways roll direction
        lengthM: 3.0,
        baseRadiusM: 0.22,
        tipRadiusM: 0.22,
      }),
    );
    const startX = logPosX.data.x;
    const startY = logPosX.data.y;

    for (let i = 0; i < 90; i++) {
      stepPhysicalLogBody(logPosX, 1 / 60, steepPosX);
    }

    expect(logPosX.data.x).toBeGreaterThan(startX + 0.8);
    expect(logPosX.data.y).toBeLessThan(startY - 0.35);
    // For a +Z cylinder moving toward +X, top rotates toward +X -> NEGATIVE roll around +Z!
    expect(logPosX.rollVel).toBeLessThan(-0.5);

    const steepNegX = (wx: number) => 20 + wx * 0.45; // downhill toward -X
    const logNegX = createPhysicalLogBody(
      makeLog({ x: 0, y: steepNegX(0) + 0.35, z: 0, yaw: 0, lengthM: 3.0, baseRadiusM: 0.22, tipRadiusM: 0.22 }),
    );
    for (let i = 0; i < 90; i++) {
      stepPhysicalLogBody(logNegX, 1 / 60, steepNegX);
    }
    expect(logNegX.data.x).toBeLessThan(-0.8);
    // Moving toward -X -> POSITIVE roll around +Z!
    expect(logNegX.rollVel).toBeGreaterThan(0.5);

    // On a gentle forest slope (~6 deg), rough bark grips and sleeps instead of sliding like ice
    const gentleSlope = (wx: number) => 10 - wx * 0.10;
    const grippedLog = createPhysicalLogBody(
      makeLog({ x: 0, y: gentleSlope(0) + 0.22, z: 0, yaw: 0, lengthM: 3.0, baseRadiusM: 0.22, tipRadiusM: 0.22 }),
    );
    for (let i = 0; i < 180; i++) {
      stepPhysicalLogBody(grippedLog, 1 / 60, gentleSlope);
    }
    expect(grippedLog.sleeping).toBe(true);
    expect(Math.abs(grippedLog.data.x)).toBeLessThan(0.05);
  });

  it('settles and sleeps on flat ground and floats in water', () => {
    const flatHeight = () => 0;
    const log = createPhysicalLogBody(makeLog({ x: 0, y: 1.5, z: 0, lengthM: 2.5, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    for (let i = 0; i < 240; i++) {
      stepPhysicalLogBody(log, 1 / 60, flatHeight);
    }
    expect(log.grounded).toBe(true);
    expect(log.sleeping).toBe(true);

    const lakeBed = () => -4;
    const waterY = () => 0;
    const floatLog = createPhysicalLogBody(makeLog({ woodItem: 'wood_pine', x: 0, y: -2.0, z: 0 }));
    for (let i = 0; i < 240; i++) {
      stepPhysicalLogBody(floatLog, 1 / 60, lakeBed, waterY);
    }
    expect(floatLog.inWater).toBe(true);
    expect(floatLog.data.y).toBeGreaterThan(-0.35);
  });

  it('prevents logs from clipping through standing tree trunks', () => {
    const log = createPhysicalLogBody(makeLog({ x: 0.15, y: 0.3, z: 0, yaw: 0, lengthM: 2.0, baseRadiusM: 0.2, tipRadiusM: 0.2 }));
    log.vx = -2;
    const tree = { x: 0, baseY: 0, z: 0, radius: 0.35, height: 8 };
    for (let i = 0; i < 4; i++) {
      resolveLogTreeCollision(log, tree);
    }
    expect(Math.hypot(log.data.x - tree.x, log.data.z - tree.z)).toBeGreaterThanOrEqual(tree.radius + 0.2 - 0.01);
  });

  it('prevents logs from clipping through placed log stools and rests logs dropped on top', () => {
    const stool = { x: 0, baseY: 0, z: 0, radius: 0.26, height: 0.45 };

    // Side collision stops flush with zero gap and zero clipping (accounting for organic spine swell)
    const sideLog = createPhysicalLogBody(makeLog({ x: 0.22, y: 0.22, z: 0, yaw: 0, lengthM: 2.0, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    sideLog.vx = -1.5;
    resolveLogTreeCollision(sideLog, stool);
    expect(sideLog.data.x).toBeGreaterThanOrEqual(stool.radius + 0.18);
    expect(sideLog.data.x).toBeLessThan(stool.radius + 0.20);

    // Top contact rests on seat top instead of shooting horizontally sideways
    const topLog = createPhysicalLogBody(makeLog({ x: 0.04, y: 0.56, z: 0, yaw: 0, lengthM: 2.0, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    topLog.vy = -1.0;
    const beforeX = topLog.data.x;
    resolveLogTreeCollision(topLog, stool);
    expect(topLog.data.y).toBeGreaterThanOrEqual(stool.height + 0.18 - 0.01);
    expect(Math.abs(topLog.data.x - beforeX)).toBeLessThan(0.01);
  });

  it('settles a 3-log pile gaplessly without jumping, clipping, or pushing logs underground', () => {
    const flat = () => 0;
    const a = createPhysicalLogBody(makeLog({ id: 'pA', x: -0.22, y: 0.19, z: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const b = createPhysicalLogBody(makeLog({ id: 'pB', x: 0.22, y: 0.19, z: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const c = createPhysicalLogBody(makeLog({ id: 'pC', x: 0, y: 0.54, z: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const pile = [a, b, c];

    for (let f = 0; f < 180; f++) {
      for (const l of pile) stepPhysicalLogBody(l, 1 / 60, flat);
      for (let it = 0; it < 8; it++) {
        for (let i = 0; i < pile.length; i++) {
          for (let j = i + 1; j < pile.length; j++) {
            resolveLogLogCollision(pile[i], pile[j]);
          }
        }
        for (const l of pile) clampLogAboveTerrain(l, flat);
      }
    }

    // No log pushed underground, no violent upward launching
    for (const l of pile) {
      expect(l.data.y).toBeGreaterThanOrEqual(l.avgRadius - 0.01);
      expect(l.data.y).toBeLessThan(1.1);
      expect(Math.abs(l.vy)).toBeLessThan(0.25);
    }
  });

  it('projects carried-log drop shadows onto terrain, water, stools, and other logs accurately', () => {
    const terrain = () => 0;
    const water = () => 0.4;
    const stool = [{ x: 2, baseY: 0, z: 0, radius: 0.3, height: 0.45 }];
    const logSurf = [{ ax: 4, ay: 0.2, az: -1, bx: 4, by: 0.2, bz: 1, radius: 0.2 }];

    const onGround = projectPointOntoDropSurface(0, 0, 1.5, terrain, undefined, stool, logSurf);
    expect(onGround.y).toBeCloseTo(0, 4);
    expect(onGround.isWater).toBe(false);

    const onWater = projectPointOntoDropSurface(0, 0, 1.5, terrain, water, stool, logSurf);
    expect(onWater.y).toBeCloseTo(0.4, 4);
    expect(onWater.isWater).toBe(true);

    const onStool = projectPointOntoDropSurface(2, 0, 1.5, terrain, water, stool, logSurf);
    expect(onStool.y).toBeCloseTo(0.45, 4);
    expect(onStool.isWater).toBe(false);

    const onLog = projectPointOntoDropSurface(4, 0, 1.5, terrain, water, stool, logSurf);
    expect(onLog.y).toBeCloseTo(0.4, 2);
    expect(onLog.isWater).toBe(false);
  });

  it('stacks logs stably in both parallel cradles and perpendicular cross-stacks without turning or falling off', () => {
    const flat = () => 0;

    // 1) Parallel 2-over-1 firewood cradle
    const b1 = createPhysicalLogBody(makeLog({ id: 'c1', x: -0.20, y: 0.185, z: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const b2 = createPhysicalLogBody(makeLog({ id: 'c2', x: 0.20, y: 0.185, z: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const top = createPhysicalLogBody(makeLog({ id: 'ct', x: 0.0, y: 0.51, z: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const cradle = [b1, b2, top];

    for (let f = 0; f < 180; f++) {
      for (const l of cradle) stepPhysicalLogBody(l, 1 / 60, flat);
      for (let it = 0; it < 8; it++) {
        for (let i = 0; i < cradle.length; i++) {
          for (let j = i + 1; j < cradle.length; j++) {
            resolveLogLogCollision(cradle[i], cradle[j]);
          }
        }
        for (const l of cradle) clampLogAboveTerrain(l, flat);
      }
    }
    expect(top.data.y).toBeGreaterThan(0.44);
    expect(Math.abs(top.data.yaw)).toBeLessThan(0.08);
    expect(top.sleeping).toBe(true);

    // 2) Perpendicular log-cabin cross-stack (2 parallel base logs + 1 cross log laid across them)
    const p1 = createPhysicalLogBody(makeLog({ id: 'x1', x: -0.55, y: 0.185, z: 0, yaw: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const p2 = createPhysicalLogBody(makeLog({ id: 'x2', x: 0.55, y: 0.185, z: 0, yaw: 0, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const cross = createPhysicalLogBody(makeLog({ id: 'xc', x: 0, y: 0.57, z: 0, yaw: Math.PI * 0.5, lengthM: 2.2, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    const cabin = [p1, p2, cross];

    for (let f = 0; f < 180; f++) {
      for (const l of cabin) stepPhysicalLogBody(l, 1 / 60, flat);
      for (let it = 0; it < 8; it++) {
        for (let i = 0; i < cabin.length; i++) {
          for (let j = i + 1; j < cabin.length; j++) {
            resolveLogLogCollision(cabin[i], cabin[j]);
          }
        }
        for (const l of cabin) clampLogAboveTerrain(l, flat);
      }
    }
    expect(cross.data.y).toBeGreaterThan(0.48);
    expect(Math.abs(cross.data.yaw - Math.PI * 0.5)).toBeLessThan(0.08);
    expect(cross.sleeping).toBe(true);
  });
});

describe('dropped item real physics & collisions', () => {
  it('rolls dropped wood downhill and floats wood in water while dense stone sinks', () => {
    const slope = (wx: number) => 10 - wx * 0.4;
    const wood = makeDrop('wood_oak', { x: 0, y: slope(0) + 0.3, z: 0, rotY: Math.PI * 0.5 }); // axis along -Z -> +side is +X
    for (let i = 0; i < 90; i++) {
      stepDroppedItemBody(wood, 1 / 60, slope);
    }
    expect(wood.x).toBeGreaterThan(0.5);
    expect(Math.abs(wood.wx)).toBeGreaterThan(0.5);

    const flat = () => 0;
    const rollingStone = makeDrop('stone', { x: 0, y: 0.105, z: 0, vx: 1.5, vz: 0 });
    stepDroppedItemBody(rollingStone, 1 / 60, flat);
    // Moving toward +X rotates top toward +X -> negative wz, zero wx
    expect(rollingStone.wz).toBeLessThan(-1);
    expect(Math.abs(rollingStone.wx)).toBeLessThan(0.01);

    const settleStone = makeDrop('stone', { x: 0, y: 1.8, z: 0, vx: 0.4, vz: 0.2 });
    for (let i = 0; i < 300; i++) {
      stepDroppedItemBody(settleStone, 1 / 60, flat);
    }
    expect(settleStone.grounded).toBe(true);
    expect(settleStone.sleeping).toBe(true);

    const lakeBed = () => -3;
    const lakeWater = () => 0;
    const floatWood = makeDrop('wood_birch', { x: 0, y: -1.5, z: 0 });
    const sinkStone = makeDrop('stone', { x: 0, y: -0.1, z: 0 });
    for (let i = 0; i < 240; i++) {
      stepDroppedItemBody(floatWood, 1 / 60, lakeBed, lakeWater);
      stepDroppedItemBody(sinkStone, 1 / 60, lakeBed, lakeWater);
    }
    expect(floatWood.y).toBeGreaterThan(-0.3);
    expect(sinkStone.y).toBeLessThan(-2.5);
  });

  it('resolves item-item, item-log, and item-tree collisions without clipping', () => {
    const stick = makeDrop('stick', { x: 0.05, y: 0.2, z: 0, vx: -1.5 });
    const wood = makeDrop('wood_oak', { x: 0, y: 0.2, z: 0 });
    for (let i = 0; i < 6; i++) {
      resolveItemItemCollision(stick, wood);
    }
    const minDist = stick.spec.radiusM + wood.spec.radiusM;
    expect(Math.hypot(stick.x - wood.x, stick.y - wood.y, stick.z - wood.z)).toBeGreaterThanOrEqual(minDist - 0.01);
    expect(Math.abs(stick.vx + 1.5)).toBeGreaterThan(Math.abs(wood.vx) * 5);

    const stone = makeDrop('stone', { x: 0.05, y: 0.25, z: 0, vx: -2.0 });
    const bigLog = createPhysicalLogBody(makeLog({ x: 0, y: 0.25, z: 0, yaw: 0, baseRadiusM: 0.22, tipRadiusM: 0.22 }));
    for (let i = 0; i < 6; i++) {
      resolveItemLogCollision(stone, bigLog);
    }
    expect(Math.hypot(stone.x - bigLog.data.x, stone.z - bigLog.data.z)).toBeGreaterThanOrEqual(
      stone.spec.radiusM + bigLog.avgRadius - 0.02,
    );
    expect(Math.abs(stone.vx + 2.0)).toBeGreaterThan(Math.abs(bigLog.vx) * 10);

    const tree = { x: 0, baseY: 0, z: 0, radius: 0.4, height: 8 };
    const rock = makeDrop('stone', { x: 0.1, y: 0.2, z: 0, vx: -1 });
    resolveItemTreeCollision(rock, tree);
    expect(Math.hypot(rock.x - tree.x, rock.z - tree.z)).toBeGreaterThanOrEqual(tree.radius + rock.spec.radiusM - 0.01);
  });
});
