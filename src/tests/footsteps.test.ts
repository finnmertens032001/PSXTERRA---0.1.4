import { describe, expect, it } from 'vitest';
import {
  ALL_FOOTSTEP_MATERIALS,
  canonicalizeMaterial,
  getMaterialDurationSec,
  synthesizeFootstepSamples,
  synthesizeTallGrassOverlay,
  synthesizeWetOverlay,
} from '../audio/footsteps';

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function zeroCrossingRate(buf: Float32Array): number {
  let zc = 0;
  for (let i = 1; i < buf.length; i++) {
    if ((buf[i - 1] >= 0 && buf[i] < 0) || (buf[i - 1] < 0 && buf[i] >= 0)) zc++;
  }
  return zc / Math.max(1, buf.length);
}

describe('procedural multi-material footstep synthesizer', () => {
  const sr = 22050;

  it('produces finite, bounded, audible PCM for every material and variation', () => {
    expect(ALL_FOOTSTEP_MATERIALS.length).toBeGreaterThanOrEqual(14);
    for (const mat of ALL_FOOTSTEP_MATERIALS) {
      let maxDiff = 0;
      const take0 = synthesizeFootstepSamples(mat, 0, sr);
      const take1 = synthesizeFootstepSamples(mat, 1, sr);
      expect(take0.length).toBe(Math.round(sr * getMaterialDurationSec(mat)));

      for (let v = 0; v < 4; v++) {
        const samples = synthesizeFootstepSamples(mat, v, sr);
        let peak = 0;
        for (let i = 0; i < samples.length; i++) {
          const s = samples[i];
          expect(Number.isFinite(s)).toBe(true);
          expect(Math.abs(s)).toBeLessThanOrEqual(1.0);
          if (Math.abs(s) > peak) peak = Math.abs(s);
        }
        expect(peak).toBeGreaterThan(0.08);
        expect(rms(samples)).toBeGreaterThan(0.012);
      }

      for (let i = 0; i < Math.min(take0.length, take1.length); i++) {
        const d = Math.abs(take0[i] - take1[i]);
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff).toBeGreaterThan(0.04);
    }
  });

  it('creates acoustically distinct profiles across materials', () => {
    const grass = synthesizeFootstepSamples('grass', 0, sr);
    const tallGrass = synthesizeFootstepSamples('tall_grass', 0, sr);
    const snow = synthesizeFootstepSamples('snow', 0, sr);
    const mud = synthesizeFootstepSamples('mud', 0, sr);
    const rock = synthesizeFootstepSamples('rock', 0, sr);
    const water = synthesizeFootstepSamples('water', 0, sr);
    const wood = synthesizeFootstepSamples('wood', 0, sr);

    // Tall grass is longer and rustlier than short grass
    expect(tallGrass.length).toBeGreaterThan(grass.length);
    // Water wading lasts longer than a crisp rock tap
    expect(water.length).toBeGreaterThan(rock.length);
    // Fresh snow crunch is crisper/brighter than heavy mud or sloshing water
    expect(zeroCrossingRate(snow)).toBeGreaterThan(zeroCrossingRate(mud));
    expect(zeroCrossingRate(snow)).toBeGreaterThan(zeroCrossingRate(water));
    // Wood knock differs clearly from mud & water
    expect(rms(wood)).not.toBeCloseTo(rms(mud), 3);
  });

  it('produces valid tall-grass brush and wetness sheen overlays', () => {
    const grassOv = synthesizeTallGrassOverlay(0, sr);
    const wetOv = synthesizeWetOverlay(0, sr);
    for (const buf of [grassOv, wetOv]) {
      expect(rms(buf)).toBeGreaterThan(0.01);
      for (let i = 0; i < buf.length; i++) {
        expect(Number.isFinite(buf[i])).toBe(true);
        expect(Math.abs(buf[i])).toBeLessThanOrEqual(1.0);
      }
    }
  });

  it('preserves splash alias for backwards compatibility', () => {
    expect(canonicalizeMaterial('splash')).toBe('water');
    expect(canonicalizeMaterial('forest')).toBe('forest');
    expect(canonicalizeMaterial('pine_needles')).toBe('pine_needles');
  });
});
