/**
 * Pure J2000 positional astronomy math (ZERO Three.js imports, unit-testable).
 * Converts equatorial (RA, Dec) <-> Galactic (l, b) <-> local world horizon frame
 * (+X east, +Y up, +Z south, -Z north) using real Julian Date & Local Sidereal Time.
 * Also computes real naked-eye heliocentric->geocentric Keplerian planet positions
 * (Mercury, Venus, Mars, Jupiter, Saturn) and spectral B-V star colors.
 */

import { clamp, degToRad } from '../../core/math';

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface PlanetPosition {
  name: 'Mercury' | 'Venus' | 'Mars' | 'Jupiter' | 'Saturn';
  dir: Vec3Tuple;
  magnitude: number;
  /** Linear RGB base tint before brightness scaling. */
  color: [number, number, number];
  /** Angular elongation from the Sun in degrees (hides planets lost in solar glare). */
  elongationDeg: number;
  /** Visual size bucket in PS1 pixels (2..4). */
  pixelSize: number;
}

/**
 * Exact Julian Date from calendar date & local hour + longitude (timezone approx round(lon/15)).
 */
export function computeJulianDate(
  year: number,
  month: number,
  day: number,
  hourLocal: number,
  lonDeg: number,
): number {
  const tzHours = Math.round(lonDeg / 15);
  let utcHour = hourLocal - tzHours;
  let y = year;
  let m = month;
  let d = day;

  while (utcHour < 0) {
    utcHour += 24;
    d -= 1;
  }
  while (utcHour >= 24) {
    utcHour -= 24;
    d += 1;
  }

  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  return (
    Math.floor(365.25 * (y + 4716)) +
    Math.floor(30.6001 * (m + 1)) +
    d +
    utcHour / 24 +
    b -
    1524.5
  );
}

/** Converts a Date + local hour + longitude into Julian Date. */
export function julianDateFromDate(date: Date, hourLocal: number, lonDeg: number): number {
  return computeJulianDate(
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    hourLocal,
    lonDeg,
  );
}

/** Local Mean Sidereal Time in radians [0, 2*PI). */
export function computeLocalSiderealTimeRad(jd: number, lonDeg: number): number {
  const d = jd - 2451545.0;
  let gmstDeg = 280.46061837 + 360.98564736629 * d;
  gmstDeg = (((gmstDeg + lonDeg) % 360) + 360) % 360;
  return degToRad(gmstDeg);
}

/** Converts J2000 equatorial (RA deg, Dec deg) to a unit 3D vector in the J2000 equatorial frame. */
export function equatorialToUnitVec(raDeg: number, decDeg: number): Vec3Tuple {
  const ra = degToRad(raDeg);
  const dec = degToRad(decDeg);
  const cosD = Math.cos(dec);
  return {
    x: cosD * Math.cos(ra),
    y: cosD * Math.sin(ra),
    z: Math.sin(dec),
  };
}

/**
 * Returns the 3x3 column-major orthonormal rotation matrix converting a vector
 * from the J2000 equatorial celestial frame:
 *   e_x = (RA=0°, Dec=0°)   vernal equinox
 *   e_y = (RA=90°, Dec=0°)
 *   e_z = (Dec=+90°)        North Celestial Pole
 * into the app's local world horizon frame:
 *   +X = East, +Y = Up (Zenith), +Z = South (-Z = North).
 *
 * Verified:
 *   Polaris (0, 0, 1) -> (0, sin(lat), -cos(lat))  [Due North at altitude = lat]
 *   Meridian equator (H=0, dec=lat) -> (0, 1, 0)   [Zenith]
 *   Rising equator (lat=0, dec=0, H=-90°) -> (1, 0, 0) [East]
 */
export function buildEquatorialToLocalMat3(latDeg: number, lstRad: number): Float32Array {
  const lat = degToRad(clamp(latDeg, -89.5, 89.5));
  const sinL = Math.sin(lat);
  const cosL = Math.cos(lat);
  const sinS = Math.sin(lstRad);
  const cosS = Math.cos(lstRad);

  // Basis columns of equatorial axes expressed in local (+X east, +Y up, +Z south):
  // For unit eq vector (ex, ey, ez):
  //   ex = cos(dec)*cos(ra), ey = cos(dec)*sin(ra), ez = sin(dec)
  //   cos(dec)*cos(H) = ex*cosS + ey*sinS
  //   cos(dec)*sin(H) = ex*sinS - ey*cosS
  //   east  = -cos(dec)*sin(H) = -ex*sinS + ey*cosS
  //   up    = sinL*ez + cosL*(ex*cosS + ey*sinS)
  //   south = sinL*(ex*cosS + ey*sinS) - cosL*ez
  const m = new Float32Array(9);
  // Column 0 (image of e_x)
  m[0] = -sinS;
  m[1] = cosL * cosS;
  m[2] = sinL * cosS;
  // Column 1 (image of e_y)
  m[3] = cosS;
  m[4] = cosL * sinS;
  m[5] = sinL * sinS;
  // Column 2 (image of e_z = North Celestial Pole)
  m[6] = 0;
  m[7] = sinL;
  m[8] = -cosL;
  return m;
}

/** Transforms a J2000 equatorial vector by a column-major 3x3 mat3 from buildEquatorialToLocalMat3. */
export function mulMat3Vec3(m: Float32Array, v: Vec3Tuple): Vec3Tuple {
  return {
    x: m[0] * v.x + m[3] * v.y + m[6] * v.z,
    y: m[1] * v.x + m[4] * v.y + m[7] * v.z,
    z: m[2] * v.x + m[5] * v.y + m[8] * v.z,
  };
}

/**
 * Exact IAU J2000 Equatorial -> Galactic 3x3 rotation matrix (column-major matrix for GLSL mat3 and THREE.Matrix3.fromArray).
 * Source: Hipparcos / IAU 1958 rotated to J2000.
 *   +X_gal points toward Galactic Center (l=0°, b=0° -> Sagittarius)
 *   +Y_gal points toward galactic rotation (l=90°, b=0° -> Cygnus)
 *   +Z_gal points toward Galactic North Pole (RA=192.85948°, Dec=+27.12825°)
 */
export const EQ_TO_GAL_MAT3_COL_MAJOR: readonly number[] = [
  -0.0548755604, 0.4941094279, -0.8676661490,
  -0.8734370902, -0.4448296300, -0.1980763734,
  -0.4838350155, 0.7469822445, 0.4559837762,
];

/**
 * Converts a J2000 equatorial unit vector to galactic coordinates (l deg [0,360), b deg [-90,90]).
 */
export function equatorialToGalacticLatLon(v: Vec3Tuple): { lDeg: number; bDeg: number } {
  const m = EQ_TO_GAL_MAT3_COL_MAJOR;
  const gx = m[0] * v.x + m[3] * v.y + m[6] * v.z;
  const gy = m[1] * v.x + m[4] * v.y + m[7] * v.z;
  const gz = m[2] * v.x + m[5] * v.y + m[8] * v.z;
  const bDeg = Math.asin(clamp(gz, -1, 1)) * (180 / Math.PI);
  let lDeg = Math.atan2(gy, gx) * (180 / Math.PI);
  if (lDeg < 0) lDeg += 360;
  return { lDeg, bDeg };
}

/**
 * Converts B-V color index (approx -0.35 blue O/B to +2.0 deep red M) to realistic
 * subtle linear RGB star color (authentic naked-eye pastel tints, never garish neon).
 */
export function bvToLinearRgb(bv: number): [number, number, number] {
  const t = clamp(bv, -0.35, 1.95);
  let r: number;
  let g: number;
  let b: number;
  if (t < 0.0) {
    // Hot blue-white O/B stars (Rigel, Spica, Hadar, Achernar)
    const k = clamp((t + 0.35) / 0.35, 0, 1);
    r = 0.62 + 0.24 * k;
    g = 0.78 + 0.14 * k;
    b = 1.0;
  } else if (t < 0.4) {
    // Crisp white-blue A/F stars (Sirius, Vega, Altair, Deneb)
    const k = t / 0.4;
    r = 0.86 + 0.14 * k;
    g = 0.92 + 0.06 * k;
    b = 1.0 - 0.06 * k;
  } else if (t < 0.9) {
    // Warm cream-yellow G/early-K stars (Capella, Alpha Cen, Polaris)
    const k = (t - 0.4) / 0.5;
    r = 1.0;
    g = 0.98 - 0.12 * k;
    b = 0.94 - 0.26 * k;
  } else if (t < 1.45) {
    // Amber-gold K giants (Arcturus, Pollux, Aldebaran)
    const k = (t - 0.9) / 0.55;
    r = 1.0;
    g = 0.86 - 0.18 * k;
    b = 0.68 - 0.24 * k;
  } else {
    // Warm red-orange M supergiants (Betelgeuse, Antares)
    const k = clamp((t - 1.45) / 0.5, 0, 1);
    r = 1.0;
    g = 0.68 - 0.16 * k;
    b = 0.44 - 0.14 * k;
  }
  return [r, g, b];
}

// Standard JPL J2000 mean orbital elements (Standish, valid 1800–2050 AD)
// [a(AU), e, I(deg), L(deg), wBar(deg), Omega(deg), da, de, dI, dL, dwBar, dOmega, H_mag, rgb]
interface OrbitalElements {
  name: 'Earth' | 'Mercury' | 'Venus' | 'Mars' | 'Jupiter' | 'Saturn';
  a: number;
  e: number;
  I: number;
  L: number;
  wBar: number;
  Omega: number;
  dL: number; // deg / Julian century
  dWBar: number;
  dOmega: number;
  magH: number;
  color: [number, number, number];
}

const PLANET_ELEMENTS: readonly OrbitalElements[] = [
  {
    name: 'Earth',
    a: 1.00000261, e: 0.01671123, I: 0.0, L: 100.46457166, wBar: 102.93768193, Omega: 0.0,
    dL: 35999.37244981, dWBar: 0.32327364, dOmega: 0.0, magH: 0, color: [1, 1, 1],
  },
  {
    name: 'Mercury',
    a: 0.38709927, e: 0.20563593, I: 7.00497902, L: 252.25032350, wBar: 77.45779628, Omega: 48.33076593,
    dL: 149472.67411175, dWBar: 0.16047689, dOmega: -0.12534081, magH: -0.42, color: [0.85, 0.79, 0.72],
  },
  {
    name: 'Venus',
    a: 0.72333566, e: 0.00677672, I: 3.39467605, L: 181.97909950, wBar: 131.60246718, Omega: 76.67984255,
    dL: 58517.81538729, dWBar: 0.00268329, dOmega: -0.27769418, magH: -4.40, color: [1.0, 0.96, 0.84],
  },
  {
    name: 'Mars',
    a: 1.52371034, e: 0.09339410, I: 1.84969142, L: -4.55343205, wBar: -23.94362959, Omega: 49.55953891,
    dL: 19140.30268499, dWBar: 0.44441088, dOmega: -0.29257343, magH: -1.52, color: [1.0, 0.61, 0.40],
  },
  {
    name: 'Jupiter',
    a: 5.20288700, e: 0.04838624, I: 1.30439695, L: 34.39644051, wBar: 14.72847983, Omega: 100.47390909,
    dL: 3034.74612775, dWBar: 0.21252668, dOmega: 0.20469106, magH: -9.40, color: [1.0, 0.91, 0.76],
  },
  {
    name: 'Saturn',
    a: 9.53667594, e: 0.05386179, I: 2.48599187, L: 49.95424423, wBar: 92.59887831, Omega: 113.66242448,
    dL: 1222.49362201, dWBar: -0.41897216, dOmega: -0.28867794, magH: -8.88, color: [0.92, 0.83, 0.60],
  },
];

function heliocentricEcliptic(el: OrbitalElements, T: number): Vec3Tuple {
  const L = el.L + el.dL * T;
  const wBar = el.wBar + el.dWBar * T;
  const Omega = degToRad(el.Omega + el.dOmega * T);
  const w = degToRad(wBar - (el.Omega + el.dOmega * T));
  const inc = degToRad(el.I);

  let Mdeg = ((L - wBar) % 360 + 360) % 360;
  if (Mdeg > 180) Mdeg -= 360;
  const M = degToRad(Mdeg);

  // Solve Kepler's equation E - e*sin(E) = M (4 Newton iterations)
  let E = M + el.e * Math.sin(M);
  for (let i = 0; i < 4; i++) {
    E -= (E - el.e * Math.sin(E) - M) / (1 - el.e * Math.cos(E));
  }

  const xp = el.a * (Math.cos(E) - el.e);
  const yp = el.a * Math.sqrt(1 - el.e * el.e) * Math.sin(E);

  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cosO = Math.cos(Omega);
  const sinO = Math.sin(Omega);
  const cosI = Math.cos(inc);
  const sinI = Math.sin(inc);

  const x = (cosW * cosO - sinW * sinO * cosI) * xp + (-sinW * cosO - cosW * sinO * cosI) * yp;
  const y = (cosW * sinO + sinW * cosO * cosI) * xp + (-sinW * sinO + cosW * cosO * cosI) * yp;
  const z = (sinW * sinI) * xp + (cosW * sinI) * yp;
  return { x, y, z };
}

/**
 * Computes real-world naked-eye planet sky directions, visual magnitudes, and solar elongations
 * in the local horizon frame (+X east, +Y up, +Z south) for the given Julian Date, lat, and lon.
 */
export function computeVisiblePlanets(
  jd: number,
  latDeg: number,
  lonDeg: number,
  sunDirLocal?: Vec3Tuple,
): PlanetPosition[] {
  const T = (jd - 2451545.0) / 36525.0;
  const lstRad = computeLocalSiderealTimeRad(jd, lonDeg);
  const eqToLocal = buildEquatorialToLocalMat3(latDeg, lstRad);
  const eps = degToRad(23.4392911 - 0.0130042 * T);
  const cosEps = Math.cos(eps);
  const sinEps = Math.sin(eps);

  const earth = heliocentricEcliptic(PLANET_ELEMENTS[0], T);
  const rEarth = Math.hypot(earth.x, earth.y, earth.z);

  const out: PlanetPosition[] = [];
  for (let i = 1; i < PLANET_ELEMENTS.length; i++) {
    const el = PLANET_ELEMENTS[i];
    const p = heliocentricEcliptic(el, T);
    const gx = p.x - earth.x;
    const gy = p.y - earth.y;
    const gz = p.z - earth.z;
    const delta = Math.hypot(gx, gy, gz);
    const rP = Math.hypot(p.x, p.y, p.z);

    // Ecliptic -> J2000 Equatorial
    const ex = gx;
    const ey = gy * cosEps - gz * sinEps;
    const ez = gy * sinEps + gz * cosEps;
    const eqLen = Math.max(1e-6, Math.hypot(ex, ey, ez));
    const local = mulMat3Vec3(eqToLocal, { x: ex / eqLen, y: ey / eqLen, z: ez / eqLen });

    // Phase angle & approximate visual magnitude
    const cosPhase = clamp((rP * rP + delta * delta - rEarth * rEarth) / Math.max(1e-6, 2 * rP * delta), -1, 1);
    const phaseDeg = (Math.acos(cosPhase) * 180) / Math.PI;
    const mag = el.magH + 5 * Math.log10(Math.max(1e-4, rP * delta)) + 0.011 * phaseDeg;

    let elongationDeg = 90;
    if (sunDirLocal) {
      const dot = clamp(local.x * sunDirLocal.x + local.y * sunDirLocal.y + local.z * sunDirLocal.z, -1, 1);
      elongationDeg = (Math.acos(dot) * 180) / Math.PI;
    }

    const pixelSize = mag < -2.2 ? 3.5 : mag < -0.5 ? 3.0 : mag < 1.2 ? 2.5 : 2.0;

    out.push({
      name: el.name as PlanetPosition['name'],
      dir: local,
      magnitude: mag,
      color: el.color,
      elongationDeg,
      pixelSize,
    });
  }
  return out;
}
