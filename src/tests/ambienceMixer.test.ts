import { describe, expect, it } from 'vitest';
import {
  computeAmbienceMix,
  computeMountainTopFactor,
  fillSeamlessCrossfadeNoise,
  type AmbienceContext,
} from '../audio/ambienceMixer';

function baseCtx(overrides: Partial<AmbienceContext> = {}): AmbienceContext {
  return {
    windSpeed: 0.9,
    nightFactor: 0,
    waterDistM: 400,
    gladeAura: 0,
    rainIntensity: 0,
    snowIntensity: 0,
    stormIntensity: 0,
    forestDensity: 0,
    mountainTopFactor: 0,
    ...overrides,
  };
}

describe('computeMountainTopFactor', () => {
  it('stays zero in lowlands and forested foothills', () => {
    expect(computeMountainTopFactor(650, 1800, 500, 1250)).toBe(0);
    expect(computeMountainTopFactor(1100, 1800, 500, 1900)).toBe(0);
  });

  it('ramps smoothly to 1 well above alpine treeline', () => {
    const low = computeMountainTopFactor(1820, 1800, 500, 2800);
    const mid = computeMountainTopFactor(1970, 1800, 500, 2800);
    const peak = computeMountainTopFactor(2120, 1800, 500, 2800);
    expect(low).toBe(0);
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
    expect(peak).toBe(1);
  });

  it('detects tall relative mountain summits even below latitude treeline', () => {
    const valley = computeMountainTopFactor(720, 2100, 680, 1650);
    const summit = computeMountainTopFactor(1620, 2100, 680, 1650);
    expect(valley).toBe(0);
    expect(summit).toBeGreaterThan(0.9);
  });

  it('does not trigger summit winds on flat low-relief maps', () => {
    expect(computeMountainTopFactor(240, 1800, 100, 260)).toBe(0);
  });
});

describe('computeAmbienceMix', () => {
  it('transitions cleanly from bright daytime valley to quiet night with owls and crickets', () => {
    const day = computeAmbienceMix(baseCtx({ nightFactor: 0 }));
    const night = computeAmbienceMix(baseCtx({ nightFactor: 1 }));

    expect(day.openDayAirGain).toBeGreaterThan(0.03);
    expect(day.openDayWindGain).toBeGreaterThan(0.04);
    expect(day.nightQuietAirGain).toBe(0);
    expect(day.birdActivity).toBeGreaterThan(0.8);
    expect(day.cricketActivity).toBe(0);
    expect(day.owlActivity).toBe(0);

    expect(night.openDayAirGain).toBe(0);
    expect(night.nightQuietAirGain).toBeGreaterThan(0.03);
    expect(night.nightSlowWindGain).toBeGreaterThan(0.02);
    expect(night.nightSlowWindFreq).toBeLessThan(day.openDayWindFreq);
    expect(night.birdActivity).toBe(0);
    expect(night.cricketActivity).toBeGreaterThan(0.8);
    expect(night.owlActivity).toBeGreaterThan(0.15);
  });

  it('adds separate forest canopy/leaf rustle ambience and strengthens nocturnal owl calls', () => {
    const meadowDay = computeAmbienceMix(baseCtx({ forestDensity: 0 }));
    const forestDay = computeAmbienceMix(baseCtx({ forestDensity: 0.9 }));
    const meadowNight = computeAmbienceMix(baseCtx({ nightFactor: 1, forestDensity: 0 }));
    const forestNight = computeAmbienceMix(baseCtx({ nightFactor: 1, forestDensity: 0.9 }));

    expect(meadowDay.forestCanopyGain).toBe(0);
    expect(forestDay.forestCanopyGain).toBeGreaterThan(0.06);
    expect(forestDay.forestLeafRustleGain).toBeGreaterThan(0.03);
    expect(forestDay.birdActivity).toBeGreaterThan(meadowDay.birdActivity);
    expect(forestDay.inForest).toBe(true);
    expect(forestNight.owlActivity).toBeGreaterThan(meadowNight.owlActivity * 2.5);
  });

  it('drives strong mountain wind & howl while suppressing birds and crickets on high peaks', () => {
    const valley = computeAmbienceMix(baseCtx({ windSpeed: 1.1, mountainTopFactor: 0 }));
    const peak = computeAmbienceMix(baseCtx({ windSpeed: 1.8, mountainTopFactor: 1 }));
    const peakNight = computeAmbienceMix(baseCtx({ nightFactor: 1, windSpeed: 1.8, mountainTopFactor: 1 }));

    expect(valley.mountainWindGain).toBe(0);
    expect(peak.mountainWindGain).toBeGreaterThan(0.18);
    expect(peak.mountainHowlGain).toBeGreaterThan(0.06);
    expect(peak.birdActivity).toBeLessThan(0.12);
    expect(peakNight.cricketActivity).toBeLessThan(0.12);
    expect(peakNight.owlActivity).toBeLessThan(valley.owlActivity + 0.12);
  });

  it('produces distinct day and night rain layers and silences wildlife during heavy rain', () => {
    const dayRain = computeAmbienceMix(baseCtx({ nightFactor: 0, rainIntensity: 0.85 }));
    const nightRain = computeAmbienceMix(baseCtx({ nightFactor: 1, rainIntensity: 0.85 }));

    expect(dayRain.rainDayGain).toBeGreaterThan(0.12);
    expect(dayRain.rainNightGain).toBe(0);
    expect(dayRain.birdActivity).toBe(0);
    expect(dayRain.rainDayLowFreq).toBeGreaterThan(nightRain.rainNightLowFreq);
    expect(dayRain.rainDayPatterGain).toBeGreaterThan(nightRain.rainNightPatterGain);

    expect(nightRain.rainDayGain).toBe(0);
    expect(nightRain.rainNightGain).toBeGreaterThan(0.1);
    expect(nightRain.owlActivity).toBe(0);
    expect(nightRain.cricketActivity).toBe(0);
  });

  it('keeps near-water gain formula unchanged and bounds all gains safely', () => {
    const dry = computeAmbienceMix(baseCtx({ waterDistM: 150 }));
    const near = computeAmbienceMix(baseCtx({ waterDistM: 55 }));
    expect(dry.waterGain).toBe(0);
    expect(near.waterGain).toBeCloseTo(0.5 * 0.5 * 0.22, 6);

    const extreme = computeAmbienceMix(
      baseCtx({ windSpeed: 10, stormIntensity: 1, rainIntensity: 1, snowIntensity: 1, mountainTopFactor: 1, forestDensity: 1 }),
    );
    for (const [k, v] of Object.entries(extreme)) {
      if (typeof v === 'number') {
        expect(Number.isFinite(v), `${k} should be finite`).toBe(true);
        expect(v, `${k} should be >= 0`).toBeGreaterThanOrEqual(0);
      }
    }
    expect(extreme.mountainWindGain).toBeLessThanOrEqual(0.32);
    expect(extreme.openDayWindGain).toBeLessThanOrEqual(0.26);
  });
});

describe('fillSeamlessCrossfadeNoise', () => {
  it('produces decorrelated stereo channels with constant-energy seam-free wraparound', () => {
    const sampleRate = 8000;
    const len = sampleRate * 4;
    const L = new Float32Array(len);
    const R = new Float32Array(len);
    fillSeamlessCrossfadeNoise(L, R, sampleRate, 0.5, 'pink', 12345);

    // Ensure channels are decorrelated (true stereo)
    let diffEnergy = 0;
    let totalEnergy = 0;
    for (let i = 0; i < len; i++) {
      const d = L[i] - R[i];
      diffEnergy += d * d;
      totalEnergy += L[i] * L[i] + R[i] * R[i];
    }
    expect(totalEnergy).toBeGreaterThan(10);
    expect(diffEnergy / totalEnergy).toBeGreaterThan(0.5);

    // Check DC near 0 and safe peak bound
    let meanL = 0;
    let peakL = 0;
    for (let i = 0; i < len; i++) {
      meanL += L[i];
      peakL = Math.max(peakL, Math.abs(L[i]));
    }
    expect(Math.abs(meanL / len)).toBeLessThan(1e-4);
    expect(peakL).toBeLessThanOrEqual(0.921);

    // Check seam RMS stability (first 512 vs middle 512 samples)
    const rms = (arr: Float32Array, start: number, count: number) => {
      let s = 0;
      for (let i = start; i < start + count; i++) s += arr[i] * arr[i];
      return Math.sqrt(s / count);
    };
    const seamRms = rms(L, 0, 512);
    const midRms = rms(L, Math.floor(len / 2), 512);
    expect(seamRms).toBeGreaterThan(midRms * 0.45);
    expect(seamRms).toBeLessThan(midRms * 2.2);

    // Check wrap sample-to-sample continuity for brown noise (no click spike at wrap boundary)
    const BL = new Float32Array(len);
    const BR = new Float32Array(len);
    fillSeamlessCrossfadeNoise(BL, BR, sampleRate, 0.5, 'brown', 99);
    const wrapStep = Math.abs(BL[0] - BL[len - 1]);
    let maxInteriorStep = 0;
    for (let i = 1; i < len; i++) {
      const d = Math.abs(BL[i] - BL[i - 1]);
      if (d > maxInteriorStep) maxInteriorStep = d;
    }
    expect(wrapStep).toBeLessThanOrEqual(maxInteriorStep * 1.15);
  });
});
