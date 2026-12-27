/**
 * Multi-layered procedural footstep synthesizer (zero external audio files):
 * - Pure deterministic PCM generators for 14 physical ground materials
 *   plus subtle layered overlays (tall grass/reed brush & dynamic wetness sheen)
 * - Soft, natural, organic envelopes (gentle attacks, warm low-end, zero harsh saturation)
 * - Pre-baked variation pools (4 unique takes per material) for zero GC churn
 * - Stereo left/right foot alternation, subtle pitch/filter jitter, and gait dynamics
 */

export type FootstepSurface =
  | 'grass'
  | 'tall_grass'
  | 'forest'
  | 'pine_needles'
  | 'snow'
  | 'sand'
  | 'wet_sand'
  | 'mud'
  | 'dirt'
  | 'gravel'
  | 'rock'
  | 'wood'
  | 'water'
  | 'splash' // alias for 'water' (backwards compatibility)
  | 'asphalt';

export type CanonicalFootstepMaterial = Exclude<FootstepSurface, 'splash'>;

export type FootstepGait = 'walk' | 'run' | 'crouch' | 'slowWalk' | 'land';

export interface FootstepContext {
  /** 0..1 wetness from rain, marshes, or waterline proximity. */
  wetness?: number;
  /** 0..1 snow cover depth (0.25 = thin dusting, 1.0 = deep packed snow). */
  snowDepth?: number;
  /** Water depth in metres when wading (0.04 = ankle, 0.7 = waist). */
  waterDepthM?: number;
  /** True when brushing through tall grass, reeds, sedges, or ferns. */
  tallGrassOverlay?: boolean;
  /** Optional underlying bed material when wading in shallow water. */
  underwaterBed?: CanonicalFootstepMaterial;
  /** 0.2..1.0 normalized impact strength when gait === 'land'. */
  impactStrength?: number;
}

export const ALL_FOOTSTEP_MATERIALS: readonly CanonicalFootstepMaterial[] = [
  'grass',
  'tall_grass',
  'forest',
  'pine_needles',
  'snow',
  'sand',
  'wet_sand',
  'mud',
  'dirt',
  'gravel',
  'rock',
  'wood',
  'water',
  'asphalt',
];

export function canonicalizeMaterial(surface: FootstepSurface): CanonicalFootstepMaterial {
  return surface === 'splash' ? 'water' : surface;
}

/** Deterministic PRNG (mulberry32) so variations sound natural yet remain reproducible in tests. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** State-variable filter (lowpass / bandpass / highpass) for organic sculpted noise. */
function makeSvf(sampleRate: number) {
  let low = 0;
  let band = 0;
  return (x: number, freqHz: number, q: number): { lp: number; bp: number; hp: number } => {
    const fc = Math.max(20, Math.min(sampleRate * 0.42, freqHz));
    const f = 2 * Math.sin((Math.PI * fc) / sampleRate);
    const damp = 1 / Math.max(0.4, q);
    const hp = x - low - damp * band;
    band += f * hp;
    low += f * band;
    if (!Number.isFinite(low) || !Number.isFinite(band)) {
      low = 0;
      band = 0;
    }
    return { lp: low, bp: band, hp };
  };
}

/** Gentle headroom limiter keeping organic dynamics soft and strictly within [-1, 1]. */
function softLimit(x: number): number {
  return Math.tanh(x * 0.85) * 0.90;
}

/** Smooth raised-cosine attack + exponential decay envelope for non-aggressive natural footsteps. */
function smoothEnv(t: number, attackSec: number, decayRate: number): number {
  if (t < 0) return 0;
  if (t < attackSec) return 0.5 - 0.5 * Math.cos((t / attackSec) * Math.PI);
  return Math.exp(-(t - attackSec) * decayRate);
}

/** Pink noise approximation (Paul Kellet's economical filter) for natural organic warmth. */
function makePinkNoise(rng: () => number): () => number {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  return () => {
    const white = rng() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    return pink * 0.16;
  };
}

function addGrains(
  out: Float32Array,
  sr: number,
  rng: () => number,
  count: number,
  tStart: number,
  tEnd: number,
  freqMin: number,
  freqMax: number,
  decayMin: number,
  decayMax: number,
  ampMin: number,
  ampMax: number,
  noiseMix = 0.82,
): void {
  const n = out.length;
  for (let g = 0; g < count; g++) {
    const gStart = tStart + rng() * Math.max(0.001, tEnd - tStart);
    const i0 = Math.floor(gStart * sr);
    if (i0 < 0 || i0 >= n) continue;
    const freq = freqMin + rng() * (freqMax - freqMin);
    const decay = decayMin + rng() * (decayMax - decayMin);
    const amp = ampMin + rng() * (ampMax - ampMin);
    const maxLen = Math.min(n - i0, Math.ceil((sr * 5) / Math.max(15, decay)));
    let ph = rng() * Math.PI * 2;
    const dPh = (Math.PI * 2 * freq) / sr;
    const bp = makeSvf(sr);
    for (let k = 0; k < maxLen; k++) {
      const t = k / sr;
      const env = smoothEnv(t, 0.0028, decay);
      ph += dPh;
      const tone = Math.sin(ph);
      const grit = bp(rng() * 2 - 1, freq, 2.2).bp;
      out[i0 + k] += (tone * (1 - noiseMix) + grit * noiseMix) * env * amp;
    }
  }
}

export function getMaterialDurationSec(material: CanonicalFootstepMaterial): number {
  switch (material) {
    case 'tall_grass':
      return 0.30;
    case 'water':
      return 0.34;
    case 'snow':
      return 0.27;
    case 'sand':
      return 0.25;
    case 'mud':
      return 0.27;
    case 'forest':
      return 0.24;
    case 'pine_needles':
      return 0.23;
    case 'gravel':
      return 0.24;
    case 'wet_sand':
      return 0.21;
    case 'grass':
      return 0.18;
    case 'wood':
      return 0.18;
    case 'dirt':
      return 0.16;
    case 'rock':
      return 0.14;
    case 'asphalt':
      return 0.13;
  }
}

/**
 * Pure PCM generator for a single soft, natural footstep take.
 * Produces gently limited mono Float32Array samples in [-1, 1].
 */
export function synthesizeFootstepSamples(
  material: CanonicalFootstepMaterial,
  variantIndex: number,
  sampleRate = 44100,
): Float32Array {
  const matSeedOffset = ALL_FOOTSTEP_MATERIALS.indexOf(material) * 9973 + 2719;
  const rng = makeRng((matSeedOffset + variantIndex * 31337) >>> 0);
  const pink = makePinkNoise(rng);
  const dur = getMaterialDurationSec(material);
  const len = Math.max(128, Math.round(sampleRate * dur));
  const out = new Float32Array(len);

  const svfA = makeSvf(sampleRate);
  const svfB = makeSvf(sampleRate);
  const svfC = makeSvf(sampleRate);
  const vPitch = 0.92 + rng() * 0.18;
  let bodyPh = 0;
  let modePh = 0;

  switch (material) {
    case 'grass': {
      // Gentle cushioned soil press + soft airy blade brush
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const soil = svfA(p, 290 * vPitch, 0.75).lp * smoothEnv(t, 0.018, 28) * 0.44;
        const brush = svfB(p * 0.7 + w * 0.3, (1250 + 480 * Math.sin(Math.min(Math.PI, t * 20))) * vPitch, 1.0).bp * smoothEnv(t, 0.022, 20) * 0.32;
        out[i] = soil + brush;
      }
      addGrains(out, sampleRate, rng, 4, 0.015, 0.12, 1800, 3600, 85, 160, 0.03, 0.07, 0.95);
      break;
    }

    case 'tall_grass': {
      // Soft sweeping leafy swish + muted step underneath
      const sweepPeak = 0.065 + rng() * 0.025;
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const soil = svfC(p, 260 * vPitch, 0.7).lp * smoothEnv(t, 0.020, 26) * 0.28;
        const swishEnv =
          t < sweepPeak
            ? Math.sin((t / sweepPeak) * Math.PI * 0.5)
            : Math.exp(-(t - sweepPeak) * 10.5);
        const swishFreq = (1550 + Math.sin(Math.min(Math.PI, (t / dur) * Math.PI)) * 1250) * vPitch;
        const swish = svfA(p * 0.55 + w * 0.45, swishFreq, 1.15).bp * swishEnv * 0.40;
        const sway = svfB(p, 760 * vPitch, 1.0).bp * smoothEnv(t, 0.035, 12) * 0.26;
        out[i] = soil + swish + sway;
      }
      addGrains(out, sampleRate, rng, 7, 0.02, 0.24, 2100, 4800, 70, 150, 0.03, 0.07, 0.95);
      break;
    }

    case 'forest': {
      // Soft mossy/loamy earth cushion + light dry autumn-leaf crinkle + occasional delicate twig
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const loam = svfA(p, 310 * vPitch, 0.75).lp * smoothEnv(t, 0.016, 26) * 0.48;
        const leaf = svfB(p * 0.45 + w * 0.55, 2250 * vPitch, 1.1).bp * smoothEnv(t, 0.018, 17) * 0.34;
        out[i] = loam + leaf;
      }
      addGrains(out, sampleRate, rng, 10, 0.008, 0.19, 1500, 4400, 65, 175, 0.06, 0.15, 0.92);
      if (variantIndex % 2 === 0) {
        addGrains(out, sampleRate, rng, 1, 0.025, 0.10, 950, 1750, 110, 185, 0.08, 0.14, 0.70);
      }
      break;
    }

    case 'pine_needles': {
      // Soft springy forest duff + fine papery dry pine-needle rustle
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const bed = svfA(p, 280 * vPitch, 0.7).lp * smoothEnv(t, 0.018, 23) * 0.44;
        const needles = svfB(w * 0.65 + p * 0.35, 3100 * vPitch, 1.25).bp * smoothEnv(t, 0.022, 18) * 0.30;
        out[i] = bed + needles;
      }
      addGrains(out, sampleRate, rng, 14, 0.01, 0.18, 2400, 5600, 105, 220, 0.035, 0.095, 0.96);
      break;
    }

    case 'snow': {
      // Authentic DRY fresh crunchy snow (ZERO sine bubbles, ZERO pitch-sweeping pond slurp!):
      // 1. Soft wooly powder cushion (pure low-passed pink noise)
      // 2. Dry crystalline snow-pack compression (crisp high-mid/high dry noise with smooth weight-transfer ramp)
      // 3. Dense tiny crisp flake-fracture micro-crackles across 2.4–7.2 kHz
      const peakT = 0.052 + rng() * 0.024;
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;

        // Soft dry wooly cushion underneath (no resonant sine drop)
        const cushion = svfA(p, 195 * vPitch, 0.65).lp * smoothEnv(t, 0.028, 19) * 0.36;

        // Gradual weight-transfer crunch envelope (soft entry -> crisp compacting peak -> clean dry release)
        const cEnv =
          t < peakT
            ? Math.pow(Math.sin((t / peakT) * Math.PI * 0.5), 1.35)
            : Math.exp(-(t - peakT) * 18.5);

        // Two overlapping dry crystalline snow bands (pure static frequencies — never sweeps like water!)
        const bodyCrunch = svfB(w * 0.72 + p * 0.28, 2150 * vPitch, 0.85).bp * cEnv * 0.34;
        const crispAir = svfC(w, 4950 * vPitch, 0.95).hp * cEnv * 0.19;

        out[i] = cushion + bodyCrunch + crispAir;
      }
      // Fine dry ice-crystal fracture grains clustered tightly around the heel/ball press
      addGrains(out, sampleRate, rng, 26, 0.014, 0.17, 2400, 6800, 110, 260, 0.035, 0.105, 0.98);
      addGrains(out, sampleRate, rng, 10, 0.045, 0.21, 3600, 7600, 130, 280, 0.025, 0.075, 0.98);
      break;
    }

    case 'sand': {
      // Soft yielding sand cushion + silky dry grain shift
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const cushion = svfA(p, 240 * vPitch, 0.65).lp * smoothEnv(t, 0.026, 22) * 0.40;
        const slideEnv = smoothEnv(t, 0.038, 12.5);
        const grainMid = svfB(p * 0.45 + w * 0.55, 1950 * vPitch, 0.85).bp * slideEnv * 0.36;
        const grainAir = svfC(w, 4200 * vPitch, 0.9).bp * smoothEnv(t, 0.025, 14) * 0.18;
        out[i] = cushion + grainMid + grainAir;
      }
      addGrains(out, sampleRate, rng, 12, 0.015, 0.21, 2500, 5800, 120, 240, 0.025, 0.065, 0.97);
      break;
    }

    case 'wet_sand': {
      // Compact damp beach sand: gentle soft slap + brief damp grit
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const thump = svfA(p, 320 * vPitch, 0.8).lp * smoothEnv(t, 0.014, 30) * 0.46;
        const grit = svfB(p * 0.5 + w * 0.5, 1650 * vPitch, 1.05).bp * smoothEnv(t, 0.016, 23) * 0.30;
        const damp = svfC(p, 780 * vPitch, 1.4).bp * smoothEnv(t - 0.035, 0.022, 24) * 0.18;
        out[i] = thump + grit + damp;
      }
      addGrains(out, sampleRate, rng, 6, 0.01, 0.13, 1800, 4200, 95, 190, 0.035, 0.08, 0.92);
      break;
    }

    case 'mud': {
      // Soft heavy wet earth + subtle thick mud suction (toned down so it isn't cartoonish or aggressive)
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const heavy = svfA(p, 260 * vPitch, 0.85).lp * smoothEnv(t, 0.020, 20) * 0.52;
        const sweepFreq =
          t < 0.10
            ? 280 + (t / 0.10) * 460
            : 740 * Math.pow(0.42, Math.min(1, (t - 0.10) / 0.16));
        const squelch = svfB(p * 0.8 + w * 0.2, sweepFreq * vPitch, 1.9).bp * smoothEnv(t, 0.028, 13.5) * 0.36;
        out[i] = heavy + squelch;
      }
      addGrains(out, sampleRate, rng, 2 + Math.floor(rng() * 2), 0.06, 0.20, 320, 900, 60, 120, 0.05, 0.11, 0.55);
      break;
    }

    case 'dirt': {
      // Warm soft packed earth thump + subtle dry dusty grit
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const earth = svfA(p, 380 * vPitch, 0.8).lp * smoothEnv(t, 0.014, 32) * 0.50;
        const scuff = svfB(p * 0.6 + w * 0.4, 1380 * vPitch, 1.0).bp * smoothEnv(t, 0.016, 26) * 0.28;
        out[i] = earth + scuff;
      }
      addGrains(out, sampleRate, rng, 5, 0.008, 0.11, 1300, 3400, 100, 190, 0.04, 0.09, 0.92);
      break;
    }

    case 'gravel': {
      // Gentle crunchy gravel bed + soft rolling micro-pebbles
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const bed = svfA(p, 460 * vPitch, 0.8).lp * smoothEnv(t, 0.014, 28) * 0.38;
        const crunch = svfB(w * 0.6 + p * 0.4, 2050 * vPitch, 1.15).bp * smoothEnv(t, 0.016, 18) * 0.30;
        out[i] = bed + crunch;
      }
      addGrains(out, sampleRate, rng, 12, 0.004, 0.15, 1400, 4200, 75, 185, 0.06, 0.14, 0.78);
      addGrains(out, sampleRate, rng, 5, 0.08, 0.21, 2000, 4800, 95, 220, 0.035, 0.085, 0.75);
      break;
    }

    case 'rock': {
      // Clean muted stone tap (softened transient, warm mineral knock instead of harsh sharp click)
      const heelF = (165 + rng() * 24) * vPitch;
      const modeF1 = (420 + rng() * 110) * vPitch;
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const w = rng() * 2 - 1;
        const p = pink();
        bodyPh += (Math.PI * 2 * heelF * Math.pow(0.5, Math.min(1, t / 0.035))) / sampleRate;
        modePh += (Math.PI * 2 * modeF1) / sampleRate;
        const heel = Math.sin(bodyPh) * smoothEnv(t, 0.007, 52) * 0.28;
        const m1 = Math.sin(modePh) * smoothEnv(t, 0.006, 56) * 0.12;
        const tap = svfA(p * 0.55 + w * 0.45, 1750 * vPitch, 1.25).bp * smoothEnv(t, 0.006, 58) * 0.34;
        const toe = svfB(p * 0.65 + w * 0.35, 1550 * vPitch, 1.3).bp * smoothEnv(t - 0.038, 0.007, 68) * 0.18;
        out[i] = heel + m1 + tap + toe;
      }
      addGrains(out, sampleRate, rng, 3, 0.008, 0.08, 1900, 4200, 130, 230, 0.03, 0.07, 0.90);
      break;
    }

    case 'wood': {
      // Warm soft hollow timber knock + light bark tap (no jarring ring)
      const fBody = (145 + rng() * 28) * vPitch;
      const fHollow = (330 + rng() * 85) * vPitch;
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        bodyPh += (Math.PI * 2 * (fBody * (1 - Math.min(0.22, t * 2.0)))) / sampleRate;
        modePh += (Math.PI * 2 * fHollow) / sampleRate;
        const knock =
          Math.sin(bodyPh) * smoothEnv(t, 0.008, 34) * 0.36 +
          Math.sin(modePh) * smoothEnv(t, 0.007, 46) * 0.20;
        const snap = svfA(p * 0.65 + w * 0.35, 1320 * vPitch, 1.45).bp * smoothEnv(t, 0.007, 56) * 0.26;
        out[i] = knock + snap;
      }
      addGrains(out, sampleRate, rng, 2, 0.006, 0.09, 1100, 2600, 105, 190, 0.035, 0.08, 0.78);
      break;
    }

    case 'water': {
      // Gentle natural wading splash + soft wake slosh + delicate droplets
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        const body = svfC(p, 240 * vPitch, 0.75).lp * smoothEnv(t, 0.022, 18) * 0.34;
        const spFreq = (1750 + 950 * Math.exp(-t * 14) - 420 * Math.min(1, t / 0.22)) * vPitch;
        const splash = svfA(p * 0.45 + w * 0.55, Math.max(420, spFreq), 0.9).bp * smoothEnv(t, 0.022, 12.5) * 0.40;
        const wake = svfB(p, (640 + 180 * Math.sin(t * 18)) * vPitch, 1.3).bp * smoothEnv(t - 0.045, 0.045, 11) * 0.24;
        out[i] = body + splash + wake;
      }
      addGrains(out, sampleRate, rng, 8, 0.03, 0.28, 900, 3200, 52, 120, 0.035, 0.095, 0.55);
      break;
    }

    case 'asphalt': {
      // Softened flat sole heel-toe tap
      const heelF = (148 + rng() * 18) * vPitch;
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const p = pink();
        const w = rng() * 2 - 1;
        bodyPh += (Math.PI * 2 * heelF * Math.pow(0.48, Math.min(1, t / 0.036))) / sampleRate;
        const heel = Math.sin(bodyPh) * smoothEnv(t, 0.007, 52) * 0.28;
        const sole = svfA(p * 0.55 + w * 0.45, 1650 * vPitch, 1.35).bp * smoothEnv(t, 0.006, 62) * 0.30;
        const toe = svfB(p * 0.6 + w * 0.4, 1850 * vPitch, 1.4).bp * smoothEnv(t - 0.034, 0.007, 68) * 0.16;
        out[i] = heel + sole + toe;
      }
      break;
    }
  }

  for (let i = 0; i < len; i++) {
    out[i] = softLimit(out[i]);
  }
  return out;
}

/** Gentle leafy leg-brush overlay layered when walking through tall grass/reeds on another surface. */
export function synthesizeTallGrassOverlay(variantIndex: number, sampleRate = 44100): Float32Array {
  const rng = makeRng((77119 + variantIndex * 19417) >>> 0);
  const pink = makePinkNoise(rng);
  const len = Math.round(sampleRate * 0.26);
  const out = new Float32Array(len);
  const svf = makeSvf(sampleRate);
  const vPitch = 0.92 + rng() * 0.16;
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const freq = (2100 + 900 * Math.sin(Math.min(Math.PI, t * 14))) * vPitch;
    out[i] = svf(rng() * 0.45 + pink() * 0.55, freq, 1.25).bp * smoothEnv(t, 0.045, 11.5) * 0.34;
  }
  addGrains(out, sampleRate, rng, 5, 0.02, 0.20, 2300, 4800, 80, 170, 0.025, 0.065, 0.95);
  for (let i = 0; i < len; i++) out[i] = softLimit(out[i]);
  return out;
}

/** Subtle damp sheen overlay mixed softly onto dry surfaces during rain. */
export function synthesizeWetOverlay(variantIndex: number, sampleRate = 44100): Float32Array {
  const rng = makeRng((99401 + variantIndex * 27191) >>> 0);
  const pink = makePinkNoise(rng);
  const len = Math.round(sampleRate * 0.17);
  const out = new Float32Array(len);
  const svf = makeSvf(sampleRate);
  const vPitch = 0.92 + rng() * 0.18;
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    const freq = (1650 - t * 3200) * vPitch;
    out[i] = svf(rng() * 0.42 + pink() * 0.58, Math.max(540, freq), 1.2).bp * smoothEnv(t, 0.018, 20) * 0.30;
  }
  addGrains(out, sampleRate, rng, 3, 0.015, 0.13, 1400, 3400, 80, 150, 0.03, 0.065, 0.72);
  for (let i = 0; i < len; i++) out[i] = softLimit(out[i]);
  return out;
}

const VARIATIONS_PER_MATERIAL = 4;

export class FootstepEngine {
  private readonly pools = new Map<CanonicalFootstepMaterial, AudioBuffer[]>();
  private grassOverlayBufs: AudioBuffer[] = [];
  private wetOverlayBufs: AudioBuffer[] = [];
  private readonly lastIdx = new Map<CanonicalFootstepMaterial, number>();
  private footSide = -1; // alternates -1 (left) / +1 (right)
  private baked = false;

  bake(ctx: AudioContext): void {
    if (this.baked) return;
    const sr = ctx.sampleRate;
    const toBuf = (samples: Float32Array): AudioBuffer => {
      const b = ctx.createBuffer(1, samples.length, sr);
      b.getChannelData(0).set(samples);
      return b;
    };

    for (const mat of ALL_FOOTSTEP_MATERIALS) {
      const list: AudioBuffer[] = [];
      for (let v = 0; v < VARIATIONS_PER_MATERIAL; v++) {
        list.push(toBuf(synthesizeFootstepSamples(mat, v, sr)));
      }
      this.pools.set(mat, list);
    }

    this.grassOverlayBufs = [];
    this.wetOverlayBufs = [];
    for (let v = 0; v < 3; v++) {
      this.grassOverlayBufs.push(toBuf(synthesizeTallGrassOverlay(v, sr)));
      this.wetOverlayBufs.push(toBuf(synthesizeWetOverlay(v, sr)));
    }
    this.baked = true;
  }

  private pickVariation(mat: CanonicalFootstepMaterial): AudioBuffer | null {
    const list = this.pools.get(mat);
    if (!list || list.length === 0) return null;
    const prev = this.lastIdx.get(mat) ?? -1;
    let idx = Math.floor(Math.random() * list.length);
    if (list.length > 1 && idx === prev) {
      idx = (idx + 1 + Math.floor(Math.random() * (list.length - 1))) % list.length;
    }
    this.lastIdx.set(mat, idx);
    return list[idx];
  }

  private triggerLayer(
    ctx: AudioContext,
    dest: AudioNode,
    buf: AudioBuffer,
    gainVal: number,
    playbackRate: number,
    pan: number,
    delaySec = 0,
    lowpassHz?: number,
  ): void {
    const now = ctx.currentTime + delaySec;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.max(0.6, Math.min(1.5, playbackRate));

    const gain = ctx.createGain();
    gain.gain.value = Math.max(0.001, gainVal);

    let chain: AudioNode = src;
    if (lowpassHz !== undefined && lowpassHz < 16000) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = lowpassHz;
      lp.Q.value = 0.65;
      chain.connect(lp);
      chain = lp;
    }

    chain.connect(gain);

    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-0.5, Math.min(0.5, pan));
      gain.connect(panner).connect(dest);
    } else {
      gain.connect(dest);
    }

    src.start(now);
  }

  play(
    ctx: AudioContext,
    dest: AudioNode,
    surface: FootstepSurface,
    gait: FootstepGait,
    options?: FootstepContext,
  ): void {
    if (!this.baked) this.bake(ctx);
    const mat = canonicalizeMaterial(surface);
    const buf = this.pickVariation(mat);
    if (!buf) return;

    this.footSide = -this.footSide;
    const pan = this.footSide * (gait === 'land' ? 0.04 : 0.14);
    const wetness = Math.max(0, Math.min(1, options?.wetness ?? 0));
    const snowDepth = Math.max(0, Math.min(1, options?.snowDepth ?? 0.65));
    const waterDepthM = Math.max(0, options?.waterDepthM ?? 0.18);
    const impact = Math.max(0.25, Math.min(1, options?.impactStrength ?? 0.7));

    // Gentle, comfortable gait dynamics (noticeably softer & warmer than before)
    let volMult = 1.0;
    let rateBase = 1.0;
    let cutoffHz = mat === 'snow' || mat === 'pine_needles' || mat === 'sand' ? 9200 : 6800;
    switch (gait) {
      case 'run':
        volMult = 1.18;
        rateBase = 1.07;
        cutoffHz = Math.min(10500, cutoffHz + 1200);
        break;
      case 'crouch':
        volMult = 0.42;
        rateBase = 0.88;
        cutoffHz = 2600;
        break;
      case 'slowWalk':
        volMult = 0.68;
        rateBase = 0.94;
        cutoffHz = 4600;
        break;
      case 'land':
        volMult = 1.05 + impact * 0.45;
        rateBase = 0.88;
        break;
      default:
        break;
    }

    // Soft, balanced loudness per material so walking feels natural and never harsh or fatiguing
    const matBaseGain: Record<CanonicalFootstepMaterial, number> = {
      grass: 0.14,
      tall_grass: 0.16,
      forest: 0.16,
      pine_needles: 0.16,
      snow: 0.22 * (0.76 + snowDepth * 0.34),
      sand: 0.17,
      wet_sand: 0.16,
      mud: 0.19,
      dirt: 0.15,
      gravel: 0.17,
      rock: 0.15,
      wood: 0.18,
      water: 0.20 * Math.min(1.22, 0.78 + waterDepthM * 0.65),
      asphalt: 0.14,
    };

    const jitterRate = 0.94 + Math.random() * 0.12;
    const jitterGain = 0.92 + Math.random() * 0.16;
    let finalRate = rateBase * jitterRate;

    if (mat === 'water') {
      finalRate *= Math.max(0.76, 1.06 - waterDepthM * 0.38);
    } else if (mat === 'snow') {
      finalRate *= 1.06 - snowDepth * 0.14;
    }

    const baseGain = matBaseGain[mat] * volMult * jitterGain;
    this.triggerLayer(ctx, dest, buf, baseGain, finalRate, pan, 0, cutoffHz);

    // Subtle secondary foot touchdown on jump landings
    if (gait === 'land') {
      const buf2 = this.pickVariation(mat);
      if (buf2) {
        this.triggerLayer(
          ctx,
          dest,
          buf2,
          baseGain * 0.48,
          finalRate * (0.94 + Math.random() * 0.08),
          -pan * 1.4,
          0.022 + Math.random() * 0.016,
          cutoffHz,
        );
      }
    }

    // Subtle shallow-water bed crunch under ankle-deep water
    if (mat === 'water' && waterDepthM < 0.26 && options?.underwaterBed && options.underwaterBed !== 'water') {
      const bedBuf = this.pickVariation(options.underwaterBed);
      if (bedBuf) {
        const shallowFade = 1 - waterDepthM / 0.26;
        this.triggerLayer(ctx, dest, bedBuf, 0.095 * shallowFade * volMult, finalRate * 0.9, pan, 0, 1900);
      }
    }

    // Soft tall grass / reed leg-brush layer on top of underlying material
    if (options?.tallGrassOverlay && mat !== 'tall_grass' && this.grassOverlayBufs.length > 0) {
      const gBuf = this.grassOverlayBufs[Math.floor(Math.random() * this.grassOverlayBufs.length)];
      this.triggerLayer(
        ctx,
        dest,
        gBuf,
        0.11 * volMult * (0.86 + Math.random() * 0.22),
        rateBase * (0.92 + Math.random() * 0.16),
        pan * 0.65,
        0.018,
        cutoffHz,
      );
    }

    // Gentle dampness overlay during rain
    if (
      wetness > 0.28 &&
      mat !== 'water' &&
      mat !== 'mud' &&
      mat !== 'wet_sand' &&
      mat !== 'snow' &&
      this.wetOverlayBufs.length > 0
    ) {
      const wBuf = this.wetOverlayBufs[Math.floor(Math.random() * this.wetOverlayBufs.length)];
      this.triggerLayer(
        ctx,
        dest,
        wBuf,
        0.085 * wetness * volMult,
        rateBase * (0.93 + Math.random() * 0.14),
        pan,
        0.01,
        Math.min(cutoffHz, 5200),
      );
    }
  }
}
