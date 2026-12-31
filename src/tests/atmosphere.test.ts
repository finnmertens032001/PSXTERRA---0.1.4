import { describe, expect, it } from 'vitest';
import {
  AtmosphereSimulation,
  computeDewPointC,
  formatCompassBearing,
} from '../world/atmosphere';
import { WeatherSystem } from '../world/weather';
import {
  buildWorldCloudLayout,
  createCloudSimulation,
  resolveCloudRegime,
  sampleOverheadCloudDensity,
  stepCloudSimulation,
} from '../world/sky/cloudSystem';

describe('AtmosphereSimulation — pre-game evolution and coherence', () => {
  it('deterministically pre-simulates identical atmospheric states for identical seeds', () => {
    const params = {
      seed: 12345,
      climate: 'temperate' as const,
      latDeg: 47.5,
      lonDeg: 19.0,
      meanElevM: 320,
      dayOfYear: 140,
      startHour: 7.5,
      scenario: 'approaching_rain_front' as const,
    };
    const a = new AtmosphereSimulation().initializeAndPreSimulate(params);
    const b = new AtmosphereSimulation().initializeAndPreSimulate(params);

    expect(a.preSimulated).toBe(true);
    expect(a.simTimeSec).toBeGreaterThan(3600);
    expect(a.temperatureC).toBeCloseTo(b.temperatureC, 6);
    expect(a.pressureHpa).toBeCloseTo(b.pressureHpa, 6);
    expect(a.humidity).toBeCloseTo(b.humidity, 6);
    expect(a.cloudCoverage).toBeCloseTo(b.cloudCoverage, 6);
    expect(a.winds.high.bearingDeg).toBeCloseTo(b.winds.high.bearingDeg, 6);
  });

  it('produces dry clear skies in hot desert and humid cloud-rich skies in tropical rainforest', () => {
    const desert = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 901,
      climate: 'hotDesert',
      latDeg: 24,
      lonDeg: 12,
      meanElevM: 420,
      dayOfYear: 185,
      startHour: 13,
    });
    const rainforest = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 902,
      climate: 'tropicalRainforest',
      latDeg: -2,
      lonDeg: -62,
      meanElevM: 120,
      dayOfYear: 185,
      startHour: 13,
    });

    expect(desert.humidity).toBeLessThan(0.42);
    expect(desert.precipPotential).toBe(0);
    expect(rainforest.humidity).toBeGreaterThan(0.7);
    expect(rainforest.cloudCoverage).toBeGreaterThan(desert.cloudCoverage);
  });

  it('models temperature lapse rate with altitude and Magnus dew point spread', () => {
    const low = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 333,
      climate: 'temperate',
      latDeg: 46,
      lonDeg: 10,
      meanElevM: 100,
      dayOfYear: 180,
      startHour: 14,
      scenario: 'partly_cloudy_afternoon',
    });
    const high = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 333,
      climate: 'temperate',
      latDeg: 46,
      lonDeg: 10,
      meanElevM: 2100,
      dayOfYear: 180,
      startHour: 14,
      scenario: 'partly_cloudy_afternoon',
    });

    // ~2000 m higher should be roughly 10-15 °C cooler
    expect(low.temperatureC - high.temperatureC).toBeGreaterThan(8);
    expect(low.cloudBaseTempC).toBeLessThan(low.temperatureC);
    expect(computeDewPointC(20, 1.0)).toBeCloseTo(20, 1);
    expect(computeDewPointC(20, 0.4)).toBeLessThan(10);
  });

  it('produces multi-altitude wind speed increase and Ekman veering', () => {
    const st = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 777,
      climate: 'temperate',
      latDeg: 48,
      lonDeg: 15,
      meanElevM: 250,
      dayOfYear: 210,
      startHour: 15,
      scenario: 'partly_cloudy_afternoon',
    });

    expect(st.winds.high.speedMps).toBeGreaterThan(st.winds.mid.speedMps);
    expect(st.winds.mid.speedMps).toBeGreaterThan(st.winds.low.speedMps);
    expect(st.winds.low.speedMps).toBeGreaterThan(st.winds.surface.speedMps);
    expect(formatCompassBearing(0)).toBe('N');
    expect(formatCompassBearing(90)).toBe('E');
    expect(formatCompassBearing(180)).toBe('S');
    expect(formatCompassBearing(270)).toBe('W');
  });

  it('forms misty low-visibility conditions on humid calm mornings', () => {
    const mist = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 444,
      climate: 'temperate',
      latDeg: 47,
      lonDeg: 17,
      meanElevM: 180,
      dayOfYear: 270,
      startHour: 6.2,
      scenario: 'misty_morning',
      preSimSeconds: 1800,
    });
    const clear = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 444,
      climate: 'temperate',
      latDeg: 47,
      lonDeg: 17,
      meanElevM: 180,
      dayOfYear: 270,
      startHour: 13.0,
      scenario: 'clear_morning',
      preSimSeconds: 1800,
    });

    expect(mist.mistFactor).toBeGreaterThan(clear.mistFactor);
    expect(mist.visibilityM).toBeLessThan(clear.visibilityM);
  });

  it('drives snow precipitation phase in cold alpine snow-cloud scenarios', () => {
    const cold = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 555,
      climate: 'temperate',
      latDeg: 62,
      lonDeg: 14,
      meanElevM: 1400,
      dayOfYear: 15,
      startHour: 10,
      scenario: 'cold_snow_clouds',
    });

    expect(cold.temperatureC).toBeLessThan(0);
    expect(cold.snowFraction).toBeGreaterThan(0.75);
  });
});

describe('WeatherSystem & CloudSystem unified integration', () => {
  it('continues smoothly from preSimulateForMap into live update without resetting', () => {
    const w = new WeatherSystem(0.4);
    const pre = w.preSimulateForMap({
      seed: 888,
      climate: 'temperate',
      latDeg: 47,
      lonDeg: 19,
      meanElevM: 250,
      dayOfYear: 150,
      startHour: 12,
      scenario: 'extensive_overcast',
    });
    const covBefore = w.getState().cloudCoverage;
    const simTimeBefore = pre.simTimeSec;
    expect(covBefore).toBeCloseTo(pre.cloudCoverage, 5);
    expect(pre.preSimulated).toBe(true);

    // First live ticks must evolve smoothly from the pre-simulated value, never reset
    w.update(0.1, { dayOfYear: 150, hourLocal: 12.01, playerElevM: 250, latDeg: 47 });
    const covAfter = w.getState().cloudCoverage;
    expect(Math.abs(covAfter - covBefore)).toBeLessThan(0.05);
    expect(w.getAtmosphereState().simTimeSec).toBeGreaterThan(simTimeBefore);
  });

  it('maps atmosphere cloud layer weights into resolveCloudRegime and samples overhead density', () => {
    const atmo = new AtmosphereSimulation().initializeAndPreSimulate({
      seed: 2026,
      climate: 'temperate',
      latDeg: 46,
      lonDeg: 16,
      meanElevM: 200,
      dayOfYear: 165,
      startHour: 14,
      scenario: 'extensive_overcast',
    });
    const regime = resolveCloudRegime(0.4, 165, 46, 14, undefined, atmo);
    expect(regime.weights.stratocumulus).toBeGreaterThan(0.35);

    const layout = buildWorldCloudLayout(4111);
    const sim = createCloudSimulation(layout, 4111);
    stepCloudSimulation(sim, layout.anchors, 2.0, 20, 8, atmo.cloudCoverage, regime, undefined, atmo.winds);

    const target = sim.bodies.find((b) => b.active && b.kind === 'stratocumulus' && regime.weights[b.kind] >= layout.anchors[b.anchorIdx].appearThreshold);
    expect(target).toBeDefined();
    if (target) {
      const overhead = sampleOverheadCloudDensity(sim, layout.anchors, target.x, target.z, regime);
      expect(overhead).toBeGreaterThan(0.1);
    }
  });

  it('adopts a previewed AtmosphereState seamlessly without resetting clouds, pressure, or wind', () => {
    const preview = new AtmosphereSimulation(7070).initializeAndPreSimulate({
      seed: 7070,
      climate: 'temperate',
      latDeg: 47.2,
      lonDeg: 18.8,
      meanElevM: 310,
      dayOfYear: 190,
      startHour: 13.5,
      scenario: 'approaching_rain_front',
    });

    const w = new WeatherSystem(0.4);
    const adopted = w.adoptAtmosphereState(preview, 'temperate');

    expect(adopted.seed).toBe(preview.seed);
    expect(adopted.simTimeSec).toBe(preview.simTimeSec);
    expect(adopted.pressureHpa).toBeCloseTo(preview.pressureHpa, 6);
    expect(w.getState().cloudCoverage).toBeCloseTo(preview.cloudCoverage, 5);
    expect(w.getState().windDirX).toBeCloseTo(preview.winds.surface.dirX, 6);

    // Ensure mutating live weather does not mutate the original snapshot
    const simBefore = adopted.simTimeSec;
    w.update(0.25, { dayOfYear: 190, hourLocal: 13.51, playerElevM: 310, latDeg: 47.2 });
    expect(w.getAtmosphereState().simTimeSec).toBeGreaterThan(simBefore);
    expect(preview.simTimeSec).toBe(simBefore);
  });

  it('produces varied atmospheric calculations when recalculating with different seeds', () => {
    const results = [101, 202, 303, 404, 505, 606].map((seed) =>
      new AtmosphereSimulation(seed).initializeAndPreSimulate({
        seed,
        climate: 'temperate',
        latDeg: 48,
        lonDeg: 16,
        meanElevM: 280,
        dayOfYear: 160,
        startHour: 11.5,
      }),
    );
    const distinctCov = new Set(results.map((r) => Math.round(r.cloudCoverage * 100)));
    const distinctWind = new Set(results.map((r) => Math.round(r.winds.surface.bearingDeg)));
    expect(distinctCov.size).toBeGreaterThan(2);
    expect(distinctWind.size).toBeGreaterThan(2);
  });
});
