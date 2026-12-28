/**
 * Pure synthesized Web Audio API ambience (zero external audio files):
 * - Mathematically seamless 12–16s stereo circular-crossfaded noise beds
 * - Distinct Day, Night (quiet + slow wind + owls), Forest (canopy + leaf rustle),
 *   High Mountain Top (strong ridge wind + howl, sparse birds), and Day/Night Rain
 * - River/water rushing noise scaling with distance (preserved unchanged)
 * - Multi-note birdsong, nocturnal tawny owl hoots, and rhythmic night crickets
 * - Surface-aware multi-layer footsteps (14 physical ground materials)
 * Unlocked strictly on user gesture; respects master volume and mute state.
 */

import {
  computeAmbienceMix,
  fillSeamlessCrossfadeNoise,
  type SeamlessNoiseKind,
} from './ambienceMixer';
import {
  FootstepEngine,
  type CanonicalFootstepMaterial,
  type FootstepContext,
  type FootstepGait,
  type FootstepSurface,
} from './footsteps';

export type { CanonicalFootstepMaterial, FootstepContext, FootstepGait, FootstepSurface };

export class AmbienceAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private envFilter: BiquadFilterNode | null = null;
  // Daytime open valley / meadow ambience
  private openDayAirGain: GainNode | null = null;
  private openDayWindGain: GainNode | null = null;
  private openDayWindFilter: BiquadFilterNode | null = null;
  // Nighttime hushed air + slow wind
  private nightQuietAirGain: GainNode | null = null;
  private nightSlowWindGain: GainNode | null = null;
  private nightSlowWindFilter: BiquadFilterNode | null = null;
  // Forest canopy + leaf/pine-needle rustle
  private forestCanopyGain: GainNode | null = null;
  private forestCanopyFilter: BiquadFilterNode | null = null;
  private forestLeafRustleGain: GainNode | null = null;
  private forestLeafRustleFilter: BiquadFilterNode | null = null;
  // High mountain top rushing wind + resonant howl
  private mountainWindGain: GainNode | null = null;
  private mountainWindFilter: BiquadFilterNode | null = null;
  private mountainHowlGain: GainNode | null = null;
  private mountainHowlFilter: BiquadFilterNode | null = null;
  // Rain day & night beds
  private rainDayGain: GainNode | null = null;
  private rainDayLowFilter: BiquadFilterNode | null = null;
  private rainDayPatterGain: GainNode | null = null;
  private rainNightGain: GainNode | null = null;
  private rainNightLowFilter: BiquadFilterNode | null = null;
  private rainNightPatterGain: GainNode | null = null;
  // Preserved existing beds
  private waterGain: GainNode | null = null;
  private snowWindGain: GainNode | null = null;
  private snowWindFilter: BiquadFilterNode | null = null;
  private underwaterGain: GainNode | null = null;
  private gladePadGain: GainNode | null = null;
  // One-shot & SFX buffers
  private noiseBuffer: AudioBuffer | null = null;
  private torchPlaceBuf: AudioBuffer | null = null;
  private torchBreakBuf: AudioBuffer | null = null;
  private torchExtinguishBuf: AudioBuffer | null = null;
  private torchRelightBuf: AudioBuffer | null = null;
  private woodChopBuf: AudioBuffer | null = null;
  private woodBreakBuf: AudioBuffer | null = null;
  private stoneBreakBuf: AudioBuffer | null = null;
  private treeFallBuf: AudioBuffer | null = null;
  private woodPickupBuf: AudioBuffer | null = null;
  private readonly footsteps = new FootstepEngine();
  private enabled = true;
  private volume = 0.45;
  private unlocked = false;
  private isUnderwater = false;
  private birdTimer = 2.0;
  private cricketTimer = 0.6;
  private owlTimer = 11.0;

  constructor(enabled: boolean, volume: number) {
    this.enabled = enabled;
    this.volume = Math.max(0, Math.min(1, volume));
  }

  unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.enabled ? this.volume : 0;
      this.masterGain.connect(ctx.destination);

      // Low-pass muffling filter for underwater ambience (20 kHz = transparent above water)
      const envFilter = ctx.createBiquadFilter();
      envFilter.type = 'lowpass';
      envFilter.frequency.value = 20000;
      envFilter.Q.value = 0.7;
      envFilter.connect(this.masterGain);
      this.envFilter = envFilter;

      // Shared 2-second white noise buffer for one-shot SFX (thunder/splash/swim)
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      // Long decorrelated stereo seamlessly-looping noise beds (equal-power wrap crossfade)
      const bakeSeamlessStereo = (durSec: number, kind: SeamlessNoiseKind, fadeSec: number, seed: number): AudioBuffer => {
        const len = Math.max(1024, Math.round(ctx.sampleRate * durSec));
        const sb = ctx.createBuffer(2, len, ctx.sampleRate);
        fillSeamlessCrossfadeNoise(sb.getChannelData(0), sb.getChannelData(1), ctx.sampleRate, fadeSec, kind, seed);
        return sb;
      };
      const pinkLongBuf = bakeSeamlessStereo(14, 'pink', 1.8, 0x2468ace1);
      const brownLongBuf = bakeSeamlessStereo(16, 'brown', 2.0, 0x51a7f319);
      const whiteLongBuf = bakeSeamlessStereo(12, 'white', 1.4, 0x7f4a7c15);

      const startBed = (
        buffer: AudioBuffer,
        offsetSec: number,
        filterType: BiquadFilterType,
        freq: number,
        q: number,
        initialGain = 0,
      ): { filter: BiquadFilterNode; gain: GainNode } => {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = filterType;
        filter.frequency.value = freq;
        filter.Q.value = q;
        const gain = ctx.createGain();
        gain.gain.value = initialGain;
        src.connect(filter).connect(gain).connect(envFilter);
        src.start(0, offsetSec % buffer.duration);
        return { filter, gain };
      };

      // Incommensurable slow LFOs so long loops evolve naturally and never sound static
      const attachLfo = (param: AudioParam, freqHz: number, depth: number): void => {
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        lfo.frequency.value = freqHz;
        const lg = ctx.createGain();
        lg.gain.value = depth;
        lfo.connect(lg).connect(param);
        lfo.start();
      };

      // Daytime open valley / meadow air + breeze
      const openAir = startBed(pinkLongBuf, 0.2, 'lowpass', 480, 0.65, 0.04);
      this.openDayAirGain = openAir.gain;
      const openWind = startBed(pinkLongBuf, 4.9, 'bandpass', 320, 0.72, 0.05);
      attachLfo(openWind.filter.frequency, 0.089, 55);
      this.openDayWindFilter = openWind.filter;
      this.openDayWindGain = openWind.gain;

      // Nighttime hushed stillness + slow deep wind
      const nightAir = startBed(brownLongBuf, 1.3, 'lowpass', 280, 0.6, 0);
      this.nightQuietAirGain = nightAir.gain;
      const nightWind = startBed(pinkLongBuf, 9.4, 'bandpass', 195, 0.92, 0);
      attachLfo(nightWind.filter.frequency, 0.057, 48);
      this.nightSlowWindFilter = nightWind.filter;
      this.nightSlowWindGain = nightWind.gain;

      // Separate forest ambience: warm canopy breeze + delicate leaf/pine rustle
      const canopy = startBed(pinkLongBuf, 2.7, 'bandpass', 340, 0.65, 0);
      attachLfo(canopy.filter.frequency, 0.073, 62);
      this.forestCanopyFilter = canopy.filter;
      this.forestCanopyGain = canopy.gain;

      const rustle = startBed(whiteLongBuf, 3.8, 'bandpass', 1850, 0.85, 0);
      attachLfo(rustle.filter.frequency, 0.131, 420);
      this.forestLeafRustleFilter = rustle.filter;
      this.forestLeafRustleGain = rustle.gain;

      // High mountain peak ambience: powerful rushing wind + eerie resonant ridge howl
      const mtnWind = startBed(brownLongBuf, 7.6, 'lowpass', 420, 0.7, 0);
      attachLfo(mtnWind.filter.frequency, 0.083, 120);
      this.mountainWindFilter = mtnWind.filter;
      this.mountainWindGain = mtnWind.gain;

      const mtnHowl = startBed(pinkLongBuf, 11.2, 'bandpass', 620, 3.1, 0);
      attachLfo(mtnHowl.filter.frequency, 0.061, 145);
      this.mountainHowlFilter = mtnHowl.filter;
      this.mountainHowlGain = mtnHowl.gain;

      // Looping river/stream noise (preserved unchanged)
      const water = startBed(buf, 0, 'lowpass', 950, 0.7, 0);
      this.waterGain = water.gain;

      // Rain — Daytime version (fuller warm-bright wash + crisp droplet patter)
      const rainDayBody = startBed(pinkLongBuf, 6.1, 'lowpass', 1950, 0.65, 0);
      this.rainDayLowFilter = rainDayBody.filter;
      this.rainDayGain = rainDayBody.gain;
      const rainDayPat = startBed(whiteLongBuf, 0.9, 'bandpass', 4450, 0.65, 0);
      this.rainDayPatterGain = rainDayPat.gain;

      // Rain — Nighttime version (quieter, softer, cooler low-mid nocturnal rain)
      const rainNightBody = startBed(pinkLongBuf, 12.3, 'lowpass', 1120, 0.65, 0);
      this.rainNightLowFilter = rainNightBody.filter;
      this.rainNightGain = rainNightBody.gain;
      const rainNightPat = startBed(whiteLongBuf, 6.4, 'bandpass', 2950, 0.78, 0);
      this.rainNightPatterGain = rainNightPat.gain;

      // Soft muffled whistling air layer for snowfall / mountain blizzard
      const snowWind = startBed(pinkLongBuf, 8.2, 'bandpass', 580, 2.1, 0);
      this.snowWindFilter = snowWind.filter;
      this.snowWindGain = snowWind.gain;

      // Looping low submerged rumble (only audible underwater)
      const uwSrc = ctx.createBufferSource();
      uwSrc.buffer = buf;
      uwSrc.loop = true;
      const uwFilter = ctx.createBiquadFilter();
      uwFilter.type = 'lowpass';
      uwFilter.frequency.value = 145;
      uwFilter.Q.value = 1.1;
      const uwGain = ctx.createGain();
      uwGain.gain.value = 0;
      uwSrc.connect(uwFilter).connect(uwGain).connect(this.masterGain);
      uwSrc.start();
      this.underwaterGain = uwGain;

      // Meditative warm harmonic pad (strictly faded in inside Sunny Glade at Golden Hour)
      const gladePadGain = ctx.createGain();
      gladePadGain.gain.value = 0;
      const padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 620;
      padFilter.connect(gladePadGain).connect(envFilter);
      const freqs = [174.61, 261.63, 329.63]; // Soft F major calm open chord
      for (const f of freqs) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = f;
        const og = ctx.createGain();
        og.gain.value = f === 174.61 ? 0.38 : 0.22;
        osc.connect(og).connect(padFilter);
        osc.start();
      }
      this.gladePadGain = gladePadGain;

      // Pre-render torch SFX & multi-layered footstep variation pools once (zero node churn during play)
      this.bakeTorchBuffers(ctx);
      this.bakeWoodBuffers(ctx);
      this.footsteps.bake(ctx);

      this.unlocked = true;
    } catch {
      // Ignore blocked audio contexts gracefully
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? this.volume : 0, this.ctx.currentTime, 0.08);
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && this.enabled) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.08);
    }
  }

  setUnderwater(underwater: boolean, depthM = 0): void {
    this.isUnderwater = underwater;
    if (!this.unlocked || !this.ctx) return;
    const now = this.ctx.currentTime;
    const dNorm = Math.max(0, Math.min(1, depthM / 10));
    if (this.envFilter) {
      const targetFreq = underwater ? 380 - dNorm * 170 : 20000;
      this.envFilter.frequency.setTargetAtTime(targetFreq, now, underwater ? 0.09 : 0.07);
    }
    if (this.underwaterGain) {
      this.underwaterGain.gain.setTargetAtTime(underwater ? 0.24 + dNorm * 0.14 : 0, now, 0.12);
    }
  }

  update(
    dt: number,
    windSpeed: number,
    nightFactor: number,
    waterDistM: number,
    gladeAura = 0,
    rainIntensity = 0,
    snowIntensity = 0,
    stormIntensity = 0,
    forestDensity = 0,
    mountainTopFactor = 0,
  ): void {
    if (!this.unlocked || !this.ctx || !this.enabled || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const mix = computeAmbienceMix({
      windSpeed,
      nightFactor,
      waterDistM,
      gladeAura,
      rainIntensity,
      snowIntensity,
      stormIntensity,
      forestDensity,
      mountainTopFactor,
    });

    if (this.openDayAirGain) {
      this.openDayAirGain.gain.setTargetAtTime(mix.openDayAirGain, now, 0.65);
    }
    if (this.openDayWindGain && this.openDayWindFilter) {
      this.openDayWindGain.gain.setTargetAtTime(mix.openDayWindGain, now, 0.5);
      this.openDayWindFilter.frequency.setTargetAtTime(mix.openDayWindFreq, now, 0.55);
    }

    if (this.nightQuietAirGain) {
      this.nightQuietAirGain.gain.setTargetAtTime(mix.nightQuietAirGain, now, 0.85);
    }
    if (this.nightSlowWindGain && this.nightSlowWindFilter) {
      this.nightSlowWindGain.gain.setTargetAtTime(mix.nightSlowWindGain, now, 0.75);
      this.nightSlowWindFilter.frequency.setTargetAtTime(mix.nightSlowWindFreq, now, 0.8);
    }

    if (this.forestCanopyGain && this.forestCanopyFilter) {
      this.forestCanopyGain.gain.setTargetAtTime(mix.forestCanopyGain, now, 0.7);
      this.forestCanopyFilter.frequency.setTargetAtTime(mix.forestCanopyFreq, now, 0.75);
    }
    if (this.forestLeafRustleGain && this.forestLeafRustleFilter) {
      this.forestLeafRustleGain.gain.setTargetAtTime(mix.forestLeafRustleGain, now, 0.55);
      this.forestLeafRustleFilter.frequency.setTargetAtTime(1650 + Math.min(2.5, windSpeed) * 240, now, 0.6);
    }

    if (this.mountainWindGain && this.mountainWindFilter) {
      this.mountainWindGain.gain.setTargetAtTime(mix.mountainWindGain, now, 0.65);
      this.mountainWindFilter.frequency.setTargetAtTime(mix.mountainWindFreq, now, 0.65);
    }
    if (this.mountainHowlGain && this.mountainHowlFilter) {
      this.mountainHowlGain.gain.setTargetAtTime(mix.mountainHowlGain, now, 0.75);
      this.mountainHowlFilter.frequency.setTargetAtTime(mix.mountainHowlFreq, now, 0.7);
    }

    if (this.rainDayGain && this.rainDayLowFilter && this.rainDayPatterGain) {
      this.rainDayGain.gain.setTargetAtTime(mix.rainDayGain, now, 0.55);
      this.rainDayLowFilter.frequency.setTargetAtTime(mix.rainDayLowFreq, now, 0.6);
      this.rainDayPatterGain.gain.setTargetAtTime(mix.rainDayPatterGain, now, 0.55);
    }

    if (this.rainNightGain && this.rainNightLowFilter && this.rainNightPatterGain) {
      this.rainNightGain.gain.setTargetAtTime(mix.rainNightGain, now, 0.6);
      this.rainNightLowFilter.frequency.setTargetAtTime(mix.rainNightLowFreq, now, 0.65);
      this.rainNightPatterGain.gain.setTargetAtTime(mix.rainNightPatterGain, now, 0.6);
    }

    if (this.snowWindGain && this.snowWindFilter) {
      this.snowWindGain.gain.setTargetAtTime(mix.snowWindGain, now, 0.45);
      this.snowWindFilter.frequency.setTargetAtTime(mix.snowWindFreq, now, 0.5);
    }

    if (this.gladePadGain) {
      this.gladePadGain.gain.setTargetAtTime(mix.gladePadGain, now, 0.6);
    }

    if (this.waterGain) {
      this.waterGain.gain.setTargetAtTime(mix.waterGain, now, 0.2);
    }

    // Daytime birdsong (richer in woods/glades, sparse on high mountain tops)
    if (mix.birdActivity > 0.02) {
      this.birdTimer -= dt * mix.birdActivity;
      if (this.birdTimer <= 0) {
        this.birdTimer = (mix.inForest ? 2.1 : 3.2) + Math.random() * (mix.inForest ? 3.8 : 6.0);
        this.playBirdChirp(mix.inForest);
      }
    }

    // Soft rhythmic crickets at night (quieted on cold peaks & in storms)
    if (mix.cricketActivity > 0.04) {
      this.cricketTimer -= dt * mix.cricketActivity;
      if (this.cricketTimer <= 0) {
        this.cricketTimer = 0.75 + Math.random() * 1.4;
        this.playCricketPulse();
      }
    }

    // Distant woodland owl hoots on quiet nights
    if (mix.owlActivity > 0.05) {
      this.owlTimer -= dt * mix.owlActivity;
      if (this.owlTimer <= 0) {
        this.owlTimer = (mix.inForest ? 12 : 19) + Math.random() * (mix.inForest ? 18 : 26);
        this.playOwlHoot();
      }
    }
  }

  /**
   * Synthesized thunder: close lightning has a sharp cracking snap + booming roll,
   * while distant thunder rolls low and soft across the horizon with no crack.
   */
  playThunder(intensity = 0.8, distance01 = 0.5, isDistant = false): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dest = this.envFilter ?? this.masterGain;
    const k = Math.max(0.2, Math.min(1, intensity));
    const d = Math.max(0, Math.min(1, distance01));
    const far = isDistant || d >= 0.55;

    // Deep low-pass rolling rumble
    const rumbleDur = far ? 4.2 + Math.random() * 1.8 : 2.8 + Math.random() * 1.5;
    const rSrc = this.ctx.createBufferSource();
    rSrc.buffer = this.noiseBuffer;
    rSrc.loop = true;
    const rFilter = this.ctx.createBiquadFilter();
    rFilter.type = 'lowpass';
    const startCut = far ? 220 + (1 - d) * 140 : 620 - d * 240;
    rFilter.frequency.setValueAtTime(Math.max(130, startCut), now);
    rFilter.frequency.exponentialRampToValueAtTime(far ? 78 : 95, now + rumbleDur);
    rFilter.Q.value = far ? 0.85 : 1.1;

    const rGain = this.ctx.createGain();
    const peak = (far ? 0.28 : 0.42) * k * (1 - d * 0.35);
    const attack = far ? 0.45 + Math.random() * 0.35 : 0.045;
    rGain.gain.setValueAtTime(0.001, now);
    rGain.gain.linearRampToValueAtTime(peak, now + attack);
    // Secondary rolling swell for realistic echo off ridges
    const echoAt = now + attack + 0.55 + Math.random() * 0.45;
    rGain.gain.linearRampToValueAtTime(peak * 0.48, echoAt - 0.22);
    rGain.gain.linearRampToValueAtTime(peak * 0.72, echoAt);
    rGain.gain.exponentialRampToValueAtTime(0.001, now + rumbleDur);

    rSrc.connect(rFilter).connect(rGain).connect(dest);
    rSrc.start(now, Math.random() * 1.4, rumbleDur + 0.15);

    // Close strike crack + mid slap (omitted for distant sheet thunder)
    if (!far) {
      const cSrc = this.ctx.createBufferSource();
      cSrc.buffer = this.noiseBuffer;
      const cFilter = this.ctx.createBiquadFilter();
      cFilter.type = 'bandpass';
      cFilter.frequency.setValueAtTime(1650 - d * 700, now);
      cFilter.frequency.exponentialRampToValueAtTime(220, now + 0.42);
      cFilter.Q.value = 0.65;
      const cGain = this.ctx.createGain();
      const cPeak = 0.32 * k * (1 - d * 0.6);
      cGain.gain.setValueAtTime(0.001, now);
      cGain.gain.linearRampToValueAtTime(cPeak, now + 0.012);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      cSrc.connect(cFilter).connect(cGain).connect(dest);
      cSrc.start(now, Math.random() * 1.2, 0.52);

      // Sub-bass pressure punch
      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(76, now);
      sub.frequency.exponentialRampToValueAtTime(32, now + 0.42);
      const subG = this.ctx.createGain();
      subG.gain.setValueAtTime(0.001, now);
      subG.gain.linearRampToValueAtTime(0.22 * k * (1 - d * 0.5), now + 0.025);
      subG.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
      sub.connect(subG).connect(dest);
      sub.start(now);
      sub.stop(now + 0.5);
    }
  }

  playFootstep(
    surface: FootstepSurface,
    runningOrGait: boolean | FootstepGait,
    context?: FootstepContext,
  ): void {
    if (!this.unlocked || !this.ctx || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const gait: FootstepGait =
      typeof runningOrGait === 'boolean' ? (runningOrGait ? 'run' : 'walk') : runningOrGait;
    const dest = this.envFilter ?? this.masterGain;
    this.footsteps.play(this.ctx, dest, surface, gait, context);
  }

  playSplash(intensity = 0.6): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const k = Math.max(0.15, Math.min(1, intensity));
    const dest = this.masterGain;

    // Surface spray burst
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1750 + k * 650, now);
    filter.frequency.exponentialRampToValueAtTime(280, now + 0.34 + k * 0.25);
    filter.Q.value = 0.7;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.18 + k * 0.22, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38 + k * 0.28);
    src.connect(filter).connect(gain).connect(dest);
    src.start(now, Math.random() * 1.0, 0.72);

    // Low plunge thump
    const osc = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150 + k * 60, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.22);
    thumpGain.gain.setValueAtTime(0.001, now);
    thumpGain.gain.linearRampToValueAtTime(0.14 * k, now + 0.015);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(thumpGain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  playSwimStroke(): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const dest = this.isUnderwater ? this.masterGain : (this.envFilter ?? this.masterGain);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(this.isUnderwater ? 260 : 620, now);
    filter.frequency.exponentialRampToValueAtTime(this.isUnderwater ? 140 : 280, now + 0.28);
    filter.Q.value = 1.0;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(this.isUnderwater ? 0.14 : 0.12, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    src.connect(filter).connect(gain).connect(dest);
    src.start(now, Math.random() * 1.2, 0.36);
  }

  playSurfaceGasp(): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(920, now);
    filter.frequency.exponentialRampToValueAtTime(2200, now + 0.16);
    filter.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.035);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.2, 0.26);
  }

  private bakeTorchBuffers(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const makeBuf = (durSec: number, fill: (out: Float32Array, sr: number) => void): AudioBuffer => {
      const len = Math.max(1, Math.round(sr * durSec));
      const b = ctx.createBuffer(1, len, sr);
      fill(b.getChannelData(0), sr);
      return b;
    };

    // Place: soft wooden thud + warm ignition puff
    this.torchPlaceBuf = makeBuf(0.19, (out, rate) => {
      let ph = 0;
      let lp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.095) {
          const freq = 165 * Math.pow(72 / 165, t / 0.085);
          ph += freq / rate;
          const tri = 4 * Math.abs((ph % 1) - 0.5) - 1;
          const env = t < 0.008 ? t / 0.008 : Math.exp(-(t - 0.008) * 38);
          sample += tri * env * 0.18;
        }
        if (t >= 0.015 && t < 0.18) {
          const nt = t - 0.015;
          const n = Math.random() * 2 - 1;
          lp += (n - lp) * (0.28 - Math.min(0.18, nt * 0.9));
          const env = nt < 0.017 ? nt / 0.017 : Math.exp(-(nt - 0.017) * 26);
          sample += lp * env * 0.22;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Break: crisp wood snap + quick spark crackle
    this.torchBreakBuf = makeBuf(0.14, (out, rate) => {
      let ph = 0;
      let prev = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.075) {
          const freq = 280 * Math.pow(95 / 280, t / 0.065);
          ph += freq / rate;
          const sq = (ph % 1) < 0.5 ? 1 : -1;
          const env = t < 0.005 ? t / 0.005 : Math.exp(-(t - 0.005) * 48);
          sample += sq * env * 0.085;
        }
        if (t < 0.13) {
          const n = Math.random() * 2 - 1;
          const hp = n - prev * 0.72;
          prev = n;
          const env = t < 0.008 ? t / 0.008 : Math.exp(-(t - 0.008) * 34);
          sample += hp * env * 0.18;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Extinguish: soft falling steam hiss
    this.torchExtinguishBuf = makeBuf(0.25, (out, rate) => {
      let lp = 0;
      let prev = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const n = Math.random() * 2 - 1;
        const hp = n - prev * 0.55;
        prev = n;
        const cut = Math.max(0.08, 0.55 - t * 1.9);
        lp += (hp - lp) * cut;
        const env = t < 0.014 ? t / 0.014 : Math.exp(-(t - 0.014) * 16);
        out[i] = Math.max(-1, Math.min(1, lp * env * 0.24));
      }
    });

    // Relight: brief flint tick + warm flare puff
    this.torchRelightBuf = makeBuf(0.22, (out, rate) => {
      let prev = 0;
      let lp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.05) {
          const n = Math.random() * 2 - 1;
          const hp = n - prev * 0.85;
          prev = n;
          const env = t < 0.005 ? t / 0.005 : Math.exp(-(t - 0.005) * 85);
          sample += hp * env * 0.14;
        }
        if (t >= 0.025 && t < 0.21) {
          const nt = t - 0.025;
          const n = Math.random() * 2 - 1;
          lp += (n - lp) * (0.16 + Math.min(0.18, nt * 0.8));
          const env = nt < 0.025 ? nt / 0.025 : Math.exp(-(nt - 0.025) * 24);
          sample += lp * env * 0.24;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });
  }

  private bakeWoodBuffers(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const makeBuf = (durSec: number, fill: (out: Float32Array, sr: number) => void): AudioBuffer => {
      const len = Math.max(1, Math.round(sr * durSec));
      const b = ctx.createBuffer(1, len, sr);
      fill(b.getChannelData(0), sr);
      return b;
    };

    // Chop hit: chunky hollow wooden knock with quick bark transient
    this.woodChopBuf = makeBuf(0.14, (out, rate) => {
      let ph = 0;
      let lp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.09) {
          const freq = 195 * Math.pow(76 / 195, t / 0.075);
          ph += freq / rate;
          const body = Math.sin(ph * Math.PI * 2) * 0.72 + (4 * Math.abs((ph % 1) - 0.5) - 1) * 0.28;
          const env = t < 0.004 ? t / 0.004 : Math.exp(-(t - 0.004) * 38);
          sample += body * env * 0.28;
        }
        if (t < 0.055) {
          const n = Math.random() * 2 - 1;
          lp += (n - lp) * 0.42;
          const env = t < 0.003 ? t / 0.003 : Math.exp(-(t - 0.003) * 65);
          sample += lp * env * 0.22;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Break / timber snap: dry fibrous crack into splinter crunch
    this.woodBreakBuf = makeBuf(0.32, (out, rate) => {
      let ph = 0;
      let lp = 0;
      let prev = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.14) {
          const freq = 260 * Math.pow(62 / 260, t / 0.11);
          ph += freq / rate;
          const tri = 4 * Math.abs((ph % 1) - 0.5) - 1;
          const env = t < 0.005 ? t / 0.005 : Math.exp(-(t - 0.005) * 24);
          sample += tri * env * 0.24;
        }
        // Double crackle pop
        const burst =
          (t < 0.06 ? Math.exp(-t * 44) : 0) +
          (t >= 0.055 && t < 0.28 ? Math.exp(-(t - 0.055) * 18) * 0.72 : 0);
        const n = Math.random() * 2 - 1;
        const hp = n - prev * 0.52;
        prev = n;
        lp += (hp - lp) * 0.45;
        sample += lp * burst * 0.34;
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Stone break / cobble clack: crisp muted mineral knock + short pebble crunch
    this.stoneBreakBuf = makeBuf(0.16, (out, rate) => {
      let ph1 = 0;
      let ph2 = 0;
      let prev = 0;
      let lp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.065) {
          ph1 += (640 - t * 2400) / rate;
          ph2 += (1180 - t * 4200) / rate;
          const env = t < 0.0025 ? t / 0.0025 : Math.exp(-(t - 0.0025) * 62);
          sample += (Math.sin(ph1 * Math.PI * 2) * 0.55 + Math.sin(ph2 * Math.PI * 2) * 0.30) * env * 0.24;
        }
        if (t < 0.12) {
          const n = Math.random() * 2 - 1;
          const hp = n - prev * 0.65;
          prev = n;
          lp += (hp - lp) * 0.52;
          const env = Math.exp(-t * 42);
          sample += lp * env * 0.26;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Tree fall ground impact: deep heavy thud + leafy rustle crash
    this.treeFallBuf = makeBuf(0.55, (out, rate) => {
      let ph = 0;
      let lp = 0;
      let leafLp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        let sample = 0;
        if (t < 0.28) {
          const freq = 96 * Math.pow(34 / 96, t / 0.24);
          ph += freq / rate;
          const env = t < 0.01 ? t / 0.01 : Math.exp(-(t - 0.01) * 12);
          sample += Math.sin(ph * Math.PI * 2) * env * 0.42;
        }
        if (t < 0.42) {
          const n = Math.random() * 2 - 1;
          lp += (n - lp) * 0.14;
          const env = t < 0.012 ? t / 0.012 : Math.exp(-(t - 0.012) * 10);
          sample += lp * env * 0.28;
        }
        if (t >= 0.02 && t < 0.52) {
          const nt = t - 0.02;
          const n = Math.random() * 2 - 1;
          leafLp += (n - leafLp) * 0.38;
          const env = nt < 0.03 ? nt / 0.03 : Math.exp(-(nt - 0.03) * 8.5);
          sample += leafLp * env * 0.16;
        }
        out[i] = Math.max(-1, Math.min(1, sample));
      }
    });

    // Pickup: quick retro wooden clack + soft upward chime
    this.woodPickupBuf = makeBuf(0.11, (out, rate) => {
      let ph = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        const freq = t < 0.045 ? 520 : 780;
        ph += freq / rate;
        const env = t < 0.004 ? t / 0.004 : Math.exp(-t * 32);
        const s = (Math.sin(ph * Math.PI * 2) * 0.72 + (4 * Math.abs((ph % 1) - 0.5) - 1) * 0.28) * env * 0.16;
        out[i] = Math.max(-1, Math.min(1, s));
      }
    });
  }

  private playCachedBuffer(buf: AudioBuffer | null, playbackRate = 1): void {
    if (!buf || !this.unlocked || !this.ctx || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = playbackRate;
    src.connect(this.envFilter ?? this.masterGain);
    src.start();
  }

  playTorchPlace(): void {
    this.playCachedBuffer(this.torchPlaceBuf);
  }

  playTorchBreak(): void {
    this.playCachedBuffer(this.torchBreakBuf);
  }

  playTorchExtinguish(): void {
    this.playCachedBuffer(this.torchExtinguishBuf);
  }

  playTorchRelight(): void {
    this.playCachedBuffer(this.torchRelightBuf);
  }

  playCampfirePlace(): void {
    this.playCachedBuffer(this.stoneBreakBuf, 0.72 + Math.random() * 0.08);
  }

  playCampfireLight(): void {
    this.playCachedBuffer(this.torchRelightBuf, 0.78 + Math.random() * 0.08);
  }

  playCampfireExtinguish(): void {
    this.playCachedBuffer(this.torchExtinguishBuf, 0.74 + Math.random() * 0.08);
  }

  playCampfireFuel(): void {
    this.playCachedBuffer(this.woodPickupBuf, 0.78 + Math.random() * 0.10);
  }

  playWoodChop(): void {
    this.playCachedBuffer(this.woodChopBuf, 0.92 + Math.random() * 0.16);
  }

  playWoodBreak(): void {
    this.playCachedBuffer(this.woodBreakBuf, 0.95 + Math.random() * 0.10);
  }

  playTreeFall(): void {
    this.playCachedBuffer(this.treeFallBuf, 0.94 + Math.random() * 0.12);
  }

  playWoodPickup(): void {
    this.playCachedBuffer(this.woodPickupBuf, 0.96 + Math.random() * 0.10);
  }

  playStoneBreak(): void {
    this.playCachedBuffer(this.stoneBreakBuf, 0.90 + Math.random() * 0.20);
  }

  private connectWildlifeDest(node: AudioNode, panAmount = 0.72): AudioNode {
    const ctx = this.ctx!;
    const dest = this.envFilter ?? this.masterGain!;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = (Math.random() * 2 - 1) * panAmount;
      node.connect(panner).connect(dest);
      return panner;
    }
    node.connect(dest);
    return dest;
  }

  private playBirdChirp(inForest = false): void {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = inForest ? 3200 : 4800;
    this.connectWildlifeDest(warm, 0.8);

    const archetype = Math.floor(Math.random() * 3);
    const base = (inForest ? 1850 : 2150) + Math.random() * 1350;
    const vol = (inForest ? 0.022 : 0.028) * (0.65 + Math.random() * 0.5);

    const note = (startOffset: number, dur: number, f0: number, f1: number, peak: number): void => {
      const osc = ctx.createOscillator();
      const over = ctx.createOscillator();
      const g = ctx.createGain();
      const og = ctx.createGain();
      osc.type = 'sine';
      over.type = 'triangle';
      const t0 = now + startOffset;
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(400, f1), t0 + dur * 0.75);
      over.frequency.setValueAtTime(f0 * 2.0, t0);
      over.frequency.exponentialRampToValueAtTime(Math.max(800, f1 * 2.0), t0 + dur * 0.75);
      og.gain.value = 0.14;
      g.gain.setValueAtTime(0.0005, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + Math.min(0.028, dur * 0.28));
      g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);
      osc.connect(g);
      over.connect(og).connect(g);
      g.connect(warm);
      osc.start(t0);
      over.start(t0);
      osc.stop(t0 + dur + 0.02);
      over.stop(t0 + dur + 0.02);
    };

    if (archetype === 0) {
      // Soft two-note woodland call
      note(0, 0.13, base * 0.94, base * 1.18, vol);
      note(0.18, 0.19, base * 1.12, base * 0.86, vol * 0.85);
    } else if (archetype === 1) {
      // Quick three-note songbird phrase
      note(0, 0.085, base, base * 1.24, vol * 0.9);
      note(0.11, 0.08, base * 1.18, base * 1.36, vol * 0.78);
      note(0.22, 0.12, base * 1.26, base * 0.95, vol * 0.82);
    } else {
      // Gentle falling thrush whistle
      note(0, 0.22, base * 1.22, base * 0.84, vol * 0.92);
      note(0.32, 0.18, base * 0.98, base * 0.78, vol * 0.62);
    }
  }

  private playOwlHoot(): void {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 920;
    lp.Q.value = 0.8;
    this.connectWildlifeDest(lp, 0.85);

    const fBase = 305 + Math.random() * 95;
    const distScale = 0.6 + Math.random() * 0.45;
    const hoot = (offset: number, dur: number, fStart: number, fEnd: number, peak: number): void => {
      const t0 = now + offset;
      const osc = ctx.createOscillator();
      const sub = ctx.createOscillator();
      const g = ctx.createGain();
      const sg = ctx.createGain();
      osc.type = 'sine';
      sub.type = 'triangle';
      osc.frequency.setValueAtTime(fStart, t0);
      osc.frequency.exponentialRampToValueAtTime(fEnd, t0 + dur);
      sub.frequency.setValueAtTime(fStart * 0.5, t0);
      sub.frequency.exponentialRampToValueAtTime(fEnd * 0.5, t0 + dur);
      sg.gain.value = 0.18;
      g.gain.setValueAtTime(0.0005, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + Math.min(0.11, dur * 0.28));
      g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);
      osc.connect(g);
      sub.connect(sg).connect(g);
      g.connect(lp);
      osc.start(t0);
      sub.start(t0);
      osc.stop(t0 + dur + 0.04);
      sub.stop(t0 + dur + 0.04);

      // Subtle breathy air puff for realism
      if (this.noiseBuffer) {
        const bSrc = ctx.createBufferSource();
        bSrc.buffer = this.noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = fStart * 1.65;
        bp.Q.value = 2.6;
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.0005, t0);
        bg.gain.linearRampToValueAtTime(peak * 0.28, t0 + 0.08);
        bg.gain.exponentialRampToValueAtTime(0.0005, t0 + dur * 0.88);
        bSrc.connect(bp).connect(bg).connect(lp);
        bSrc.start(t0, Math.random() * 1.1, dur);
      }
    };

    // Classic distant nocturnal pattern: "hoo...   hoo-hoooo"
    hoot(0, 0.44, fBase * 1.03, fBase * 0.92, 0.055 * distScale);
    hoot(0.82, 0.22, fBase * 0.98, fBase * 0.94, 0.038 * distScale);
    hoot(1.08, 0.62, fBase * 1.01, fBase * 0.86, 0.058 * distScale);
  }

  private playCricketPulse(): void {
    if (!this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 4700;
    this.connectWildlifeDest(lp, 0.82);

    const baseFreq = 3750 + Math.random() * 580;
    const pulses = 3 + Math.floor(Math.random() * 2);
    const vol = 0.009 + Math.random() * 0.006;

    for (let i = 0; i < pulses; i++) {
      const t0 = now + i * 0.058;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = baseFreq + (i % 2 === 0 ? 0 : 25);
      gain.gain.setValueAtTime(0.0005, t0);
      gain.gain.linearRampToValueAtTime(vol, t0 + 0.009);
      gain.gain.exponentialRampToValueAtTime(0.0005, t0 + 0.044);
      osc.connect(gain).connect(lp);
      osc.start(t0);
      osc.stop(t0 + 0.05);
    }
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.unlocked = false;
  }
}
