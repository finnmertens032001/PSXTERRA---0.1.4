import { describe, expect, it } from 'vitest';
import {
  CAMPFIRE_FAR_LIGHT_RADIUS_M,
  computeFarLightVisuals,
  FAR_LIGHT_POOL_MAX_DIST_M,
  FAR_LIGHT_VISIBILITY_DIST_M,
  TORCH_FAR_LIGHT_RADIUS_M,
} from '../world/farLightState';

describe('computeFarLightVisuals', () => {
  it('keeps pure real lighting up close (zero overlay mesh) and fades in seamlessly for far distance', () => {
    const close = computeFarLightVisuals(6, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);
    const yard = computeFarLightVisuals(35, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);
    const transition = computeFarLightVisuals(95, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);
    const mid = computeFarLightVisuals(250, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);
    const km2 = computeFarLightVisuals(2000, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);
    const km5 = computeFarLightVisuals(5000, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);

    expect(FAR_LIGHT_POOL_MAX_DIST_M).toBeGreaterThanOrEqual(5000);
    // Zero flat ground mesh, halo, or pin up close so pure real PointLight renders cleanly
    expect(close.visible).toBe(false);
    expect(close.groundOpacity).toBe(0);
    expect(yard.groundOpacity).toBe(0);
    expect(yard.haloOpacity).toBe(0);
    expect(yard.pinOpacity).toBe(0);

    // Smooth crossfade band around 55m -> 150m
    expect(transition.visible).toBe(true);
    expect(transition.groundOpacity).toBeGreaterThan(0.05);
    expect(transition.groundOpacity).toBeLessThan(mid.groundOpacity);

    // At 2km and 5km, full ground light radius & distant beacon pin remain unmistakably visible
    expect(km2.groundRadiusM).toBeGreaterThan(CAMPFIRE_FAR_LIGHT_RADIUS_M);
    expect(km2.groundOpacity).toBeGreaterThan(0.45);
    expect(km2.pinOpacity).toBeGreaterThan(0.7);
    expect(km2.haloScaleM).toBeGreaterThan(15);

    expect(km5.groundRadiusM).toBeGreaterThan(km2.groundRadiusM);
    expect(km5.groundOpacity).toBeGreaterThan(0.45);
    expect(km5.pinOpacity).toBeGreaterThan(0.7);
    expect(km5.groundLiftM).toBeGreaterThan(transition.groundLiftM);
  });

  it('scales torch light radius proportionally and keeps it readable at 1.5km', () => {
    const torchFar = computeFarLightVisuals(1500, TORCH_FAR_LIGHT_RADIUS_M, 0.78, 1.0, 1.0, 1.0);
    const fireFar = computeFarLightVisuals(1500, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);

    expect(torchFar.visible).toBe(true);
    expect(torchFar.groundRadiusM).toBeLessThan(fireFar.groundRadiusM);
    expect(torchFar.groundOpacity).toBeGreaterThan(0.35);
    expect(torchFar.pinOpacity).toBeGreaterThan(0.55);
  });

  it('softens in bright daytime while remaining subtly visible across distance', () => {
    const noon = computeFarLightVisuals(1800, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 0.0, 1.0, 1.0);
    const night = computeFarLightVisuals(1800, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);

    expect(noon.visible).toBe(true);
    expect(noon.groundOpacity).toBeGreaterThan(0.08);
    expect(noon.groundOpacity).toBeLessThan(night.groundOpacity * 0.45);
    expect(noon.pinOpacity).toBeGreaterThan(0.25);
    expect(noon.pinOpacity).toBeLessThan(night.pinOpacity);
  });

  it('shrinks and fades smoothly as campfire dies and hides completely when out or beyond max horizon', () => {
    const full = computeFarLightVisuals(1000, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);
    const dying = computeFarLightVisuals(1000, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 0.35, 1.0);
    const out = computeFarLightVisuals(1000, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 0.0, 1.0);
    const beyond = computeFarLightVisuals(FAR_LIGHT_VISIBILITY_DIST_M + 500, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0);

    expect(dying.groundRadiusM).toBeLessThan(full.groundRadiusM);
    expect(dying.groundOpacity).toBeLessThan(full.groundOpacity);
    expect(dying.haloScaleM).toBeLessThan(full.haloScaleM);
    expect(dying.pinOpacity).toBeLessThan(full.pinOpacity);

    expect(out.visible).toBe(false);
    expect(out.groundOpacity).toBe(0);
    expect(beyond.visible).toBe(false);
  });

  it('attenuates cleanly when player camera is underwater', () => {
    const above = computeFarLightVisuals(800, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0, false);
    const under = computeFarLightVisuals(800, CAMPFIRE_FAR_LIGHT_RADIUS_M, 1.0, 1.0, 1.0, 1.0, true);
    expect(under.groundOpacity).toBeLessThan(above.groundOpacity * 0.2);
    expect(under.pinOpacity).toBeLessThan(above.pinOpacity * 0.2);
  });
});
