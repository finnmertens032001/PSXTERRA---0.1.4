import { describe, expect, it } from 'vitest';
import type { SavedPhysicalLog } from '../terrain/mapTypes';
import {
  applyPlayerPushToLog,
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
  SpatialHashGrid,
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

    // Planted torch (thin cylinder ~5.5cm radius, ~74cm tall) stops a rolling log cleanly
    const torchObs = { x: 0, baseY: 0, z: 0, radius: 0.055, height: 0.74 };
    const rollingLog = createPhysicalLogBody(makeLog({ x: 0.14, y: 0.22, z: 0, yaw: 0, lengthM: 2.0, baseRadiusM: 0.18, tipRadiusM: 0.18 }));
    rollingLog.vx = -1.8;
    for (let i = 0; i < 4; i++) {
      resolveLogTreeCollision(rollingLog, torchObs);
    }
    expect(rollingLog.data.x).toBeGreaterThanOrEqual(torchObs.radius + 0.18 - 0.005);
    expect(rollingLog.vx).toBeGreaterThanOrEqual(0);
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

describe('physical log overhaul — momentum, player pushing, sleeping & broadphase', () => {
  it('retains momentum before impact and wakes sleeping logs cleanly on collision (Test A)', () => {
    const flat = () => 0;
    const moving = createPhysicalLogBody(makeLog({ id: 'm1', x: -1.5, y: 0.18, z: 0, lengthM: 1.4, baseRadiusM: 0.16, tipRadiusM: 0.16 }));
    const startSpeed = 2.6;
    moving.vx = startSpeed;
    moving.rollVel = -startSpeed / moving.avgRadius;
    const sleeper = createPhysicalLogBody(makeLog({ id: 's1', x: 0.0, y: 0.18, z: 0, lengthM: 1.4, baseRadiusM: 0.16, tipRadiusM: 0.16 }));
    sleeper.sleeping = true;

    // Step across open flat ground while rolling — should NOT air-brake abruptly
    for (let i = 0; i < 12; i++) {
      stepPhysicalLogBody(moving, 1 / 60, flat);
    }
    expect(moving.vx).toBeGreaterThan(startSpeed * 0.82);

    // Zero-spin log pushed sideways should naturally spin up toward pure roll rather than freezing
    const sliding = createPhysicalLogBody(makeLog({ id: 'sl1', x: -1.5, y: 0.18, z: 0, lengthM: 1.4, baseRadiusM: 0.16, tipRadiusM: 0.16 }));
    sliding.vx = startSpeed;
    for (let i = 0; i < 12; i++) {
      stepPhysicalLogBody(sliding, 1 / 60, flat);
    }
    expect(sliding.rollVel).toBeLessThan(-8.0);
    expect(sliding.vx).toBeGreaterThan(startSpeed * 0.70);

    // Collide with sleeping log — sleeper must wake and receive real velocity impulse
    const hit = resolveLogLogCollision(moving, sleeper);
    if (hit) {
      expect(sleeper.sleeping).toBe(false);
    } else {
      // Advance until physical contact occurs
      let collided = false;
      for (let f = 0; f < 60; f++) {
        stepPhysicalLogBody(moving, 1 / 60, flat);
        stepPhysicalLogBody(sleeper, 1 / 60, flat);
        if (resolveLogLogCollision(moving, sleeper)) collided = true;
      }
      expect(collided).toBe(true);
      expect(sleeper.data.x).toBeGreaterThan(0.05);
    }
  });

  it('pushes light logs proportionally to player speed while heavy trunks resist (Test B & C)', () => {
    const makeSmall = () =>
      createPhysicalLogBody(makeLog({ id: 'small', x: 0.56, y: 0.14, z: 0, yaw: 0, lengthM: 0.85, baseRadiusM: 0.13, tipRadiusM: 0.13 }));

    // Slow walk push
    const slowLog = makeSmall();
    slowLog.sleeping = true;
    for (let f = 0; f < 10; f++) {
      applyPlayerPushToLog(slowLog, 0, 0, 0, 1.8, 0, 0.42, 1 / 60);
    }
    expect(slowLog.sleeping).toBe(false);
    expect(slowLog.vx).toBeGreaterThan(0.05);
    expect(slowLog.rollVel).toBeLessThan(0); // +X push on +Z log rolls negative around +Z
    expect(slowLog.vy).toBe(0); // Never launches upward!

    // Fast run push produces noticeably stronger push than slow walk
    const fastLog = makeSmall();
    fastLog.sleeping = true;
    for (let f = 0; f < 10; f++) {
      applyPlayerPushToLog(fastLog, 0, 0, 0, 6.2, 0, 0.42, 1 / 60);
    }
    expect(fastLog.vx).toBeGreaterThan(slowLog.vx * 1.4);

    // Off-center push near end induces yaw torque
    const yawLog = createPhysicalLogBody(makeLog({ id: 'yaw', x: 0.56, y: 0.14, z: 0, yaw: 0, lengthM: 1.6, baseRadiusM: 0.13, tipRadiusM: 0.13 }));
    applyPlayerPushToLog(yawLog, 0, 0, 0.65, 4.0, 0, 0.42, 1 / 60);
    expect(Math.abs(yawLog.yawVel)).toBeGreaterThan(0.01);

    // Heavy full trunk resists walking push cleanly
    const heavyTrunk = createPhysicalLogBody(
      makeLog({ id: 'heavy', x: 0.70, y: 0.25, z: 0, yaw: 0, lengthM: 4.8, baseRadiusM: 0.28, tipRadiusM: 0.24 }),
    );
    heavyTrunk.sleeping = true;
    const pushedHeavy = applyPlayerPushToLog(heavyTrunk, 0, 0, 0, 4.2, 0, 0.42, 1 / 60);
    expect(pushedHeavy).toBe(false);
    expect(heavyTrunk.vx).toBe(0);
    expect(heavyTrunk.sleeping).toBe(true);

    // Standing stationary against a log causes zero push / zero jitter
    const idleLog = makeSmall();
    idleLog.sleeping = true;
    const pushedIdle = applyPlayerPushToLog(idleLog, 0, 0, 0, 0, 0, 0.42, 1 / 60);
    expect(pushedIdle).toBe(false);
    expect(idleLog.sleeping).toBe(true);
  });

  it('finds all nearby candidates accurately via SpatialHashGrid broadphase (Test E)', () => {
    const grid = new SpatialHashGrid(4.0, 256);
    const items: Array<{ x: number; z: number; r: number }> = [];
    for (let i = 0; i < 64; i++) {
      items.push({
        x: ((i * 37) % 40) - 20,
        z: ((i * 53) % 40) - 20,
        r: 0.5 + (i % 4) * 0.4,
      });
    }
    grid.clear();
    for (let i = 0; i < items.length; i++) {
      grid.insert(i, items[i].x, items[i].z, items[i].r);
    }

    const found: number[] = [];
    const probe = items[0];
    grid.query(probe.x, probe.z, probe.r + 1.0, found);
    for (let i = 0; i < items.length; i++) {
      const dist = Math.hypot(items[i].x - probe.x, items[i].z - probe.z);
      if (dist <= items[i].r + probe.r + 1.0) {
        expect(found).toContain(i);
      }
    }
    // No duplicate entries returned
    expect(new Set(found).size).toBe(found.length);
  });
});

describe('multi-log stacking stability & performance suite (Tests A–G)', () => {
  function stepPile(
    bodies: ReturnType<typeof createPhysicalLogBody>[],
    frames: number,
    heightAt: (wx: number, wz: number) => number | null = () => 0,
  ): { candidatePairs: number; totalMs: number } {
    const grid = new SpatialHashGrid(4.0, 256);
    const query: number[] = [];
    const substeps = 3;
    const iters = 6;
    const subDt = (1 / 60) / substeps;
    let candidatePairs = 0;
    const t0 = performance.now();

    for (let f = 0; f < frames; f++) {
      for (let sub = 0; sub < substeps; sub++) {
        for (let i = 0; i < bodies.length; i++) {
          stepPhysicalLogBody(bodies[i], subDt, heightAt);
        }
        grid.clear();
        let anyAwake = false;
        for (let i = 0; i < bodies.length; i++) {
          const b = bodies[i];
          if (!b.sleeping) anyAwake = true;
          grid.insert(i, b.data.x, b.data.z, b.segLen * 0.55 + b.avgRadius + 0.12);
        }
        if (!anyAwake) break;

        for (let iter = 0; iter < iters; iter++) {
          for (let i = 0; i < bodies.length; i++) {
            const bi = bodies[i];
            if (bi.sleeping) continue;
            grid.query(bi.data.x, bi.data.z, bi.segLen * 0.55 + bi.avgRadius + 0.12, query);
            for (let k = 0; k < query.length; k++) {
              const j = query[k];
              if (j === i) continue;
              const bj = bodies[j];
              if (!bj.sleeping && j < i) continue;
              candidatePairs++;
              resolveLogLogCollision(bi, bj);
            }
          }
        }
        for (let i = 0; i < bodies.length; i++) {
          if (!bodies[i].sleeping) {
            clampLogAboveTerrain(bodies[i], heightAt);
          }
        }
      }
    }
    return { candidatePairs, totalMs: performance.now() - t0 };
  }

  it('Test A: two stacked perpendicular logs settle tightly without floating, clipping, or jitter', () => {
    const base = createPhysicalLogBody(makeLog({ id: 'a-base', x: 0, y: 0.22, z: 0, yaw: 0, lengthM: 2.8, baseRadiusM: 0.22, tipRadiusM: 0.20 }));
    const top = createPhysicalLogBody(makeLog({ id: 'a-top', x: 0, y: 1.05, z: 0, yaw: Math.PI * 0.5, lengthM: 2.6, baseRadiusM: 0.18, tipRadiusM: 0.17 }));
    base.sleeping = true;

    stepPile([base, top], 240);

    expect(top.sleeping).toBe(true);
    const epB = segmentEndpointsWorld(base.data);
    const epT = segmentEndpointsWorld(top.data);
    const cp = closestPointsBetweenSegments(
      epB.ax, epB.ay, epB.az, epB.bx, epB.by, epB.bz,
      epT.ax, epT.ay, epT.az, epT.bx, epT.by, epT.bz,
    );
    const rSum = epB.avgRadius + epT.avgRadius;
    const dist = Math.sqrt(cp.distSq);
    // Neither floating far above nor deeply clipping inside
    expect(dist).toBeGreaterThanOrEqual(rSum - 0.025);
    expect(dist).toBeLessThanOrEqual(rSum + 0.035);
    expect(Math.abs(top.data.pitch)).toBeLessThan(0.12);
  });

  it('Test B: three-log pile cradles the upper log naturally on both base logs', () => {
    const left = createPhysicalLogBody(makeLog({ id: 'b-l', x: -0.24, y: 0.20, z: 0, yaw: 0, lengthM: 3.0, baseRadiusM: 0.20, tipRadiusM: 0.19 }));
    const right = createPhysicalLogBody(makeLog({ id: 'b-r', x: 0.24, y: 0.20, z: 0, yaw: 0, lengthM: 3.0, baseRadiusM: 0.20, tipRadiusM: 0.19 }));
    const top = createPhysicalLogBody(makeLog({ id: 'b-top', x: 0, y: 0.85, z: 0, yaw: 0, lengthM: 2.8, baseRadiusM: 0.19, tipRadiusM: 0.18 }));
    left.sleeping = true;
    right.sleeping = true;

    stepPile([left, right, top], 240);

    expect(top.sleeping).toBe(true);
    expect(top.data.y).toBeGreaterThan(0.45);
    expect(top.data.y).toBeLessThan(0.68);
    expect(Math.abs(top.data.x)).toBeLessThan(0.15);
    expect(Math.abs(top.data.pitch)).toBeLessThan(0.12);
  });

  it('Test C: four parallel tapered logs placed side-by-side do not merge, overlap, or twitch endlessly', () => {
    const logs = [0, 1, 2, 3].map((idx) =>
      createPhysicalLogBody(
        makeLog({
          id: `c-${idx}`,
          x: idx * 0.42,
          y: 0.22,
          z: 0,
          yaw: 0,
          lengthM: 3.2,
          baseRadiusM: 0.21,
          tipRadiusM: 0.16,
          seed: 0.1 + idx * 0.17,
        }),
      ),
    );
    stepPile(logs, 240);

    for (const l of logs) {
      expect(l.sleeping).toBe(true);
    }
    // Check adjacent pairs are cleanly separated without merging
    const xs = logs.map((l) => l.data.x).sort((a, b) => a - b);
    for (let i = 0; i < xs.length - 1; i++) {
      expect(xs[i + 1] - xs[i]).toBeGreaterThan(0.32);
    }
  });

  it('Test D: small on large & large on small settle sensibly, and cantilevered logs tip down instead of floating', () => {
    // 1) Small cut piece on large trunk
    const bigBase = createPhysicalLogBody(makeLog({ id: 'd-big', x: 0, y: 0.26, z: 0, yaw: 0, lengthM: 4.0, baseRadiusM: 0.26, tipRadiusM: 0.24 }));
    const smallTop = createPhysicalLogBody(makeLog({ id: 'd-small', x: 0, y: 0.90, z: 0, yaw: Math.PI * 0.5, lengthM: 0.9, baseRadiusM: 0.12, tipRadiusM: 0.11 }));
    bigBase.sleeping = true;
    stepPile([bigBase, smallTop], 240);
    expect(smallTop.sleeping).toBe(true);
    expect(smallTop.data.y).toBeGreaterThan(bigBase.data.y + 0.30);

    // 2) Cantilevered off-center log resting near one end MUST tip downward under gravity instead of floating!
    const fulcrum = createPhysicalLogBody(makeLog({ id: 'd-fulc', x: 0, y: 0.24, z: 0, yaw: 0, lengthM: 3.0, baseRadiusM: 0.24, tipRadiusM: 0.24 }));
    const plank = createPhysicalLogBody(makeLog({ id: 'd-plank', x: 0.95, y: 0.72, z: 0, yaw: Math.PI * 0.5, lengthM: 3.0, baseRadiusM: 0.14, tipRadiusM: 0.14 }));
    fulcrum.sleeping = true;
    stepPile([fulcrum, plank], 240);
    const epP = segmentEndpointsWorld(plank.data);
    const lowestEndY = Math.min(epP.ay, epP.by);
    // Unsupported end must have tipped down near the ground — NOT levitating at y ~ 0.72!
    expect(lowestEndY).toBeLessThan(0.32);
    expect(Math.abs(plank.data.pitch)).toBeGreaterThan(0.12);
  });

  it('Test E: pushing one log in a stable pile wakes touching neighbors while distant logs stay asleep', () => {
    const a = createPhysicalLogBody(makeLog({ id: 'e-a', x: 0, y: 0.18, z: 0, yaw: 0, lengthM: 1.4, baseRadiusM: 0.16, tipRadiusM: 0.16 }));
    const b = createPhysicalLogBody(makeLog({ id: 'e-b', x: 0.34, y: 0.18, z: 0, yaw: 0, lengthM: 1.4, baseRadiusM: 0.16, tipRadiusM: 0.16 }));
    const far = createPhysicalLogBody(makeLog({ id: 'e-far', x: 12, y: 0.18, z: 12, yaw: 0, lengthM: 1.4, baseRadiusM: 0.16, tipRadiusM: 0.16 }));
    a.sleeping = true;
    b.sleeping = true;
    far.sleeping = true;

    const pushed = applyPlayerPushToLog(a, -0.56, 0, 0, 4.2, 0, 0.42, 1 / 60);
    expect(pushed).toBe(true);
    expect(a.sleeping).toBe(false);

    stepPile([a, b, far], 10);
    expect(b.data.x).toBeGreaterThan(0.34);
    expect(far.sleeping).toBe(true);
  });

  it('Test F: long-term 8-second undisturbed pile stays locked with zero drift, floating, or sinking', () => {
    const left = createPhysicalLogBody(makeLog({ id: 'f-l', x: -0.24, y: 0.20, z: 0, yaw: 0, lengthM: 3.0, baseRadiusM: 0.20, tipRadiusM: 0.19 }));
    const right = createPhysicalLogBody(makeLog({ id: 'f-r', x: 0.24, y: 0.20, z: 0, yaw: 0, lengthM: 3.0, baseRadiusM: 0.20, tipRadiusM: 0.19 }));
    const top = createPhysicalLogBody(makeLog({ id: 'f-top', x: 0, y: 0.65, z: 0, yaw: 0, lengthM: 2.8, baseRadiusM: 0.19, tipRadiusM: 0.18 }));
    stepPile([left, right, top], 180);

    const snapX = top.data.x;
    const snapY = top.data.y;
    const snapZ = top.data.z;
    const snapPitch = top.data.pitch;

    // Leave undisturbed for 8 full simulated seconds (480 frames)
    stepPile([left, right, top], 480);

    expect(top.sleeping).toBe(true);
    expect(Math.abs(top.data.x - snapX)).toBeLessThan(0.005);
    expect(Math.abs(top.data.y - snapY)).toBeLessThan(0.005);
    expect(Math.abs(top.data.z - snapZ)).toBeLessThan(0.005);
    expect(Math.abs(top.data.pitch - snapPitch)).toBeLessThan(0.005);
  });

  it('Test G: spatial broadphase keeps 32 simultaneous logs fast with far fewer checks than O(N²)', () => {
    const logs: ReturnType<typeof createPhysicalLogBody>[] = [];
    for (let i = 0; i < 32; i++) {
      const gx = (i % 8) * 3.5;
      const gz = Math.floor(i / 8) * 3.5;
      logs.push(
        createPhysicalLogBody(
          makeLog({
            id: `g-${i}`,
            x: gx,
            y: 0.55 + (i % 3) * 0.1,
            z: gz,
            yaw: (i * 0.6) % Math.PI,
            lengthM: 2.2,
            baseRadiusM: 0.18,
            tipRadiusM: 0.15,
            seed: 0.05 + i * 0.03,
          }),
        ),
      );
    }

    const res = stepPile(logs, 60);
    const bruteForceMax = 60 * 3 * 6 * ((32 * 31) / 2);
    expect(res.candidatePairs).toBeLessThan(bruteForceMax * 0.35);
    expect(res.totalMs).toBeLessThan(400);
  });

  it('Test H: V-angled flared logs and wedged oak piles do not clip into each other or sleep while deeply overlapping', () => {
    const mkLog = (
      id: string,
      woodItem: 'wood_birch' | 'wood_oak',
      x: number,
      y: number,
      z: number,
      yaw: number,
      len: number,
      r0: number,
      r1: number,
    ) =>
      createPhysicalLogBody(
        makeLog({ id, woodItem, x, y, z, yaw, lengthM: len, baseRadiusM: r0, tipRadiusM: r1, bendX: 0, bendY: 0, seed: 0.37 }),
      );

    const scenarios = [
      // Narrow V birch pair alone (previously clipped ~48 cm while sleeping)
      [
        mkLog('bL', 'wood_birch', -0.28, 0.26, 0.0, -0.18, 4.5, 0.28, 0.18),
        mkLog('bR', 'wood_birch', 0.28, 0.26, 0.0, 0.18, 4.5, 0.28, 0.18),
      ],
      // Narrow V birch corridor with 3 oak logs wedged inside/above
      [
        mkLog('bL', 'wood_birch', -0.32, 0.26, 0.0, -0.18, 4.5, 0.28, 0.18),
        mkLog('bR', 'wood_birch', 0.32, 0.26, 0.0, 0.18, 4.5, 0.28, 0.18),
        mkLog('o1', 'wood_oak', -0.14, 0.22, 0.8, 0.05, 2.3, 0.18, 0.16),
        mkLog('o2', 'wood_oak', 0.14, 0.22, 0.8, -0.05, 2.3, 0.18, 0.16),
        mkLog('o3', 'wood_oak', 0.0, 0.58, 0.5, 0.10, 2.2, 0.17, 0.15),
      ],
      // Opposite V crossing tips (previously clipped ~17.7 cm while sleeping)
      [
        mkLog('bL', 'wood_birch', -0.55, 0.26, 0.0, 0.22, 4.5, 0.28, 0.18),
        mkLog('bR', 'wood_birch', 0.55, 0.26, 0.0, -0.22, 4.5, 0.28, 0.18),
        mkLog('o1', 'wood_oak', 0.0, 0.20, 0.0, 0.02, 2.4, 0.19, 0.16),
        mkLog('o2', 'wood_oak', 0.0, 0.56, 0.2, -0.15, 2.2, 0.18, 0.16),
        mkLog('o3', 'wood_oak', 0.05, 0.90, 0.1, 0.14, 2.1, 0.17, 0.15),
      ],
    ];

    for (const pile of scenarios) {
      stepPile(pile, 300);
      for (let i = 0; i < pile.length; i++) {
        for (let j = i + 1; j < pile.length; j++) {
          const epA = segmentEndpointsWorld(pile[i].data);
          const epB = segmentEndpointsWorld(pile[j].data);
          const cp = closestPointsBetweenSegments(
            epA.ax, epA.ay, epA.az, epA.bx, epA.by, epA.bz,
            epB.ax, epB.ay, epB.az, epB.bx, epB.by, epB.bz,
          );
          const rA = epA.radiusA + (epA.radiusB - epA.radiusA) * cp.s;
          const rB = epB.radiusA + (epB.radiusB - epB.radiusA) * cp.t;
          const pen = rA + rB - Math.sqrt(cp.distSq);
          expect(pen).toBeLessThan(0.02);
        }
      }
    }
  });
});

