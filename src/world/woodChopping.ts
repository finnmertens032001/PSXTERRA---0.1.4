/**
 * High-FPS pooled PS1 / early-2000s 3D wood chopping system:
 * - Zero runtime mesh/material allocation or disposal during tree falls or item pickups
 * - Pre-allocated drop pool (128 logs + shadows sharing one shadow material)
 * - Cached falling-tree materials (one per species texture, shared shader program)
 * - Pre-allocated splinter/leaf/dust/stone 2D sprite pool with gritty ambient-lit PS1 chips
 * - Supports grouped wood item families + faceted PS1 stone items
 */

import * as THREE from 'three';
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
  getDroppedItemPhysicsSpec,
  resolveItemItemCollision,
  resolveItemLogCollision,
  resolveItemTreeCollision,
  SpatialHashGrid,
  stepDroppedItemBody,
  wakeItemBody,
  type DroppedItemBody,
  type PhysicalLogBody,
  type PhysicsCylinderObstacle,
} from './physicsState';
import {
  computeFallDirectionXZ,
  computeTreeFallDurationS,
  evaluateTreeFallCurve,
  WOOD_DROP_MAX_ACTIVE,
  WOOD_PICKUP_COLLECT_RADIUS_M,
  WOOD_PICKUP_PULL_RADIUS_M,
  type DropItemId,
} from './woodChoppingState';
import type { WoodTextureLibrary } from './woodTextures';
import { speciesToWoodItemId, WOOD_ITEM_IDS, type WoodItemId } from './woodTypes';

interface FallingTreeSlot {
  active: boolean;
  pivot: THREE.Group;
  mesh: THREE.Mesh;
  originX: number;
  baseY: number;
  originZ: number;
  heightM: number;
  fallDirX: number;
  fallDirZ: number;
  axis: THREE.Vector3;
  targetAngleRad: number;
  elapsed: number;
  durationS: number;
  impactPlayed: boolean;
  dropCount: number;
  stickDropCount: number;
  woodItem: WoodItemId;
  species: ForestSpeciesCode;
  trunkRadiusM: number;
  treeId: number;
  leafColorHex: number;
}

export interface FallenTreeTrunkEvent {
  treeId: number;
  woodItem: WoodItemId;
  species: ForestSpeciesCode;
  heightM: number;
  trunkRadiusM: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  seed: number;
}

interface WoodDropSlot {
  active: boolean;
  mesh: THREE.Mesh;
  shadow: THREE.Mesh;
  baseShadowScale: number;
  body: DroppedItemBody;
  age: number;
  pullRejectCooldown: number;
}

interface SplinterParticle {
  sprite: THREE.Sprite;
  kind: 'wood' | 'stone' | 'leaf' | 'dust';
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  flipX: number;
  age: number;
  maxAge: number;
  scale: number;
  active: boolean;
}

const ITEM_PHYSICS_SUBSTEPS = 2;
const ITEM_SOLVER_ITERS = 3;
const MAX_SPLINTERS = 84;
const MAX_FALLING_TREES = 8;
const _itemActiveScratch: WoodDropSlot[] = [];
const _itemGrid = new SpatialHashGrid(1.6, 512);
const _itemLogGrid = new SpatialHashGrid(4.0, 512);
const _itemTreeGrid = new SpatialHashGrid(4.0, 512);
const _itemQueryScratch: number[] = [];
const _itemLogQueryScratch: number[] = [];
const _itemTreeQueryScratch: number[] = [];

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
      const a = dist >= 1 ? 0 : Math.pow(1 - dist, 1.5) * 0.62;
      const p = (y * s + x) * 4;
      d[p] = 0;
      d[p + 1] = 0;
      d[p + 2] = 0;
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

function makePixelLeafTexture(): THREE.CanvasTexture {
  const s = 8;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  const rows = [
    '....ee..',
    '...elge.',
    '..elgde.',
    '.elgde..',
    '.egde...',
    '..ede...',
    '..e.....',
    '........',
  ];
  const palette: Record<string, string> = {
    e: '#162212',
    d: '#243618',
    g: '#334820',
    l: '#465e29',
  };
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const col = palette[rows[y][x]];
      if (col) {
        ctx.fillStyle = col;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makePixelDustTexture(): THREE.CanvasTexture {
  const s = 8;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d')!;
  // Crisp Bayer-dithered PS1 dust puff silhouette (gritty, muted, hard-cut alpha pixels)
  const rows = [
    '..l.l...',
    '.lmmml..',
    'lmmmmm..',
    '.mmdmmd.',
    'lmmddm..',
    '.mmdmd..',
    '..d.d...',
    '........',
  ];
  const palette: Record<string, string> = {
    l: '#766e60',
    m: '#5f594d',
    d: '#464138',
  };
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const col = palette[rows[y][x]];
      if (col) {
        ctx.fillStyle = col;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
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
  private readonly woodLib: WoodTextureLibrary;

  private readonly treeCardGeo: THREE.BufferGeometry;
  private readonly shadowGeo: THREE.PlaneGeometry;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly sharedShadowMat: THREE.MeshBasicMaterial;
  private readonly leafSpriteTex: THREE.CanvasTexture;
  private readonly dustSpriteTex: THREE.CanvasTexture;
  private readonly splinterLeafMat: THREE.SpriteMaterial;
  private readonly splinterDustMat: THREE.SpriteMaterial;

  // Cached falling-tree materials (one per texture, never allocated/disposed per chop!)
  private readonly fallingMatCache = new Map<THREE.Texture, THREE.MeshLambertMaterial>();
  private readonly fallingPool: FallingTreeSlot[] = [];
  private readonly dropPool: WoodDropSlot[] = [];
  private readonly splinters: SplinterParticle[] = [];

  constructor(
    scene: THREE.Scene,
    sampler: HeightSampler,
    foliage: FoliageTextureSet,
    woodLib: WoodTextureLibrary,
  ) {
    this.sampler = sampler;
    this.foliage = foliage;
    this.woodLib = woodLib;
    this.group.name = 'wood-chopping-system';
    scene.add(this.group);

    this.treeCardGeo = buildCrossedTreeCardGeometry();
    this.shadowGeo = new THREE.PlaneGeometry(0.62, 0.42);
    this.shadowGeo.rotateX(-Math.PI * 0.5);

    this.shadowTex = makeDropShadowTexture();
    this.sharedShadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      color: 0x000000,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.leafSpriteTex = makePixelLeafTexture();
    this.dustSpriteTex = makePixelDustTexture();
    this.splinterLeafMat = new THREE.SpriteMaterial({
      map: this.leafSpriteTex,
      alphaTest: 0.5,
      fog: true,
    });
    this.splinterDustMat = new THREE.SpriteMaterial({
      map: this.dustSpriteTex,
      alphaTest: 0.5,
      fog: true,
    });

    // Pre-allocate falling-tree slots (no scene add/remove or material creation mid-play)
    const fallbackFallMat = this.getOrCreateFallingMat(foliage.broadleaf);
    for (let i = 0; i < MAX_FALLING_TREES; i++) {
      const pivot = new THREE.Group();
      pivot.visible = false;
      const mesh = new THREE.Mesh(this.treeCardGeo, fallbackFallMat);
      mesh.frustumCulled = false;
      pivot.add(mesh);
      this.group.add(pivot);
      this.fallingPool.push({
        active: false,
        pivot,
        mesh,
        originX: 0,
        baseY: 0,
        originZ: 0,
        heightM: 8,
        fallDirX: 1,
        fallDirZ: 0,
        axis: new THREE.Vector3(0, 0, -1),
        targetAngleRad: Math.PI * 0.5,
        elapsed: 0,
        durationS: 1,
        impactPlayed: false,
        dropCount: 1,
        stickDropCount: 0,
        woodItem: 'wood_oak',
        species: SPECIES_BROADLEAF,
        trunkRadiusM: 0.25,
        treeId: 0,
        leafColorHex: 0x4b6a2c,
      });
    }

    // Pre-allocate wood drop mesh & shadow slots sharing one shadow material
    const defaultMats = woodLib.entries.wood_oak.materials;
    const defaultSpec = getDroppedItemPhysicsSpec('wood_oak');
    for (let i = 0; i < WOOD_DROP_MAX_ACTIVE; i++) {
      const mesh = new THREE.Mesh(woodLib.logGeo, defaultMats);
      mesh.rotation.order = 'YXZ';
      mesh.visible = false;
      mesh.frustumCulled = false;
      const shadow = new THREE.Mesh(this.shadowGeo, this.sharedShadowMat);
      shadow.visible = false;
      shadow.frustumCulled = false;
      this.group.add(mesh, shadow);
      this.dropPool.push({
        active: false,
        mesh,
        shadow,
        baseShadowScale: 1,
        body: {
          active: false,
          woodItem: 'wood_oak',
          x: 0,
          y: 0,
          z: 0,
          groundY: 0,
          vx: 0,
          vy: 0,
          vz: 0,
          wx: 0,
          wy: 0,
          wz: 0,
          rotX: 0,
          rotY: 0,
          rotZ: 0,
          spec: defaultSpec,
          grounded: false,
          inWater: false,
          sleeping: true,
          sleepTimer: 0,
        },
        age: 0,
        pullRejectCooldown: 0,
      });
    }

    // Pre-allocate pooled 2D pixelated PS1 billboard sprite particles
    const defaultSplinter = woodLib.entries.wood_oak.splinterSpriteMatA;
    for (let i = 0; i < MAX_SPLINTERS; i++) {
      const sprite = new THREE.Sprite(defaultSplinter);
      sprite.visible = false;
      sprite.frustumCulled = false;
      this.group.add(sprite);
      this.splinters.push({
        sprite,
        kind: 'wood',
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        flipX: 1,
        age: 0,
        maxAge: 0.5,
        scale: 0.14,
        active: false,
      });
    }
  }

  private getOrCreateFallingMat(tex: THREE.Texture): THREE.MeshLambertMaterial {
    let mat = this.fallingMatCache.get(tex);
    if (!mat) {
      mat = new THREE.MeshLambertMaterial({
        map: tex,
        color: 0xffffff,
        alphaTest: 0.45,
        side: THREE.DoubleSide,
      });
      mat.customProgramCacheKey = () => 'psx-falling-tree-v1';
      this.fallingMatCache.set(tex, mat);
    }
    return mat;
  }

  /** Pre-warms falling-tree materials into the renderer during map load so the first chop never hitches. */
  warmMaterials(): void {
    const common = [
      this.foliage.conifer,
      this.foliage.broadleaf,
      this.foliage.birch,
      this.foliage.pine,
      this.foliage.dwarfPine,
      this.foliage.mtnSpruceNarrow,
      this.foliage.mtnSpruceFull,
      this.foliage.mtnFir,
      this.foliage.mtnPine,
      this.foliage.oldOak,
      this.foliage.beech,
      this.foliage.maple,
      this.foliage.aspen,
      this.foliage.deadTree,
    ];
    for (let i = 0; i < common.length; i++) {
      if (common[i]) this.getOrCreateFallingMat(common[i]);
    }
  }

  /** Dynamically tints all hit-particle sprites by ambient world brightness so they never glow at night/shade. */
  setParticleLightLevel(level: number): void {
    const v = Math.max(0.18, Math.min(0.92, level * 0.88));
    this.splinterLeafMat.color.setRGB(v, v, v);
    this.splinterDustMat.color.setRGB(v, v, v);
    this.woodLib.stoneSpriteMatA.color.setRGB(v, v, v);
    this.woodLib.stoneSpriteMatB.color.setRGB(v, v, v);
    for (let i = 0; i < WOOD_ITEM_IDS.length; i++) {
      const entry = this.woodLib.entries[WOOD_ITEM_IDS[i]];
      entry.splinterSpriteMatA.color.setRGB(v, v, v);
      entry.splinterSpriteMatB.color.setRGB(v, v, v);
    }
  }

  spawnHitSplinters(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    count = 6,
    kind: 'wood' | 'stone' | 'leaf' | 'dust' = 'wood',
    woodItem: WoodItemId = 'wood_oak',
  ): void {
    const wEntry = this.woodLib.entries[woodItem];
    let spawned = 0;
    for (let i = 0; i < this.splinters.length && spawned < count; i++) {
      const p = this.splinters[i];
      if (p.active) continue;
      p.active = true;
      p.kind = kind;
      p.age = 0;
      p.maxAge = kind === 'dust' ? 0.40 + Math.random() * 0.22 : 0.28 + Math.random() * 0.24;
      // Subtle, gritty PS1 chip sizes (roughly half as big as before)
      p.scale =
        kind === 'dust'
          ? 0.13 + Math.random() * 0.08
          : kind === 'leaf'
            ? 0.085 + Math.random() * 0.05
            : kind === 'stone'
              ? 0.06 + Math.random() * 0.038
              : 0.065 + Math.random() * 0.045;
      p.flipX = Math.random() < 0.5 ? -1 : 1;
      p.x = x + (Math.random() - 0.5) * 0.14;
      p.y = y + (Math.random() - 0.5) * 0.14;
      p.z = z + (Math.random() - 0.5) * 0.14;

      const spread = kind === 'dust' ? 1.5 : kind === 'leaf' ? 2.1 : 1.7;
      p.vx = nx * (0.85 + Math.random() * 0.9) + (Math.random() - 0.5) * spread;
      p.vy =
        kind === 'dust'
          ? 0.45 + Math.random() * 0.9
          : kind === 'leaf'
            ? 0.65 + Math.random() * 1.3
            : 1.15 + Math.random() * 1.65 + ny * 0.3;
      p.vz = nz * (0.85 + Math.random() * 0.9) + (Math.random() - 0.5) * spread;

      if (kind === 'dust') {
        p.sprite.material = this.splinterDustMat;
      } else if (kind === 'leaf') {
        p.sprite.material = this.splinterLeafMat;
      } else if (kind === 'stone') {
        p.sprite.material = Math.random() < 0.5 ? this.woodLib.stoneSpriteMatA : this.woodLib.stoneSpriteMatB;
      } else {
        p.sprite.material = Math.random() < 0.5 ? wEntry.splinterSpriteMatA : wEntry.splinterSpriteMatB;
      }
      p.sprite.position.set(p.x, p.y, p.z);
      p.sprite.scale.set(p.scale * p.flipX, p.scale, 1);
      p.sprite.visible = true;
      spawned++;
    }
  }

  spawnFallingTree(
    info: DecodedBakedTree,
    playerX: number,
    playerZ: number,
    dropCount: number,
    stickDropCount = 0,
  ): void {
    // Find a free pooled falling-tree slot (or recycle oldest active)
    let slot = this.fallingPool[0];
    let oldestElapsed = -1;
    for (let i = 0; i < this.fallingPool.length; i++) {
      const s = this.fallingPool[i];
      if (!s.active) {
        slot = s;
        break;
      }
      if (s.elapsed > oldestElapsed) {
        oldestElapsed = s.elapsed;
        slot = s;
      }
    }

    const tex = speciesToFoliageTexture(info.species, this.foliage);
    const woodItem = speciesToWoodItemId(info.species);
    slot.mesh.material = this.getOrCreateFallingMat(tex);

    const baseY = info.wy - TREE_ROOT_SINK_M;
    const crownBaseFrac = speciesCrownBaseFrac(info.species);
    const crownH = info.heightM * (1 - crownBaseFrac);

    slot.pivot.position.set(info.wx, baseY, info.wz);
    slot.pivot.quaternion.identity();
    slot.mesh.position.set(0, info.heightM * crownBaseFrac, 0);
    slot.mesh.scale.set(info.widthM, crownH, info.widthM);
    if (info.species === SPECIES_DATE_PALM) {
      const leanRoll = ((info.id * 2654435761) >>> 0) / 4294967296;
      slot.mesh.rotation.set(0, info.yaw, computeOasisPalmLeanRad(leanRoll));
    } else {
      slot.mesh.rotation.set(0, info.yaw, 0);
    }

    const { dx, dz } = computeFallDirectionXZ(info.wx, info.wz, playerX, playerZ, info.id);
    slot.axis.set(dz, 0, -dx).normalize();

    const probeDist = Math.min(9.0, Math.max(2.5, info.heightM * 0.55));
    const groundProbeY = this.sampler.heightAt(info.wx + dx * probeDist, info.wz + dz * probeDist) ?? info.wy;
    const slopeAngle = Math.atan2(info.wy - groundProbeY, probeDist);

    slot.active = true;
    slot.originX = info.wx;
    slot.baseY = baseY;
    slot.originZ = info.wz;
    slot.heightM = info.heightM;
    slot.fallDirX = dx;
    slot.fallDirZ = dz;
    slot.targetAngleRad = Math.max(1.28, Math.min(1.88, Math.PI * 0.5 + slopeAngle));
    slot.elapsed = 0;
    slot.durationS = computeTreeFallDurationS(info.heightM);
    slot.impactPlayed = false;
    slot.dropCount = Math.max(1, dropCount);
    slot.stickDropCount = Math.max(0, Math.round(stickDropCount));
    slot.woodItem = woodItem;
    slot.species = info.species;
    slot.trunkRadiusM = info.trunkRadiusM;
    slot.treeId = info.id;
    slot.leafColorHex = 0x4b6a2c;
    slot.pivot.visible = true;

    this.spawnHitSplinters(info.wx, baseY + 1.0, info.wz, -dx, 0.35, -dz, 8, 'wood', woodItem);
  }

  spawnWoodDropsBurst(
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    count: number,
    woodItem: DropItemId = 'wood_oak',
  ): void {
    const n = Math.max(1, Math.round(count));
    const spec = getDroppedItemPhysicsSpec(woodItem);
    // Light items (sticks/stones) pop slightly more energetically than heavy cut wood logs
    const massImpulseScale = Math.min(1.25, Math.max(0.55, Math.pow(8.0 / Math.max(0.4, spec.massKg), 0.18)));
    const minSpacing = spec.radiusM * 2.4 + 0.18;
    const placed: Array<{ x: number; z: number }> = [];

    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : (i + 0.25 + Math.random() * 0.5) / n;
      let sx = ax + (bx - ax) * t + (Math.random() - 0.5) * 0.55;
      let sz = az + (bz - az) * t + (Math.random() - 0.5) * 0.55;
      // Nudge apart at spawn so bursts never begin strictly overlapping
      for (let attempt = 0; attempt < 5; attempt++) {
        let tooClose = false;
        for (let p = 0; p < placed.length; p++) {
          const dx = sx - placed[p].x;
          const dz = sz - placed[p].z;
          if (dx * dx + dz * dz < minSpacing * minSpacing) {
            tooClose = true;
            const ang = (attempt + 1) * 1.618 * Math.PI + i * 0.7;
            sx += Math.cos(ang) * minSpacing * 0.65;
            sz += Math.sin(ang) * minSpacing * 0.65;
            break;
          }
        }
        if (!tooClose) break;
      }
      placed.push({ x: sx, z: sz });

      const groundY = this.sampler.heightAt(sx, sz) ?? (ay + (by - ay) * t);
      const sy = Math.max(groundY + spec.radiusM + 0.22, ay + (by - ay) * t + 0.28 + (i % 3) * 0.12);

      const angle = Math.random() * Math.PI * 2;
      const spd = (0.7 + Math.random() * 1.35) * massImpulseScale;
      const vy = (1.6 + Math.random() * 1.65) * massImpulseScale;
      this.activateDropSlot(
        woodItem,
        sx,
        sy,
        sz,
        groundY,
        Math.cos(angle) * spd,
        vy,
        Math.sin(angle) * spd,
      );
    }
  }

  private activateDropSlot(
    woodItem: DropItemId,
    x: number,
    y: number,
    z: number,
    groundY: number,
    vx: number,
    vy: number,
    vz: number,
  ): void {
    let slot: WoodDropSlot | null = null;
    let oldestFallback: WoodDropSlot = this.dropPool[0];
    let oldestAge = -1;
    for (let i = 0; i < this.dropPool.length; i++) {
      const d = this.dropPool[i];
      if (!d.active) {
        slot = d;
        break;
      }
      if (d.body.sleeping && d.age > oldestAge) {
        oldestAge = d.age;
        oldestFallback = d;
      } else if (oldestAge < 0 && d.age > oldestFallback.age) {
        oldestFallback = d;
      }
    }
    const d = slot ?? oldestFallback;
    const spec = getDroppedItemPhysicsSpec(woodItem);
    const spinScale = Math.min(1.4, Math.max(0.45, Math.sqrt(6.0 / Math.max(0.4, spec.massKg))));
    const initRotX = 0;
    const initRotY = Math.random() * Math.PI * 2;
    const initRotZ = woodItem === 'stick' ? Math.PI * 0.5 : 0;

    d.active = true;
    d.age = 0;
    d.pullRejectCooldown = 0;

    const b = d.body;
    b.active = true;
    b.woodItem = woodItem;
    b.spec = spec;
    b.x = x;
    b.y = y;
    b.z = z;
    b.groundY = groundY;
    b.vx = vx;
    b.vy = vy;
    b.vz = vz;
    b.wx = (Math.random() - 0.5) * 4.5 * spinScale;
    b.wy = (Math.random() - 0.5) * 3.0 * spinScale;
    b.wz = woodItem === 'stone' ? (Math.random() - 0.5) * 5.0 * spinScale : (Math.random() - 0.5) * 1.2 * spinScale;
    b.rotX = initRotX;
    b.rotY = initRotY;
    b.rotZ = initRotZ;
    b.grounded = false;
    b.inWater = false;
    wakeItemBody(b);

    if (woodItem === 'stone') {
      d.mesh.geometry = this.woodLib.stoneGeo;
      d.mesh.material = this.woodLib.stoneMat;
      d.baseShadowScale = 0.78;
    } else if (woodItem === 'stick') {
      d.mesh.geometry = this.woodLib.stickGeo;
      d.mesh.material = this.woodLib.stickMaterials;
      d.baseShadowScale = 0.68;
    } else {
      d.mesh.geometry = this.woodLib.logGeo;
      d.mesh.material = this.woodLib.entries[woodItem].materials;
      d.baseShadowScale = 1.0;
    }
    d.mesh.position.set(x, y, z);
    d.mesh.rotation.set(b.rotX, b.rotY, b.rotZ, 'YXZ');
    d.mesh.visible = true;

    d.shadow.position.set(x, groundY + 0.035, z);
    d.shadow.scale.set(d.baseShadowScale, 1, d.baseShadowScale);
    d.shadow.visible = true;
  }

  update(
    dt: number,
    _elapsed: number,
    playerPos: THREE.Vector3,
    onPickupWood: (woodItem: DropItemId, count: number) => number,
    onTreeImpact?: (x: number, z: number, heightM: number) => void,
    onTreeFallComplete?: (event: FallenTreeTrunkEvent) => void,
    dynamicLogs?: ReadonlyArray<PhysicalLogBody>,
    treeObstacles?: ReadonlyArray<PhysicsCylinderObstacle>,
    waterSurfaceAt?: (wx: number, wz: number) => number | null,
  ): void {
    const step = Math.min(0.05, Math.max(0, dt));
    const heightAt = (wx: number, wz: number) => this.sampler.heightAt(wx, wz);

    // 1) Update falling trees
    for (let i = 0; i < this.fallingPool.length; i++) {
      const ft = this.fallingPool[i];
      if (!ft.active) continue;
      ft.elapsed += step;
      const t01 = Math.min(1, ft.elapsed / ft.durationS);
      const curve = evaluateTreeFallCurve(t01);
      ft.pivot.quaternion.setFromAxisAngle(ft.axis, curve * ft.targetAngleRad);

      if (!ft.impactPlayed && t01 >= 0.86) {
        ft.impactPlayed = true;
        const midDist = Math.min(ft.heightM * 0.45, 7.5);
        const ix = ft.originX + ft.fallDirX * midDist;
        const iz = ft.originZ + ft.fallDirZ * midDist;
        const iy = this.sampler.heightAt(ix, iz) ?? ft.baseY;
        onTreeImpact?.(ix, iz, ft.heightM);
        this.spawnHitSplinters(ix, iy + 0.35, iz, 0, 1, 0, 8, 'dust', ft.woodItem);
        const tipDist = Math.min(ft.heightM * 0.65, 11.0);
        const tx = ft.originX + ft.fallDirX * tipDist;
        const tz = ft.originZ + ft.fallDirZ * tipDist;
        const ty = this.sampler.heightAt(tx, tz) ?? ft.baseY;
        this.spawnHitSplinters(tx, ty + 0.55, tz, 0, 1, 0, 8, 'leaf', ft.woodItem);
      }

      if (t01 >= 1.0) {
        const startDist = 1.0;
        const endDist = Math.min(ft.heightM * 0.65, 10.5);
        const ax = ft.originX + ft.fallDirX * startDist;
        const az = ft.originZ + ft.fallDirZ * startDist;
        const bx = ft.originX + ft.fallDirX * endDist;
        const bz = ft.originZ + ft.fallDirZ * endDist;
        const ay = this.sampler.heightAt(ax, az) ?? ft.baseY;
        const by = this.sampler.heightAt(bx, bz) ?? ft.baseY;
        if (ft.stickDropCount > 0) {
          // Drop branches/sticks along the upper trunk & crown where branches break free
          const sx = ax + (bx - ax) * 0.35;
          const sz = az + (bz - az) * 0.35;
          const sy = this.sampler.heightAt(sx, sz) ?? ay;
          const ex = bx + ft.fallDirX * 0.6;
          const ez = bz + ft.fallDirZ * 0.6;
          const ey = this.sampler.heightAt(ex, ez) ?? by;
          this.spawnWoodDropsBurst(sx, sy, sz, ex, ey, ez, ft.stickDropCount, 'stick');
        }
        this.spawnHitSplinters((ax + bx) * 0.5, (ay + by) * 0.5 + 0.4, (az + bz) * 0.5, 0, 1, 0, 6, 'wood', ft.woodItem);
        onTreeFallComplete?.({
          treeId: ft.treeId,
          woodItem: ft.woodItem,
          species: ft.species,
          heightM: ft.heightM,
          trunkRadiusM: ft.trunkRadiusM,
          ax,
          ay,
          az,
          bx,
          by,
          bz,
          seed: ((ft.treeId * 0.61803398875) % 1 + 1) % 1,
        });

        ft.active = false;
        ft.pivot.visible = false;
      }
    }

    // 2) Multi-substep real rigid-body physics for all active dropped items (zero per-frame allocations + broadphase!)
    const activeSlots = _itemActiveScratch;
    activeSlots.length = 0;
    let anyItemAwake = false;
    for (let i = 0; i < this.dropPool.length; i++) {
      const d = this.dropPool[i];
      if (!d.active) continue;
      d.age += step;
      if (d.pullRejectCooldown > 0) d.pullRejectCooldown = Math.max(0, d.pullRejectCooldown - step);
      activeSlots.push(d);
      if (!d.body.sleeping) anyItemAwake = true;
    }

    if (anyItemAwake && step > 0) {
      const useLogGrid = dynamicLogs !== undefined && dynamicLogs.length > 8;
      if (useLogGrid && dynamicLogs) {
        _itemLogGrid.clear();
        for (let l = 0; l < dynamicLogs.length; l++) {
          const lg = dynamicLogs[l];
          _itemLogGrid.insert(l, lg.data.x, lg.data.z, lg.segLen * 0.55 + lg.avgRadius + 0.12);
        }
      }
      const useTreeGrid = treeObstacles !== undefined && treeObstacles.length > 10;
      if (useTreeGrid && treeObstacles) {
        _itemTreeGrid.clear();
        for (let t = 0; t < treeObstacles.length; t++) {
          const tr = treeObstacles[t];
          _itemTreeGrid.insert(t, tr.x, tr.z, tr.radius + 0.15);
        }
      }

      const subDt = step / ITEM_PHYSICS_SUBSTEPS;
      for (let sub = 0; sub < ITEM_PHYSICS_SUBSTEPS; sub++) {
        for (let i = 0; i < activeSlots.length; i++) {
          stepDroppedItemBody(activeSlots[i].body, subDt, heightAt, waterSurfaceAt);
        }

        _itemGrid.clear();
        let subAwake = false;
        for (let i = 0; i < activeSlots.length; i++) {
          const bi = activeSlots[i].body;
          if (!bi.sleeping) subAwake = true;
          _itemGrid.insert(i, bi.x, bi.z, bi.spec.halfLenM + bi.spec.radiusM + 0.08);
        }
        if (!subAwake) break;

        for (let iter = 0; iter < ITEM_SOLVER_ITERS; iter++) {
          for (let i = 0; i < activeSlots.length; i++) {
            const bi = activeSlots[i].body;
            if (bi.sleeping) continue;
            const qRad = bi.spec.halfLenM + bi.spec.radiusM + 0.08;
            _itemGrid.query(bi.x, bi.z, qRad, _itemQueryScratch);
            for (let k = 0; k < _itemQueryScratch.length; k++) {
              const j = _itemQueryScratch[k];
              if (j === i) continue;
              const bj = activeSlots[j].body;
              if (!bj.sleeping && j < i) continue;
              resolveItemItemCollision(bi, bj);
            }
          }

          if (dynamicLogs && dynamicLogs.length > 0) {
            for (let i = 0; i < activeSlots.length; i++) {
              const bi = activeSlots[i].body;
              if (bi.sleeping) continue;
              if (useLogGrid) {
                const qRad = bi.spec.halfLenM + bi.spec.radiusM + 0.12;
                _itemLogGrid.query(bi.x, bi.z, qRad, _itemLogQueryScratch);
                for (let k = 0; k < _itemLogQueryScratch.length; k++) {
                  resolveItemLogCollision(bi, dynamicLogs[_itemLogQueryScratch[k]]);
                }
              } else {
                for (let l = 0; l < dynamicLogs.length; l++) {
                  resolveItemLogCollision(bi, dynamicLogs[l]);
                }
              }
            }
          }

          if (treeObstacles && treeObstacles.length > 0) {
            for (let i = 0; i < activeSlots.length; i++) {
              const bi = activeSlots[i].body;
              if (bi.sleeping) continue;
              if (useTreeGrid) {
                const qRad = bi.spec.halfLenM + bi.spec.radiusM + 0.15;
                _itemTreeGrid.query(bi.x, bi.z, qRad, _itemTreeQueryScratch);
                for (let k = 0; k < _itemTreeQueryScratch.length; k++) {
                  resolveItemTreeCollision(bi, treeObstacles[_itemTreeQueryScratch[k]]);
                }
              } else {
                for (let t = 0; t < treeObstacles.length; t++) {
                  resolveItemTreeCollision(bi, treeObstacles[t]);
                }
              }
            }
          }
        }
      }
    }

    // 3) Smooth grounded pickup pull & sync solved poses directly to meshes/shadows
    const px = playerPos.x;
    const py = playerPos.y;
    const pz = playerPos.z;
    for (let i = 0; i < activeSlots.length; i++) {
      const d = activeSlots[i];
      const b = d.body;

      if (d.age > 0.22 && d.pullRejectCooldown <= 0) {
        const dx = px - b.x;
        const dz = pz - b.z;
        const distSqXZ = dx * dx + dz * dz;
        if (distSqXZ <= WOOD_PICKUP_PULL_RADIUS_M * WOOD_PICKUP_PULL_RADIUS_M) {
          const distXZ = Math.sqrt(distSqXZ);
          const dy = Math.abs(py - b.y);
          if (distXZ <= WOOD_PICKUP_COLLECT_RADIUS_M && dy < 2.3) {
            const accepted = onPickupWood(b.woodItem, 1);
            if (accepted > 0) {
              d.active = false;
              b.active = false;
              d.mesh.visible = false;
              d.shadow.visible = false;
              continue;
            }
            d.pullRejectCooldown = 0.85;
          } else if (dy < 2.6 && distXZ > 0.05) {
            // Wake & gently draw along the ground toward the player (no floating hover)
            wakeItemBody(b);
            const pull = (1 - distXZ / WOOD_PICKUP_PULL_RADIUS_M) * 7.5 + 2.5;
            b.x += (dx / distXZ) * pull * step;
            b.z += (dz / distXZ) * pull * step;
            const gy = this.sampler.heightAt(b.x, b.z) ?? b.groundY;
            b.groundY = gy;
            const minGroundedY = gy + b.spec.radiusM * 0.92;
            const targetY = Math.max(minGroundedY, Math.min(py - 0.55, b.y + 0.6));
            b.y = Math.max(minGroundedY, b.y + (targetY - b.y) * Math.min(1, step * 4.5));
          }
        }
      }

      const poseChanged =
        d.mesh.position.x !== b.x ||
        d.mesh.position.y !== b.y ||
        d.mesh.position.z !== b.z ||
        d.mesh.rotation.x !== b.rotX ||
        d.mesh.rotation.y !== b.rotY ||
        d.mesh.rotation.z !== b.rotZ;
      if (!b.sleeping || poseChanged) {
        d.mesh.position.set(b.x, b.y, b.z);
        d.mesh.rotation.set(b.rotX, b.rotY, b.rotZ, 'YXZ');

        const heightAbove = Math.max(0, b.y - b.groundY);
        const sScale = Math.max(0.48, 1.0 - heightAbove * 0.28) * d.baseShadowScale;
        d.shadow.position.set(b.x, b.groundY + 0.035, b.z);
        d.shadow.scale.set(sScale, 1, sScale);
      }
    }

    // 3) Update pooled 2D pixelated PS1 billboard sprite particles
    for (let i = 0; i < this.splinters.length; i++) {
      const p = this.splinters[i];
      if (!p.active) continue;
      p.age += step;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      const isDust = p.kind === 'dust';
      const isLeaf = p.kind === 'leaf';
      p.vy -= (isDust ? 0.5 : isLeaf ? 2.8 : 11.5) * step;
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.z += p.vz * step;
      if (isLeaf) {
        p.vx *= 1 - step * 1.4;
        p.vz *= 1 - step * 1.4;
      }
      p.sprite.position.set(p.x, p.y, p.z);
      const lifeT = p.age / p.maxAge;
      if (isDust) {
        const s = p.scale * (1 + lifeT * 0.85) * Math.max(0.25, 1 - lifeT * 0.75);
        p.sprite.scale.set(s * p.flipX, s, 1);
      } else {
        // Stepped crisp retro shrink instead of ultra-tiny subpixel fade
        const stepShrink = Math.max(0.35, Math.ceil((1 - lifeT) * 4) / 4);
        const s = p.scale * stepShrink;
        p.sprite.scale.set(s * p.flipX, s, 1);
      }
    }
  }

  getActiveCount(): { fallingTrees: number; drops: number } {
    let fallingTrees = 0;
    for (let i = 0; i < this.fallingPool.length; i++) {
      if (this.fallingPool[i].active) fallingTrees++;
    }
    let drops = 0;
    for (let i = 0; i < this.dropPool.length; i++) {
      if (this.dropPool[i].active) drops++;
    }
    return { fallingTrees, drops };
  }

  /** Returns true when at least one active dropped item is awake and simulating. */
  hasAwakeDrops(): boolean {
    for (let i = 0; i < this.dropPool.length; i++) {
      const d = this.dropPool[i];
      if (d.active && !d.body.sleeping) return true;
    }
    return false;
  }

  clear(): void {
    for (let i = 0; i < this.fallingPool.length; i++) {
      this.fallingPool[i].active = false;
      this.fallingPool[i].pivot.visible = false;
    }
    for (let i = 0; i < this.dropPool.length; i++) {
      this.dropPool[i].active = false;
      this.dropPool[i].body.active = false;
      this.dropPool[i].mesh.visible = false;
      this.dropPool[i].shadow.visible = false;
    }
    for (let i = 0; i < this.splinters.length; i++) {
      this.splinters[i].active = false;
      this.splinters[i].sprite.visible = false;
    }
  }

  dispose(): void {
    this.clear();
    this.treeCardGeo.dispose();
    this.shadowGeo.dispose();
    this.shadowTex.dispose();
    this.sharedShadowMat.dispose();
    this.leafSpriteTex.dispose();
    this.dustSpriteTex.dispose();
    this.splinterLeafMat.dispose();
    this.splinterDustMat.dispose();
    for (const mat of this.fallingMatCache.values()) mat.dispose();
    this.fallingMatCache.clear();
    this.group.parent?.remove(this.group);
  }
}
