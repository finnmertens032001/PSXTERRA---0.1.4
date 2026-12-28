/**
 * Pure ambience mixing & seamless noise synthesis helpers (zero DOM/Web Audio
 * imports so mixing curves and loop seam properties can be unit tested).
 */

export type SeamlessNoiseKind = 'white' | 'pink' | 'brown';

export interface AmbienceContext {
  windSpeed: number;
  nightFactor: number;
  waterDistM: number;
  gladeAura: number;
  rainIntensity: number;
  snowIntensity: number;
  stormIntensity: number;
  forestDensity: number;
  mountainTopFactor: number;
}

export interface AmbienceMixTargets {
  // Daytime open valley / meadow breeze
  openDayAirGain: number;
  openDayWindGain: number;
  openDayWindFreq: number;
  // Nighttime quiet air + slow low wind
  nightQuietAirGain: number;
  nightSlowWindGain: number;
  nightSlowWindFreq: number;
  // Separate forest ambience (canopy hush + leaf/needle rustle)
  forestCanopyGain: number;
  forestCanopyFreq: number;
  forestLeafRustleGain: number;
  // High mountain peak ambience (strong wind + resonant ridge howl)
  mountainWindGain: number;
  mountainWindFreq: number;
  mountainHowlGain: number;
  mountainHowlFreq: number;
  // Rain (distinct day vs night tonal balance & patter)
  rainDayGain: number;
  rainDayLowFreq: number;
  rainDayPatterGain: number;
  rainNightGain: number;
  rainNightLowFreq: number;
  rainNightPatterGain: number;
  // Existing preserved layers
  snowWindGain: number;
  snowWindFreq: number;
  gladePadGain: number;
  waterGain: number;
  // Wildlife activity multipliers (0 = silent)
  birdActivity: number;
  inForest: boolean;
  cricketActivity: number;
  owlActivity: number;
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
 * Computes how strongly the player is up on an exposed, really high mountain top
 * (returns 0 in valleys, meadows, and forested foothills; ramps toward 1 above
 * alpine treeline or on the upper crown of tall mountain maps).
 */
export function computeMountainTopFactor(
  elevM: number,
  treeLineM: number,
  minElevM: number,
  maxElevM: number,
): number {
  if (!Number.isFinite(elevM)) return 0;
  const safeTreeLine = Number.isFinite(treeLineM) ? treeLineM : 1800;
  const aboveTreeLine = smoothstep(safeTreeLine + 55, safeTreeLine + 290, elevM);

  let summitFactor = 0;
  if (Number.isFinite(minElevM) && Number.isFinite(maxElevM)) {
    const relief = maxElevM - minElevM;
    if (relief >= 320) {
      const relAlt = (elevM - minElevM) / relief;
      summitFactor = smoothstep(0.76, 0.94, relAlt) * smoothstep(320, 620, relief);
    }
  }

  return clamp01(Math.max(aboveTreeLine, summitFactor));
}

/**
 * Computes target gains, filter cutoffs, and wildlife probabilities for every
 * ambient layer from the current environment state.
 * Note: Near-water ambience formula is intentionally preserved unchanged.
 */
export function computeAmbienceMix(ctx: AmbienceContext): AmbienceMixTargets {
  const wind = Math.max(0, Number.isFinite(ctx.windSpeed) ? ctx.windSpeed : 0);
  const night = clamp01(ctx.nightFactor);
  const day = 1 - night;
  const calm = clamp01(ctx.gladeAura);
  const rain = clamp01(ctx.rainIntensity);
  const snow = clamp01(ctx.snowIntensity);
  const storm = clamp01(ctx.stormIntensity);
  const forest = clamp01(ctx.forestDensity);
  const mountain = clamp01(ctx.mountainTopFactor);
  const waterDistM = Number.isFinite(ctx.waterDistM) ? ctx.waterDistM : Infinity;

  const calmWind = wind * (1 - calm * 0.55);
  const precipMask = Math.min(1, rain * 0.58 + snow * 0.28 + storm * 0.22);
  const openExposure = (1 - forest * 0.62) * (1 - mountain * 0.72);

  // Daytime open valley/meadow ambience
  const openDayAirGain = day * openExposure * (0.046 + calmWind * 0.014) * (1 - precipMask * 0.55);
  const openDayWindGain = Math.min(
    0.26,
    day * (1 - mountain * 0.68) * (0.036 + calmWind * 0.056 + storm * 0.035) * (1 - forest * 0.36),
  );
  const openDayWindFreq = 240 + calmWind * 210 + storm * 115;

  // Nighttime quiet hush + slow gentle nocturnal wind
  const nightQuietAirGain = night * (1 - mountain * 0.55) * (0.042 + (1 - forest) * 0.01) * (1 - rain * 0.45);
  const nightSlowWindGain = Math.min(
    0.16,
    night * (1 - mountain * 0.62) * (0.022 + Math.min(wind, 2.2) * 0.026 + storm * 0.028) * (1 - forest * 0.22),
  );
  const nightSlowWindFreq = 165 + Math.min(wind, 2.5) * 95 + storm * 75;

  // Separate forest ambience (canopy hush + delicate leaf/pine rustle)
  const forestWind = Math.max(0.25, Math.min(2.6, calmWind + 0.22));
  const forestNightDim = 1 - night * 0.28;
  const forestCanopyGain = Math.min(
    0.22,
    forest * (0.058 + forestWind * 0.042 + storm * 0.025) * forestNightDim * (1 - rain * 0.35),
  );
  const forestCanopyFreq = 280 + forestWind * 140 - night * 60;
  const forestLeafRustleGain = Math.min(
    0.14,
    forest * (0.024 + forestWind * 0.034) * (1 - night * 0.35) * (1 - rain * 0.65) * (1 - snow * 0.55),
  );

  // High mountain peak ambience: powerful rushing wind + eerie ridge howl
  const peakWindDrive = 0.65 + wind * 0.42 + storm * 0.35;
  const mountainWindGain = Math.min(0.32, mountain * peakWindDrive * 0.165);
  const mountainWindFreq = 250 + Math.min(wind, 3.2) * 165 + storm * 120;
  const mountainHowlGain = Math.min(
    0.14,
    mountain * mountain * (0.042 + Math.min(wind, 3.0) * 0.026 + storm * 0.025),
  );
  const mountainHowlFreq = 490 + Math.min(wind, 3.0) * 195 + storm * 90;

  // Rain ambience: distinct Day (fuller brighter wash & crisp patter) vs Night (softer deeper nocturnal rain)
  const rainBase = rain * (0.18 + storm * 0.068);
  const rainDayGain = day * rainBase;
  const rainDayLowFreq = 1320 + rain * 1550;
  const rainDayPatterGain = day * rain * Math.sqrt(rain) * 0.095;

  const rainNightGain = night * rainBase * 0.86;
  const rainNightLowFreq = 860 + rain * 820;
  const rainNightPatterGain = night * rain * Math.sqrt(rain) * 0.06;

  // Existing snowfall wind & sunny glade harmonic pad
  const snowWindGain = snow * Math.min(1, 0.35 + wind * 0.32) * 0.14;
  const snowWindFreq = 420 + wind * 185;
  const gladeWeather = 1 - Math.min(1, rain * 1.4 + snow * 0.8 + storm * 0.8);
  const gladePadGain = calm * day * gladeWeather * 0.042;

  // Existing near-water rushing formula intentionally preserved unchanged
  const near = waterDistM < 110 ? Math.max(0, 1 - waterDistM / 110) : 0;
  const waterGain = near * near * 0.22;

  // Wildlife suppression during rain, snowstorms, or strong thunder
  const quietWeather = rain > 0.32 || snow > 0.42 || storm > 0.5;
  const heavyWeather = rain > 0.48 || snow > 0.55 || storm > 0.62;

  // Birds: daytime only, richer in forest & glade, almost gone on high mountain peaks
  const birdDayMask = day > 0.65 ? smoothstep(0.65, 0.92, day) : 0;
  const mountainBirdScale = 1 - mountain * 0.92;
  const forestBirdBoost = 1 + forest * 0.42;
  const gladeBirdBoost = 1 + calm * 0.55;
  const birdActivity = quietWeather ? 0 : Math.min(2.2, birdDayMask * mountainBirdScale * forestBirdBoost * gladeBirdBoost);

  // Crickets: quiet nights, suppressed in cold high mountain peaks & storms
  const cricketNightMask = night > 0.52 ? smoothstep(0.52, 0.78, night) : 0;
  const cricketActivity = quietWeather ? 0 : cricketNightMask * (1 - mountain * 0.92) * (1 - rain * 0.65);

  // Owls: nocturnal atmospheric calls, stronger inside/near forests, rare on barren peaks
  const owlNightMask = night > 0.56 ? smoothstep(0.56, 0.84, night) : 0;
  const owlForestAffinity = 0.28 + forest * 0.72;
  const owlActivity = heavyWeather ? 0 : owlNightMask * owlForestAffinity * (1 - mountain * 0.82);

  return {
    openDayAirGain,
    openDayWindGain,
    openDayWindFreq,
    nightQuietAirGain,
    nightSlowWindGain,
    nightSlowWindFreq,
    forestCanopyGain,
    forestCanopyFreq,
    forestLeafRustleGain,
    mountainWindGain,
    mountainWindFreq,
    mountainHowlGain,
    mountainHowlFreq,
    rainDayGain,
    rainDayLowFreq,
    rainDayPatterGain,
    rainNightGain,
    rainNightLowFreq,
    rainNightPatterGain,
    snowWindGain,
    snowWindFreq,
    gladePadGain,
    waterGain,
    birdActivity,
    inForest: forest > 0.32,
    cricketActivity,
    owlActivity,
  };
}

/** Deterministic PRNG (Mulberry32) for clean reproducible stereo noise beds. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateRawNoise(length: number, kind: SeamlessNoiseKind, rng: () => number): Float32Array {
  const raw = new Float32Array(length);
  if (kind === 'white') {
    for (let i = 0; i < length; i++) raw[i] = rng() * 2 - 1;
    return raw;
  }

  if (kind === 'pink') {
    // Paul Kellet's refined pink noise approximation
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = rng() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.15;
      b6 = white * 0.115926;
    }
    return raw;
  }

  // Brown noise with gentle DC leak so it never drifts off-center over 16s
  let last = 0;
  for (let i = 0; i < length; i++) {
    const white = rng() * 2 - 1;
    last = (last + 0.024 * white) / 1.024;
    raw[i] = last * 3.1;
  }
  return raw;
}

/**
 * Circularly crossfades a single channel using an equal-power cosine wrap window
 * so the buffer loops infinitely with constant loudness and zero seam clicks.
 */
function makeSeamlessChannel(
  out: Float32Array,
  sampleRate: number,
  fadeSec: number,
  kind: SeamlessNoiseKind,
  seed: number,
): void {
  const n = out.length;
  const fadeLen = Math.max(16, Math.min(Math.floor(n / 3), Math.round(sampleRate * fadeSec)));
  const raw = generateRawNoise(n + fadeLen, kind, makeRng(seed));

  // Equal-power overlap-add wrap: blend tail (body[n..n+fadeLen-1], which directly
  // follows body[n-1]) smoothly into head (body[0..fadeLen-1]) so looping is seamless.
  for (let i = 0; i < fadeLen; i++) {
    const t = i / fadeLen; // 0 at loop start -> 1 at end of crossfade
    const tailGain = Math.cos(t * Math.PI * 0.5); // 1 -> 0
    const headGain = Math.sin(t * Math.PI * 0.5); // 0 -> 1
    out[i] = raw[n + i] * tailGain + raw[i] * headGain;
  }
  for (let i = fadeLen; i < n; i++) {
    out[i] = raw[i];
  }

  // Remove any tiny residual DC offset & soft-normalize peak safely
  let sum = 0;
  for (let i = 0; i < n; i++) sum += out[i];
  const mean = sum / n;
  let peak = 0.0001;
  for (let i = 0; i < n; i++) {
    const v = out[i] - mean;
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (peak > 0.92) {
    const inv = 0.92 / peak;
    for (let i = 0; i < n; i++) out[i] *= inv;
  }
}

/**
 * Generates decorrelated stereo seamlessly looping noise channels.
 */
export function fillSeamlessCrossfadeNoise(
  outL: Float32Array,
  outR: Float32Array,
  sampleRate: number,
  fadeSec: number,
  kind: SeamlessNoiseKind,
  seed: number,
): void {
  makeSeamlessChannel(outL, sampleRate, fadeSec, kind, seed);
  makeSeamlessChannel(outR, sampleRate, fadeSec, kind, (seed ^ 0x9e3779b9) >>> 0);
}
