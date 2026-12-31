/**
 * Unified Atmosphere Simulation System (ZERO Three.js imports, unit-testable).
 *
 * Models a living, meteorologically inspired atmosphere that begins running
 * BEFORE the player enters a map (via fast coarse pre-simulation) and continues
 * seamlessly in real time during gameplay:
 * - Surface & upper-altitude temperature (climate, latitude, season, diurnal curve, lapse rate)
 * - Relative humidity, dew point, evaporation, condensation & precipitation drying
 * - Synoptic atmospheric pressure & pressure tendency (rising / steady / falling)
 * - Multi-altitude Ekman-veered wind (surface, low cloud, mid cloud, high cirrus) + gusts
 * - Travelling large-scale weather fronts (warm, cold, occluded, high-pressure ridge)
 * - Interconnected cloud layer amounts (stratus, stratocumulus, cumulus, altocumulus,
 *   cirrus, nimbostratus, cumulonimbus) driven by real atmospheric conditions
 * - Emergent precipitation (light/moderate/heavy rain, snow showers, snowfall, thunderstorms)
 * - Emergent morning mist, low fog, haze & visibility distance
 */

import { clamp, lerp, smoothstep } from '../core/math';
import type { ClimateKind } from './climate';

export type StartingScenarioId =
  | 'clear_morning'
  | 'partly_cloudy_afternoon'
  | 'extensive_overcast'
  | 'approaching_rain_front'
  | 'misty_morning'
  | 'high_cirrus_clear'
  | 'cold_snow_clouds'
  | 'cleared_storm';

export type CloudSpeciesId =
  | 'cumulus'
  | 'stratocumulus'
  | 'stratus'
  | 'cirrus'
  | 'altocumulus'
  | 'nimbostratus'
  | 'cumulonimbus';

export interface WindLayerVector {
  /** Normalized direction X. */
  dirX: number;
  /** Normalized direction Z. */
  dirZ: number;
  /** Compass bearing in degrees [0..360), 0 = North (-Z), 90 = East (+X). */
  bearingDeg: number;
  /** Speed in meters/second. */
  speedMps: number;
  /** Normalized engine strength (~0.3..3.2). */
  speedNorm: number;
  /** Velocity X (m/s). */
  vx: number;
  /** Velocity Z (m/s). */
  vz: number;
}

export interface WeatherFrontState {
  id: number;
  kind: 'warm' | 'cold' | 'occluded' | 'ridge';
  /** World-space center X (m) inside wrapping synoptic domain. */
  x: number;
  /** World-space center Z (m). */
  z: number;
  /** Unit normal direction of travel X. */
  dirX: number;
  /** Unit normal direction of travel Z. */
  dirZ: number;
  /** Half-width across the front band (m). */
  halfWidthM: number;
  /** Travel speed (m/s). */
  speedMps: number;
  /** Strength [0..1]. */
  intensity: number;
  /** Signed distance from origin (m): negative = approaching, 0 = overhead, positive = passed. */
  signedDistM: number;
  /** Local influence factor [0..1] right at world center/player. */
  influence: number;
}

export interface CloudLayerAmounts {
  cumulus: number;
  stratocumulus: number;
  stratus: number;
  cirrus: number;
  altocumulus: number;
  nimbostratus: number;
  cumulonimbus: number;
}

export interface AtmosphereInitParams {
  seed: number;
  climate: ClimateKind;
  latDeg: number;
  lonDeg: number;
  /** Representative terrain ground elevation (m ASL). */
  meanElevM: number;
  minElevM?: number;
  maxElevM?: number;
  dayOfYear: number;
  startHour: number;
  snowEnabled?: boolean;
  baseSnowLineM?: number;
  /** Optional explicit starting scenario (otherwise coherently chosen from climate/time/seed). */
  scenario?: StartingScenarioId;
  /** Coarse pre-simulation duration before player enters (seconds of game weather time). */
  preSimSeconds?: number;
}

export interface AtmosphereTickInput {
  dtSeconds: number;
  dayOfYear: number;
  hourLocal: number;
  playerElevM: number;
  climate: ClimateKind;
  latDeg: number;
  wetness: number;
  /** True when player explicitly forces a manual weather preset instead of auto. */
  manualOverrideActive?: boolean;
  manualHumidityTarget?: number;
  manualPressureTarget?: number;
  manualStormTarget?: number;
  manualCloudTarget?: number;
}

export interface AtmosphereState {
  seed: number;
  scenario: StartingScenarioId;
  /** Total atmospheric simulation elapsed time (s), including pre-game warm-up. */
  simTimeSec: number;
  /** True after pre-simulation finished and live gameplay is continuing. */
  preSimulated: boolean;
  /** Current surface air temperature (°C). */
  temperatureC: number;
  /** Air temperature at ~1.8 km AGL cloud base (°C) used for precipitation phase. */
  cloudBaseTempC: number;
  /** Dew point temperature (°C). */
  dewPointC: number;
  /** Estimated freezing level altitude (m ASL). */
  freezingLevelM: number;
  /** Surface relative humidity [0..1]. */
  humidity: number;
  /** Synoptic mean sea-level pressure (hPa), typically 986..1034. */
  pressureHpa: number;
  pressureTrend: 'rising' | 'steady' | 'falling';
  /** Pressure change rate (hPa per simulated hour). */
  pressureRateHpaHr: number;
  /** Instantaneous wind gust [0..1]. */
  gust: number;
  /** Multi-altitude wind vectors. */
  winds: {
    surface: WindLayerVector;
    low: WindLayerVector;
    mid: WindLayerVector;
    high: WindLayerVector;
  };
  /** Convective instability proxy [0..1] (drives cumulus towers & thunderstorms). */
  instability: number;
  /** Travelling large-scale fronts. */
  fronts: WeatherFrontState[];
  /** Dominant active/approaching front summary. */
  frontLabel: string;
  /** Effective cloud fraction per species [0..1]. */
  layers: CloudLayerAmounts;
  /** Overall sky cloud fraction [0..1]. */
  cloudCoverage: number;
  /** Emergent precipitation potential [0..1] derived from cloud layers & moisture. */
  precipPotential: number;
  /** Emergent snow phase fraction [0..1] from surface & upper-air temperatures. */
  snowFraction: number;
  /** Emergent storminess [0..1] derived from cumulonimbus & pressure drop. */
  stormPotential: number;
  /** Emergent lightning probability [0..1]. */
  lightningPotential: number;
  /** Emergent ground mist / low fog [0..1] from dewpoint spread & calm winds. */
  mistFactor: number;
  /** Emergent atmospheric haze [0..1] from humidity, dry dust, or high-pressure inversion. */
  hazeFactor: number;
  /** Horizontal meteorological visibility (meters, ~220 m dense fog .. 24000 m crisp). */
  visibilityM: number;
  /** Short descriptive label for dev debug panel. */
  regimeLabel: string;
}

const SYNOPTIC_HALF_M = 28000;
const SYNOPTIC_DOMAIN_M = SYNOPTIC_HALF_M * 2;
const LAPSE_RATE_C_PER_M = 0.0065;

/** Climate baselines calibrated from real-world Köppen normals. */
interface ClimateAtmoBaseline {
  baseTempC: number;
  seasonSwingC: number;
  diurnalSwingC: number;
  baseHumidity: number;
  humiditySwing: number;
  basePressureHpa: number;
  stormBias: number;
  frontFreq: number;
  windBaseMps: number;
}

function getClimateBaseline(climate: ClimateKind, absLat: number): ClimateAtmoBaseline {
  switch (climate) {
    case 'hotDesert':
      return {
        baseTempC: 29,
        seasonSwingC: 11,
        diurnalSwingC: 14,
        baseHumidity: 0.22,
        humiditySwing: 0.09,
        basePressureHpa: 1018,
        stormBias: 0.05,
        frontFreq: 0.12,
        windBaseMps: 5.2,
      };
    case 'savanna':
      return {
        baseTempC: 27,
        seasonSwingC: 5,
        diurnalSwingC: 9,
        baseHumidity: 0.50,
        humiditySwing: 0.22,
        basePressureHpa: 1012,
        stormBias: 0.42,
        frontFreq: 0.45,
        windBaseMps: 4.8,
      };
    case 'tropicalRainforest':
      return {
        baseTempC: 26.5,
        seasonSwingC: 2,
        diurnalSwingC: 5,
        baseHumidity: 0.84,
        humiditySwing: 0.10,
        basePressureHpa: 1009,
        stormBias: 0.65,
        frontFreq: 0.82,
        windBaseMps: 3.4,
      };
    case 'tropicalParadise':
      return {
        baseTempC: 25.5,
        seasonSwingC: 3.5,
        diurnalSwingC: 5.5,
        baseHumidity: 0.72,
        humiditySwing: 0.11,
        basePressureHpa: 1015,
        stormBias: 0.22,
        frontFreq: 0.55,
        windBaseMps: 5.6,
      };
    case 'mediterranean':
      return {
        baseTempC: 19,
        seasonSwingC: 9.5,
        diurnalSwingC: 8.5,
        baseHumidity: 0.52,
        humiditySwing: 0.16,
        basePressureHpa: 1017,
        stormBias: 0.18,
        frontFreq: 0.36,
        windBaseMps: 4.6,
      };
    case 'temperate':
    default: {
      const polarCool = smoothstep(42, 74, absLat) * 16;
      return {
        baseTempC: 13.5 - polarCool,
        seasonSwingC: 11.5 + smoothstep(45, 70, absLat) * 4,
        diurnalSwingC: 7.5,
        baseHumidity: 0.60,
        humiditySwing: 0.16,
        basePressureHpa: 1013.25,
        stormBias: 0.32,
        frontFreq: 0.62,
        windBaseMps: 4.8,
      };
    }
  }
}

function makeWindLayer(baseAngleRad: number, veerRad: number, speedMps: number): WindLayerVector {
  const ang = baseAngleRad + veerRad;
  const dirX = Math.cos(ang);
  const dirZ = Math.sin(ang);
  const safeSpeed = Math.max(0.2, speedMps);
  // Compass bearing: 0° = North (-Z), 90° = East (+X), 180° = South (+Z), 270° = West (-X)
  const bearingDeg = ((Math.atan2(dirX, -dirZ) * 180) / Math.PI + 360) % 360;
  return {
    dirX,
    dirZ,
    bearingDeg,
    speedMps: safeSpeed,
    speedNorm: clamp(safeSpeed / 5.2, 0.35, 3.2),
    vx: dirX * safeSpeed,
    vz: dirZ * safeSpeed,
  };
}

/** Approximate Magnus dew point (°C) given dry-bulb temp (°C) and relative humidity [0.05..1]. */
export function computeDewPointC(tempC: number, humidity01: number): number {
  const rh = clamp(humidity01, 0.05, 1.0);
  const a = 17.27;
  const b = 237.7;
  const gamma = (a * tempC) / (b + tempC) + Math.log(rh);
  return (b * gamma) / (a - gamma);
}

/** Selects a coherent starting scenario matching climate, latitude, season, elevation, and seed. */
export function selectStartingScenario(
  climate: ClimateKind,
  tempApproxC: number,
  hourLocal: number,
  roll01: number,
): StartingScenarioId {
  const r = clamp(roll01, 0, 0.9999);
  const isMorning = hourLocal >= 4.0 && hourLocal <= 9.5;
  const isAfternoon = hourLocal >= 12.0 && hourLocal <= 18.5;

  if (climate === 'hotDesert') {
    if (r < 0.72) return 'clear_morning';
    if (r < 0.94) return 'high_cirrus_clear';
    return 'cleared_storm';
  }
  if (climate === 'tropicalRainforest') {
    if (r < 0.35) return 'approaching_rain_front';
    if (r < 0.65) return 'extensive_overcast';
    if (r < 0.85) return 'misty_morning';
    return 'cleared_storm';
  }
  if (climate === 'mediterranean' || climate === 'tropicalParadise') {
    if (r < 0.44) return isAfternoon ? 'partly_cloudy_afternoon' : 'clear_morning';
    if (r < 0.72) return 'high_cirrus_clear';
    if (r < 0.88) return 'partly_cloudy_afternoon';
    return 'cleared_storm';
  }
  if (climate === 'savanna') {
    if (r < 0.48) return isAfternoon ? 'partly_cloudy_afternoon' : 'clear_morning';
    if (r < 0.76) return 'high_cirrus_clear';
    if (r < 0.90) return 'cleared_storm';
    return 'approaching_rain_front';
  }

  // Temperate / alpine / boreal
  if (tempApproxC <= 1.0 && r < 0.35) return 'cold_snow_clouds';
  if (isMorning && r < 0.28) return 'misty_morning';
  if (r < 0.26) return 'clear_morning';
  if (r < 0.48) return 'partly_cloudy_afternoon';
  if (r < 0.64) return 'high_cirrus_clear';
  if (r < 0.76) return 'extensive_overcast';
  if (r < 0.88) return 'approaching_rain_front';
  return 'cleared_storm';
}

/** Computes seasonal phase in [0..1] where 0 = winter solstice, 0.5 = summer solstice. */
function computeSeasonPhase(dayOfYear: number, latDeg: number): number {
  const raw = (((dayOfYear - 355) % 365) + 365) % 365 / 365;
  return latDeg < 0 ? (raw + 0.5) % 1 : raw;
}

/** Computes smooth solar-driven diurnal temperature wave [-1..+1] (coolest ~05:00, warmest ~15:00). */
function computeDiurnalWave(hourLocal: number): number {
  const h = ((hourLocal % 24) + 24) % 24;
  return -Math.cos(((h - 5.0) / 24.0) * Math.PI * 2);
}

/** Smoothly moves a value toward target with frame-rate-independent exponential damping. */
function approach(cur: number, target: number, rate: number, dt: number): number {
  if (dt <= 0) return cur;
  return lerp(cur, target, 1 - Math.exp(-rate * dt));
}

export class AtmosphereSimulation {
  private rng = 4111;
  private frontIdSeq = 1;
  private state: AtmosphereState;
  private pressureHistoryHpa: number[] = [];
  private baseWindAngleRad = 0.45;
  private synopticMoistureBias = 0;
  private synopticPressureWave = 0;
  private prevSimElevM = 200;
  private lastFrontSpawnTimeS = 0;

  constructor(seed = 4111) {
    this.rng = seed === 0 ? 4111 : seed >>> 0;
    const initWind = makeWindLayer(this.baseWindAngleRad, 0, 4.6);
    this.state = {
      seed: this.rng,
      scenario: 'clear_morning',
      simTimeSec: 0,
      preSimulated: false,
      temperatureC: 15,
      cloudBaseTempC: 4,
      dewPointC: 7,
      freezingLevelM: 2500,
      humidity: 0.56,
      pressureHpa: 1016,
      pressureTrend: 'steady',
      pressureRateHpaHr: 0,
      gust: 0.12,
      winds: {
        surface: initWind,
        low: makeWindLayer(this.baseWindAngleRad, 0.16, 6.2),
        mid: makeWindLayer(this.baseWindAngleRad, 0.38, 9.8),
        high: makeWindLayer(this.baseWindAngleRad, 0.68, 15.2),
      },
      instability: 0.25,
      fronts: [],
      frontLabel: 'Ridge',
      layers: {
        cumulus: 0.22,
        stratocumulus: 0.18,
        stratus: 0.05,
        cirrus: 0.25,
        altocumulus: 0.14,
        nimbostratus: 0,
        cumulonimbus: 0,
      },
      cloudCoverage: 0.34,
      precipPotential: 0,
      snowFraction: 0,
      stormPotential: 0,
      lightningPotential: 0,
      mistFactor: 0,
      hazeFactor: 0.08,
      visibilityM: 18000,
      regimeLabel: 'Clear',
    };
  }

  private rand(): number {
    this.rng = (this.rng * 1664525 + 1013904223) >>> 0;
    return this.rng / 4294967296;
  }

  private spawnFront(
    kind: WeatherFrontState['kind'],
    distOffsetM: number,
    intensity: number,
    halfWidthM: number,
    speedMps: number,
    angleOffsetRad = 0,
  ): WeatherFrontState {
    const ang = this.baseWindAngleRad + angleOffsetRad + (this.rand() - 0.5) * 0.28;
    const dirX = Math.cos(ang);
    const dirZ = Math.sin(ang);
    // Negative offset places the front upwind (approaching the world center)
    const x = -dirX * distOffsetM;
    const z = -dirZ * distOffsetM;
    return {
      id: this.frontIdSeq++,
      kind,
      x,
      z,
      dirX,
      dirZ,
      halfWidthM,
      speedMps,
      intensity: clamp(intensity, 0.15, 1.0),
      signedDistM: -distOffsetM,
      influence: 0,
    };
  }

  /**
   * Initializes the atmospheric state for a selected map and runs a fast
   * coarse-timestep pre-simulation forward to the player's starting time so the
   * player enters an already-evolving, coherent world atmosphere.
   */
  initializeAndPreSimulate(params: AtmosphereInitParams): AtmosphereState {
    this.rng = params.seed === 0 ? 4111 : params.seed >>> 0;
    this.frontIdSeq = 1;
    this.pressureHistoryHpa = [];
    this.prevSimElevM = params.meanElevM;

    const absLat = Math.abs(params.latDeg);
    const base = getClimateBaseline(params.climate, absLat);
    const season = computeSeasonPhase(params.dayOfYear, params.latDeg);
    const seasonCos = -Math.cos(season * Math.PI * 2); // -1 winter .. +1 summer
    const diurnal = computeDiurnalWave(params.startHour);
    const approxTempC =
      base.baseTempC +
      seasonCos * base.seasonSwingC +
      diurnal * base.diurnalSwingC * 0.5 -
      Math.max(0, params.meanElevM) * LAPSE_RATE_C_PER_M;

    const scenario =
      params.scenario ?? selectStartingScenario(params.climate, approxTempC, params.startHour, this.rand());

    this.baseWindAngleRad = this.rand() * Math.PI * 2;
    this.synopticMoistureBias = 0;
    this.synopticPressureWave = 0;
    const fronts: WeatherFrontState[] = [];

    let initPressure = base.basePressureHpa;
    let initHumidity = base.baseHumidity;
    let initCov = 0.32;

    switch (scenario) {
      case 'clear_morning':
        initPressure = base.basePressureHpa + 8 + this.rand() * 6;
        initHumidity = clamp(base.baseHumidity - 0.18, 0.18, 0.72);
        initCov = 0.12 + this.rand() * 0.14;
        this.synopticMoistureBias = -0.14;
        fronts.push(this.spawnFront('ridge', -1200, 0.78, 12000, 4.2));
        break;
      case 'partly_cloudy_afternoon':
        initPressure = base.basePressureHpa + 2 + this.rand() * 4;
        initHumidity = clamp(base.baseHumidity + 0.02, 0.28, 0.78);
        initCov = 0.36 + this.rand() * 0.18;
        this.synopticMoistureBias = 0.02;
        break;
      case 'high_cirrus_clear':
        initPressure = base.basePressureHpa + 5 + this.rand() * 4;
        initHumidity = clamp(base.baseHumidity - 0.06, 0.22, 0.74);
        initCov = 0.24 + this.rand() * 0.14;
        this.synopticMoistureBias = -0.06;
        // High thin warm-front cirrus precursor far upwind
        fronts.push(this.spawnFront('warm', 17500, 0.55, 9500, 5.4));
        break;
      case 'misty_morning':
        initPressure = base.basePressureHpa + 4 + this.rand() * 3;
        initHumidity = clamp(Math.max(base.baseHumidity, 0.84) + this.rand() * 0.08, 0.72, 0.96);
        initCov = 0.42 + this.rand() * 0.18;
        this.synopticMoistureBias = 0.12;
        break;
      case 'extensive_overcast':
        initPressure = base.basePressureHpa - 5 - this.rand() * 4;
        initHumidity = clamp(base.baseHumidity + 0.16, 0.62, 0.92);
        initCov = 0.78 + this.rand() * 0.14;
        this.synopticMoistureBias = 0.14;
        fronts.push(this.spawnFront('warm', 3500, 0.74, 12500, 5.0));
        break;
      case 'approaching_rain_front':
        initPressure = base.basePressureHpa - 7 - this.rand() * 5;
        initHumidity = clamp(base.baseHumidity + 0.18, 0.65, 0.92);
        initCov = 0.68 + this.rand() * 0.18;
        this.synopticMoistureBias = 0.18;
        fronts.push(this.spawnFront('cold', 9200, 0.86, 10500, 6.2));
        break;
      case 'cold_snow_clouds':
        initPressure = base.basePressureHpa - 6 - this.rand() * 4;
        initHumidity = clamp(base.baseHumidity + 0.18, 0.68, 0.94);
        initCov = 0.76 + this.rand() * 0.16;
        this.synopticMoistureBias = 0.16;
        fronts.push(this.spawnFront('warm', 4800, 0.76, 11500, 4.8));
        break;
      case 'cleared_storm':
        initPressure = base.basePressureHpa + 1 + this.rand() * 5;
        initHumidity = clamp(base.baseHumidity + 0.10, 0.45, 0.86);
        initCov = 0.34 + this.rand() * 0.18;
        this.synopticMoistureBias = 0.04;
        // Storm front already passed downwind; clear air moving in behind it
        fronts.push(this.spawnFront('cold', -11500, 0.78, 9500, 6.0));
        break;
    }

    this.state = {
      ...this.state,
      seed: this.rng,
      scenario,
      simTimeSec: 0,
      preSimulated: false,
      temperatureC: approxTempC,
      cloudBaseTempC: approxTempC - 1500 * LAPSE_RATE_C_PER_M,
      dewPointC: computeDewPointC(approxTempC, initHumidity),
      freezingLevelM: params.meanElevM + Math.max(0, approxTempC / LAPSE_RATE_C_PER_M),
      humidity: initHumidity,
      pressureHpa: initPressure,
      pressureTrend: 'steady',
      pressureRateHpaHr: 0,
      gust: 0.1,
      fronts,
      cloudCoverage: initCov,
    };
    this.lastFrontSpawnTimeS = 0;

    // Fast coarse pre-game simulation (default 90 minutes simulated in 15s steps = 360 iterations, <2 ms)
    const preSimSec = params.preSimSeconds ?? 5400;
    const stepDt = 15;
    const steps = Math.max(1, Math.round(preSimSec / stepDt));
    const startOffsetHr = preSimSec / 3600;
    for (let i = 0; i < steps; i++) {
      const progress = (i + 1) / steps;
      const simHr = (((params.startHour - startOffsetHr * (1 - progress)) % 24) + 24) % 24;
      this.step({
        dtSeconds: stepDt,
        dayOfYear: params.dayOfYear,
        hourLocal: simHr,
        playerElevM: params.meanElevM,
        climate: params.climate,
        latDeg: params.latDeg,
        wetness: scenario === 'cleared_storm' ? 0.45 : 0,
      });
    }

    this.state.preSimulated = true;
    return this.state;
  }

  /**
   * Restores a previously computed/previewed AtmosphereState snapshot so real-time
   * gameplay continues evolving smoothly from the exact calculation the player chose.
   */
  loadState(snapshot: AtmosphereState): AtmosphereState {
    const clonedFronts: WeatherFrontState[] = (snapshot.fronts ?? []).map((f) => ({ ...f }));
    const cloned: AtmosphereState = {
      ...snapshot,
      winds: {
        surface: { ...snapshot.winds.surface },
        low: { ...snapshot.winds.low },
        mid: { ...snapshot.winds.mid },
        high: { ...snapshot.winds.high },
      },
      layers: { ...snapshot.layers },
      fronts: clonedFronts,
      preSimulated: true,
    };
    this.state = cloned;
    this.rng = cloned.seed === 0 ? 4111 : cloned.seed >>> 0;
    this.pressureHistoryHpa = [cloned.pressureHpa];
    this.baseWindAngleRad = Math.atan2(cloned.winds.surface.dirZ, cloned.winds.surface.dirX);
    let maxId = 0;
    for (const f of clonedFronts) {
      if (f.id > maxId) maxId = f.id;
    }
    this.frontIdSeq = maxId + 1;
    this.lastFrontSpawnTimeS = cloned.simTimeSec;
    return this.state;
  }

  /**
   * Advances the interconnected atmospheric state by `dtSeconds`.
   * Safe for both coarse pre-game steps (dt = 10..20 s) and real-time frames (dt = 0.016 s).
   */
  step(input: AtmosphereTickInput): AtmosphereState {
    const dt = clamp(input.dtSeconds, 0, 30);
    if (dt <= 0) return this.state;

    const s = this.state;
    s.simTimeSec += dt;
    const t = s.simTimeSec;

    const absLat = Math.abs(input.latDeg);
    const base = getClimateBaseline(input.climate, absLat);
    const season = computeSeasonPhase(input.dayOfYear, input.latDeg);
    const seasonCos = -Math.cos(season * Math.PI * 2);
    const diurnal = computeDiurnalWave(input.hourLocal);

    // 1. Slow synoptic wave drift & wind backing/veering
    this.baseWindAngleRad += (Math.sin(t * 0.00042) * 0.0012 + Math.cos(t * 0.00017) * 0.0008) * dt;
    this.synopticPressureWave =
      Math.sin(t * 0.00031 + (s.seed % 97) * 0.1) * 9.5 +
      Math.cos(t * 0.00013 + (s.seed % 53) * 0.2) * 6.0;

    // 2. Advance travelling weather fronts across the synoptic domain
    let frontPressureDrop = 0;
    let frontHumidityAdd = 0;
    let frontCloudLift = 0;
    let frontWarmLift = 0;
    let frontColdLift = 0;
    let frontWindBoost = 0;
    let dominantFront: WeatherFrontState | null = null;
    let maxFrontInfluence = 0;

    for (let i = s.fronts.length - 1; i >= 0; i--) {
      const f = s.fronts[i];
      f.x += f.dirX * f.speedMps * dt;
      f.z += f.dirZ * f.speedMps * dt;
      // Signed projection onto front normal: negative = approaching, 0 = overhead, positive = passed
      f.signedDistM = f.x * f.dirX + f.z * f.dirZ;

      const normDist = Math.abs(f.signedDistM) / Math.max(1000, f.halfWidthM);
      f.influence = clamp(Math.exp(-normDist * normDist * 1.45), 0, 1);

      // Gentle approaching precursor (high cirrus ahead of warm/cold front)
      const approaching = f.signedDistM < 0 && f.signedDistM > -f.halfWidthM * 2.2
        ? smoothstep(-f.halfWidthM * 2.2, -f.halfWidthM * 0.3, f.signedDistM)
        : 0;

      if (f.kind === 'ridge') {
        frontPressureDrop -= f.influence * 9.5 * f.intensity;
        frontHumidityAdd -= f.influence * 0.18 * f.intensity;
        frontCloudLift -= f.influence * 0.28 * f.intensity;
      } else {
        frontPressureDrop += f.influence * (f.kind === 'cold' ? 12.5 : f.kind === 'occluded' ? 15.0 : 9.0) * f.intensity;
        frontHumidityAdd += (f.influence * 0.26 + approaching * 0.08) * f.intensity;
        frontCloudLift += (f.influence * 0.56 + approaching * 0.20) * f.intensity;
        frontWindBoost += f.influence * (f.kind === 'cold' ? 5.2 : 3.2) * f.intensity;
        if (f.kind === 'warm') frontWarmLift = Math.max(frontWarmLift, Math.max(f.influence, approaching * 0.72) * f.intensity);
        else frontColdLift = Math.max(frontColdLift, Math.max(f.influence, approaching * 0.55) * f.intensity);
      }

      if (Math.max(f.influence, approaching * 0.65) > maxFrontInfluence) {
        maxFrontInfluence = Math.max(f.influence, approaching * 0.65);
        dominantFront = f;
      }

      // Retire fronts once well past the map
      if (f.signedDistM > SYNOPTIC_HALF_M) {
        s.fronts.splice(i, 1);
      }
    }

    // Spawn new travelling synoptic systems organically based on climate frequency
    const minIntervalS = lerp(2400, 720, base.frontFreq);
    if (s.fronts.length < 2 && t - this.lastFrontSpawnTimeS > minIntervalS) {
      if (this.rand() < base.frontFreq * (dt / 260)) {
        const roll = this.rand();
        const kind: WeatherFrontState['kind'] =
          roll < 0.34 ? 'ridge' : roll < 0.68 ? 'warm' : roll < 0.92 ? 'cold' : 'occluded';
        const intensity = kind === 'ridge' ? 0.55 + this.rand() * 0.35 : 0.42 + this.rand() * 0.52;
        s.fronts.push(
          this.spawnFront(
            kind,
            21000 + this.rand() * 5000,
            intensity,
            8500 + this.rand() * 5500,
            3.8 + this.rand() * 3.4,
            (this.rand() - 0.5) * 0.45,
          ),
        );
        this.lastFrontSpawnTimeS = t;
      }
    }

    // 3. Atmospheric Pressure (hPa) + trend tracking
    const targetPressure = input.manualOverrideActive && input.manualPressureTarget !== undefined
      ? input.manualPressureTarget
      : clamp(base.basePressureHpa + this.synopticPressureWave * 0.65 - frontPressureDrop, 986, 1034);
    const prevP = s.pressureHpa;
    s.pressureHpa = approach(s.pressureHpa, targetPressure, input.manualOverrideActive ? 0.35 : 0.0022, dt);

    // Track pressure tendency smoothly over rolling window
    const pRateInst = ((s.pressureHpa - prevP) / Math.max(0.01, dt)) * 3600;
    s.pressureRateHpaHr = approach(s.pressureRateHpaHr, clamp(pRateInst, -12, 12), 0.05, dt);
    this.pressureHistoryHpa.push(s.pressureHpa);
    if (this.pressureHistoryHpa.length > 16) this.pressureHistoryHpa.shift();
    s.pressureTrend = s.pressureRateHpaHr > 0.7 ? 'rising' : s.pressureRateHpaHr < -0.7 ? 'falling' : 'steady';

    // 4. Multi-altitude Wind (surface -> low cloud -> mid cloud -> high cirrus)
    const pressureGrad = clamp((1016 - s.pressureHpa) / 26, -0.35, 1.1);
    const terrainExposure = smoothstep(450, 2200, Math.max(0, input.playerElevM)) * 2.2;
    const gustWave = Math.max(0, Math.sin(t * 0.19) * Math.sin(t * 0.071 + 1.3));
    const stormGust = Math.max(0, Math.sin(t * 0.58 + 0.4) * Math.sin(t * 0.27 + 2.1));
    s.gust = clamp(lerp(gustWave * 0.78, Math.max(gustWave, stormGust * 1.25), s.stormPotential), 0, 1);

    const surfaceTargetMps = Math.max(
      1.0,
      base.windBaseMps +
        pressureGrad * 4.4 +
        frontWindBoost * 0.7 +
        terrainExposure +
        s.gust * (1.8 + s.stormPotential * 5.2),
    );
    const prevSurfMps = s.winds.surface.speedMps;
    const surfMps = approach(prevSurfMps, surfaceTargetMps, 0.38, dt);
    const windShift = (frontColdLift * 0.32 - frontWarmLift * 0.16);
    const windAngle = this.baseWindAngleRad + windShift + Math.sin(t * 0.0041) * 0.34;

    s.winds.surface = makeWindLayer(windAngle, 0.0, surfMps);
    s.winds.low = makeWindLayer(windAngle, 0.18, surfMps * 1.28 + 1.2);
    s.winds.mid = makeWindLayer(windAngle, 0.42 + Math.sin(t * 0.0011) * 0.08, surfMps * 1.65 + 3.4);
    s.winds.high = makeWindLayer(windAngle, 0.74 + Math.cos(t * 0.0009) * 0.12, surfMps * 2.25 + 6.8);

    // 5. Temperature & Freezing Level (smoothly adjusted for altitude, diurnal curve, cloud shade)
    const cloudCoolingC = s.cloudCoverage * 3.8 * Math.max(0, diurnal);
    const coldFrontCoolC = frontColdLift * 4.5;
    const elevC = Math.max(0, input.playerElevM) * LAPSE_RATE_C_PER_M;
    const targetTempC =
      base.baseTempC +
      seasonCos * base.seasonSwingC +
      diurnal * base.diurnalSwingC * 0.55 -
      elevC -
      cloudCoolingC -
      coldFrontCoolC;
    const elevJump = Math.abs(input.playerElevM - this.prevSimElevM) > 15;
    this.prevSimElevM = input.playerElevM;
    s.temperatureC = approach(s.temperatureC, targetTempC, elevJump ? 1.5 : 0.08, dt);
    s.cloudBaseTempC = s.temperatureC - 1650 * LAPSE_RATE_C_PER_M;
    s.freezingLevelM = input.playerElevM + s.temperatureC / LAPSE_RATE_C_PER_M;

    // 6. Humidity (diurnal RH peaks near dawn, drops mid-afternoon, boosted by wet ground & fronts)
    const diurnalRh = -diurnal * base.humiditySwing * 0.65;
    const evapBoost = input.wetness * 0.08;
    const waveRh = Math.sin(t * 0.00051 + 1.4) * 0.09;
    const naturalHumidity = clamp(
      base.baseHumidity + this.synopticMoistureBias + diurnalRh + evapBoost + waveRh + frontHumidityAdd,
      0.12,
      0.98,
    );
    const targetHumidity = input.manualOverrideActive && input.manualHumidityTarget !== undefined
      ? clamp(input.manualHumidityTarget, 0.12, 0.99)
      : naturalHumidity;
    s.humidity = approach(s.humidity, targetHumidity, input.manualOverrideActive ? 0.35 : 0.0045, dt);
    s.dewPointC = computeDewPointC(s.temperatureC, s.humidity);

    // 7. Convective Instability (afternoon solar heating + moisture + low pressure + cold front lift)
    const afternoonHeat = smoothstep(-0.2, 0.9, diurnal);
    const lowP = smoothstep(1018, 996, s.pressureHpa);
    s.instability = clamp(
      afternoonHeat * smoothstep(0.32, 0.85, s.humidity) * 0.55 +
        lowP * 0.35 +
        frontColdLift * 0.65 +
        base.stormBias * 0.25 -
        smoothstep(1018, 1028, s.pressureHpa) * 0.45,
      0,
      1,
    );

    // 8. Cloud Layer Species Amounts (meteorologically coherent!)
    const rawCovDrive = clamp(
      (s.humidity - 0.30) * 1.15 + lowP * 0.42 + frontCloudLift * 0.62 - Math.max(0, s.pressureHpa - 1018) * 0.025,
      0.04,
      0.98,
    );
    const targetCov = input.manualOverrideActive && input.manualCloudTarget !== undefined
      ? clamp(input.manualCloudTarget, 0.02, 1.0)
      : rawCovDrive;
    s.cloudCoverage = approach(s.cloudCoverage, targetCov, input.manualOverrideActive ? 0.42 : 0.012, dt);

    const morningFactor = smoothstep(3.0, 6.2, input.hourLocal) * (1 - smoothstep(8.8, 12.0, input.hourLocal));
    const dewSpreadC = Math.max(0, s.temperatureC - s.dewPointC);

    const targetCumulus = clamp(
      (0.10 + s.cloudCoverage * 0.72) * (0.45 + afternoonHeat * 0.55) * (1 - frontWarmLift * 0.35),
      0,
      1,
    );
    const targetStrato = clamp(
      s.cloudCoverage * (0.50 + frontWarmLift * 0.38 + (1 - afternoonHeat) * 0.22),
      0,
      1,
    );
    const targetStratus = clamp(
      smoothstep(0.58, 0.92, s.humidity) * (0.28 + morningFactor * 0.58 + (1 - smoothstep(0, 5.5, dewSpreadC)) * 0.42),
      0,
      1,
    );
    const targetAlto = clamp(
      smoothstep(0.16, 0.68, s.cloudCoverage) * 0.55 + frontWarmLift * 0.48 + frontColdLift * 0.28,
      0,
      1,
    );
    const targetCirrus = clamp(
      0.16 + smoothstep(0.12, 0.55, s.humidity) * 0.35 + frontWarmLift * 0.52 + (1 - smoothstep(0.65, 0.95, s.cloudCoverage)) * 0.14,
      0,
      1,
    );
    const targetNimbo = clamp(
      smoothstep(0.62, 0.92, s.cloudCoverage) * smoothstep(0.68, 0.92, s.humidity) * (0.45 + frontWarmLift * 0.55 + lowP * 0.35),
      0,
      1,
    );
    const targetCb = clamp(
      smoothstep(0.42, 0.88, s.instability) * smoothstep(0.58, 0.90, s.cloudCoverage) * (0.35 + frontColdLift * 0.65 + base.stormBias * 0.45),
      0,
      1,
    );

    const layerRate = input.manualOverrideActive ? 0.32 : 0.018;
    s.layers.cumulus = approach(s.layers.cumulus, targetCumulus, layerRate, dt);
    s.layers.stratocumulus = approach(s.layers.stratocumulus, targetStrato, layerRate, dt);
    s.layers.stratus = approach(s.layers.stratus, targetStratus, layerRate, dt);
    s.layers.altocumulus = approach(s.layers.altocumulus, targetAlto, layerRate, dt);
    s.layers.cirrus = approach(s.layers.cirrus, targetCirrus, layerRate, dt);
    s.layers.nimbostratus = approach(s.layers.nimbostratus, targetNimbo, layerRate, dt);
    s.layers.cumulonimbus = approach(s.layers.cumulonimbus, targetCb, layerRate, dt);

    // 9. Emergent Precipitation, Snow Phase & Storminess
    const desertBlock = input.climate === 'hotDesert' && !input.manualOverrideActive ? 0.0 : 1.0;
    const rawPrecip =
      Math.max(s.layers.nimbostratus * 0.92, s.layers.cumulonimbus * 1.15) *
      smoothstep(0.62, 0.88, s.humidity) *
      desertBlock;
    const nextPrecip = approach(s.precipPotential, clamp(rawPrecip, 0, 1), 0.04, dt);
    s.precipPotential = rawPrecip <= 0 && nextPrecip < 0.0005 ? 0 : nextPrecip;

    // Real temperature-driven precipitation phase (considering BOTH surface & aloft temperatures!)
    const surfSnow = 1 - smoothstep(-0.5, 3.2, s.temperatureC);
    const upperSnow = 1 - smoothstep(-4.0, 0.8, s.cloudBaseTempC);
    s.snowFraction = clamp(surfSnow * 0.72 + upperSnow * 0.28, 0, 1);

    const rawStorm = input.manualOverrideActive && input.manualStormTarget !== undefined
      ? clamp(input.manualStormTarget, 0, 1)
      : clamp(s.layers.cumulonimbus * 1.05 + lowP * 0.30 * s.layers.nimbostratus, 0, 1);
    s.stormPotential = approach(s.stormPotential, rawStorm, 0.05, dt);
    s.lightningPotential = clamp(smoothstep(0.55, 0.92, s.layers.cumulonimbus) * (0.4 + s.instability * 0.6), 0, 1);

    // 10. Emergent Mist, Haze & Visibility
    const calmFactor = 1 - smoothstep(4.2, 9.5, s.winds.surface.speedMps);
    const dewClose = 1 - smoothstep(0.8, 5.2, dewSpreadC);
    const targetMist = clamp(dewClose * (0.42 + calmFactor * 0.45 + morningFactor * 0.28) * smoothstep(0.64, 0.92, s.humidity), 0, 0.92);
    s.mistFactor = approach(s.mistFactor, targetMist, 0.025, dt);

    const dryDust = input.climate === 'hotDesert' ? 0.25 + clamp((s.winds.surface.speedMps - 6) * 0.04, 0, 0.35) : 0;
    const targetHaze = clamp(smoothstep(0.52, 0.92, s.humidity) * 0.28 + dryDust + (1 - calmFactor) * 0.05, 0, 0.75);
    s.hazeFactor = approach(s.hazeFactor, targetHaze, 0.02, dt);

    const visReduction = clamp(s.mistFactor * 0.78 + s.precipPotential * 0.62 + s.hazeFactor * 0.24, 0, 0.95);
    s.visibilityM = lerp(24000, 320, visReduction * visReduction);

    // 11. Human-readable front & regime labels (for developer debug inspector)
    if (!dominantFront || maxFrontInfluence < 0.12) {
      s.frontLabel = s.pressureHpa > 1018 ? 'High Ridge' : 'Calm Flow';
    } else if (dominantFront.kind === 'ridge') {
      s.frontLabel = 'High Ridge';
    } else if (dominantFront.signedDistM < -dominantFront.halfWidthM * 0.35) {
      s.frontLabel = `Approaching ${dominantFront.kind[0].toUpperCase()}${dominantFront.kind.slice(1)} Front`;
    } else if (dominantFront.signedDistM <= dominantFront.halfWidthM * 0.55) {
      s.frontLabel = `${dominantFront.kind[0].toUpperCase()}${dominantFront.kind.slice(1)} Front Overhead`;
    } else {
      s.frontLabel = `Clearing Behind Front`;
    }

    if (s.stormPotential > 0.65 && s.precipPotential > 0.35) s.regimeLabel = 'Thunderstorm';
    else if (s.precipPotential > 0.55) s.regimeLabel = s.snowFraction > 0.55 ? 'Snowfall' : 'Heavy Rain';
    else if (s.precipPotential > 0.26) s.regimeLabel = s.snowFraction > 0.55 ? 'Snow Showers' : 'Steady Rain';
    else if (s.precipPotential > 0.08) s.regimeLabel = s.snowFraction > 0.55 ? 'Light Snow' : 'Light Rain';
    else if (s.mistFactor > 0.45) s.regimeLabel = 'Misty / Foggy';
    else if (s.cloudCoverage > 0.78) s.regimeLabel = 'Overcast';
    else if (s.layers.cirrus > 0.45 && s.cloudCoverage < 0.38) s.regimeLabel = 'High Cirrus';
    else if (s.cloudCoverage > 0.48) s.regimeLabel = 'Mostly Cloudy';
    else if (s.cloudCoverage > 0.24) s.regimeLabel = 'Partly Cloudy';
    else s.regimeLabel = 'Clear';

    return s;
  }

  getState(): AtmosphereState {
    return this.state;
  }
}

export function formatCompassBearing(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export { SYNOPTIC_DOMAIN_M, SYNOPTIC_HALF_M };
