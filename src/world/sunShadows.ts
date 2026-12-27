/**
 * Zero-stutter Directional Sun Shadow controller:
 * - Uses Three.js PCFShadowMap with autoUpdate = false (never bakes every frame).
 * - Keeps sun.castShadow constant during gameplay when real shadows are enabled so shaders NEVER recompile mid-play.
 * - Re-bakes ONLY when:
 *   1. Forced (map load, teleport, options/time jump, sunrise), OR
 *   2. Sun direction moved >= 0.5° since the last bake (works even while standing completely still), OR
 *   3. Player moved horizontally >= 4.0 m since the last bake.
 * - Snaps orthographic shadow frustum origin to exact light-space texel increments to prevent shimmer/crawl.
 * - Zero per-frame heap allocations; never attaches shadows to torches.
 */

import * as THREE from 'three';

export type SunShadowQuality = 'low' | 'medium' | 'high';

export interface SunShadowPresetSpec {
  mapSize: number;
  halfExtentM: number;
  shadowRadius: number;
  bias: number;
  normalBias: number;
  intensity: number;
}

export const SUN_SHADOW_PRESETS: Record<SunShadowQuality, SunShadowPresetSpec> = {
  low: {
    mapSize: 1024,
    halfExtentM: 120,
    shadowRadius: 1.2,
    bias: -0.00026,
    normalBias: 0.14,
    intensity: 0.72,
  },
  medium: {
    mapSize: 2048,
    halfExtentM: 220,
    shadowRadius: 1.6,
    bias: -0.00024,
    normalBias: 0.12,
    intensity: 0.74,
  },
  high: {
    mapSize: 2048,
    halfExtentM: 340,
    shadowRadius: 1.7,
    bias: -0.00021,
    normalBias: 0.18,
    intensity: 0.76,
  },
};

export const SUN_REBAKE_ANGLE_DEG = 0.5;
export const SUN_REBAKE_ANGLE_RAD = (SUN_REBAKE_ANGLE_DEG * Math.PI) / 180;
export const SUN_REBAKE_COS_THRESHOLD = Math.cos(SUN_REBAKE_ANGLE_RAD);
export const SUN_REBAKE_MOVE_M = 4.0;
export const SUN_SHADOW_DISTANCE_M = 480;
export const SUN_SHADOW_CAM_FAR_PAD_M = 120;
export const SUN_SHADOW_CAM_FAR = SUN_SHADOW_DISTANCE_M * 2 + SUN_SHADOW_CAM_FAR_PAD_M;
export const SUN_SHADOW_MIN_ELEV_Y = 0.08;
export const SUN_SHADOW_EDGE_FADE_MARKER = '/* psx-shadow-edge-fade */';

const PCF_TAIL_REGEX =
  /(vogelDiskSample\(\s*4,\s*5,\s*phi\s*\)\s*\*\s*radius,\s*shadowCoord\.z\s*\)\s*\)\s*\)\s*\*\s*0\.2;\s*\}\s*)return mix\(\s*1\.0,\s*shadow,\s*shadowIntensity\s*\);/;

const PCF_FADE_RETURN = `${SUN_SHADOW_EDGE_FADE_MARKER}
			float psxEdgeX = min( shadowCoord.x, 1.0 - shadowCoord.x );
			float psxEdgeY = min( shadowCoord.y, 1.0 - shadowCoord.y );
			float psxBoxEdge = smoothstep( 0.0, 0.16, min( psxEdgeX, psxEdgeY ) );
			float psxRadialEdge = 1.0 - smoothstep( 0.74, 0.99, length( shadowCoord.xy - vec2( 0.5 ) ) * 2.0 );
			#ifdef USE_REVERSED_DEPTH_BUFFER
				float psxDepthFade = 1.0;
			#else
				float psxDepthFade = 1.0 - smoothstep( 0.90, 1.0, shadowCoord.z );
			#endif
			float psxEdgeFade = psxBoxEdge * psxRadialEdge * psxDepthFade;
			return mix( 1.0, shadow, shadowIntensity * psxEdgeFade );`;

/**
 * Pure, idempotent patcher that adds a smooth radial/box/depth border fade to Three.js's
 * PCFShadowMap getShadow() chunk so distant shadows dissolve naturally instead of snapping
 * along a hard rectangular frustum boundary across lakes and shores.
 */
export function patchShadowChunkEdgeFade(source: string): string {
  if (source.includes(SUN_SHADOW_EDGE_FADE_MARKER)) {
    return source;
  }
  return source.replace(PCF_TAIL_REGEX, `$1${PCF_FADE_RETURN}`);
}

export function ensureShadowEdgeFadePatch(): boolean {
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  if (typeof chunk !== 'string') return false;
  const patched = patchShadowChunkEdgeFade(chunk);
  if (patched !== chunk) {
    THREE.ShaderChunk.shadowmap_pars_fragment = patched;
    return true;
  }
  return chunk.includes(SUN_SHADOW_EDGE_FADE_MARKER);
}

export interface SunShadowRebakeInput {
  hasBakedOnce: boolean;
  force: boolean;
  playerX: number;
  playerZ: number;
  lastBakeX: number;
  lastBakeZ: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  lastDirX: number;
  lastDirY: number;
  lastDirZ: number;
  sunLit: boolean;
  lastSunLit: boolean;
  maxMoveM?: number;
  cosMaxAngle?: number;
}

/** Pure decision helper: determines whether sun shadow map needs re-baking this frame. */
export function shouldRebakeSunShadow(input: SunShadowRebakeInput): boolean {
  if (!input.sunLit) return false;
  if (input.force || !input.hasBakedOnce || !input.lastSunLit) return true;

  const moveM = input.maxMoveM ?? SUN_REBAKE_MOVE_M;
  const dx = input.playerX - input.lastBakeX;
  const dz = input.playerZ - input.lastBakeZ;
  if (dx * dx + dz * dz >= moveM * moveM) return true;

  const cosThresh = input.cosMaxAngle ?? SUN_REBAKE_COS_THRESHOLD;
  const dot = input.dirX * input.lastDirX + input.dirY * input.lastDirY + input.dirZ * input.lastDirZ;
  return dot <= cosThresh;
}

/**
 * Normalizes light direction with a safe horizon floor so ultra-low grazing angles
 * never stretch depth precision across km while still tracking horizontal sun motion.
 */
export function computeEffectiveShadowDir(
  dirX: number,
  dirY: number,
  dirZ: number,
  out: { x: number; y: number; z: number },
): void {
  const cy = Math.max(SUN_SHADOW_MIN_ELEV_Y, dirY);
  const len = Math.hypot(dirX, cy, dirZ) || 1;
  out.x = dirX / len;
  out.y = cy / len;
  out.z = dirZ / len;
}

/**
 * Projects target position into light space and snaps lateral coordinates to exact world-space
 * shadow texel increments, eliminating sub-texel shadow edge shimmer on re-bakes.
 */
export function computeTexelSnappedOrigin(
  px: number,
  py: number,
  pz: number,
  dirX: number,
  dirY: number,
  dirZ: number,
  halfExtentM: number,
  mapSize: number,
  out: { x: number; y: number; z: number },
): void {
  const texelSize = (2 * halfExtentM) / Math.max(1, mapSize);
  const dLen = Math.hypot(dirX, dirY, dirZ) || 1;
  const zx = dirX / dLen;
  const zy = dirY / dLen;
  const zz = dirZ / dLen;

  // xAxis = normalize(worldUp x zAxis) = (zz, 0, -zx) normalized
  let xx = zz;
  let xz = -zx;
  const xLen = Math.hypot(xx, xz);
  if (xLen > 1e-5) {
    xx /= xLen;
    xz /= xLen;
  } else {
    xx = 1;
    xz = 0;
  }

  // yAxis = zAxis x xAxis (already unit length)
  const yx = zy * xz;
  const yy = zz * xx - zx * xz;
  const yz = -zy * xx;

  const u = px * xx + pz * xz;
  const v = px * yx + py * yy + pz * yz;
  const w = px * zx + py * zy + pz * zz;

  const su = Math.round(u / texelSize) * texelSize;
  const sv = Math.round(v / texelSize) * texelSize;

  out.x = xx * su + yx * sv + zx * w;
  out.y = yy * sv + zy * w;
  out.z = xz * su + yz * sv + zz * w;
}

const _effDir = { x: 0.4, y: 0.7, z: 0.3 };
const _snapped = { x: 0, y: 0, z: 0 };

export class SunShadowController {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly sun: THREE.DirectionalLight;
  private enabled = false;
  private quality: SunShadowQuality = 'medium';
  private forcePending = true;
  private hasBakedOnce = false;
  private lastSunLit = false;
  private lastBakeX = 0;
  private lastBakeZ = 0;
  private lastDirX = 0;
  private lastDirY = 1;
  private lastDirZ = 0;
  private bakedTargetX = 0;
  private bakedTargetY = 0;
  private bakedTargetZ = 0;

  constructor(renderer: THREE.WebGLRenderer, sun: THREE.DirectionalLight) {
    ensureShadowEdgeFadePatch();
    this.renderer = renderer;
    this.sun = sun;
    renderer.shadowMap.enabled = false;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = false;
    sun.shadow.autoUpdate = false;
    sun.shadow.needsUpdate = false;
    sun.castShadow = false;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getQuality(): SunShadowQuality {
    return this.quality;
  }

  markDirty(): void {
    this.forcePending = true;
  }

  setConfig(enabled: boolean, quality: SunShadowQuality): void {
    const spec = SUN_SHADOW_PRESETS[quality];
    const sizeChanged = this.sun.shadow.mapSize.x !== spec.mapSize;
    const extentChanged = Math.abs(this.sun.shadow.camera.right - spec.halfExtentM) > 0.1;
    const farChanged = Math.abs(this.sun.shadow.camera.far - SUN_SHADOW_CAM_FAR) > 1;

    if (enabled === this.enabled && quality === this.quality && !sizeChanged && !extentChanged && !farChanged) {
      return;
    }

    this.enabled = enabled;
    this.quality = quality;

    this.renderer.shadowMap.enabled = enabled;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.sun.castShadow = enabled;
    this.sun.shadow.autoUpdate = false;
    this.sun.shadow.radius = spec.shadowRadius;
    this.sun.shadow.bias = spec.bias;
    this.sun.shadow.normalBias = spec.normalBias;
    this.sun.shadow.intensity = spec.intensity;

    if (sizeChanged || extentChanged || farChanged) {
      if (sizeChanged && this.sun.shadow.map) {
        this.sun.shadow.dispose();
      }
      this.sun.shadow.mapSize.set(spec.mapSize, spec.mapSize);
      const cam = this.sun.shadow.camera;
      cam.left = -spec.halfExtentM;
      cam.right = spec.halfExtentM;
      cam.top = spec.halfExtentM;
      cam.bottom = -spec.halfExtentM;
      cam.near = 2;
      cam.far = SUN_SHADOW_CAM_FAR;
      cam.updateProjectionMatrix();
    }

    if (enabled) {
      this.hasBakedOnce = false;
      this.forcePending = true;
    } else {
      this.renderer.shadowMap.needsUpdate = false;
      this.sun.shadow.needsUpdate = false;
    }
  }

  /**
   * Updates directional sun position/target and schedules a single shadow bake ONLY when
   * the sun moved >= 0.5° (even while standing still), the player moved >= 4 m, or forced.
   * Returns true if a re-bake was triggered this frame.
   */
  update(
    playerX: number,
    playerY: number,
    playerZ: number,
    rawDirX: number,
    rawDirY: number,
    rawDirZ: number,
    sunIntensity: number,
    isMoonlight: boolean,
  ): boolean {
    if (!this.enabled) {
      this.sun.target.position.set(playerX, playerY, playerZ);
      this.sun.position.set(
        playerX + rawDirX * 120,
        playerY + rawDirY * 120,
        playerZ + rawDirZ * 120,
      );
      this.sun.target.updateMatrixWorld();
      this.renderer.shadowMap.needsUpdate = false;
      this.sun.shadow.needsUpdate = false;
      return false;
    }

    computeEffectiveShadowDir(rawDirX, rawDirY, rawDirZ, _effDir);
    const sunLit = sunIntensity > 0.004;
    const spec = SUN_SHADOW_PRESETS[this.quality];

    // Gently soften shadow strength near grazing dawn/dusk or subtle moonlight
    const horizonFade = Math.min(1, Math.max(0, (rawDirY + 0.03) / 0.14));
    this.sun.shadow.intensity = spec.intensity * (isMoonlight ? 0.65 : 0.45 + 0.55 * horizonFade);

    const rebake = shouldRebakeSunShadow({
      hasBakedOnce: this.hasBakedOnce,
      force: this.forcePending,
      playerX,
      playerZ,
      lastBakeX: this.lastBakeX,
      lastBakeZ: this.lastBakeZ,
      dirX: _effDir.x,
      dirY: _effDir.y,
      dirZ: _effDir.z,
      lastDirX: this.lastDirX,
      lastDirY: this.lastDirY,
      lastDirZ: this.lastDirZ,
      sunLit,
      lastSunLit: this.lastSunLit,
    });

    this.lastSunLit = sunLit;

    if (rebake) {
      computeTexelSnappedOrigin(
        playerX,
        playerY,
        playerZ,
        _effDir.x,
        _effDir.y,
        _effDir.z,
        spec.halfExtentM,
        spec.mapSize,
        _snapped,
      );
      this.bakedTargetX = _snapped.x;
      this.bakedTargetY = _snapped.y;
      this.bakedTargetZ = _snapped.z;
      this.lastBakeX = playerX;
      this.lastBakeZ = playerZ;
      this.lastDirX = _effDir.x;
      this.lastDirY = _effDir.y;
      this.lastDirZ = _effDir.z;
      this.hasBakedOnce = true;
      this.forcePending = false;

      this.sun.target.position.set(this.bakedTargetX, this.bakedTargetY, this.bakedTargetZ);
      this.sun.position.set(
        this.bakedTargetX + _effDir.x * SUN_SHADOW_DISTANCE_M,
        this.bakedTargetY + _effDir.y * SUN_SHADOW_DISTANCE_M,
        this.bakedTargetZ + _effDir.z * SUN_SHADOW_DISTANCE_M,
      );
      this.sun.target.updateMatrixWorld();
      this.sun.updateMatrixWorld();

      this.sun.shadow.needsUpdate = true;
      this.renderer.shadowMap.needsUpdate = true;
      return true;
    }

    // Smoothly track diffuse light direction between bakes without rebuilding shadow map
    this.sun.target.position.set(this.bakedTargetX, this.bakedTargetY, this.bakedTargetZ);
    this.sun.position.set(
      this.bakedTargetX + rawDirX * SUN_SHADOW_DISTANCE_M,
      this.bakedTargetY + rawDirY * SUN_SHADOW_DISTANCE_M,
      this.bakedTargetZ + rawDirZ * SUN_SHADOW_DISTANCE_M,
    );
    this.sun.target.updateMatrixWorld();
    this.sun.shadow.needsUpdate = false;
    this.renderer.shadowMap.needsUpdate = false;
    return false;
  }
}
