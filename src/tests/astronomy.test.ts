import { describe, expect, it } from 'vitest';
import {
  buildEquatorialToLocalMat3,
  bvToLinearRgb,
  computeJulianDate,
  computeLocalSiderealTimeRad,
  computeVisiblePlanets,
  equatorialToGalacticLatLon,
  equatorialToUnitVec,
  mulMat3Vec3,
} from '../world/sky/astronomy';
import { BRIGHT_STARS_J2000, DEEP_SKY_OBJECTS_J2000 } from '../world/sky/starCatalog';

describe('astronomy', () => {
  it('computes J2000.0 Julian Date correctly', () => {
    // 2000-01-01 12:00 UTC (lon=0 => tzHours=0)
    const jd = computeJulianDate(2000, 1, 1, 12, 0);
    expect(jd).toBeCloseTo(2451545.0, 5);
  });

  it('builds a proper orthonormal equatorial-to-local rotation matrix (det = +1)', () => {
    for (const lat of [-45, 0, 35, 68]) {
      for (const lst of [0, 1.1, 2.7, 4.9]) {
        const m = buildEquatorialToLocalMat3(lat, lst);
        // Column norms == 1
        for (let c = 0; c < 3; c++) {
          const i = c * 3;
          expect(Math.hypot(m[i], m[i + 1], m[i + 2])).toBeCloseTo(1, 5);
        }
        // Columns orthogonal
        const dot01 = m[0] * m[3] + m[1] * m[4] + m[2] * m[5];
        const dot02 = m[0] * m[6] + m[1] * m[7] + m[2] * m[8];
        const dot12 = m[3] * m[6] + m[4] * m[7] + m[5] * m[8];
        expect(dot01).toBeCloseTo(0, 5);
        expect(dot02).toBeCloseTo(0, 5);
        expect(dot12).toBeCloseTo(0, 5);
        // Determinant == +1 (proper rotation)
        const det =
          m[0] * (m[4] * m[8] - m[5] * m[7]) -
          m[3] * (m[1] * m[8] - m[2] * m[7]) +
          m[6] * (m[1] * m[5] - m[2] * m[4]);
        expect(det).toBeCloseTo(1, 5);
      }
    }
  });

  it('places Polaris due North at altitude approximately equal to observer latitude', () => {
    const polaris = equatorialToUnitVec(37.95, 89.26);
    for (const lat of [20, 46, 65]) {
      for (const hour of [0, 6, 12, 18]) {
        const jd = computeJulianDate(2026, 6, 21, hour, 25);
        const lst = computeLocalSiderealTimeRad(jd, 25);
        const m = buildEquatorialToLocalMat3(lat, lst);
        const local = mulMat3Vec3(m, polaris);
        const altDeg = (Math.asin(local.y) * 180) / Math.PI;
        expect(local.z).toBeLessThan(0); // North is -Z
        expect(Math.abs(local.x)).toBeLessThan(0.05);
        expect(Math.abs(altDeg - lat)).toBeLessThan(1.0);
      }
    }
  });

  it('maps Galactic North Pole and Galactic Center accurately', () => {
    const gnp = equatorialToGalacticLatLon(equatorialToUnitVec(192.85948, 27.12825));
    expect(gnp.bDeg).toBeGreaterThan(89.5);

    const gc = equatorialToGalacticLatLon(equatorialToUnitVec(266.41683, -29.00781));
    expect(Math.abs(gc.bDeg)).toBeLessThan(1.0);
    expect(Math.min(gc.lDeg, 360 - gc.lDeg)).toBeLessThan(1.0);
  });

  it('computes all 5 naked-eye planets with unit directions and realistic magnitudes', () => {
    const jd = computeJulianDate(2026, 12, 21, 22, 15);
    const planets = computeVisiblePlanets(jd, 47.5, 15.0, { x: 0, y: -0.7, z: -0.71 });
    expect(planets.map((p) => p.name)).toEqual(['Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn']);
    for (const p of planets) {
      const len = Math.hypot(p.dir.x, p.dir.y, p.dir.z);
      expect(len).toBeCloseTo(1, 5);
      expect(Number.isFinite(p.magnitude)).toBe(true);
      expect(p.magnitude).toBeGreaterThan(-5.5);
      expect(p.magnitude).toBeLessThan(4.5);
    }
  });

  it('maps B-V spectral colors cleanly within [0, 1]', () => {
    const blue = bvToLinearRgb(-0.25);
    const red = bvToLinearRgb(1.75);
    for (const c of [...blue, ...red]) {
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(1);
    }
    expect(blue[2]).toBeGreaterThan(blue[0]);
    expect(red[0]).toBeGreaterThan(red[2]);
  });
});

describe('starCatalog', () => {
  it('contains valid J2000 star coordinates, magnitudes, and fits DSO shader array', () => {
    expect(BRIGHT_STARS_J2000.length).toBeGreaterThan(200);
    for (const [ra, dec, mag, bv] of BRIGHT_STARS_J2000) {
      expect(ra).toBeGreaterThanOrEqual(0);
      expect(ra).toBeLessThan(360);
      expect(dec).toBeGreaterThanOrEqual(-90);
      expect(dec).toBeLessThanOrEqual(90);
      expect(mag).toBeGreaterThan(-2.0);
      expect(mag).toBeLessThan(6.5);
      expect(bv).toBeGreaterThan(-0.5);
      expect(bv).toBeLessThan(2.5);
    }

    expect(DEEP_SKY_OBJECTS_J2000.length).toBeGreaterThan(0);
    expect(DEEP_SKY_OBJECTS_J2000.length).toBeLessThanOrEqual(12);
    for (const dso of DEEP_SKY_OBJECTS_J2000) {
      expect(dso.raDeg).toBeGreaterThanOrEqual(0);
      expect(dso.raDeg).toBeLessThan(360);
      expect(dso.decDeg).toBeGreaterThanOrEqual(-90);
      expect(dso.decDeg).toBeLessThanOrEqual(90);
      expect(dso.radiusRad).toBeGreaterThan(0);
      expect(dso.aspect).toBeGreaterThan(0);
      expect(dso.aspect).toBeLessThanOrEqual(1);
    }
  });
});
