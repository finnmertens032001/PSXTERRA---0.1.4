/**
 * Authentic Bortle-Class-1 (0 light pollution) real-life PS1 night skybox:
 * - Exact J2000 Local Sidereal Time rotation matched to player lat/lon/date/time
 * - ~260 real J2000 catalog stars (all major Northern & Southern constellations)
 *   + ~6,200 galactically concentrated naked-eye background stars (to mag ~6.3)
 * - Real-time Keplerian naked-eye planets (Mercury, Venus, Mars, Jupiter, Saturn)
 *   that shine steadily without twinkling and emerge accurately in twilight
 * - Bayer-dithered PS1 Milky Way dome computed in true J2000 Galactic coordinates
 *   with the Sagittarius core bulge, Great Rift dark dust lanes, Coalsack,
 *   LMC/SMC, Andromeda (M31), Orion Nebula (M42), Pleiades (M45), Omega Centauri,
 *   Carina/Lagoon nebulae, Zodiacal Light, and Bortle-1 airglow
 * - Occasional subtle shooting star streaks on clear dark nights
 * - Proper horizon extinction, altitude-dependent scintillation, moon washout,
 *   and overcast cloud fade.
 */

import * as THREE from 'three';
import { clamp, smoothstep } from '../../core/math';
import { hash1D } from '../../core/noise';
import {
  buildEquatorialToLocalMat3,
  bvToLinearRgb,
  computeLocalSiderealTimeRad,
  computeVisiblePlanets,
  EQ_TO_GAL_MAT3_COL_MAJOR,
  equatorialToGalacticLatLon,
  equatorialToUnitVec,
  julianDateFromDate,
} from './astronomy';
import { BRIGHT_STARS_J2000, DEEP_SKY_OBJECTS_J2000 } from './starCatalog';

export interface StarFieldAstroContext {
  latDeg: number;
  lonDeg: number;
  date: Date;
  hourLocal: number;
  sunDir: { x: number; y: number; z: number };
  overcastAmt: number;
}

const BAYER4_GLSL = /* glsl */ `
float bayer4(vec2 p) {
  vec2 m = mod(floor(p), 4.0);
  int idx = int(m.y) * 4 + int(m.x);
  if (idx == 0) return 0.0 / 16.0 - 0.5;
  if (idx == 1) return 8.0 / 16.0 - 0.5;
  if (idx == 2) return 2.0 / 16.0 - 0.5;
  if (idx == 3) return 10.0 / 16.0 - 0.5;
  if (idx == 4) return 12.0 / 16.0 - 0.5;
  if (idx == 5) return 4.0 / 16.0 - 0.5;
  if (idx == 6) return 14.0 / 16.0 - 0.5;
  if (idx == 7) return 6.0 / 16.0 - 0.5;
  if (idx == 8) return 3.0 / 16.0 - 0.5;
  if (idx == 9) return 11.0 / 16.0 - 0.5;
  if (idx == 10) return 1.0 / 16.0 - 0.5;
  if (idx == 11) return 9.0 / 16.0 - 0.5;
  if (idx == 12) return 15.0 / 16.0 - 0.5;
  if (idx == 13) return 7.0 / 16.0 - 0.5;
  if (idx == 14) return 13.0 / 16.0 - 0.5;
  return 5.0 / 16.0 - 0.5;
}
`;

// --- 1. Milky Way, Great Rift, Deep-Sky Objects, Airglow & Zodiacal Light Dome ---

const MILKY_VERT = /* glsl */ `
uniform mat3 uEqToLocal;
varying vec3 vEqDir;
varying vec3 vWorldDir;
void main() {
  vec3 eqDir = normalize(position);
  vec3 worldDir = normalize(uEqToLocal * eqDir);
  vEqDir = eqDir;
  vWorldDir = worldDir;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldDir * 52000.0, 1.0);
}
`;

const MILKY_FRAG = /* glsl */ `
precision highp float;
uniform mat3 uEqToGal;
uniform vec3 uSunDir;
uniform float uOpacity;
uniform float uAirglowOpacity;
uniform float uMoonGlow;
uniform float uEnableMilkyWay;
uniform float uDsoCount;
uniform vec3 uDsoDirs[12];
uniform vec4 uDsoParams[12];  // x=radiusRad, y=aspect, z=angleRad, w=intensity
uniform vec4 uDsoColors[12];  // rgb=color, w=isDark (1.0=dark dust)
varying vec3 vEqDir;
varying vec3 vWorldDir;

${BAYER4_GLSL}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}

float fbm4(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += noise3(p) * amp;
    p = p * 2.07 + vec3(13.1, 7.7, 5.3);
    amp *= 0.5;
  }
  return sum;
}

void main() {
  vec3 wDir = normalize(vWorldDir);
  if (wDir.y < -0.02) discard;

  float horizonFade = smoothstep(-0.01, 0.16, wDir.y);
  float b4 = bayer4(gl_FragCoord.xy);
  vec3 eqDir = normalize(vEqDir);
  vec3 gDir = normalize(uEqToGal * eqDir);

  vec3 col = vec3(0.0);

  // Subtle Bortle-1 natural airglow near horizon (barely perceptible velvety dark teal-indigo)
  float airBand = smoothstep(0.0, 0.12, wDir.y) * (1.0 - smoothstep(0.14, 0.44, wDir.y));
  col += vec3(0.0022, 0.0032, 0.0034) * airBand * uAirglowOpacity;

  // Faint Zodiacal Light along the ecliptic plane (obliquity 23.439 deg)
  if (uEnableMilkyWay > 0.5 && uOpacity > 0.01) {
    float eclLat = eqDir.z * 0.91748 - eqDir.y * 0.39778;
    float zodBand = exp(-(eclLat * eclLat) / 0.022);
    float sunDot = dot(wDir, normalize(uSunDir));
    // Strongest opposite the Sun (Gegenschein) and gently along low ecliptic near dusk/dawn
    float gegen = pow(max(-sunDot, 0.0001), 10.0) * 0.55;
    float lowEcl = (1.0 - smoothstep(0.05, 0.55, wDir.y)) * pow(max(sunDot + 0.5, 0.0001), 2.5) * 0.55;
    col += vec3(0.006, 0.0065, 0.008) * zodBand * (gegen + lowEcl + 0.10) * uOpacity * (1.0 - uMoonGlow * 0.72);
  }

  // Real Milky Way band in J2000 Galactic coordinates
  if (uEnableMilkyWay > 0.5 && uOpacity > 0.01) {
    float latSin = gDir.z;
    float lon = atan(gDir.y, gDir.x); // 0 = Sagittarius core, PI/2 = Cygnus, PI = anticenter, -PI/2 = Carina

    // Galactic longitude brightness profile: bright core bulge + Cygnus + Carina clouds
    float dCyg = lon - 1.32;
    float dCar = lon + 1.18;
    float dVel = lon + 1.85;
    float coreBulge = exp(-(lon * lon) / 0.38) * 1.15;
    float cygnusBridge = exp(-(dCyg * dCyg) / 0.28) * 0.52;
    float carinaCloud = exp(-(dCar * dCar) / 0.32) * 0.62;
    float velaCloud = exp(-(dVel * dVel) / 0.35) * 0.34;
    float baseRing = 0.28 + 0.14 * cos(lon);
    float lonWeight = baseRing + coreBulge + cygnusBridge + carinaCloud + velaCloud;

    // Bulge flares thicker vertically near the galactic core (Sagittarius)
    float coreSigma = 0.125 + exp(-(lon * lon) / 0.45) * 0.095;
    float wideSigma = 0.28 + exp(-(lon * lon) / 0.55) * 0.12;
    float coreBand = exp(-(latSin * latSin) / (coreSigma * coreSigma));
    float wideBand = exp(-(latSin * latSin) / (wideSigma * wideSigma));

    // Patchy multi-scale star clouds
    float cloudA = fbm4(gDir * 5.2 + vec3(1.4, 2.8, 0.7));
    float cloudB = fbm4(gDir * 12.6 + vec3(4.1, -1.9, 3.3));
    float cloudTex = smoothstep(0.24, 0.86, cloudA * 0.72 + cloudB * 0.28);
    float stipple = 0.84 + 0.32 * noise3(gDir * 44.0);

    // Great Rift dark dust lane slicing along the galactic equator (Cygnus -> Aquila -> Sagittarius -> Centaurus)
    float riftSpan = smoothstep(-2.4, -0.5, lon) * (1.0 - smoothstep(1.15, 2.05, lon));
    float riftOffset = (fbm4(gDir * 3.8 + vec3(0.5, 0.0, 2.2)) - 0.5) * 0.075;
    float dRift = latSin - riftOffset;
    float riftCore = exp(-(dRift * dRift) / 0.0022);
    float riftNoise = smoothstep(0.28, 0.74, fbm4(gDir * 10.5 + vec3(2.0, 5.1, 1.3)));
    float dustAbsorb = clamp(riftCore * riftNoise * riftSpan * 0.86, 0.0, 0.88);

    // Apply Coalsack dark nebula attenuation alongside other dark patches
    float dsoDark = 0.0;
    vec3 dsoGlow = vec3(0.0);
    for (int i = 0; i < 12; i++) {
      if (float(i) >= uDsoCount) break;
      vec3 dDir = uDsoDirs[i];
      float cosA = dot(eqDir, dDir);
      vec4 prm = uDsoParams[i]; // radius, aspect, angle, intensity
      if (cosA < cos(prm.x * 2.2)) continue;

      // Local tangent frame around DSO center
      vec3 upRef = abs(dDir.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
      vec3 tX = normalize(cross(upRef, dDir));
      vec3 tY = cross(dDir, tX);
      vec3 delta = eqDir - dDir;
      float px = dot(delta, tX);
      float py = dot(delta, tY);
      float ca = cos(prm.z);
      float sa = sin(prm.z);
      float rx = (px * ca - py * sa) / max(0.001, prm.x);
      float ry = (px * sa + py * ca) / max(0.001, prm.x * prm.y);
      float r2 = rx * rx + ry * ry;
      if (r2 > 2.8) continue;

      float nMod = 0.65 + 0.55 * noise3(eqDir * 28.0 + vec3(float(i)));
      float falloff = exp(-r2 * 1.95) * nMod;
      vec4 dCol = uDsoColors[i];
      if (dCol.w > 0.5) {
        dsoDark = max(dsoDark, falloff * prm.w);
      } else {
        // Core peak for galaxies & bright globular clusters (M31, Omega Cen)
        float nuc = exp(-r2 * 10.5) * 0.65;
        dsoGlow += dCol.rgb * (falloff + nuc) * prm.w;
      }
    }

    float darkMask = (1.0 - dustAbsorb) * (1.0 - clamp(dsoDark, 0.0, 0.92));

    // Warm golden-cream galactic core blending into cool silvery-blue outer Milky Way arms
    float warmMix = clamp(exp(-(lon * lon) / 0.55) * 0.92 + exp(-(dCar * dCar) / 0.35) * 0.16, 0.0, 1.0);
    vec3 outerCol = vec3(0.015, 0.022, 0.044);
    vec3 cloudCol = vec3(0.040, 0.048, 0.072);
    vec3 coreCol  = vec3(0.095, 0.068, 0.046);
    vec3 bandCol = mix(outerCol, mix(cloudCol, coreCol, warmMix * 0.78), cloudTex);

    float mwDensity = (coreBand * 0.85 * (0.45 + 0.85 * cloudTex) + wideBand * 0.28) * lonWeight * stipple;
    // Slight dark-sky prominence boost for Bortle 1
    vec3 mw = bandCol * mwDensity * darkMask * 1.18;

    // Brighten galactic core nucleus softly behind dust lanes
    float nucleus = exp(-(lon * lon) / 0.16) * exp(-(latSin * latSin) / 0.018) * (1.0 - dustAbsorb * 0.76);
    mw += vec3(0.055, 0.040, 0.028) * nucleus;

    // Add Magellanic Clouds, M31, M42, M45 haze, Carina, Lagoon, Omega Cen, etc.
    mw += dsoGlow * 0.125;

    // Authentic PS1 ordered 4x4 Bayer dithering & tonal banding on the Milky Way + DSOs
    // Offset is applied at quantization-step scale so empty sky remains pure black.
    float ditherStep = 16.0;
    float mwScale = 6.0;
    vec3 scaled = clamp(mw * mwScale, 0.0, 1.0) * ditherStep;
    vec3 dithered = floor(max(scaled + b4 * 0.78, 0.0) + 0.5) / (ditherStep * mwScale);
    col += dithered * uOpacity;
  }

  col *= horizonFade;
  if (col.r + col.g + col.b < 0.0005) discard;
  gl_FragColor = vec4(col, 1.0);
}
`;

// --- 2. Real + Galactic Starfield Points (PS1 Crisp Pixel Stars) ---

const STAR_VERT = /* glsl */ `
attribute float aSeed;
attribute float aSize;
attribute float aBright;
attribute float aMag;
uniform mat3 uEqToLocal;
uniform float uTime;
uniform float uOpacity;
uniform float uMoonGlow;
varying float vAlpha;
varying float vSize;
varying vec3 vColor;
varying float vChroma;

void main() {
  vec3 eqDir = normalize(position);
  vec3 worldDir = normalize(uEqToLocal * eqDir);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldDir * 48000.0, 1.0);

  // Atmospheric extinction: stars fade naturally near the horizon & disappear below it
  float ext = smoothstep(-0.015, 0.16, worldDir.y);

  // Real atmospheric scintillation: low stars twinkle faster & stronger; zenith stars stay calm
  float airMass = 1.0 - smoothstep(0.02, 0.58, worldDir.y);
  float freq = 1.4 + aSeed * 3.8 + airMass * 3.4;
  float depth = (0.10 + airMass * 0.42) * clamp(1.3 - aMag * 0.08, 0.45, 1.0);
  float twinkle = 1.0 - depth * (0.5 + 0.5 * sin(uTime * freq + aSeed * 71.3));
  // Occasional rapid shimmer ripple on bright low stars
  twinkle *= 1.0 - airMass * 0.18 * (0.5 + 0.5 * sin(uTime * (freq * 2.13) + aSeed * 19.7));

  // Faint magnitude 4-6 stars wash out first under moonlight while bright constellations remain crisp
  float faintness = smoothstep(2.0, 5.9, aMag);
  float moonMask = mix(1.0, max(0.08, 1.0 - uMoonGlow * 0.92), faintness);
  float moonGlobal = max(0.55, 1.0 - uMoonGlow * 0.35);

  vColor = color;
  vChroma = airMass * (aSize > 2.2 ? 0.25 : 0.0) * sin(uTime * (freq * 1.7) + aSeed * 13.0);
  vAlpha = aBright * twinkle * ext * uOpacity * moonMask * moonGlobal;
  vSize = aSize;
  gl_PointSize = aSize;
}
`;

const STAR_FRAG = /* glsl */ `
precision highp float;
varying float vAlpha;
varying float vSize;
varying vec3 vColor;
varying float vChroma;
void main() {
  if (vAlpha < 0.012) discard;
  vec3 c = vColor;
  // Subtle real chromatic scintillation on bright stars low near the horizon (like Sirius)
  if (abs(vChroma) > 0.01) {
    c.r *= 1.0 + vChroma * 0.45;
    c.b *= 1.0 - vChroma * 0.45;
  }

  float mask = 1.0;
  // Crisp PS1 pixel cross/diamond sparkle on the brightest stars (never blurry round circles)
  if (vSize >= 2.6) {
    vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
    float crossArm = max(step(p.x, 0.36) * step(p.y, 1.0), step(p.y, 0.36) * step(p.x, 1.0));
    float core = step(p.x + p.y, 1.05);
    mask = max(crossArm * 0.65, core);
    if (mask < 0.05) discard;
  } else if (vSize >= 1.9) {
    vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
    if (p.x + p.y > 1.38) discard;
  }
  gl_FragColor = vec4(c * mask, clamp(vAlpha, 0.0, 1.0));
}
`;

// --- 3. Steady Non-Twinkling Naked-Eye Planets ---

const PLANET_VERT = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
uniform float uOpacity;
varying vec3 vColor;
varying float vAlpha;
varying float vSize;
void main() {
  vColor = color;
  vAlpha = aAlpha * uOpacity;
  vSize = aSize;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize;
}
`;

const PLANET_FRAG = /* glsl */ `
precision highp float;
varying vec3 vColor;
varying float vAlpha;
varying float vSize;
void main() {
  if (vAlpha < 0.02) discard;
  vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
  float crossArm = max(step(p.x, 0.34) * step(p.y, 1.0), step(p.y, 0.34) * step(p.x, 1.0));
  float core = step(p.x + p.y, 0.96);
  float mask = vSize >= 2.8 ? max(crossArm * 0.52, core) : step(max(p.x, p.y), 0.85);
  if (mask < 0.05) discard;
  gl_FragColor = vec4(vColor * mask, clamp(vAlpha, 0.0, 1.0));
}
`;

/** Convert apparent visual magnitude (Sirius -1.46 -> faintest naked eye ~6.3) to linear PS1 brightness. */
function magToLinearBright(mag: number): number {
  // Calibrated for pow(x, 0.4545 * gammaLift) post-process so mag 4-6 stars keep subtle gradation
  const norm = Math.pow(10, -0.28 * (mag - 0.3));
  return clamp(norm * 0.78, 0.008, 1.65);
}

function magToPointSize(mag: number): number {
  if (mag <= 0.65) return 3.0;
  if (mag <= 2.35) return 2.0;
  return 1.0;
}

export class StarField {
  readonly group = new THREE.Group();
  private readonly milkyMesh: THREE.Mesh;
  private readonly milkyMat: THREE.ShaderMaterial;
  private readonly starPoints: THREE.Points;
  private readonly starMat: THREE.ShaderMaterial;
  private readonly planetPoints: THREE.Points;
  private readonly planetGeo: THREE.BufferGeometry;
  private readonly planetMat: THREE.ShaderMaterial;
  private readonly planetPos = new Float32Array(5 * 3);
  private readonly planetCol = new Float32Array(5 * 3);
  private readonly planetSizes = new Float32Array(5);
  private readonly planetAlphas = new Float32Array(5);

  private readonly meteorLine: THREE.Line;
  private readonly meteorGeo: THREE.BufferGeometry;
  private readonly meteorMat: THREE.LineBasicMaterial;
  private readonly meteorPos = new Float32Array(2 * 3);
  private meteorTimer = 14;
  private meteorActive = false;
  private meteorAge = 0;
  private meteorDur = 0.65;
  private readonly meteorStart = new THREE.Vector3();
  private readonly meteorDir = new THREE.Vector3();
  private readonly meteorHead = new THREE.Vector3();
  private readonly meteorTail = new THREE.Vector3();

  private readonly eqToLocalMat = new THREE.Matrix3();
  private lastAstroKey = '';
  private lastPlanetKey = '';

  constructor() {
    // --- 1. Milky Way / Great Rift / Deep-Sky Dome ---
    const eqToGal = new THREE.Matrix3().fromArray([...EQ_TO_GAL_MAT3_COL_MAJOR]);
    const dsoDirs: THREE.Vector3[] = [];
    const dsoParams: THREE.Vector4[] = [];
    const dsoColors: THREE.Vector4[] = [];
    for (let i = 0; i < 12; i++) {
      const obj = DEEP_SKY_OBJECTS_J2000[i];
      if (obj) {
        const v = equatorialToUnitVec(obj.raDeg, obj.decDeg);
        dsoDirs.push(new THREE.Vector3(v.x, v.y, v.z));
        dsoParams.push(new THREE.Vector4(obj.radiusRad, obj.aspect, obj.angleRad, obj.intensity));
        dsoColors.push(
          new THREE.Vector4(obj.color[0], obj.color[1], obj.color[2], obj.kind === 'dark' ? 1.0 : 0.0),
        );
      } else {
        dsoDirs.push(new THREE.Vector3(0, 0, 1));
        dsoParams.push(new THREE.Vector4(0.01, 1, 0, 0));
        dsoColors.push(new THREE.Vector4(0, 0, 0, 0));
      }
    }

    this.milkyMat = new THREE.ShaderMaterial({
      uniforms: {
        uEqToLocal: { value: this.eqToLocalMat },
        uEqToGal: { value: eqToGal },
        uSunDir: { value: new THREE.Vector3(0, -1, 0) },
        uOpacity: { value: 0 },
        uAirglowOpacity: { value: 0 },
        uMoonGlow: { value: 0 },
        uEnableMilkyWay: { value: 1 },
        uDsoCount: { value: Math.min(12, DEEP_SKY_OBJECTS_J2000.length) },
        uDsoDirs: { value: dsoDirs },
        uDsoParams: { value: dsoParams },
        uDsoColors: { value: dsoColors },
      },
      vertexShader: MILKY_VERT,
      fragmentShader: MILKY_FRAG,
      side: THREE.BackSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    this.milkyMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), this.milkyMat);
    this.milkyMesh.renderOrder = -11.5;
    this.milkyMesh.frustumCulled = false;

    // --- 2. Real J2000 Catalog Stars + Bortle-1 Galactic Background Starfield ---
    const bgCount = 6200;
    const totalStars = BRIGHT_STARS_J2000.length + bgCount;
    const pos = new Float32Array(totalStars * 3);
    const col = new Float32Array(totalStars * 3);
    const seeds = new Float32Array(totalStars);
    const sizes = new Float32Array(totalStars);
    const brights = new Float32Array(totalStars);
    const mags = new Float32Array(totalStars);

    let cursor = 0;

    // Exact J2000 catalog stars (constellations & named bright stars)
    for (let i = 0; i < BRIGHT_STARS_J2000.length; i++) {
      const [ra, dec, mag, bv] = BRIGHT_STARS_J2000[i];
      const v = equatorialToUnitVec(ra, dec);
      pos[cursor * 3] = v.x;
      pos[cursor * 3 + 1] = v.y;
      pos[cursor * 3 + 2] = v.z;
      const rgb = bvToLinearRgb(bv);
      col[cursor * 3] = rgb[0];
      col[cursor * 3 + 1] = rgb[1];
      col[cursor * 3 + 2] = rgb[2];
      seeds[cursor] = hash1D(i, 7103);
      sizes[cursor] = magToPointSize(mag);
      brights[cursor] = magToLinearBright(mag);
      mags[cursor] = mag;
      cursor++;
    }

    // Deterministic full-sphere Bortle-1 background stars concentrated along the real Milky Way plane
    let accepted = 0;
    let attempt = 0;
    while (accepted < bgCount && attempt < bgCount * 5) {
      attempt++;
      const u = hash1D(attempt, 9001);
      const v = hash1D(attempt, 9013);
      const z = u * 2 - 1;
      const phi = v * Math.PI * 2;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const ex = r * Math.cos(phi);
      const ey = r * Math.sin(phi);
      const ez = z;

      const gal = equatorialToGalacticLatLon({ x: ex, y: ey, z: ez });
      const bRad = gal.bDeg * (Math.PI / 180);
      const lRad = gal.lDeg * (Math.PI / 180);

      // Strong galactic concentration (like real night sky: ~3x denser near Milky Way equator + bulge)
      const bandProb =
        0.22 +
        0.78 * Math.exp(-(bRad * bRad) / 0.14) * (0.72 + 0.55 * Math.exp(-Math.pow(Math.sin(lRad * 0.5), 2) / 0.35));
      if (hash1D(attempt, 9029) > bandProb) continue;

      // Realistic steep magnitude distribution between mag 2.6 and naked-eye limit 6.3
      const mRoll = hash1D(attempt, 9043);
      const mag = 2.65 + (1 - Math.pow(1 - mRoll, 2.35)) * 3.65;

      // Authentic B-V spectral mix (more crisp blue-white B/A stars inside Milky Way plane)
      const isPlane = Math.abs(gal.bDeg) < 18;
      const bvRoll = hash1D(attempt, 9059);
      const bv = isPlane
        ? -0.22 + Math.pow(bvRoll, 1.35) * 1.55
        : -0.10 + Math.pow(bvRoll, 1.05) * 1.70;
      const rgb = bvToLinearRgb(bv);

      pos[cursor * 3] = ex;
      pos[cursor * 3 + 1] = ey;
      pos[cursor * 3 + 2] = ez;
      col[cursor * 3] = rgb[0];
      col[cursor * 3 + 1] = rgb[1];
      col[cursor * 3 + 2] = rgb[2];
      seeds[cursor] = hash1D(attempt, 9067);
      sizes[cursor] = mag < 3.4 ? 2.0 : 1.0;
      brights[cursor] = magToLinearBright(mag);
      mags[cursor] = mag;
      cursor++;
      accepted++;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, cursor * 3), 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(col.subarray(0, cursor * 3), 3));
    starGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds.subarray(0, cursor), 1));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes.subarray(0, cursor), 1));
    starGeo.setAttribute('aBright', new THREE.BufferAttribute(brights.subarray(0, cursor), 1));
    starGeo.setAttribute('aMag', new THREE.BufferAttribute(mags.subarray(0, cursor), 1));
    starGeo.setDrawRange(0, cursor);

    this.starMat = new THREE.ShaderMaterial({
      uniforms: {
        uEqToLocal: { value: this.eqToLocalMat },
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uMoonGlow: { value: 0 },
      },
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      vertexColors: true,
      fog: false,
    });
    this.starPoints = new THREE.Points(starGeo, this.starMat);
    this.starPoints.renderOrder = -11;
    this.starPoints.frustumCulled = false;

    // --- 3. Real Naked-Eye Planets (steady non-twinkling beacons) ---
    this.planetGeo = new THREE.BufferGeometry();
    this.planetGeo.setAttribute('position', new THREE.BufferAttribute(this.planetPos, 3));
    this.planetGeo.setAttribute('color', new THREE.BufferAttribute(this.planetCol, 3));
    this.planetGeo.setAttribute('aSize', new THREE.BufferAttribute(this.planetSizes, 1));
    this.planetGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.planetAlphas, 1));
    this.planetMat = new THREE.ShaderMaterial({
      uniforms: {
        uOpacity: { value: 0 },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      vertexColors: true,
      fog: false,
    });
    this.planetPoints = new THREE.Points(this.planetGeo, this.planetMat);
    this.planetPoints.renderOrder = -10.5;
    this.planetPoints.frustumCulled = false;

    // --- 4. Occasional Subtle Meteor Streak ---
    this.meteorGeo = new THREE.BufferGeometry();
    this.meteorGeo.setAttribute('position', new THREE.BufferAttribute(this.meteorPos, 3));
    this.meteorMat = new THREE.LineBasicMaterial({
      color: 0xd8ecff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.meteorLine = new THREE.Line(this.meteorGeo, this.meteorMat);
    this.meteorLine.renderOrder = -10;
    this.meteorLine.visible = false;
    this.meteorLine.frustumCulled = false;

    // Default northern mid-latitude midnight sky orientation until astro context arrives
    this.eqToLocalMat.fromArray(buildEquatorialToLocalMat3(46, 0));

    this.group.add(this.milkyMesh, this.starPoints, this.planetPoints, this.meteorLine);
  }

  private updateMeteor(elapsed: number, activeNight: boolean, enableStars: boolean): void {
    if (!enableStars || !activeNight) {
      this.meteorActive = false;
      this.meteorLine.visible = false;
      return;
    }
    if (!this.meteorActive) {
      if (elapsed >= this.meteorTimer) {
        this.meteorActive = true;
        this.meteorAge = elapsed;
        this.meteorDur = 0.45 + Math.random() * 0.35;
        const az = Math.random() * Math.PI * 2;
        const el = 0.34 + Math.random() * 0.72;
        const ce = Math.cos(el);
        this.meteorStart.set(Math.cos(az) * ce, Math.sin(el), Math.sin(az) * ce).normalize();
        // Random tangent sweep downward across sky
        const tx = -Math.sin(az) * (Math.random() > 0.5 ? 1 : -1) * (0.65 + Math.random() * 0.45);
        const tz = Math.cos(az) * (Math.random() > 0.5 ? 1 : -1) * (0.65 + Math.random() * 0.45);
        this.meteorDir.set(tx, -0.55 - Math.random() * 0.35, tz).normalize();
      }
      return;
    }

    const t = (elapsed - this.meteorAge) / this.meteorDur;
    if (t >= 1) {
      this.meteorActive = false;
      this.meteorLine.visible = false;
      this.meteorTimer = elapsed + 14 + Math.random() * 20;
      return;
    }

    const rad = 46000;
    const headDist = t * 0.24;
    const tailDist = Math.max(0, headDist - 0.065 * Math.sin(t * Math.PI));
    this.meteorHead.copy(this.meteorStart).addScaledVector(this.meteorDir, headDist).normalize().multiplyScalar(rad);
    this.meteorTail.copy(this.meteorStart).addScaledVector(this.meteorDir, tailDist).normalize().multiplyScalar(rad);
    this.meteorPos[0] = this.meteorTail.x;
    this.meteorPos[1] = this.meteorTail.y;
    this.meteorPos[2] = this.meteorTail.z;
    this.meteorPos[3] = this.meteorHead.x;
    this.meteorPos[4] = this.meteorHead.y;
    this.meteorPos[5] = this.meteorHead.z;
    (this.meteorGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.meteorMat.opacity = Math.sin(t * Math.PI) * 0.72;
    this.meteorLine.visible = true;
  }

  update(
    elapsed: number,
    nightFactor: number,
    enableStars: boolean,
    enableMilkyWay: boolean,
    moonGlow = 0,
    astro?: StarFieldAstroContext,
  ): void {
    const overcast = astro?.overcastAmt ?? 0;
    const cloudFade = 1 - smoothstep(0.18, 0.85, overcast);
    // Brightest planets & magnitude-0 stars appear first during deep dusk/dawn twilight
    const planetFade = smoothstep(0.06, 0.58, nightFactor) * cloudFade;
    const starFade = smoothstep(0.12, 0.76, nightFactor) * cloudFade;
    const milkyFade = smoothstep(0.32, 0.92, nightFactor) * cloudFade;

    this.group.visible = enableStars && (planetFade > 0.01 || starFade > 0.01);
    if (!this.group.visible) return;

    if (astro) {
      const jd = julianDateFromDate(astro.date, astro.hourLocal, astro.lonDeg);
      const astroKey = `${astro.latDeg.toFixed(2)}_${astro.lonDeg.toFixed(2)}_${jd.toFixed(4)}`;
      if (astroKey !== this.lastAstroKey) {
        this.lastAstroKey = astroKey;
        const lstRad = computeLocalSiderealTimeRad(jd, astro.lonDeg);
        this.eqToLocalMat.fromArray(buildEquatorialToLocalMat3(astro.latDeg, lstRad));
      }

      // Planets move slowly (~1°/day relative to stars), update ~every 30s of sim time
      const planetKey = `${astro.latDeg.toFixed(1)}_${astro.lonDeg.toFixed(1)}_${jd.toFixed(3)}`;
      if (planetKey !== this.lastPlanetKey) {
        this.lastPlanetKey = planetKey;
        const planets = computeVisiblePlanets(jd, astro.latDeg, astro.lonDeg, astro.sunDir);
        const rad = 46500;
        for (let i = 0; i < 5; i++) {
          const p = planets[i];
          this.planetPos[i * 3] = p.dir.x * rad;
          this.planetPos[i * 3 + 1] = p.dir.y * rad;
          this.planetPos[i * 3 + 2] = p.dir.z * rad;
          const bright = magToLinearBright(p.magnitude) * 1.15;
          this.planetCol[i * 3] = p.color[0] * bright;
          this.planetCol[i * 3 + 1] = p.color[1] * bright;
          this.planetCol[i * 3 + 2] = p.color[2] * bright;
          this.planetSizes[i] = p.pixelSize;
          const minElong = p.name === 'Mercury' ? 7 : 10;
          const elongVis = smoothstep(minElong, minElong + 7, p.elongationDeg);
          const altVis = smoothstep(-0.01, 0.08, p.dir.y);
          this.planetAlphas[i] = elongVis * altVis;
        }
        (this.planetGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
        (this.planetGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
        (this.planetGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
        (this.planetGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      }

      this.milkyMat.uniforms.uSunDir.value.set(astro.sunDir.x, astro.sunDir.y, astro.sunDir.z);
    }

    // Starfield shader updates
    this.starMat.uniforms.uTime.value = elapsed;
    this.starMat.uniforms.uOpacity.value = starFade;
    this.starMat.uniforms.uMoonGlow.value = moonGlow;

    // Planet opacity follows twilight smoothly (steady bright beacons, never dimmed by moonlight)
    const curSun = astro?.sunDir.y ?? -0.5;
    const skyDark = smoothstep(0.02, -0.14, curSun);
    const effPlanetOpacity = planetFade * skyDark;
    this.planetMat.uniforms.uOpacity.value = effPlanetOpacity;
    this.planetPoints.visible = effPlanetOpacity > 0.01;

    // Milky Way, dust lanes, deep-sky fuzzies, Zodiacal Light & airglow
    this.milkyMesh.visible = milkyFade > 0.008;
    if (this.milkyMesh.visible) {
      this.milkyMat.uniforms.uEnableMilkyWay.value = enableMilkyWay ? 1.0 : 0.0;
      this.milkyMat.uniforms.uMoonGlow.value = moonGlow;
      // Full moon washes out the faint Milky Way strongly; new moon reveals full Bortle-1 glory
      this.milkyMat.uniforms.uOpacity.value = milkyFade * Math.max(0.12, 1.0 - moonGlow * 0.84);
      this.milkyMat.uniforms.uAirglowOpacity.value = milkyFade * (1.0 - moonGlow * 0.65);
    }

    this.updateMeteor(elapsed, nightFactor > 0.72 && overcast < 0.35 && moonGlow < 0.7, enableStars);
  }

  dispose(): void {
    this.milkyMesh.geometry.dispose();
    this.milkyMat.dispose();
    this.starPoints.geometry.dispose();
    this.starMat.dispose();
    this.planetGeo.dispose();
    this.planetMat.dispose();
    this.meteorGeo.dispose();
    this.meteorMat.dispose();
  }
}
