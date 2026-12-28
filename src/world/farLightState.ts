/**
 * Pure long-range light-source visibility math (zero Three.js/DOM imports).
 * Shared by campfires, torches, and every future world light source so both
 * the light source itself and its surrounding ground light radius stay clearly
 * visible from kilometers away across valleys, forests, and distance fog.
 */

/** Max range (meters) for dynamic hardware PointLight pool selection (raised from ~45m). */
export const FAR_LIGHT_POOL_MAX_DIST_M = 6000;

/** Max distance (meters) at which distant light-radius pools and beacons render. */
export const FAR_LIGHT_VISIBILITY_DIST_M = 12000;

/** Default ground light radius (meters) reported by standard sources. */
export const CAMPFIRE_FAR_LIGHT_RADIUS_M = 13.5;
export const TORCH_FAR_LIGHT_RADIUS_M = 9.0;

export interface FarLightSourceDesc {
  id: string;
  /** Logical owner group (e.g. 'campfire', 'torch', 'lantern', 'beacon') for clean batch clears. */
  source: string;
  x: number;
  y: number;
  z: number;
  /** Surface normal for aligning the distant ground light-radius pool cleanly to terrain. */
  nx: number;
  ny: number;
  nz: number;
  /** World-space light radius in meters (diameter = radius * 2). */
  lightRadiusM: number;
  /** Vertical offset above (x, y, z) where the flame/bulb center sits (meters). */
  flameHeightM: number;
  /** Linear hex color tint (e.g. 0xe88636). */
  colorHex: number;
  /** Relative brightness multiplier (e.g. 1.0 campfire, 0.72 torch). */
  strength: number;
  /** Burn/power factor in [0, 1] (0 = off, smoothly fades dying campfires). */
  burnFactor: number;
  /** Flicker multiplier around ~0.85..1.15. */
  flickerMult: number;
}

export interface FarLightVisualSample {
  visible: boolean;
  /** Radius in meters of the fog-bypassing ground light pool disc. */
  groundRadiusM: number;
  /** Opacity [0, 1] of the ground light pool disc. */
  groundOpacity: number;
  /** Slight vertical lift (meters) above terrain to prevent z-fighting at multi-km range. */
  groundLiftM: number;
  /** Billboard scale (meters) of the warm atmospheric halo around the flame. */
  haloScaleM: number;
  /** Opacity [0, 1] of the warm halo. */
  haloOpacity: number;
  /** Billboard scale (meters) of the crisp distant flame pin/beacon. */
  pinScaleM: number;
  /** Opacity [0, 1] of the crisp distant flame pin/beacon. */
  pinOpacity: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Computes seamless distance-scaled visuals for any world light source from
 * 0 m up to FAR_LIGHT_VISIBILITY_DIST_M (12 km).
 *
 * Key goals:
 * - Up close (< ~24m): stays very subtle so it blends cleanly with real PointLight
 *   shading without blowing out the campfire or torch.
 * - Mid to far (30m -> 6km+): restores & maintains the full warm ground light
 *   radius AND a clear distant flickering beacon even when terrain fog washes out
 *   the underlying terrain mesh or the source falls outside the PointLight budget.
 * - Dying campfires (`burnFactor -> 0`) smoothly shrink and extinguish everything.
 */
export function computeFarLightVisuals(
  distM: number,
  lightRadiusM: number,
  strength: number,
  nightFactor: number,
  burnFactor: number,
  flickerMult: number,
  underwater = false,
): FarLightVisualSample {
  const burn = clamp01(burnFactor);
  const str = Math.max(0, Number.isFinite(strength) ? strength : 1);
  if (burn <= 0.01 || str <= 0.01 || !Number.isFinite(distM) || distM > FAR_LIGHT_VISIBILITY_DIST_M) {
    return {
      visible: false,
      groundRadiusM: 0,
      groundOpacity: 0,
      groundLiftM: 0,
      haloScaleM: 0,
      haloOpacity: 0,
      pinScaleM: 0,
      pinOpacity: 0,
    };
  }

  const d = Math.max(0, distM);
  const nf = clamp01(nightFactor);
  const flick = Math.max(0.55, Math.min(1.45, Number.isFinite(flickerMult) ? flickerMult : 1));
  const uwFade = underwater ? 0.14 : 1.0;

  // Fade out gracefully only at the extreme horizon (9.5km -> 12km)
  const farCutoff = 1 - smoothstep(9500, FAR_LIGHT_VISIBILITY_DIST_M, d);

  // PURE real PointLight up close (< 55m): ZERO flat overlay mesh clipping logs/grass/stones!
  // Smoothly dissolve in the distant light-radius pool across 55m -> 150m as terrain fog begins to eat real light.
  const groundFadeIn = smoothstep(55, 150, d);
  const farBoost = smoothstep(220, 1600, d);
  const baseRadius = Math.max(2.0, Number.isFinite(lightRadiusM) ? lightRadiusM : 10);

  // Keep true ground radius at mid distance; gently broaden past ~260m so it remains readable from 1-5 km away
  const ultraFarSpread = Math.min(2.4, 1 + Math.max(0, d - 260) / 1800);
  const groundRadiusM = baseRadius * (0.52 + burn * 0.48) * ultraFarSpread * (0.94 + flick * 0.06);

  // Soft diffused warm pool at night, gentle at dusk/dawn, subtle at noon (never a harsh solid sheet)
  const dayNightGround = 0.08 + nf * 0.42;
  const groundOpacity = Math.min(
    0.58,
    groundFadeIn *
      (dayNightGround + farBoost * 0.14) *
      Math.pow(burn, 1.05) *
      str *
      (0.88 + flick * 0.12) *
      farCutoff *
      uwFade,
  );

  // Distance-scaled vertical lift prevents 24-bit depth z-fighting on sloped ground far away
  const groundLiftM = Math.min(2.6, 0.12 + d * 0.0007);

  // Distant warm atmospheric halo around the fire (starts fading in gently at 38m -> 105m)
  const haloFadeIn = smoothstep(38, 105, d);
  const minHaloWorld = 1.6 * (0.35 + burn * 0.65);
  const angularHalo = Math.min(90, d * 0.011);
  const haloScaleM = Math.max(minHaloWorld, angularHalo * (0.55 + burn * 0.45)) * str * (0.92 + flick * 0.10);
  const haloOpacity = Math.min(
    0.62,
    haloFadeIn * (0.12 + nf * 0.42 + farBoost * 0.08) * Math.pow(burn, 1.08) * str * flick * farCutoff * uwFade,
  );

  // Crisp hot-core flame pin visible across kilometers through fog/haze (starts fading in at 52m -> 130m)
  const pinFadeIn = smoothstep(52, 130, d);
  const angularPin = Math.min(26, 0.72 + d * 0.0042);
  const pinScaleM = Math.max(0.45, angularPin * (0.45 + burn * 0.55)) * Math.sqrt(str) * (0.9 + flick * 0.12);
  const pinOpacity = Math.min(
    0.9,
    pinFadeIn * (0.34 + nf * 0.54) * Math.pow(burn, 0.95) * str * flick * farCutoff * uwFade,
  );

  return {
    visible: groundOpacity > 0.004 || haloOpacity > 0.004 || pinOpacity > 0.004,
    groundRadiusM,
    groundOpacity,
    groundLiftM,
    haloScaleM,
    haloOpacity,
    pinScaleM,
    pinOpacity,
  };
}
