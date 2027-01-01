/**
 * Meadow-integrated low-poly 3D Living Grass Renderer for PSXterra.
 *
 * Key design choices:
 * - Only 4 draw calls total: 3 near 3D blade-cluster InstancedMesh variants + 1 mid-LOD variant.
 * - Chunk-based streaming (24 m x 24 m cells) with deterministic seed generation and amortized
 *   cell builds (max 2 cells/frame during gameplay, instant pre-warm on spawn/teleport).
 * - Shares PSXterra's existing MeshLambertMaterial lighting, torch wrap-fill, cloud shadows,
 *   wetness, snow frosting, golden glade tint, fog, and atmosphere wind uniforms.
 * - Samples the sliding-window RGBA8 GrassInteractionField in the vertex shader (zero CPU
 *   per-blade physics, WebGL1/HD 4400/SwiftShader safe) for player feet, resting/dragged logs,
 *   stools, campfires, and smooth gradual recovery.
 */

import * as THREE from 'three';
import { clamp, lerp } from '../core/math';
import { hash2D } from '../core/noise';
import type { HeightSampler } from '../terrain/heightSampler';
import { BIOME_GRASS } from '../terrain/mapTypes';
import { MAX_ACTIVE_GLADES, type SunnyGladeSite } from './sunnyGlade';
import { GrassInteractionField } from './grassInteractionField';
import {
  buildGrassClusterGeometryData,
  computeGrassClusterTint,
  evaluateGrassHabitat,
  type GrassClusterVariant,
} from './livingGrassField';
import type { GroundContext } from './vegetation';
import type { ForestSample } from './forestField';
import { FOREST_TYPE_NONE, type SeasonId } from './biomeEcology';

export const LIVING_GRASS_CELL_M = 24;
export const LIVING_GRASS_NEAR_RADIUS_M = 38;
export const LIVING_GRASS_MID_RADIUS_M = 78;

const NEAR_SPACING_M = 1.05;
const MID_SPACING_M = 2.05;
const NEAR_CAP_PER_VARIANT = 3400;
const MID_CAP = 3200;

interface GrassCell {
  key: string;
  cx: number;
  cz: number;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  v0Mat: Float32Array;
  v0Col: Float32Array;
  v0Param: Float32Array; // vec2: phase, stiffness
  v1Mat: Float32Array;
  v1Col: Float32Array;
  v1Param: Float32Array;
  v2Mat: Float32Array;
  v2Col: Float32Array;
  v2Param: Float32Array;
  midMat: Float32Array;
  midCol: Float32Array;
  midParam: Float32Array;
  stale?: boolean;
}

interface GrassBucket {
  mesh: THREE.InstancedMesh;
  paramAttr: THREE.InstancedBufferAttribute;
  params: Float32Array;
  capacity: number;
  used: number;
}

interface LivingGrassUniforms {
  uWindTime: THREE.IUniform<number>;
  uWindDir: THREE.IUniform<THREE.Vector2>;
  uWindStrength: THREE.IUniform<number>;
  uWindGust: THREE.IUniform<number>;
  uCameraPos: THREE.IUniform<THREE.Vector3>;
  uNearRadius: THREE.IUniform<number>;
  uMidRadius: THREE.IUniform<number>;
  uBendTex: THREE.IUniform<THREE.DataTexture>;
  uBendOrigin: THREE.IUniform<THREE.Vector2>;
  uBendInvSize: THREE.IUniform<number>;
  uWetness: THREE.IUniform<number>;
  uSnowEnabled: THREE.IUniform<number>;
  uSnowLineM: THREE.IUniform<number>;
  uCloudShadowTex: THREE.IUniform<THREE.Texture>;
  uCloudShadowOffset: THREE.IUniform<THREE.Vector2>;
  uCloudShadowScale: THREE.IUniform<number>;
  uCloudCoverage: THREE.IUniform<number>;
  uCloudShadowsOn: THREE.IUniform<number>;
  uGladeGolden: THREE.IUniform<number>;
  uGladeCount: THREE.IUniform<number>;
  uGladeCenters: THREE.IUniform<THREE.Vector4[]>;
}

function buildClusterThreeGeometry(variant: GrassClusterVariant): THREE.BufferGeometry {
  const data = buildGrassClusterGeometryData(variant);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geo.setAttribute('aBendWeight', new THREE.BufferAttribute(data.bendWeights, 1));
  geo.setAttribute('aBladePhase', new THREE.BufferAttribute(data.bladePhases, 1));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

function makeGrassMaterial(
  u: LivingGrassUniforms,
  isMidLod: boolean,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
  });

  mat.customProgramCacheKey = () => (isMidLod ? 'psx-living-grass-mid-v1' : 'psx-living-grass-near-v1');

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = u.uWindTime;
    shader.uniforms.uWindDir = u.uWindDir;
    shader.uniforms.uWindStrength = u.uWindStrength;
    shader.uniforms.uWindGust = u.uWindGust;
    shader.uniforms.uCameraPos = u.uCameraPos;
    shader.uniforms.uNearRadius = u.uNearRadius;
    shader.uniforms.uMidRadius = u.uMidRadius;
    shader.uniforms.uWetness = u.uWetness;
    shader.uniforms.uSnowEnabled = u.uSnowEnabled;
    shader.uniforms.uSnowLineM = u.uSnowLineM;
    shader.uniforms.uCloudShadowTex = u.uCloudShadowTex;
    shader.uniforms.uCloudShadowOffset = u.uCloudShadowOffset;
    shader.uniforms.uCloudShadowScale = u.uCloudShadowScale;
    shader.uniforms.uCloudCoverage = u.uCloudCoverage;
    shader.uniforms.uCloudShadowsOn = u.uCloudShadowsOn;
    shader.uniforms.uGladeGolden = u.uGladeGolden;
    shader.uniforms.uGladeCount = u.uGladeCount;
    shader.uniforms.uGladeCenters = u.uGladeCenters;
    if (!isMidLod) {
      shader.uniforms.uBendTex = u.uBendTex;
      shader.uniforms.uBendOrigin = u.uBendOrigin;
      shader.uniforms.uBendInvSize = u.uBendInvSize;
    }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aBendWeight;
        attribute float aBladePhase;
        attribute vec2 aGrassParam; // x = cluster phase [0..1], y = flexibility [0.6..1.35]
        uniform float uWindTime;
        uniform vec2 uWindDir;
        uniform float uWindStrength;
        uniform float uWindGust;
        uniform vec3 uCameraPos;
        uniform float uNearRadius;
        uniform float uMidRadius;
        uniform float uSnowEnabled;
        uniform float uSnowLineM;
        ${
          !isMidLod
            ? `uniform sampler2D uBendTex;
               uniform vec2 uBendOrigin;
               uniform float uBendInvSize;`
            : ''
        }
        varying vec3 vGrassWorldPos;
        varying float vGrassHeightT;
        varying float vGrassSnow;
        varying float vGrassFlatten;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vGrassHeightT = clamp(aBendWeight, 0.0, 1.0);
        vGrassSnow = 0.0;
        vGrassFlatten = 0.0;
        float _grDist = 0.0;
        float _grLodScale = 1.0;
        bool _grCulled = false;
        vec2 _grInstXZ = vec2(0.0);
        float _grJitter = aGrassParam.x;
        #ifdef USE_INSTANCING
          _grInstXZ = instanceMatrix[3].xz;
          _grDist = length(_grInstXZ - uCameraPos.xz);
          ${
            isMidLod
              ? `float _mIn = smoothstep(uNearRadius * 0.62, uNearRadius * 0.96, _grDist);
                 float _mOut = 1.0 - smoothstep(uMidRadius * (0.68 + _grJitter * 0.14), uMidRadius * (0.94 + _grJitter * 0.08), _grDist);
                 _grLodScale = _mIn * _mOut;
                 _grCulled = _grLodScale < 0.05;`
              : `float _nEnd = uNearRadius * (0.86 + _grJitter * 0.16);
                 _grLodScale = 1.0 - smoothstep(uNearRadius * (0.66 + _grJitter * 0.14), _nEnd, _grDist);
                 _grCulled = _grLodScale < 0.05;`
          }
          // Sink/taper height gently across distance bands so transitions dissolve cleanly without popping
          transformed.y *= mix(0.28, 1.0, _grLodScale);
          transformed.xz *= mix(0.76, 1.0, _grLodScale);
        #endif`,
      )
      .replace(
        '#include <project_vertex>',
        `vec4 wPos4 = vec4(transformed, 1.0);
        vec4 mvPosition = vec4(0.0, 0.0, 0.0, 1.0);
        if (_grCulled) {
          vGrassWorldPos = vec3(0.0);
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        } else {
          #ifdef USE_INSTANCING
            wPos4 = instanceMatrix * wPos4;
          #endif

          float _bw = clamp(aBendWeight, 0.0, 1.0);
          if (_bw > 0.002) {
            float _flex = clamp(aGrassParam.y, 0.55, 1.45);
            float _instH = 1.0;
            #ifdef USE_INSTANCING
              _instH = clamp(length(instanceMatrix[1].xyz), 0.4, 2.0);
            #endif

            // 1) Localized persistent bend field (player feet, resting logs, dragged trails)
            float _flatAmt = 0.0;
            vec2 _pushDir = vec2(0.0);
            ${
              !isMidLod
                ? `
            vec2 _bUv = (wPos4.xz - uBendOrigin) * uBendInvSize;
            float _edgeM = min(min(_bUv.x, 1.0 - _bUv.x), min(_bUv.y, 1.0 - _bUv.y));
            float _edgeFade = smoothstep(0.0, 0.10, _edgeM);
            if (_edgeFade > 0.001) {
              vec4 _bSample = texture2D(uBendTex, clamp(_bUv, 0.0, 1.0));
              _pushDir = (_bSample.rg * 2.0 - 1.0);
              _flatAmt = _bSample.b * _edgeFade;
              vGrassFlatten = _flatAmt;
              float _pLen = length(_pushDir);
              vec2 _pUnit = _pLen > 0.02 ? _pushDir / _pLen : vec2(0.0);
              float _pushDist = _flatAmt * 0.46 * _instH * _bw;
              wPos4.x += _pUnit.x * _pushDist;
              wPos4.z += _pUnit.y * _pushDist;
              // Flatten blades downward toward ground surface while keeping visible bent blades
              wPos4.y -= _flatAmt * 0.34 * _instH * _bw;
            }`
                : ''
            }

            // 2) Atmosphere-driven organic wind deformation (continues softly even while recovering)
            float _windActive = mix(1.0, 0.24, _flatAmt);
            float _wSoft = min(uWindStrength, 1.0 + max(0.0, uWindStrength - 1.0) * 0.45);
            float _gustBoost = 1.0 + uWindGust * 0.65;
            float _phase = aGrassParam.x * 6.2831 + aBladePhase * 4.712 + _grInstXZ.x * 0.13 + _grInstXZ.y * 0.17;
            // Spatial traveling gust wave moving along wind direction
            float _travel = dot(_grInstXZ, uWindDir) * 0.095 - uWindTime * (1.35 + _wSoft * 0.62);
            float _wave = sin(_travel) * 0.52 + sin(_travel * 1.9 + 1.3 + _grInstXZ.y * 0.07) * 0.22;
            float _flutter = sin(uWindTime * (2.1 + _wSoft * 0.55) + _phase) * 0.44
              + sin(uWindTime * (4.1 + _wSoft * 0.65) + _phase * 1.63) * 0.19;
            float _lean = smoothstep(0.35, 2.4, uWindStrength) * 0.16;
            float _sway = ((_wave + _flutter) * _wSoft * _gustBoost * 0.14 + _lean) * _bw * _flex * _instH * _windActive;
            vec2 _perp = vec2(-uWindDir.y, uWindDir.x);
            float _cross = sin(uWindTime * 2.85 + _phase * 1.9) * 0.045 * _wSoft * _gustBoost * _bw * _flex * _instH * _windActive;

            wPos4.x += uWindDir.x * _sway + _perp.x * _cross;
            wPos4.z += uWindDir.y * _sway + _perp.y * _cross;
            // Preserve blade arc length slightly when pushed hard by wind
            wPos4.y -= abs(_sway) * 0.22;
          }

          vGrassWorldPos = (modelMatrix * wPos4).xyz;
          if (uSnowEnabled > 0.5) {
            float _slWave = (sin(vGrassWorldPos.x * 0.0042 + vGrassWorldPos.z * 0.0029) * 0.55
              + sin(vGrassWorldPos.x * 0.011 - vGrassWorldPos.z * 0.009) * 0.30) * 62.0;
            vGrassSnow = smoothstep(0.04, 0.78, clamp((vGrassWorldPos.y - (uSnowLineM + _slWave)) / 290.0, 0.0, 1.0));
          }
          mvPosition = modelViewMatrix * wPos4;
          gl_Position = projectionMatrix * mvPosition;
        }`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWetness;
        uniform float uSnowEnabled;
        uniform sampler2D uCloudShadowTex;
        uniform vec2 uCloudShadowOffset;
        uniform float uCloudShadowScale;
        uniform float uCloudCoverage;
        uniform float uCloudShadowsOn;
        uniform float uGladeGolden;
        uniform float uGladeCount;
        uniform vec4 uGladeCenters[${MAX_ACTIVE_GLADES}];
        varying vec3 vGrassWorldPos;
        varying float vGrassHeightT;
        varying float vGrassSnow;
        varying float vGrassFlatten;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Subtle contact darkening on flattened grass pressed against the soil
        diffuseColor.rgb *= mix(1.0, 0.76, vGrassFlatten * 0.85);
        // Golden-hour sunny glade glow matching PSXterra's VegetationSystem
        if (uGladeGolden > 0.005 && uGladeCount > 0.5) {
          float gWeight = 0.0;
          for (int gi = 0; gi < ${MAX_ACTIVE_GLADES}; gi++) {
            vec4 g = uGladeCenters[gi];
            if (g.w < 0.5) continue;
            float d = length(vGrassWorldPos.xz - g.xy) / max(12.0, g.z * 1.25);
            gWeight = max(gWeight, 1.0 - smoothstep(0.65, 1.48, d));
          }
          if (gWeight > 0.01) {
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.30, 1.20, 0.78) + vec3(0.06, 0.05, 0.01), gWeight * uGladeGolden * 0.65);
          }
        }
        // Drifting cloud shadows matching terrain shader
        if (uCloudShadowsOn > 0.5) {
          vec2 _cUv = vGrassWorldPos.xz * uCloudShadowScale + uCloudShadowOffset;
          float _cDen = texture2D(uCloudShadowTex, _cUv).r;
          float _cThresh = mix(0.76, 0.24, clamp(uCloudCoverage, 0.0, 1.0));
          float _cMask = smoothstep(_cThresh, _cThresh + 0.22, _cDen);
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.76, 0.80, 0.88), _cMask);
        }
        // Frost/snow dusting toward blade tips near/above snow line
        float _snHold = 0.0;
        if (uSnowEnabled > 0.5 && vGrassSnow > 0.03) {
          float _sTip = smoothstep(0.20, 0.90, vGrassHeightT);
          float _sMask = clamp(vGrassSnow * (0.28 + 0.72 * _sTip) * 0.72, 0.0, 0.74);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.88, 0.93), _sMask);
          _snHold = vGrassSnow;
        }
        if (uWetness > 0.01) {
          diffuseColor.rgb *= mix(1.0, 0.78, clamp(uWetness, 0.0, 1.0) * (1.0 - _snHold * 0.75));
        }`,
      );

    // Keep DoubleSide blade normals soft & upward-biased instead of flipping backfaces black
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>
      normal = normalize( vNormal );
      nonPerturbedNormal = normal;`,
    );

    // Soft torch PointLight wrap fill matching VegetationSystem so blades glow warmly at night
    const lfb = THREE.ShaderChunk.lights_fragment_begin;
    const pStart = lfb.indexOf('#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )');
    const pEnd = pStart >= 0 ? lfb.indexOf('#pragma unroll_loop_end', pStart) : -1;
    const callStr =
      'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
    if (pStart >= 0 && pEnd > pStart) {
      const pBlock = lfb.slice(pStart, pEnd);
      const patchedBlock = pBlock.replace(
        callStr,
        `${callStr}
        if ( directLight.visible ) {
          float _plDot = dot( geometryNormal, directLight.direction );
          float _plWrap = clamp( _plDot * 0.5 + 0.5, 0.42, 1.0 );
          float _plFill = max( 0.0, _plWrap * 0.88 - max( 0.0, _plDot ) );
          reflectedLight.directDiffuse += ( _plFill * directLight.color ) * BRDF_Lambert( material.diffuseColor );
        }`,
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_begin>',
        lfb.slice(0, pStart) + patchedBlock + lfb.slice(pEnd),
      );
    }
  };

  return mat;
}

const _m4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _surfNorm = new THREE.Vector3(0, 1, 0);
const _normTmp = { x: 0, y: 1, z: 0 };
const _frustum = new THREE.Frustum();
const _projScreen = new THREE.Matrix4();
const _sphere = new THREE.Sphere();

export class LivingGrassSystem {
  readonly group = new THREE.Group();
  readonly interactionField = new GrassInteractionField();

  private readonly sampler: HeightSampler;
  private readonly bendTex: THREE.DataTexture;
  private readonly fallbackCloudTex: THREE.DataTexture;
  private readonly uniforms: LivingGrassUniforms;

  private readonly nearGeos: THREE.BufferGeometry[];
  private readonly midGeo: THREE.BufferGeometry;
  private readonly nearMat: THREE.MeshLambertMaterial;
  private readonly midMat: THREE.MeshLambertMaterial;
  private readonly buckets: [GrassBucket, GrassBucket, GrassBucket, GrassBucket];

  private readonly cells = new Map<string, GrassCell>();
  private readonly buildQueue: Array<{ key: string; cx: number; cz: number; distSq: number }> = [];
  private readonly queuedKeys = new Set<string>();
  private readonly _ctx: GroundContext = {};

  private mapSeed = 0;
  private densityScale = 1.0;
  private enabled = true;
  private visible = true;
  private hasMapData = false;
  private lastBuildCenterX = Number.NaN;
  private lastBuildCenterZ = Number.NaN;
  private lastSubmitX = Number.NaN;
  private lastSubmitZ = Number.NaN;
  private cellsDirty = true;

  private forestSampler: ((wx: number, wz: number) => ForestSample | null) | null = null;
  private groundContextProvider: ((wx: number, wz: number, out: GroundContext) => void) | null = null;

  constructor(scene: THREE.Scene, sampler: HeightSampler) {
    this.sampler = sampler;
    this.group.name = 'living-grass';
    scene.add(this.group);

    this.fallbackCloudTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
    this.fallbackCloudTex.needsUpdate = true;

    this.bendTex = new THREE.DataTexture(
      this.interactionField.rgba,
      this.interactionField.gridSize,
      this.interactionField.gridSize,
      THREE.RGBAFormat,
    );
    this.bendTex.magFilter = THREE.LinearFilter;
    this.bendTex.minFilter = THREE.LinearFilter;
    this.bendTex.wrapS = THREE.ClampToEdgeWrapping;
    this.bendTex.wrapT = THREE.ClampToEdgeWrapping;
    this.bendTex.generateMipmaps = false;
    this.bendTex.needsUpdate = true;

    this.uniforms = {
      uWindTime: { value: 0 },
      uWindDir: { value: new THREE.Vector2(0.86, 0.51) },
      uWindStrength: { value: 0.65 },
      uWindGust: { value: 0.1 },
      uCameraPos: { value: new THREE.Vector3() },
      uNearRadius: { value: LIVING_GRASS_NEAR_RADIUS_M },
      uMidRadius: { value: LIVING_GRASS_MID_RADIUS_M },
      uBendTex: { value: this.bendTex },
      uBendOrigin: { value: new THREE.Vector2(this.interactionField.originX, this.interactionField.originZ) },
      uBendInvSize: { value: 1 / this.interactionField.worldSizeM },
      uWetness: { value: 0 },
      uSnowEnabled: { value: 0 },
      uSnowLineM: { value: 1800 },
      uCloudShadowTex: { value: this.fallbackCloudTex },
      uCloudShadowOffset: { value: new THREE.Vector2() },
      uCloudShadowScale: { value: 0.00024 },
      uCloudCoverage: { value: 0.4 },
      uCloudShadowsOn: { value: 0 },
      uGladeGolden: { value: 0 },
      uGladeCount: { value: 0 },
      uGladeCenters: {
        value: Array.from({ length: MAX_ACTIVE_GLADES }, () => new THREE.Vector4(0, 0, 1, 0)),
      },
    };

    this.nearGeos = [
      buildClusterThreeGeometry(0),
      buildClusterThreeGeometry(1),
      buildClusterThreeGeometry(2),
    ];
    this.midGeo = buildClusterThreeGeometry(3);
    this.nearMat = makeGrassMaterial(this.uniforms, false);
    this.midMat = makeGrassMaterial(this.uniforms, true);

    this.buckets = [
      this.createBucket(this.nearGeos[0], this.nearMat, NEAR_CAP_PER_VARIANT),
      this.createBucket(this.nearGeos[1], this.nearMat, NEAR_CAP_PER_VARIANT),
      this.createBucket(this.nearGeos[2], this.nearMat, NEAR_CAP_PER_VARIANT),
      this.createBucket(this.midGeo, this.midMat, MID_CAP),
    ];
  }

  private createBucket(
    geo: THREE.BufferGeometry,
    mat: THREE.MeshLambertMaterial,
    capacity: number,
  ): GrassBucket {
    const params = new Float32Array(capacity * 2);
    const paramAttr = new THREE.InstancedBufferAttribute(params, 2);
    paramAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aGrassParam', paramAttr);

    const mesh = new THREE.InstancedMesh(geo, mat, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // Visibility is culled per-cell on CPU before submission
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.count = 0;
    this.group.add(mesh);

    return { mesh, paramAttr, params, capacity, used: 0 };
  }

  setContextProviders(
    seed: number,
    forestSampler: ((wx: number, wz: number) => ForestSample | null) | null,
    groundContextProvider: ((wx: number, wz: number, out: GroundContext) => void) | null,
  ): void {
    this.mapSeed = seed | 0;
    this.forestSampler = forestSampler;
    this.groundContextProvider = groundContextProvider;
    this.hasMapData = Boolean(forestSampler && groundContextProvider);
    this.invalidate();
  }

  setDensityScale(scale: number): void {
    const s = clamp(scale, 0.25, 1.8);
    if (Math.abs(s - this.densityScale) < 0.02) return;
    this.densityScale = s;
    this.invalidate();
  }

  setSnowConfig(enabled: boolean, snowLineM: number): void {
    this.uniforms.uSnowEnabled.value = enabled ? 1 : 0;
    this.uniforms.uSnowLineM.value = snowLineM;
  }

  setCloudShadowState(
    tex: THREE.Texture | null,
    offset: THREE.Vector2,
    scale: number,
    coverage: number,
    on: number,
  ): void {
    this.uniforms.uCloudShadowTex.value = tex ?? this.fallbackCloudTex;
    this.uniforms.uCloudShadowOffset.value.copy(offset);
    this.uniforms.uCloudShadowScale.value = scale;
    this.uniforms.uCloudCoverage.value = coverage;
    this.uniforms.uCloudShadowsOn.value = on;
  }

  setSunnyGlades(sites: ReadonlyArray<SunnyGladeSite>): void {
    const capped = sites.slice(0, MAX_ACTIVE_GLADES);
    this.uniforms.uGladeCount.value = capped.length;
    const arr = this.uniforms.uGladeCenters.value;
    for (let i = 0; i < MAX_ACTIVE_GLADES; i++) {
      const s = capped[i];
      if (s) arr[i].set(s.cx, s.cz, s.radiusM * s.aspect * 0.92, 1);
      else arr[i].set(0, 0, 1, 0);
    }
  }

  setVisible(on: boolean): void {
    this.visible = on;
    this.group.visible = on && this.enabled;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.group.visible = this.visible && on;
  }

  invalidate(): void {
    for (const c of this.cells.values()) c.stale = true;
    this.buildQueue.length = 0;
    this.queuedKeys.clear();
    this.lastBuildCenterX = Number.NaN;
    this.lastBuildCenterZ = Number.NaN;
    this.cellsDirty = true;
  }

  clear(): void {
    this.cells.clear();
    this.buildQueue.length = 0;
    this.queuedKeys.clear();
    this.hasMapData = false;
    this.forestSampler = null;
    this.groundContextProvider = null;
    this.interactionField.reset(0, 0);
    this.lastBuildCenterX = Number.NaN;
    this.lastBuildCenterZ = Number.NaN;
    this.cellsDirty = true;
    for (const b of this.buckets) {
      b.used = 0;
      b.mesh.count = 0;
    }
  }

  /** Synchronizes wind, weather, and interaction-field state for this frame. */
  syncAtmosphere(
    elapsed: number,
    windDirX: number,
    windDirZ: number,
    windSpeed: number,
    windGust: number,
    wetness: number,
    gladeGolden: number,
  ): void {
    this.uniforms.uWindTime.value = elapsed;
    const len = Math.hypot(windDirX, windDirZ);
    if (len > 1e-4) {
      this.uniforms.uWindDir.value.set(windDirX / len, windDirZ / len);
    }
    this.uniforms.uWindStrength.value = windSpeed;
    this.uniforms.uWindGust.value = windGust;
    this.uniforms.uWetness.value = wetness;
    this.uniforms.uGladeGolden.value = gladeGolden;
  }

  /** Steps bend-field recovery and slides the window around the player position. */
  beginInteractionFrame(dt: number, playerX: number, playerZ: number, grounded: boolean): void {
    this.interactionField.recenter(playerX, playerZ);
    this.interactionField.stepRecovery(dt);
    this.interactionField.stampPlayer(playerX, playerZ, dt, grounded);
  }

  /** Uploads modified bend-field texels to the GPU (WebGL1-safe RGBA8). */
  commitInteractionFrame(): void {
    if (this.interactionField.syncRgbaIfDirty()) {
      this.bendTex.needsUpdate = true;
    }
    this.uniforms.uBendOrigin.value.set(
      this.interactionField.originX,
      this.interactionField.originZ,
    );
  }

  /** Immediately builds immediate cells around (wx, wz) so spawn/teleport frames look full. */
  warmAround(wx: number, wz: number): void {
    if (!this.hasMapData || !this.enabled) return;
    this.interactionField.reset(wx, wz);
    this.enqueueCellsAround(wx, wz);
    let built = 0;
    while (this.buildQueue.length > 0 && built < 16) {
      const next = this.buildQueue.shift()!;
      this.queuedKeys.delete(next.key);
      if (next.distSq > (LIVING_GRASS_NEAR_RADIUS_M + LIVING_GRASS_CELL_M) ** 2) continue;
      const cell = this.buildCell(next.cx, next.cz, next.key);
      if (cell) this.cells.set(next.key, cell);
      built++;
    }
    this.cellsDirty = true;
    this.commitInteractionFrame();
  }

  update(camera: THREE.Camera, cameraPos: THREE.Vector3): void {
    if (!this.visible || !this.enabled || !this.hasMapData) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    this.uniforms.uCameraPos.value.copy(cameraPos);

    const movedBuild =
      Number.isNaN(this.lastBuildCenterX) ||
      Math.hypot(cameraPos.x - this.lastBuildCenterX, cameraPos.z - this.lastBuildCenterZ) >= 4.0;
    if (movedBuild) {
      this.enqueueCellsAround(cameraPos.x, cameraPos.z);
      this.lastBuildCenterX = cameraPos.x;
      this.lastBuildCenterZ = cameraPos.z;
    }

    // Amortized streaming: build at most 2 cells per frame for smooth zero-stutter exploration
    let built = 0;
    while (this.buildQueue.length > 0 && built < 2) {
      const next = this.buildQueue.shift()!;
      this.queuedKeys.delete(next.key);
      const cell = this.buildCell(next.cx, next.cz, next.key);
      if (cell) {
        this.cells.set(next.key, cell);
        this.cellsDirty = true;
      }
      built++;
    }

    const movedSubmit =
      this.cellsDirty ||
      Number.isNaN(this.lastSubmitX) ||
      Math.hypot(cameraPos.x - this.lastSubmitX, cameraPos.z - this.lastSubmitZ) >= 3.2;

    if (movedSubmit) {
      this.submitVisibleCells(camera, cameraPos);
      this.lastSubmitX = cameraPos.x;
      this.lastSubmitZ = cameraPos.z;
      this.cellsDirty = false;
    }
  }

  private enqueueCellsAround(wx: number, wz: number): void {
    const keepR = LIVING_GRASS_MID_RADIUS_M + LIVING_GRASS_CELL_M * 1.4;
    const keepRSq = keepR * keepR;
    for (const [k, c] of this.cells) {
      const dx = c.centerX - wx;
      const dz = c.centerZ - wz;
      if (dx * dx + dz * dz > keepRSq) {
        this.cells.delete(k);
        this.cellsDirty = true;
      }
    }

    const cellR = Math.ceil((LIVING_GRASS_MID_RADIUS_M + LIVING_GRASS_CELL_M * 0.5) / LIVING_GRASS_CELL_M);
    const centerCx = Math.floor(wx / LIVING_GRASS_CELL_M);
    const centerCz = Math.floor(wz / LIVING_GRASS_CELL_M);

    // Filter out distant queued items
    let w = 0;
    for (let i = 0; i < this.buildQueue.length; i++) {
      const q = this.buildQueue[i];
      const cxM = (q.cx + 0.5) * LIVING_GRASS_CELL_M;
      const czM = (q.cz + 0.5) * LIVING_GRASS_CELL_M;
      const dSq = (cxM - wx) ** 2 + (czM - wz) ** 2;
      if (dSq > keepRSq) {
        this.queuedKeys.delete(q.key);
        continue;
      }
      q.distSq = dSq;
      this.buildQueue[w++] = q;
    }
    this.buildQueue.length = w;

    for (let dz = -cellR; dz <= cellR; dz++) {
      for (let dx = -cellR; dx <= cellR; dx++) {
        const cx = centerCx + dx;
        const cz = centerCz + dz;
        const mx = (cx + 0.5) * LIVING_GRASS_CELL_M;
        const mz = (cz + 0.5) * LIVING_GRASS_CELL_M;
        const dSq = (mx - wx) ** 2 + (mz - wz) ** 2;
        if (dSq > (LIVING_GRASS_MID_RADIUS_M + LIVING_GRASS_CELL_M * 0.8) ** 2) continue;
        const key = `${cx},${cz}`;
        const existing = this.cells.get(key);
        if ((existing && !existing.stale) || this.queuedKeys.has(key)) continue;
        this.queuedKeys.add(key);
        this.buildQueue.push({ key, cx, cz, distSq: dSq });
      }
    }

    this.buildQueue.sort((a, b) => a.distSq - b.distSq);
  }

  private buildCell(cx: number, cz: number, key: string): GrassCell | null {
    if (!this.forestSampler || !this.groundContextProvider) return null;

    const minX = cx * LIVING_GRASS_CELL_M;
    const minZ = cz * LIVING_GRASS_CELL_M;
    const v0M: number[] = [];
    const v0C: number[] = [];
    const v0P: number[] = [];
    const v1M: number[] = [];
    const v1C: number[] = [];
    const v1P: number[] = [];
    const v2M: number[] = [];
    const v2C: number[] = [];
    const v2P: number[] = [];
    const midM: number[] = [];
    const midC: number[] = [];
    const midP: number[] = [];

    let minY = Infinity;
    let maxY = -Infinity;
    const ctx = this._ctx;

    const pushTuple = (
      matArr: number[],
      colArr: number[],
      parArr: number[],
      wx: number,
      wy: number,
      wz: number,
      normalY: number,
      nx: number,
      nz: number,
      yaw: number,
      sx: number,
      sy: number,
      sz: number,
      r: number,
      g: number,
      b: number,
      phase: number,
      stiff: number,
    ): void => {
      // Gentle slope alignment (~32%) keeps blades grounded on hills without looking flat
      _surfNorm.set(nx, normalY, nz).normalize().lerp(_up, 0.68).normalize();
      _yawQuat.setFromAxisAngle(_up, yaw);
      _quat.setFromUnitVectors(_up, _surfNorm).multiply(_yawQuat);
      _pos.set(wx, wy, wz);
      _scale.set(sx, sy, sz);
      _m4.compose(_pos, _quat, _scale);
      for (let k = 0; k < 16; k++) matArr.push(_m4.elements[k]);
      colArr.push(r, g, b);
      parArr.push(phase, stiff);
      if (wy < minY) minY = wy;
      if (wy + sy > maxY) maxY = wy + sy;
    };

    const sampleHabitatAt = (wx: number, wz: number): { y: number; ny: number; nx: number; nz: number; hab: ReturnType<typeof evaluateGrassHabitat>; season: SeasonId } | null => {
      const y = this.sampler.heightAt(wx, wz);
      if (y === null || !Number.isFinite(y)) return null;
      const okN = this.sampler.normalAt(wx, wz, _normTmp);
      const nx = okN ? _normTmp.x : 0;
      const ny = okN ? _normTmp.y : 1;
      const nz = okN ? _normTmp.z : 0;
      if (ny < 0.855) return null;

      ctx.biomeCode = BIOME_GRASS;
      ctx.bankCode = 0;
      ctx.bankWeight = 0;
      ctx.moisture = 0.52;
      ctx.altRatio = 0.25;
      ctx.slopeDeg = Math.acos(clamp(ny, 0, 1)) * (180 / Math.PI);
      ctx.waterDistM = 100;
      ctx.snowCoverage = 0;
      ctx.season = 'summer';
      ctx.isExcluded = false;
      this.groundContextProvider!(wx, wz, ctx);

      const sample = this.forestSampler!(wx, wz);
      const forestType = sample?.forestType ?? FOREST_TYPE_NONE;
      const forestDensity = sample?.density ?? 0;
      const shade = clamp(forestDensity * 0.92, 0, 1);
      const season: SeasonId = ctx.season ?? 'summer';
      const hab = evaluateGrassHabitat({
        wx,
        wz,
        seed: this.mapSeed,
        biomeCode: ctx.biomeCode ?? BIOME_GRASS,
        forestType,
        forestDensity,
        shade,
        moisture: ctx.moisture ?? 0.52,
        altRatio: ctx.altRatio ?? 0.25,
        slopeDeg: ctx.slopeDeg ?? 0,
        normalY: ny,
        waterDistM: ctx.waterDistM ?? 100,
        snowCoverage: ctx.snowCoverage ?? 0,
        bankWeight: ctx.bankWeight ?? 0,
        season,
        isExcluded: ctx.isExcluded,
      });
      if (hab.coverage <= 0.01) return null;
      return { y, ny, nx, nz, hab, season };
    };

    // 1) Near dense irregular 3D blade clusters
    const nearSteps = Math.floor(LIVING_GRASS_CELL_M / NEAR_SPACING_M);
    for (let gz = 0; gz < nearSteps; gz++) {
      for (let gx = 0; gx < nearSteps; gx++) {
        const hx = cx * 101 + gx;
        const hz = cz * 101 + gz;
        const jx = (hash2D(hx, hz, this.mapSeed + 1013) - 0.5) * NEAR_SPACING_M * 0.96;
        const jz = (hash2D(hx, hz, this.mapSeed + 2017) - 0.5) * NEAR_SPACING_M * 0.96;
        const wx = minX + (gx + 0.5) * NEAR_SPACING_M + jx;
        const wz = minZ + (gz + 0.5) * NEAR_SPACING_M + jz;

        const rKeep = hash2D(hx, hz, this.mapSeed + 3011);
        const info = sampleHabitatAt(wx, wz);
        if (!info) continue;

        const prob = clamp(info.hab.coverage * this.densityScale, 0, 0.98);
        if (rKeep > prob) continue;

        const rVar = hash2D(hx, hz, this.mapSeed + 4027);
        const rH = hash2D(hx, hz, this.mapSeed + 5039);
        const rW = hash2D(hx, hz, this.mapSeed + 6047);
        const yaw = hash2D(hx, hz, this.mapSeed + 7057) * Math.PI * 2;
        const phase = hash2D(hx, hz, this.mapSeed + 8069);

        // Variant selection driven by existing meadow tall/dry pocket factors
        let variant: 0 | 1 | 2;
        if (rVar < info.hab.dryMix * 0.34) {
          variant = 2; // short chunky / dry tuft
        } else if (info.hab.tallFactor > 0.22 && rVar > 0.72 - info.hab.tallFactor * 0.32) {
          variant = 1; // tall arched meadow patch
        } else {
          variant = 0; // core dense meadow tuft
        }

        const sy = info.hab.heightScale * (0.76 + rH * 0.54);
        const sxz = info.hab.widthScale * (0.84 + rW * 0.42);
        const [r, g, b] = computeGrassClusterTint(wx, wz, this.mapSeed, info.hab, info.season, variant === 2);
        const stiff = variant === 1 ? 0.85 + rW * 0.45 : variant === 2 ? 0.62 + rW * 0.32 : 0.75 + rW * 0.38;

        if (variant === 0) {
          pushTuple(v0M, v0C, v0P, wx, info.y, wz, info.ny, info.nx, info.nz, yaw, sxz, sy, sxz, r, g, b, phase, stiff);
        } else if (variant === 1) {
          pushTuple(v1M, v1C, v1P, wx, info.y, wz, info.ny, info.nx, info.nz, yaw, sxz, sy, sxz, r, g, b, phase, stiff);
        } else {
          pushTuple(v2M, v2C, v2P, wx, info.y, wz, info.ny, info.nx, info.nz, yaw, sxz, sy, sxz, r, g, b, phase, stiff);
        }
      }
    }

    // 2) Mid-distance simplified 3D LOD clusters (continuous meadow impression, low tri cost)
    const midSteps = Math.floor(LIVING_GRASS_CELL_M / MID_SPACING_M);
    for (let gz = 0; gz < midSteps; gz++) {
      for (let gx = 0; gx < midSteps; gx++) {
        const hx = cx * 67 + gx;
        const hz = cz * 67 + gz;
        const jx = (hash2D(hx, hz, this.mapSeed + 1117) - 0.5) * MID_SPACING_M * 0.92;
        const jz = (hash2D(hx, hz, this.mapSeed + 2213) - 0.5) * MID_SPACING_M * 0.92;
        const wx = minX + (gx + 0.5) * MID_SPACING_M + jx;
        const wz = minZ + (gz + 0.5) * MID_SPACING_M + jz;

        const rKeep = hash2D(hx, hz, this.mapSeed + 3313);
        const info = sampleHabitatAt(wx, wz);
        if (!info) continue;

        const prob = clamp(info.hab.coverage * this.densityScale * 0.92, 0, 0.95);
        if (rKeep > prob) continue;

        const rH = hash2D(hx, hz, this.mapSeed + 4421);
        const rW = hash2D(hx, hz, this.mapSeed + 5519);
        const yaw = hash2D(hx, hz, this.mapSeed + 6619) * Math.PI * 2;
        const phase = hash2D(hx, hz, this.mapSeed + 7717);
        const sy = info.hab.heightScale * (0.82 + rH * 0.44);
        const sxz = info.hab.widthScale * (1.28 + rW * 0.52); // Wider mid-LOD preserves meadow density
        const [r, g, b] = computeGrassClusterTint(wx, wz, this.mapSeed, info.hab, info.season, false);
        pushTuple(midM, midC, midP, wx, info.y, wz, info.ny, info.nx, info.nz, yaw, sxz, sy, sxz, r, g, b, phase, 0.85);
      }
    }

    if (!Number.isFinite(minY)) {
      minY = 0;
      maxY = 1;
    }

    return {
      key,
      cx,
      cz,
      centerX: minX + LIVING_GRASS_CELL_M * 0.5,
      centerY: (minY + maxY) * 0.5,
      centerZ: minZ + LIVING_GRASS_CELL_M * 0.5,
      radius: Math.hypot(LIVING_GRASS_CELL_M * 0.72, (maxY - minY) * 0.5 + 1.5),
      v0Mat: new Float32Array(v0M),
      v0Col: new Float32Array(v0C),
      v0Param: new Float32Array(v0P),
      v1Mat: new Float32Array(v1M),
      v1Col: new Float32Array(v1C),
      v1Param: new Float32Array(v1P),
      v2Mat: new Float32Array(v2M),
      v2Col: new Float32Array(v2C),
      v2Param: new Float32Array(v2P),
      midMat: new Float32Array(midM),
      midCol: new Float32Array(midC),
      midParam: new Float32Array(midP),
    };
  }

  private submitVisibleCells(camera: THREE.Camera, cameraPos: THREE.Vector3): void {
    camera.updateMatrixWorld();
    _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreen);

    for (const b of this.buckets) b.used = 0;

    const nearRSq = (LIVING_GRASS_NEAR_RADIUS_M + LIVING_GRASS_CELL_M * 0.8) ** 2;
    const midRSq = (LIVING_GRASS_MID_RADIUS_M + LIVING_GRASS_CELL_M * 0.8) ** 2;
    const midInnerSq = Math.max(0, LIVING_GRASS_NEAR_RADIUS_M * 0.52 - LIVING_GRASS_CELL_M * 0.75) ** 2;

    const append = (bucket: GrassBucket, mats: Float32Array, cols: Float32Array, params: Float32Array): void => {
      const count = cols.length / 3;
      if (count <= 0) return;
      const take = Math.min(count, bucket.capacity - bucket.used);
      if (take <= 0) return;
      const dstMat = bucket.mesh.instanceMatrix.array as Float32Array;
      const dstCol = bucket.mesh.instanceColor!.array as Float32Array;
      dstMat.set(mats.subarray(0, take * 16), bucket.used * 16);
      dstCol.set(cols.subarray(0, take * 3), bucket.used * 3);
      bucket.params.set(params.subarray(0, take * 2), bucket.used * 2);
      bucket.used += take;
    };

    for (const c of this.cells.values()) {
      const dx = c.centerX - cameraPos.x;
      const dz = c.centerZ - cameraPos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > midRSq) continue;

      _sphere.center.set(c.centerX, c.centerY, c.centerZ);
      _sphere.radius = c.radius;
      if (!_frustum.intersectsSphere(_sphere)) continue;

      if (dSq <= nearRSq) {
        append(this.buckets[0], c.v0Mat, c.v0Col, c.v0Param);
        append(this.buckets[1], c.v1Mat, c.v1Col, c.v1Param);
        append(this.buckets[2], c.v2Mat, c.v2Col, c.v2Param);
      }
      if (dSq >= midInnerSq) {
        append(this.buckets[3], c.midMat, c.midCol, c.midParam);
      }
    }

    for (const b of this.buckets) {
      b.mesh.count = b.used;
      b.mesh.instanceMatrix.needsUpdate = true;
      if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
      b.paramAttr.needsUpdate = true;
    }
  }

  getActiveCounts(): { near: number; mid: number } {
    return {
      near: this.buckets[0].used + this.buckets[1].used + this.buckets[2].used,
      mid: this.buckets[3].used,
    };
  }

  dispose(): void {
    this.clear();
    for (const b of this.buckets) {
      this.group.remove(b.mesh);
    }
    for (const g of this.nearGeos) g.dispose();
    this.midGeo.dispose();
    this.nearMat.dispose();
    this.midMat.dispose();
    this.bendTex.dispose();
    this.fallbackCloudTex.dispose();
    this.group.parent?.remove(this.group);
  }
}
