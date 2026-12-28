/**
 * Shared Far-Range Light Beacon & Ground Light-Radius Registry:
 * - Used by campfires, torches, and ANY future light source (lanterns, braziers,
 *   beacons, signals) so players can always spot lit campsites and their light
 *   radius from kilometers away — even when far beyond the dynamic PointLight
 *   pool budget or deep inside atmospheric distance fog.
 * - Uses authentic low-res NearestFilter radial PS1 textures with AdditiveBlending,
 *   depthTest: true (properly occluded behind solid mountain ridges!), depthWrite: false,
 *   and fog: false so haze never swallows the warm pool of light on distant slopes.
 * - Zero per-frame allocations via pooled entries and zero mid-play shader recompiles.
 */

import * as THREE from 'three';
import { computeFarLightVisuals, type FarLightSourceDesc } from './farLightState';

const _worldUp = new THREE.Vector3(0, 1, 0);
const _normal = new THREE.Vector3();
const _quat = new THREE.Quaternion();

interface FarLightEntry {
  desc: FarLightSourceDesc;
  groundMesh: THREE.Mesh;
  groundMat: THREE.MeshBasicMaterial;
  haloSprite: THREE.Sprite;
  haloMat: THREE.SpriteMaterial;
  pinSprite: THREE.Sprite;
  pinMat: THREE.SpriteMaterial;
  lastColorHex: number;
}

function buildSteppedRadialTexture(
  size: number,
  stops: ReadonlyArray<{ r: number; g: number; b: number; a: number; pos: number }>,
  ditherStrength = 0.03,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const d = img.data;
    const half = (size - 1) * 0.5;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dist = Math.min(1, Math.hypot(x - half, y - half) / half);
        // Subtle 4x4 ordered-like dither so light pools match PSXterra's period look
        const bayer = (((x * 3 + y * 5) & 7) / 7 - 0.5) * ditherStrength;
        const t = Math.max(0, Math.min(1, dist + bayer));

        let s0 = stops[0];
        let s1 = stops[stops.length - 1];
        for (let i = 0; i < stops.length - 1; i++) {
          if (t >= stops[i].pos && t <= stops[i + 1].pos) {
            s0 = stops[i];
            s1 = stops[i + 1];
            break;
          }
        }
        const span = Math.max(1e-5, s1.pos - s0.pos);
        const k = Math.max(0, Math.min(1, (t - s0.pos) / span));
        const r = Math.round(s0.r + (s1.r - s0.r) * k);
        const g = Math.round(s0.g + (s1.g - s0.g) * k);
        const b = Math.round(s0.b + (s1.b - s0.b) * k);
        const a = Math.round((s0.a + (s1.a - s0.a) * k) * 255);

        const idx = (y * size + x) * 4;
        d[idx] = Math.max(0, Math.min(255, r));
        d[idx + 1] = Math.max(0, Math.min(255, g));
        d[idx + 2] = Math.max(0, Math.min(255, b));
        d[idx + 3] = dist >= 0.99 ? 0 : Math.max(0, Math.min(255, a));
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class FarLightRegistry {
  private readonly group = new THREE.Group();
  private readonly entries = new Map<string, FarLightEntry>();
  private readonly freeEntries: FarLightEntry[] = [];
  private readonly groundGeo: THREE.BufferGeometry;
  private readonly groundTex: THREE.CanvasTexture;
  private readonly haloTex: THREE.CanvasTexture;
  private readonly pinTex: THREE.CanvasTexture;
  private nightFactor = 0;
  private underwater = false;

  constructor(scene: THREE.Scene) {
    this.group.name = 'far-light-beacons';
    scene.add(this.group);

    // Low-poly 12-segment flat ground light-radius disc facing +Y
    this.groundGeo = new THREE.CircleGeometry(1, 12);
    this.groundGeo.rotateX(-Math.PI * 0.5);

    // Soft quadratic-feeling radial pool (gentle warm glow, zero flat orange shelf at distance)
    this.groundTex = buildSteppedRadialTexture(
      48,
      [
        { pos: 0.0, r: 255, g: 204, b: 128, a: 0.92 },
        { pos: 0.18, r: 245, g: 146, b: 64, a: 0.56 },
        { pos: 0.42, r: 206, g: 92, b: 34, a: 0.24 },
        { pos: 0.70, r: 142, g: 52, b: 18, a: 0.07 },
        { pos: 1.0, r: 72, g: 22, b: 6, a: 0.0 },
      ],
      0.03,
    );

    // Soft atmospheric beacon halo
    this.haloTex = buildSteppedRadialTexture(
      32,
      [
        { pos: 0.0, r: 255, g: 228, b: 168, a: 0.92 },
        { pos: 0.28, r: 255, g: 164, b: 74, a: 0.48 },
        { pos: 0.62, r: 214, g: 98, b: 36, a: 0.16 },
        { pos: 1.0, r: 120, g: 40, b: 10, a: 0.0 },
      ],
      0.025,
    );

    // Crisp hot-core flame glint pin visible across kilometers
    this.pinTex = buildSteppedRadialTexture(
      16,
      [
        { pos: 0.0, r: 255, g: 250, b: 220, a: 1.0 },
        { pos: 0.42, r: 255, g: 196, b: 96, a: 0.82 },
        { pos: 0.78, r: 232, g: 112, b: 38, a: 0.28 },
        { pos: 1.0, r: 160, g: 52, b: 16, a: 0.0 },
      ],
      0.0,
    );
  }

  private allocateEntry(): FarLightEntry {
    const groundMat = new THREE.MeshBasicMaterial({
      map: this.groundTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    const groundMesh = new THREE.Mesh(this.groundGeo, groundMat);
    groundMesh.renderOrder = 2;
    groundMesh.frustumCulled = false;
    groundMesh.visible = false;

    const haloMat = new THREE.SpriteMaterial({
      map: this.haloTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      fog: false,
    });
    const haloSprite = new THREE.Sprite(haloMat);
    haloSprite.renderOrder = 3;
    haloSprite.frustumCulled = false;
    haloSprite.visible = false;

    const pinMat = new THREE.SpriteMaterial({
      map: this.pinTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      fog: false,
    });
    const pinSprite = new THREE.Sprite(pinMat);
    pinSprite.renderOrder = 4;
    pinSprite.frustumCulled = false;
    pinSprite.visible = false;

    this.group.add(groundMesh, haloSprite, pinSprite);

    return {
      desc: {
        id: '',
        source: '',
        x: 0,
        y: 0,
        z: 0,
        nx: 0,
        ny: 1,
        nz: 0,
        lightRadiusM: 10,
        flameHeightM: 0.3,
        colorHex: 0xe88636,
        strength: 1,
        burnFactor: 0,
        flickerMult: 1,
      },
      groundMesh,
      groundMat,
      haloSprite,
      haloMat,
      pinSprite,
      pinMat,
      lastColorHex: -1,
    };
  }

  /** Registers or updates any lit world light source (campfires, torches, future lanterns/beacons). */
  upsertLight(desc: FarLightSourceDesc): void {
    let entry = this.entries.get(desc.id);
    if (!entry) {
      entry = this.freeEntries.pop() ?? this.allocateEntry();
      this.entries.set(desc.id, entry);
    }
    const d = entry.desc;
    d.id = desc.id;
    d.source = desc.source;
    d.x = desc.x;
    d.y = desc.y;
    d.z = desc.z;
    d.nx = desc.nx;
    d.ny = desc.ny;
    d.nz = desc.nz;
    d.lightRadiusM = desc.lightRadiusM;
    d.flameHeightM = desc.flameHeightM;
    d.colorHex = desc.colorHex;
    d.strength = desc.strength;
    d.burnFactor = desc.burnFactor;
    d.flickerMult = desc.flickerMult;

    if (entry.lastColorHex !== desc.colorHex) {
      entry.lastColorHex = desc.colorHex;
      entry.groundMat.color.setHex(desc.colorHex);
      entry.haloMat.color.setHex(desc.colorHex);
      entry.pinMat.color.setHex(desc.colorHex);
    }
  }

  removeLight(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.groundMesh.visible = false;
    entry.haloSprite.visible = false;
    entry.pinSprite.visible = false;
    this.entries.delete(id);
    this.freeEntries.push(entry);
  }

  clearBySource(source: string): void {
    for (const [id, entry] of this.entries.entries()) {
      if (entry.desc.source === source) {
        entry.groundMesh.visible = false;
        entry.haloSprite.visible = false;
        entry.pinSprite.visible = false;
        this.entries.delete(id);
        this.freeEntries.push(entry);
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.groundMesh.visible = false;
      entry.haloSprite.visible = false;
      entry.pinSprite.visible = false;
      this.freeEntries.push(entry);
    }
    this.entries.clear();
  }

  getCount(): number {
    return this.entries.size;
  }

  update(camPos: THREE.Vector3, nightFactor: number, underwater: boolean): void {
    this.nightFactor = nightFactor;
    this.underwater = underwater;

    for (const entry of this.entries.values()) {
      const d = entry.desc;
      const distM = Math.hypot(d.x - camPos.x, d.y - camPos.y, d.z - camPos.z);
      const vis = computeFarLightVisuals(
        distM,
        d.lightRadiusM,
        d.strength,
        this.nightFactor,
        d.burnFactor,
        d.flickerMult,
        this.underwater,
      );

      if (!vis.visible) {
        entry.groundMesh.visible = false;
        entry.haloSprite.visible = false;
        entry.pinSprite.visible = false;
        continue;
      }

      // Align ground light pool to surface normal with distance-scaled lift to prevent z-fighting
      _normal.set(d.nx, d.ny, d.nz);
      const nLen = _normal.length();
      if (nLen < 1e-4) _normal.set(0, 1, 0);
      else _normal.divideScalar(nLen);

      entry.groundMesh.position.set(
        d.x + _normal.x * vis.groundLiftM,
        d.y + _normal.y * vis.groundLiftM,
        d.z + _normal.z * vis.groundLiftM,
      );
      _quat.setFromUnitVectors(_worldUp, _normal);
      entry.groundMesh.quaternion.copy(_quat);
      entry.groundMesh.scale.set(vis.groundRadiusM, 1, vis.groundRadiusM);
      entry.groundMat.opacity = vis.groundOpacity;
      entry.groundMesh.visible = vis.groundOpacity > 0.004;

      // Lift halo & core pin slightly more at multi-km distance so the terrain triangle doesn't clip half the flame
      const farLift = Math.min(2.2, distM * 0.00055);
      const fx = d.x + _normal.x * (d.flameHeightM + farLift * 0.35);
      const fy = d.y + _normal.y * d.flameHeightM + farLift;
      const fz = d.z + _normal.z * (d.flameHeightM + farLift * 0.35);

      entry.haloSprite.position.set(fx, fy, fz);
      entry.haloSprite.scale.set(vis.haloScaleM, vis.haloScaleM * 0.9, 1);
      entry.haloMat.opacity = vis.haloOpacity;
      entry.haloSprite.visible = vis.haloOpacity > 0.004;

      entry.pinSprite.position.set(fx, fy, fz);
      entry.pinSprite.scale.set(vis.pinScaleM, vis.pinScaleM, 1);
      entry.pinMat.opacity = vis.pinOpacity;
      entry.pinSprite.visible = vis.pinOpacity > 0.004;
    }
  }

  dispose(): void {
    this.clear();
    for (const entry of this.freeEntries) {
      entry.groundMat.dispose();
      entry.haloMat.dispose();
      entry.pinMat.dispose();
    }
    this.freeEntries.length = 0;
    this.group.parent?.remove(this.group);
    this.groundGeo.dispose();
    this.groundTex.dispose();
    this.haloTex.dispose();
    this.pinTex.dispose();
  }
}
