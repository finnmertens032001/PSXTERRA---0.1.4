import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildWorldCloudLayout,
  CLOUD_HALF_DOMAIN_M,
  createCloudSimulation,
  evaluateLayerWindVec,
  evaluateMoistureField,
  resolveCloudRegime,
  stepCloudSimulation,
} from '../world/sky/cloudSystem';
import { evaluateImpostorTileDensity } from '../world/sky/cloudTextures';

describe('Physical cloud formation simulation', () => {
  it('applies height-dependent wind speed increase and Ekman veering', () => {
    const low = evaluateLayerWindVec(18, 0, 500, 0);
    const mid = evaluateLayerWindVec(18, 0, 3500, 0);
    const high = evaluateLayerWindVec(18, 0, 8200, 0);

    expect(mid.speed).toBeGreaterThan(low.speed);
    expect(high.speed).toBeGreaterThan(mid.speed);
    expect(mid.veerRad).toBeGreaterThan(low.veerRad);
    expect(high.veerRad).toBeGreaterThan(mid.veerRad);

    // Zero base wind produces zero velocity cleanly
    const calm = evaluateLayerWindVec(0, 0, 5000, 0);
    expect(calm.speed).toBe(0);
    expect(calm.vx).toBe(0);
    expect(calm.vz).toBe(0);
  });

  it('produces smooth bounded moisture/convergence fields', () => {
    for (let i = 0; i < 40; i++) {
      const m = evaluateMoistureField(i * 900 - 18000, i * 450 - 9000, i * 12, 4111);
      expect(m).toBeGreaterThanOrEqual(0);
      expect(m).toBeLessThanOrEqual(1);
    }
  });

  it('smoothly coalesces colliding compatible clouds with convective uplift', () => {
    const layout = buildWorldCloudLayout(4111);
    const sim = createCloudSimulation(layout, 4111);

    // Force two active cumulus bodies right next to each other
    const pair = sim.bodies.filter((b) => b.kind === 'cumulus');
    expect(pair.length).toBeGreaterThanOrEqual(2);
    const host = pair[0];
    const donor = pair[1];

    // Make host clearly larger so coalescence direction is deterministic
    host.active = true;
    host.lifePhase = 0.35;
    host.lifeScale = 1.0;
    host.radiusM = 900;
    host.baseRadiusM = 900;
    host.mass = 900 * 900 * host.baseHeightM * 1e-9;
    host.x = 0;
    host.z = 0;
    host.convection01 = 0;

    donor.active = true;
    donor.lifePhase = 0.35;
    donor.lifeScale = 1.0;
    donor.radiusM = 580;
    donor.baseRadiusM = 580;
    donor.mass = 580 * 580 * donor.baseHeightM * 1e-9;
    donor.x = 260;
    donor.z = 40;

    // Move all other clouds far away so only this pair interacts
    for (const b of sim.bodies) {
      if (b !== host && b !== donor) {
        b.dormantTimerS = 9999;
        b.active = false;
      }
    }

    const startHostRadius = host.radiusM;
    const startHostMass = host.mass;
    const startHostTop = host.topY;
    const startDonorMass = donor.mass;

    // Step 1: verify smooth gradual transfer (no instant pop on first frame)
    stepCloudSimulation(sim, layout.anchors, 0.5, 16, 4, 0.6);
    expect(host.mass).toBeGreaterThan(startHostMass);
    expect(donor.mass).toBeLessThan(startDonorMass);
    expect(donor.mass).toBeGreaterThan(0); // still smoothly coalescing, not popped away
    expect(host.radiusM).toBeGreaterThan(startHostRadius);
    expect(host.convection01).toBeGreaterThan(0);
    expect(host.topY).toBeGreaterThanOrEqual(startHostTop);

    // Step forward until merge completes
    for (let s = 0; s < 60; s++) {
      stepCloudSimulation(sim, layout.anchors, 0.5, 16, 4, 0.6);
    }
    expect(sim.totalMerges).toBeGreaterThanOrEqual(1);
    expect(host.mergeCount).toBeGreaterThanOrEqual(1);
    expect(host.radiusM).toBeGreaterThan(startHostRadius);
    expect(host.topY).toBeGreaterThan(startHostTop);
  });

  it('maintains bounded wrapped coordinates and healthy cloud count over 10 simulated minutes', () => {
    const layout = buildWorldCloudLayout(4111);
    const sim = createCloudSimulation(layout, 4111);
    const regime = resolveCloudRegime(0.62, 172, 46, 14.5);

    for (let s = 0; s < 300; s++) {
      stepCloudSimulation(sim, layout.anchors, 2.0, 15, 8, 0.62, regime);
    }

    let activeCount = 0;
    for (const b of sim.bodies) {
      expect(Math.abs(b.x)).toBeLessThanOrEqual(CLOUD_HALF_DOMAIN_M + 0.01);
      expect(Math.abs(b.z)).toBeLessThanOrEqual(CLOUD_HALF_DOMAIN_M + 0.01);
      expect(Number.isFinite(b.x)).toBe(true);
      expect(Number.isFinite(b.z)).toBe(true);
      expect(Number.isFinite(b.shearX)).toBe(true);
      expect(Number.isFinite(b.shearZ)).toBe(true);
      if (b.active) activeCount++;
    }
    expect(activeCount).toBeGreaterThan(layout.anchors.length * 0.25);
  });

  it('is strictly deterministic for identical seeds and wind histories', () => {
    const layout = buildWorldCloudLayout(4111);
    const a = createCloudSimulation(layout, 4111);
    const b = createCloudSimulation(layout, 4111);
    for (let s = 0; s < 30; s++) {
      stepCloudSimulation(a, layout.anchors, 0.5, 12, -9, 0.55);
      stepCloudSimulation(b, layout.anchors, 0.5, 12, -9, 0.55);
    }
    expect(a.totalMerges).toBe(b.totalMerges);
    for (let i = 0; i < a.bodies.length; i++) {
      expect(a.bodies[i].x).toBeCloseTo(b.bodies[i].x, 6);
      expect(a.bodies[i].z).toBeCloseTo(b.bodies[i].z, 6);
      expect(a.bodies[i].radiusM).toBeCloseTo(b.bodies[i].radiusM, 6);
      expect(a.bodies[i].shearX).toBeCloseTo(b.bodies[i].shearX, 6);
    }
  });
});

describe('Natural flat-bottomed cloud silhouettes (no star / snowman artifacts)', () => {
  it('draws flat-bottomed, wider-than-tall impostor tiles with empty borders and no polar star wobble', () => {
    const texSrc = readFileSync(resolve('src/world/sky/cloudTextures.ts'), 'utf8');
    expect(texSrc).not.toContain('Math.sin(angle * sp.lobes');

    for (let tile = 0; tile < 4; tile++) {
      let minX = 2;
      let maxX = -2;
      let minY = 2;
      let maxY = -2;
      const samples = 48;
      for (let iy = 0; iy < samples; iy++) {
        const vy = (iy + 0.5) / samples;
        for (let ix = 0; ix < samples; ix++) {
          const nx = ((ix + 0.5) / samples) * 2 - 1;
          const d = evaluateImpostorTileDensity(tile, nx, vy);
          if (d > 0.28) {
            minX = Math.min(minX, nx);
            maxX = Math.max(maxX, nx);
            minY = Math.min(minY, vy);
            maxY = Math.max(maxY, vy);
          }
        }
      }
      // Always strictly inside tile bounds
      expect(minX).toBeGreaterThan(-0.98);
      expect(maxX).toBeLessThan(0.98);
      expect(minY).toBeGreaterThan(0.04);
      expect(maxY).toBeLessThan(0.96);

      // Every silhouette is naturally broader than tall (in plane aspect 2:1, widthN = maxX-minX represents 2x heightN)
      const worldWidth = (maxX - minX);
      const worldHeight = (maxY - minY);
      expect(worldWidth).toBeGreaterThan(worldHeight * 1.45);
    }
  });

  it('anchors single camera-facing billboard impostor at flat LCL base with no crossed X-planes', () => {
    const cloudsSrc = readFileSync(resolve('src/world/sky/clouds.ts'), 'utf8');
    expect(cloudsSrc).toContain('quad.translate(0, 0.5, 0)');
    expect(cloudsSrc).not.toContain('rotateY(Math.PI * 0.5)');
    expect(cloudsSrc).not.toContain('buildCrossImpostorGeometry');
    expect(cloudsSrc).not.toContain('clamp((h * 0.28) / (r * 0.58), 0.88, 1.28)');
    expect(cloudsSrc).not.toContain('clamp((h * 0.30) / (r * 0.50), 0.78, 1.18)');
  });

  it('uses viewMatrix-aligned parallel billboarding with overhead rounding so clouds directly overhead never pinwheel or snap', () => {
    const cloudsSrc = readFileSync(resolve('src/world/sky/clouds.ts'), 'utf8');
    expect(cloudsSrc).not.toContain('abs(toCam.y) > 0.94');
    expect(cloudsSrc).toContain('vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);');
    expect(cloudsSrc).toContain('vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);');
    expect(cloudsSrc).toContain('effAspectY');
  });
});
