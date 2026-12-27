/**
 * PS1 / early-2000s 3D wood chopping system:
 * - Smoothly hinged falling trees matching the chopped tree's exact crossed-plane species model
 * - Chunky low-poly 8-sided octagonal log drops (no twigs) with pixelated bark & growth-ring end-caps
 * - Soft pixelated ground blob shadow beneath every dropped log
 * - Pooled PS1 pixel wood-chip / leaf / dust splinter bursts
 * - Ground bounce physics, gentle hover/spin, and magnetic auto-pickup into hotbar slots
 */

import * as THREE from 'three';
import { hash2D } from '../core/noise';
import { WOOD_PALETTE } from '../style/palettes';
import { speciesCrownBaseFrac, TREE_ROOT_SINK_M, type DecodedBakedTree } from '../terrain/bakedTrees';
import type { HeightSampler } from '../terrain/heightSampler';
import type { FoliageTextureSet } from '../textures/foliage';
import {
  SPECIES_ACACIA,
  SPECIES_ALDER,
  SPECIES_ALEPPO_PINE,
  SPECIES_ASPEN,
  SPECIES_AUTUMN_BROADLEAF,
  SPECIES_BAOBAB,
  SPECIES_BEECH,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CANOPY_TREE,
  SPECIES_CONIFER,
  SPECIES_CORK_OAK,
  SPECIES_CYPRESS,
  SPECIES_DATE_PALM,
  SPECIES_DEAD_TREE,
  SPECIES_DOUGLAS_FIR,
  SPECIES_DWARF_PINE,
  SPECIES_FAN_PALM,
  SPECIES_HOLM_OAK,
  SPECIES_JUNGLE_PALM,
  SPECIES_LARCH,
  SPECIES_MAPLE,
  SPECIES_MTN_DEAD_CONIFER,
  SPECIES_MTN_FIR,
  SPECIES_MTN_PINE,
  SPECIES_MTN_SAPLING,
  SPECIES_MTN_SPRUCE_FULL,
  SPECIES_MTN_SPRUCE_NARROW,
  SPECIES_OLD_OAK,
  SPECIES_OLIVE_TREE,
  SPECIES_ORANGE_TREE,
  SPECIES_PINE,
  SPECIES_RED_ALDER,
  SPECIES_SIBERIAN_SPRUCE,
  SPECIES_SITKA_SPRUCE,
  SPECIES_UMBRELLA_PINE,
  SPECIES_WESTERN_HEMLOCK,
  SPECIES_WESTERN_REDCEDAR,
  SPECIES_WILLOW,
  type ForestSpeciesCode,
} from './forestField';
import { computeOasisPalmLeanRad } from './oasisBiome';
import { buildCrossedTreeCardGeometry } from './treeGeometry';
import {
  computeFallDirectionXZ,
  computeTreeFallDurationS,
  evaluateTreeFallCurve,
  WOOD_DROP_MAX_ACTIVE,
  WOOD_PICKUP_COLLECT_RADIUS_M,
  WOOD_PICKUP_PULL_RADIUS_M,
} from './woodChoppingState';

export interface FallingTreeRecord {
  pivot: THREE.Group;
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  originX: number;
  baseY: number;
  originZ: number;
  heightM: number;
  widthM: number;
  fallDirX: number;
  fallDirZ: number;
  axis: THREE.Vector3;
  targetAngleRad: number;
  elapsed: number;
  durationS: number;
  impactPlayed: boolean;
  dropCount: number;
}

interface WoodDropItem {
  mesh: THREE.Mesh;
  shadow: THREE.Mesh;
  shadowMat: THREE.MeshBasicMaterial;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  spinY: number;
  tumbleX: number;
  tumbleZ: number;
  rotY: number;
  rotX: number;
  rotZ: number;
  settled: boolean;
  age: number;
  hoverPhase: number;
  pullRejectCooldown: number;
}

interface SplinterParticle {
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  age: number;
  maxAge: number;
  scale: number;
  active: boolean;
}

const LOG_DROP_RADIUS_M = 0.145;
const LOG_DROP_LEN_M = 0.44;
const DROP_REST_OFFSET_M = 0.21;
const GRAVITY_MPS2 = 15.8;
const MAX_SPLINTERS = 96;

/** Maps any baked species code to its exact matching near foliage texture. */
function speciesToFoliageTexture(species: ForestSpeciesCode, f: FoliageTextureSet): THREE.Texture {
  switch (species) {
    case SPECIES_CONIFER: return f.conifer;
    case SPECIES_BROADLEAF: return f.broadleaf;
    case SPECIES_BIRCH: return f.birch;
    case SPECIES_DWARF_PINE: return f.dwarfPine;
    case SPECIES_PINE: return f.pine;
    case SPECIES_WILLOW: return f.willow;
    case SPECIES_AUTUMN_BROADLEAF: return f.autumnBroadleaf;
    case SPECIES_DEAD_TREE: return f.deadTree;
    case SPECIES_MTN_SPRUCE_NARROW: return f.mtnSpruceNarrow;
    case SPECIES_MTN_SPRUCE_FULL: return f.mtnSpruceFull;
    case SPECIES_MTN_FIR: return f.mtnFir;
    case SPECIES_MTN_PINE: return f.mtnPine;
    case SPECIES_MTN_SAPLING: return f.mtnSapling;
    case SPECIES_MTN_DEAD_CONIFER: return f.mtnDeadConifer;
    case SPECIES_BEECH: return f.beech;
    case SPECIES_ASPEN: return f.aspen;
    case SPECIES_MAPLE: return f.maple;
    case SPECIES_LARCH: return f.larch;
    case SPECIES_ALDER: return f.alder;
    case SPECIES_OLD_OAK: return f.oldOak;
    case SPECIES_HOLM_OAK: return f.holmOak;
    case SPECIES_CORK_OAK: return f.corkOak;
    case SPECIES_ALEPPO_PINE: return f.aleppoPine;
    case SPECIES_UMBRELLA_PINE: return f.umbrellaPine;
    case SPECIES_CYPRESS: return f.cypress;
    case SPECIES_OLIVE_TREE: return f.oliveTree;
    case SPECIES_ORANGE_TREE: return f.orangeTree;
    case SPECIES_DATE_PALM: return f.datePalm;
    case SPECIES_FAN_PALM: return f.fanPalm;
    case SPECIES_ACACIA: return f.acacia;
    case SPECIES_BAOBAB: return f.baobab;
    case SPECIES_CANOPY_TREE: return f.canopyTree;
    case SPECIES_JUNGLE_PALM: return f.junglePalm;
    case SPECIES_WESTERN_HEMLOCK: return f.westernHemlock;
    case SPECIES_DOUGLAS_FIR: return f.douglasFir;
    case SPECIES_SITKA_SPRUCE: return f.sitkaSpruce;
    case SPECIES_WESTERN_REDCEDAR: return f.westernRedcedar;
    case SPECIES_RED_ALDER: return f.redAlder;
    case SPECIES_SIBERIAN_SPRUCE: return f.siberianSpruce;
    default: return f.broadleaf;
  }
}

/** 32x32 NearestFilter furrowed brown bark matching the clean chunky PS1 log style. */
function makeLogBarkTexture(): THREE.CanvasTexture {
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;

  // Slightly warmer mid-brown bark ramp anchored in WOOD_PALETTE
  const ramp: ReadonlyArray<readonly [number, number, number]> = [
    WOOD_PALETTE[0], // [30, 22, 16] deep crevice
    WOOD_PALETTE[1], // [52, 36, 24] dark furrow
    [76, 52, 33],
    [98, 69, 44],
    [118, 86, 55],
    [138, 102, 66], // warm ridge highlight
    [88, 64, 42],
  ];

  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      // Bark furrows run along the log's length (Y on CylinderGeometry UV)
      const colBias = hash2D(x, 0, 913) * 2.2;
      const streak = hash2D(x, Math.floor(y / 3), 431) * 1.4;
      const fine = hash2D(x, y, 727) * 1.2;
      const band = Math.sin(x * 1.15 + Math.floor(y / 4) * 0.45) * 0.7;
      const v = colBias + streak + fine + band;
      let idx = Math.floor((v / 5.4) * ramp.length);
      if (idx < 0) idx = 0;
      if (idx >= ramp.length) idx = ramp.length - 1;
      // Subtle occasional dark knot/fissure pixel
      if (hash2D(x, y, 1609) < 0.09) idx = Math.max(0, idx - 2);
      const col = ramp[idx];
      const p = (y * s + x) * 4;
      d[p] = col[0];
      d[p + 1] = col[1];
      d[p + 2] = col[2];
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** 32x32 NearestFilter concentric growth-ring cut face matching Image 3. */
function makeLogEndCapTexture(): THREE.CanvasTexture {
  const s = 32;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;

  const barkOuter: readonly [number, number, number] = [68, 46, 29];
  const ringDark: readonly [number, number, number] = [110, 80, 50];
  const ringMid: readonly [number, number, number] = [148, 114, 74];
  const ringLight: readonly [number, number, number] = [184, 150, 104];
  const pith: readonly [number, number, number] = [122, 88, 54];

  const half = (s - 1) * 0.5;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = x - half;
      const dy = y - half;
      const rNorm = Math.hypot(dx, dy) / half;
      const jitter = (hash2D(x, y, 521) - 0.5) * 0.045;
      const r = rNorm + jitter;

      let col: readonly [number, number, number];
      if (rNorm >= 0.87) {
        col = hash2D(x, y, 311) < 0.35 ? [52, 36, 24] : barkOuter;
      } else if (rNorm < 0.11) {
        col = pith;
      } else {
        // Distinct retro pixelated growth rings
        const ringWave = Math.sin(r * 34.0);
        if (ringWave < -0.22) col = ringDark;
        else if (ringWave > 0.35) col = ringLight;
        else col = ringMid;
      }
      const n = (hash2D(x, y, 887) - 0.5) * 14;
      const p = (y * s + x) * 4;
      d[p] = Math.max(0, Math.min(255, Math.round(col[0] + n)));
      d[p + 1] = Math.max(0, Math.min(255, Math.round(col[1] + n)));
      d[p + 2] = Math.max(0, Math.min(255, Math.round(col[2] + n)));
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** 16x16 pixelated elliptical ground shadow matching PS1 drop blobs. */
function makeDropShadowTexture(): THREE.CanvasTexture {
  const s = 16;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const d = img.data;
  const half = (s - 1) * 0.5;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const dist = Math.hypot(nx * 0.88, ny * 1.15);
      const a = dist >= 1 ? 0 : Math.pow(1 - dist, 1.5) * 0.52;
      const p = (y * s + x) * 4;
      d[p] = 10;
      d[p + 1] = 12;
      d[p + 2] = 14;
      d[p + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export class WoodChoppingSystem {
  private readonly group = new THREE.Group();
  private readonly sampler: HeightSampler;
  private readonly foliage: FoliageTextureSet;

  // Shared geometries & materials
  private readonly treeCardGeo: THREE.BufferGeometry;
  private readonly logGeo: THREE.BufferGeometry;
  private readonly shadowGeo: THREE.PlaneGeometry;
  private readonly splinterGeo: THREE.BoxGeometry;
  private readonly barkTex: THREE.CanvasTexture;
  private readonly endCapTex: THREE.CanvasTexture;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly logMats: THREE.MeshLambertMaterial[];
  private readonly splinterWoodMat: THREE.MeshLambertMaterial;
  private readonly splinterLightMat: THREE.MeshLambertMaterial;
  private readonly splinterLeafMat: THREE.MeshLambertMaterial;
  private readonly splinterDustMat: THREE.MeshBasicMaterial;

  private readonly fallingTrees: FallingTreeRecord[] = [];
  private readonly drops: WoodDropItem[] = [];
  private readonly splinters: SplinterParticle[] = [];

  constructor(scene: THREE.Scene, sampler: HeightSampler, foliage: FoliageTextureSet) {
    this.sampler = sampler;
    this.foliage = foliage;
    this.group.name = 'wood-chopping-system';
    scene.add(this.group);

    this.treeCardGeo = buildCrossedTreeCardGeometry();

    // Clean chunky 8-sided octagonal log (Image 3 style: no side twigs)
    this.logGeo = new THREE.CylinderGeometry(
      LOG_DROP_RADIUS_M,
      LOG_DROP_RADIUS_M,
      LOG_DROP_LEN_M,
      8,
      1,
      false,
    );
    this.logGeo.rotateZ(Math.PI * 0.5);

    this.shadowGeo = new THREE.PlaneGeometry(0.62, 0.42);
    this.shadowGeo.rotateX(-Math.PI * 0.5);

    this.splinterGeo = new THREE.BoxGeometry(1, 1, 1);

    this.barkTex = makeLogBarkTexture();
    this.endCapTex = makeLogEndCapTexture();
    this.shadowTex = makeDropShadowTexture();

    const barkMat = new THREE.MeshLambertMaterial({ map: this.barkTex });
    const endCapMat = new THREE.MeshLambertMaterial({ map: this.endCapTex });
    this.logMats = [barkMat, endCapMat, endCapMat];

    this.splinterWoodMat = new THREE.MeshLambertMaterial({ color: 0x6b472a });
    this.splinterLightMat = new THREE.MeshLambertMaterial({ color: 0xb69160 });
    this.splinterLeafMat = new THREE.MeshLambertMaterial({ color: 0x4b6a2c });
    this.splinterDustMat = new THREE.MeshBasicMaterial({
      color: 0x9b8f7a,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });

    // Pre-allocate pooled pixel splinter meshes (zero runtime allocation churn)
    for (let i = 0; i < MAX_SPLINTERS; i++) {
      const m = new THREE.Mesh(this.splinterGeo, this.splinterWoodMat);
      m.visible = false;
      m.frustumCulled = false;
      this.group.add(m);
      this.splinters.push({
        mesh: m,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        age: 0,
        maxAge: 0.5,
        scale: 0.06,
        active: false,
      });
    }
  }

  /** Spawns chunky PS1 pixel wood-chip splinters bursting from a hit point. */
  spawnHitSplinters(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    count = 8,
    kind: 'wood' | 'leaf' | 'dust' = 'wood',
  ): void {
    let spawned = 0;
    for (let i = 0; i < this.splinters.length && spawned < count; i++) {
      const p = this.splinters[i];
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      p.maxAge = kind === 'dust' ? 0.55 + Math.random() * 0.35 : 0.38 + Math.random() * 0.38;
      p.scale =
        kind === 'dust'
          ? 0.14 + Math.random() * 0.18
          : kind === 'leaf'
            ? 0.07 + Math.random() * 0.06
            : 0.045 + Math.random() * 0.05;
      p.x = x + (Math.random() - 0.5) * 0.18;
      p.y = y + (Math.random() - 0.5) * 0.18;
      p.z = z + (Math.random() - 0.5) * 0.18;

      const spread = kind === 'dust' ? 2.4 : kind === 'leaf' ? 3.2 : 2.1;
      p.vx = nx * (1.2 + Math.random() * 1.4) + (Math.random() - 0.5) * spread;
      p.vy =
        kind === 'dust'
          ? 0.8 + Math.random() * 1.6
          : kind === 'leaf'
            ? 1.0 + Math.random() * 2.2
            : 1.6 + Math.random() * 2.4 + ny * 0.4;
      p.vz = nz * (1.2 + Math.random() * 1.4) + (Math.random() - 0.5) * spread;
      p.rx = (Math.random() - 0.5) * 14;
      p.ry = (Math.random() - 0.5) * 14;

      if (kind === 'dust') {
        p.mesh.material = this.splinterDustMat;
      } else if (kind === 'leaf') {
        p.mesh.material = this.splinterLeafMat;
      } else {
        p.mesh.material = Math.random() < 0.4 ? this.splinterLightMat : this.splinterWoodMat;
      }
      p.mesh.position.set(p.x, p.y, p.z);
      p.mesh.scale.set(
        p.scale * (kind === 'wood' ? 1.5 : 1.0),
        p.scale * (kind === 'wood' ? 0.55 : 0.8),
        p.scale,
      );
      p.mesh.visible = true;
      spawned++;
    }
  }

  /**
   * Starts a smooth hinged falling-tree animation using the exact crossed-plane species mesh.
   * When it crashes onto the ground it emits dust/leaves/chips and spawns `dropCount` log items.
   */
  spawnFallingTree(
    info: DecodedBakedTree,
    playerX: number,
    playerZ: number,
    dropCount: number,
  ): void {
    const tex = speciesToFoliageTexture(info.species, this.foliage);
    const tint = new THREE.Color().setRGB(
      Math.max(0.7, Math.min(1.25, info.visual.brightnessMult)),
      Math.max(0.7, Math.min(1.25, info.visual.brightnessMult)),
      Math.max(0.7, Math.min(1.25, info.visual.brightnessMult)),
    );
    const material = new THREE.MeshLambertMaterial({
      map: tex,
      color: tint,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });

    const baseY = info.wy - TREE_ROOT_SINK_M;
    const crownBaseFrac = speciesCrownBaseFrac(info.species);
    const crownH = info.heightM * (1 - crownBaseFrac);

    const pivot = new THREE.Group();
    pivot.position.set(info.wx, baseY, info.wz);

    const mesh = new THREE.Mesh(this.treeCardGeo, material);
    mesh.position.set(0, info.heightM * crownBaseFrac, 0);
    mesh.scale.set(info.widthM, crownH, info.widthM);
    if (info.species === SPECIES_DATE_PALM) {
      const leanRoll = ((info.id * 2654435761) >>> 0) / 4294967296;
      mesh.rotation.set(0, info.yaw, computeOasisPalmLeanRad(leanRoll));
    } else {
      mesh.rotation.set(0, info.yaw, 0);
    }
    pivot.add(mesh);
    this.group.add(pivot);

    const { dx, dz } = computeFallDirectionXZ(info.wx, info.wz, playerX, playerZ, info.id);
    // Horizontal hinge axis perpendicular to fall direction (cross((0,1,0), (dx,0,dz)) = (dz, 0, -dx))
    const axis = new THREE.Vector3(dz, 0, -dx).normalize();

    // Adapt target fall angle to local terrain slope along the fall line
    const probeDist = Math.min(9.0, Math.max(2.5, info.heightM * 0.55));
    const groundProbeY = this.sampler.heightAt(info.wx + dx * probeDist, info.wz + dz * probeDist) ?? info.wy;
    const slopeAngle = Math.atan2(info.wy - groundProbeY, probeDist);
    const targetAngleRad = Math.max(1.28, Math.min(1.88, Math.PI * 0.5 + slopeAngle));

    this.fallingTrees.push({
      pivot,
      mesh,
      material,
      originX: info.wx,
      baseY,
      originZ: info.wz,
      heightM: info.heightM,
      widthM: info.widthM,
      fallDirX: dx,
      fallDirZ: dz,
      axis,
      targetAngleRad,
      elapsed: 0,
      durationS: computeTreeFallDurationS(info.heightM),
      impactPlayed: false,
      dropCount: Math.max(1, dropCount),
    });

    // Immediate notch splinter burst at base of cut
    this.spawnHitSplinters(info.wx, baseY + 1.0, info.wz, -dx, 0.35, -dz, 10, 'wood');
  }

  /** Spawns individual wood log items distributed along a line or around a point. */
  spawnWoodDropsBurst(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    count: number,
  ): void {
    const n = Math.max(1, Math.round(count));
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : (i + 0.25 + Math.random() * 0.5) / n;
      const sx = ax + (bx - ax) * t + (Math.random() - 0.5) * 0.35;
      const sz = az + (bz - az) * t + (Math.random() - 0.5) * 0.35;
      const groundY = this.sampler.heightAt(sx, sz) ?? (ay + (by - ay) * t);
      const sy = Math.max(groundY + 0.38, ay + (by - ay) * t + 0.32);

      const angle = Math.random() * Math.PI * 2;
      const spd = 0.7 + Math.random() * 1.4;
      this.pushDrop(
        sx,
        sy,
        sz,
        Math.cos(angle) * spd,
        2.1 + Math.random() * 2.1,
        Math.sin(angle) * spd,
      );
    }
  }

  private pushDrop(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    // Enforce cap by recycling oldest settled drop (or oldest overall)
    while (this.drops.length >= WOOD_DROP_MAX_ACTIVE) {
      let removeIdx = 0;
      for (let i = 0; i < this.drops.length; i++) {
        if (this.drops[i].settled) {
          removeIdx = i;
          break;
        }
      }
      this.removeDropAt(removeIdx);
    }

    const mesh = new THREE.Mesh(this.logGeo, this.logMats);
    mesh.position.set(x, y, z);
    const rotY = Math.random() * Math.PI * 2;
    mesh.rotation.set(0.18, rotY, 0.08);
    this.group.add(mesh);

    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const shadow = new THREE.Mesh(this.shadowGeo, shadowMat);
    const gy = this.sampler.heightAt(x, z) ?? y - DROP_REST_OFFSET_M;
    shadow.position.set(x, gy + 0.03, z);
    this.group.add(shadow);

    this.drops.push({
      mesh,
      shadow,
      shadowMat,
      x,
      y,
      z,
      vx,
      vy,
      vz,
      spinY: 1.05 + Math.random() * 0.45,
      tumbleX: (Math.random() - 0.5) * 6.5,
      tumbleZ: (Math.random() - 0.5) * 6.5,
      rotY,
      rotX: 0.18,
      rotZ: 0.08,
      settled: false,
      age: 0,
      hoverPhase: Math.random() * Math.PI * 2,
      pullRejectCooldown: 0,
    });
  }

  private removeDropAt(idx: number): void {
    const d = this.drops[idx];
    this.group.remove(d.mesh);
    this.group.remove(d.shadow);
    d.shadowMat.dispose();
    const last = this.drops.length - 1;
    if (idx !== last) this.drops[idx] = this.drops[last];
    this.drops.pop();
  }

  /**
   * Advances falling trees, log drops, splinters, and player pickup checks.
   * `onPickupWood(count)` returns the amount actually stored in the player's hotbar (0 when full).
   */
  update(
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    onPickupWood: (count: number) => number,
    onTreeImpact?: (x: number, z: number, heightM: number) => void,
  ): void {
    const step = Math.min(0.05, Math.max(0, dt));

    // 1) Update falling trees
    for (let i = this.fallingTrees.length - 1; i >= 0; i--) {
      const ft = this.fallingTrees[i];
      ft.elapsed += step;
      const t01 = Math.min(1, ft.elapsed / ft.durationS);
      const curve = evaluateTreeFallCurve(t01);
      const angle = curve * ft.targetAngleRad;
      ft.pivot.quaternion.setFromAxisAngle(ft.axis, angle);

      if (!ft.impactPlayed && t01 >= 0.86) {
        ft.impactPlayed = true;
        const midDist = Math.min(ft.heightM * 0.45, 7.5);
        const ix = ft.originX + ft.fallDirX * midDist;
        const iz = ft.originZ + ft.fallDirZ * midDist;
        const iy = this.sampler.heightAt(ix, iz) ?? ft.baseY;
        onTreeImpact?.(ix, iz, ft.heightM);
        this.spawnHitSplinters(ix, iy + 0.35, iz, 0, 1, 0, 12, 'dust');
        this.spawnHitSplinters(
          ft.originX + ft.fallDirX * Math.min(ft.heightM * 0.65, 11.5),
          (this.sampler.heightAt(
            ft.originX + ft.fallDirX * Math.min(ft.heightM * 0.65, 11.5),
            ft.originZ + ft.fallDirZ * Math.min(ft.heightM * 0.65, 11.5),
          ) ?? ft.baseY) + 0.6,
          ft.originZ + ft.fallDirZ * Math.min(ft.heightM * 0.65, 11.5),
          0,
          1,
          0,
          12,
          'leaf',
        );
      }

      if (t01 >= 1.0) {
        // Shatter the fallen trunk into individual collectible octagonal wood logs along its axis
        const startDist = 1.0;
        const endDist = Math.min(ft.heightM * 0.65, 10.5);
        const ax = ft.originX + ft.fallDirX * startDist;
        const az = ft.originZ + ft.fallDirZ * startDist;
        const bx = ft.originX + ft.fallDirX * endDist;
        const bz = ft.originZ + ft.fallDirZ * endDist;
        const ay = this.sampler.heightAt(ax, az) ?? ft.baseY;
        const by = this.sampler.heightAt(bx, bz) ?? ft.baseY;
        this.spawnWoodDropsBurst(ax, ay, az, bx, by, bz, ft.dropCount);
        this.spawnHitSplinters((ax + bx) * 0.5, (ay + by) * 0.5 + 0.4, (az + bz) * 0.5, 0, 1, 0, 10, 'wood');

        this.group.remove(ft.pivot);
        ft.material.dispose();
        this.fallingTrees.splice(i, 1);
      }
    }

    // 2) Update dropped wood log items & magnetic pickup
    const px = playerPos.x;
    const py = playerPos.y;
    const pz = playerPos.z;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.age += step;
      if (d.pullRejectCooldown > 0) d.pullRejectCooldown = Math.max(0, d.pullRejectCooldown - step);

      if (!d.settled) {
        d.vy -= GRAVITY_MPS2 * step;
        d.x += d.vx * step;
        d.y += d.vy * step;
        d.z += d.vz * step;
        d.rotX += d.tumbleX * step;
        d.rotZ += d.tumbleZ * step;
        d.rotY += d.spinY * step;

        const gy = this.sampler.heightAt(d.x, d.z) ?? 0;
        const floorY = gy + DROP_REST_OFFSET_M;
        if (d.y <= floorY) {
          d.y = floorY;
          if (Math.abs(d.vy) > 1.35) {
            d.vy = -d.vy * 0.36;
            d.vx *= 0.58;
            d.vz *= 0.58;
            d.tumbleX *= 0.55;
            d.tumbleZ *= 0.55;
          } else {
            d.vy = 0;
            d.vx = 0;
            d.vz = 0;
            d.tumbleX = 0;
            d.tumbleZ = 0;
            d.settled = true;
          }
        }
      } else {
        // Gentle classic PS1 item bob & slow Y spin
        d.rotY += d.spinY * step;
        d.rotX += (0.24 - d.rotX) * Math.min(1, step * 5.0);
        d.rotZ += (0.10 - d.rotZ) * Math.min(1, step * 5.0);
      }

      // Check distance to player (after tiny initial burst delay so player watches it drop)
      if (d.age > 0.22 && d.pullRejectCooldown <= 0) {
        const dx = px - d.x;
        const dz = pz - d.z;
        const distXZ = Math.hypot(dx, dz);
        const dy = Math.abs(py - d.y);
        if (distXZ <= WOOD_PICKUP_COLLECT_RADIUS_M && dy < 2.3) {
          const accepted = onPickupWood(1);
          if (accepted > 0) {
            this.removeDropAt(i);
            continue;
          } else {
            // Inventory full: leave log on ground and throttle retries briefly
            d.pullRejectCooldown = 0.85;
          }
        } else if (distXZ <= WOOD_PICKUP_PULL_RADIUS_M && dy < 2.6 && distXZ > 0.05) {
          const pull = (1 - distXZ / WOOD_PICKUP_PULL_RADIUS_M) * 7.5 + 2.5;
          d.x += (dx / distXZ) * pull * step;
          d.z += (dz / distXZ) * pull * step;
          const gy = this.sampler.heightAt(d.x, d.z) ?? d.y - DROP_REST_OFFSET_M;
          d.y = Math.max(gy + DROP_REST_OFFSET_M, d.y + (Math.min(py - 0.55, d.y + 1.1) - d.y) * step * 4.5);
          d.settled = true;
        }
      }

      const gy = this.sampler.heightAt(d.x, d.z) ?? d.y - DROP_REST_OFFSET_M;
      const hoverY = d.settled ? Math.sin(elapsed * 2.8 + d.hoverPhase) * 0.065 + 0.08 : 0;
      d.mesh.position.set(d.x, d.y + hoverY, d.z);
      d.mesh.rotation.set(d.rotX, d.rotY, d.rotZ);

      const heightAbove = Math.max(0, d.y + hoverY - gy);
      const sScale = Math.max(0.48, 1.0 - heightAbove * 0.28);
      d.shadow.position.set(d.x, gy + 0.035, d.z);
      d.shadow.scale.set(sScale, 1, sScale);
      d.shadowMat.opacity = Math.max(0.16, 0.56 - heightAbove * 0.16);
    }

    // 3) Update pooled PS1 splinter/dust/leaf particles
    for (let i = 0; i < this.splinters.length; i++) {
      const p = this.splinters[i];
      if (!p.active) continue;
      p.age += step;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      const isDust = p.mesh.material === this.splinterDustMat;
      const isLeaf = p.mesh.material === this.splinterLeafMat;
      p.vy -= (isDust ? 0.6 : isLeaf ? 3.2 : 12.5) * step;
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.z += p.vz * step;
      if (isLeaf) {
        p.vx *= 1 - step * 1.4;
        p.vz *= 1 - step * 1.4;
      }
      p.mesh.position.set(p.x, p.y, p.z);
      p.mesh.rotation.x += p.rx * step;
      p.mesh.rotation.y += p.ry * step;
      const shrink = 1 - p.age / p.maxAge;
      if (isDust) {
        const grow = 1 + (p.age / p.maxAge) * 1.1;
        p.mesh.scale.setScalar(p.scale * grow * Math.max(0.2, shrink));
      } else {
        p.mesh.scale.set(
          p.scale * shrink * 1.4,
          p.scale * shrink * 0.65,
          p.scale * shrink,
        );
      }
    }
  }

  getActiveCount(): { fallingTrees: number; drops: number } {
    return { fallingTrees: this.fallingTrees.length, drops: this.drops.length };
  }

  clear(): void {
    for (const ft of this.fallingTrees) {
      this.group.remove(ft.pivot);
      ft.material.dispose();
    }
    this.fallingTrees.length = 0;
    while (this.drops.length > 0) this.removeDropAt(this.drops.length - 1);
    for (const p of this.splinters) {
      p.active = false;
      p.mesh.visible = false;
    }
  }

  dispose(): void {
    this.clear();
    this.treeCardGeo.dispose();
    this.logGeo.dispose();
    this.shadowGeo.dispose();
    this.splinterGeo.dispose();
    this.barkTex.dispose();
    this.endCapTex.dispose();
    this.shadowTex.dispose();
    this.logMats[0].dispose();
    this.logMats[1].dispose();
    this.splinterWoodMat.dispose();
    this.splinterLightMat.dispose();
    this.splinterLeafMat.dispose();
    this.splinterDustMat.dispose();
    this.group.parent?.remove(this.group);
  }
}
