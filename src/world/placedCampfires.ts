/**
 * Placed Campfires Manager:
 * - Authentic 1999-2003 PS1 / voxel-era campfire rendering directly on terrain:
 *   * Zero raised dirt/ash platform — 14 tightly packed beveled cobbles, tucked
 *     firewood stack, and 8 flat charcoal chunks sit straight on the ground mesh
 *   * Stable, completely static crossed X-plane fire meshes (just like PSXterra's
 *     crossed-plane trees) driven purely by a seamless 16-frame animated pixel texture
 *     at 10 fps (no cloth-like vertex waving or swinging meshes!)
 *   * Subtle pooled low-res smoke wisps & occasional lazy ember pixels
 *   * Dim warm dirty-orange core glow sprite (no modern bloom or volumetric cones)
 * - Fixed pool of CAMPFIRE_LIGHT_POOL_SIZE (2) THREE.PointLights allocated once on
 *   constructor/load (zero mid-play shader recompiles).
 * - Terrain-following valid/invalid placement preview with R-key 45 deg rotation steps.
 * - Game-time-only fuel decay (dtSim <= 0 while paused never drains fuel).
 * - Clean pool reuse, clear(), and dispose() with zero per-frame allocations.
 */

import * as THREE from 'three';
import type { SavedCampfire } from '../terrain/mapTypes';
import {
  buildCrossedFireGeometry,
  buildEmberChunksGeometry,
  buildFirewoodStackGeometries,
  buildStoneRingGeometry,
} from './campfireMesh';
import {
  addFuelToCampfire,
  CAMPFIRE_LIGHT_POOL_SIZE,
  CAMPFIRE_MAX_FUEL_S,
  CAMPFIRE_MAX_SLOPE_DEG,
  CAMPFIRE_REACH_M,
  computeCampfireBurnFactor,
  computeCampfireLightFlicker,
  evaluateCampfirePlacement,
  raycastPlacedCampfire,
  stepCampfireFuel,
  stepCampfireRotation,
  type CampfirePlacementEval,
} from './campfireState';
import {
  buildAnimatedFireFrames,
  buildCampfireGlowTexture,
  buildEmberBedTexture,
  buildFireStoneTexture,
  buildFirewoodBarkTexture,
  buildFirewoodCapTexture,
  buildSmokeWispTexture,
  CAMPFIRE_FLAME_FRAME_COUNT,
} from './campfireTextures';
import {
  CAMPFIRE_FAR_LIGHT_RADIUS_M,
  FAR_LIGHT_POOL_MAX_DIST_M,
} from './farLightState';
import type { FarLightRegistry } from './farLightSystem';
import {
  updateLightPoolSlots,
  type LightPoolCandidate,
  type LightPoolSlotState,
  type RaycastWorldQuery,
} from './torchPlacement';

const CAMPFIRE_LIGHT_BASE = 0xd8722c;
const CAMPFIRE_LIGHT_COOL = 0xa84418;
const CAMPFIRE_LIGHT_HOT = 0xeca448;
const CAMPFIRE_LIGHT_DISTANCE = 18;
const CAMPFIRE_LIGHT_DECAY = 1.55;
const CAMPFIRE_LIGHT_INTENSITY = 7.8;

const FLAME_ANIM_FPS = 10;
const MAX_SMOKE_WISPS = 20;
const MAX_SPARKS = 24;
const GLOW_LEVELS = [0.22, 0.27, 0.32, 0.36] as const;
const SMOKE_OPACITIES = [0.30, 0.19, 0.09] as const;
const MAX_SLOPE_RAD = (CAMPFIRE_MAX_SLOPE_DEG * Math.PI) / 180;

const _worldUp = new THREE.Vector3(0, 1, 0);
const _targetUp = new THREE.Vector3();
const _slopeQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _tmpColor = new THREE.Color();
const _tmpPos = new THREE.Vector3();

interface PlacedCampfireEntry {
  record: SavedCampfire;
  root: THREE.Group;
  emberMesh: THREE.Mesh;
  fireGroup: THREE.Group;
  /** Primary wide crossed X-plane fire mesh (frame offset 0). */
  flameMainMesh: THREE.Mesh;
  /** Secondary slightly shorter crossed X-plane rotated 45° (frame offset +7 for fuller 360° volume). */
  flameInnerMesh: THREE.Mesh;
  lastMainFrame: number;
  lastInnerFrame: number;
  glowSprite: THREE.Sprite;
  firePos: THREE.Vector3;
  flickerSeed: number;
  frameOffset: number;
  glowStep: number;
  smokeTimer: number;
  sparkTimer: number;
}

interface SmokeWisp {
  sprite: THREE.Sprite;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  baseScale: number;
  matStep: number;
  active: boolean;
}

interface EmberSpark {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  phase: number;
  active: boolean;
}

export interface CampfireAimEvaluation {
  aimedCampfireId: string | null;
  aimedCampfireLit: boolean;
  aimedCampfireFuel: number;
  placement: CampfirePlacementEval | null;
}

function hashSeedFromId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 997) * 0.137;
}

export class PlacedCampfireManager {
  private readonly scene: THREE.Scene;
  private readonly campfires = new Map<string, PlacedCampfireEntry>();
  private readonly freeEntries: PlacedCampfireEntry[] = [];
  private readonly group = new THREE.Group();
  private readonly fxGroup = new THREE.Group();

  private readonly lightPool: THREE.PointLight[] = [];
  private readonly slotStates: LightPoolSlotState[] = [];

  // Shared geometries
  private readonly emberGeo: THREE.BufferGeometry;
  private readonly stoneGeo: THREE.BufferGeometry;
  private readonly barkGeo: THREE.BufferGeometry;
  private readonly capGeo: THREE.BufferGeometry;
  private readonly flameMainGeo: THREE.BufferGeometry;
  private readonly flameInnerGeo: THREE.BufferGeometry;
  private readonly sparkGeo: THREE.BufferGeometry;

  // Shared textures & materials
  private readonly emberLitTex: THREE.CanvasTexture;
  private readonly emberUnlitTex: THREE.CanvasTexture;
  private readonly stoneTex: THREE.CanvasTexture;
  private readonly barkTex: THREE.CanvasTexture;
  private readonly capTex: THREE.CanvasTexture;
  private readonly flameFrameTexs: THREE.CanvasTexture[];
  private readonly glowTex: THREE.CanvasTexture;
  private readonly smokeTex: THREE.CanvasTexture;

  private readonly emberLitMat: THREE.MeshLambertMaterial;
  private readonly emberUnlitMat: THREE.MeshLambertMaterial;
  private readonly stoneMat: THREE.MeshLambertMaterial;
  private readonly barkMat: THREE.MeshLambertMaterial;
  private readonly capMat: THREE.MeshLambertMaterial;
  private readonly flameFrameMats: THREE.MeshBasicMaterial[] = [];
  private readonly glowMats: THREE.SpriteMaterial[] = [];
  private readonly smokeMats: THREE.SpriteMaterial[] = [];
  private readonly sparkMats: THREE.MeshBasicMaterial[] = [];

  private readonly previewValidMat: THREE.MeshBasicMaterial;
  private readonly previewInvalidMat: THREE.MeshBasicMaterial;
  private readonly previewRoot = new THREE.Group();
  private readonly previewMeshes: THREE.Mesh[] = [];

  private readonly smokePool: SmokeWisp[] = [];
  private readonly sparkPool: EmberSpark[] = [];

  private readonly baseColor = new THREE.Color(CAMPFIRE_LIGHT_BASE);
  private readonly hotColor = new THREE.Color(CAMPFIRE_LIGHT_HOT);
  private readonly coolColor = new THREE.Color(CAMPFIRE_LIGHT_COOL);

  private previewYawOffset = 0;
  private nextCampfireSeq = 1;

  // Zero-allocation scratch arrays reused every frame
  private readonly poolCandidatesScratch: LightPoolCandidate[] = [];
  private readonly recordsScratch: SavedCampfire[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.name = 'placed-campfires';
    this.fxGroup.name = 'campfire-fx';
    scene.add(this.group);
    scene.add(this.fxGroup);

    // Fixed light pool allocated once on startup (zero mid-play shader recompiles)
    for (let i = 0; i < CAMPFIRE_LIGHT_POOL_SIZE; i++) {
      const pl = new THREE.PointLight(
        CAMPFIRE_LIGHT_BASE,
        0,
        CAMPFIRE_LIGHT_DISTANCE,
        CAMPFIRE_LIGHT_DECAY,
      );
      pl.name = `placed-campfire-light-${i}`;
      this.scene.add(pl);
      this.lightPool.push(pl);
      this.slotStates.push({ torchId: null, blend: 0 });
    }

    // Shared handmade low-poly geometries (no artificial dirt/ash platform!)
    this.emberGeo = buildEmberChunksGeometry();
    this.stoneGeo = buildStoneRingGeometry();
    const stack = buildFirewoodStackGeometries();
    this.barkGeo = stack.barkGeo;
    this.capGeo = stack.capGeo;
    // Stable rigid crossed X-planes matching PSXterra's tree cards (zero vertex deformation)
    this.flameMainGeo = buildCrossedFireGeometry(0.56, 0.54);
    this.flameInnerGeo = buildCrossedFireGeometry(0.42, 0.44);
    this.sparkGeo = new THREE.BoxGeometry(0.018, 0.018, 0.018);

    // Early-2000s NearestFilter textures
    this.emberLitTex = buildEmberBedTexture(true);
    this.emberUnlitTex = buildEmberBedTexture(false);
    this.stoneTex = buildFireStoneTexture();
    this.barkTex = buildFirewoodBarkTexture();
    this.capTex = buildFirewoodCapTexture();
    this.flameFrameTexs = buildAnimatedFireFrames();
    this.glowTex = buildCampfireGlowTexture();
    this.smokeTex = buildSmokeWispTexture();

    this.emberLitMat = new THREE.MeshLambertMaterial({
      map: this.emberLitTex,
      emissive: new THREE.Color(0x9a3810),
      emissiveIntensity: 0.68,
    });
    this.emberUnlitMat = new THREE.MeshLambertMaterial({ map: this.emberUnlitTex });
    this.stoneMat = new THREE.MeshLambertMaterial({ map: this.stoneTex, vertexColors: true });
    this.barkMat = new THREE.MeshLambertMaterial({ map: this.barkTex });
    this.capMat = new THREE.MeshLambertMaterial({ map: this.capTex });

    for (let i = 0; i < this.flameFrameTexs.length; i++) {
      this.flameFrameMats.push(
        new THREE.MeshBasicMaterial({
          map: this.flameFrameTexs[i],
          alphaTest: 0.45,
          side: THREE.DoubleSide,
          depthWrite: true,
          fog: false,
        }),
      );
    }

    for (let i = 0; i < GLOW_LEVELS.length; i++) {
      this.glowMats.push(
        new THREE.SpriteMaterial({
          map: this.glowTex,
          color: new THREE.Color(0xde8238),
          transparent: true,
          opacity: GLOW_LEVELS[i],
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        }),
      );
    }

    for (let i = 0; i < SMOKE_OPACITIES.length; i++) {
      this.smokeMats.push(
        new THREE.SpriteMaterial({
          map: this.smokeTex,
          color: new THREE.Color(0x9c9286),
          transparent: true,
          opacity: SMOKE_OPACITIES[i],
          depthWrite: false,
          fog: true,
        }),
      );
    }

    const sparkHexes = [0xedb85c, 0xd4762a, 0xa83e18];
    for (const hex of sparkHexes) {
      this.sparkMats.push(new THREE.MeshBasicMaterial({ color: hex }));
    }

    // Placement preview materials (muted earthy green-amber valid / muted brick-red invalid)
    this.previewValidMat = new THREE.MeshBasicMaterial({
      color: 0x9ad87c,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.previewInvalidMat = new THREE.MeshBasicMaterial({
      color: 0xc94f42,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    });
    this.buildPreviewMesh();

    // Subtle pooled smoke wisps
    for (let i = 0; i < MAX_SMOKE_WISPS; i++) {
      const sprite = new THREE.Sprite(this.smokeMats[0]);
      sprite.visible = false;
      this.fxGroup.add(sprite);
      this.smokePool.push({
        sprite,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 2.4,
        baseScale: 0.18,
        matStep: 0,
        active: false,
      });
    }

    // Occasional lazy ember pixels
    for (let i = 0; i < MAX_SPARKS; i++) {
      const mesh = new THREE.Mesh(this.sparkGeo, this.sparkMats[i % this.sparkMats.length]);
      mesh.visible = false;
      this.fxGroup.add(mesh);
      this.sparkPool.push({
        mesh,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1.0,
        phase: 0,
        active: false,
      });
    }
  }

  private buildPreviewMesh(): void {
    this.previewRoot.name = 'campfire-placement-preview';
    const stones = new THREE.Mesh(this.stoneGeo, this.previewValidMat);
    const embers = new THREE.Mesh(this.emberGeo, this.previewValidMat);
    const bark = new THREE.Mesh(this.barkGeo, this.previewValidMat);
    const caps = new THREE.Mesh(this.capGeo, this.previewValidMat);
    this.previewMeshes.push(stones, embers, bark, caps);
    this.previewRoot.add(stones, embers, bark, caps);
    this.previewRoot.visible = false;
    this.scene.add(this.previewRoot);
  }

  /**
   * Aligns campfire root to terrain normal (clamped gently so fires never look pasted
   * onto vertical cliffs) and applies player's R-key yaw rotation around that up axis.
   * Identical transform used for both placement preview and placed campfire.
   */
  private applyPose(
    target: THREE.Group,
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    yawOffset: number,
    outFirePos?: THREE.Vector3,
  ): void {
    target.position.set(x, y, z);

    _targetUp.set(nx, ny, nz);
    const len = _targetUp.length();
    if (len < 1e-5) {
      _targetUp.set(0, 1, 0);
    } else {
      _targetUp.divideScalar(len);
    }
    if (_targetUp.y < Math.cos(MAX_SLOPE_RAD)) {
      const horiz = Math.hypot(_targetUp.x, _targetUp.z);
      if (horiz > 1e-5) {
        const s = Math.sin(MAX_SLOPE_RAD) / horiz;
        _targetUp.set(_targetUp.x * s, Math.cos(MAX_SLOPE_RAD), _targetUp.z * s);
      } else {
        _targetUp.set(0, 1, 0);
      }
    }

    _slopeQuat.setFromUnitVectors(_worldUp, _targetUp);
    _yawQuat.setFromAxisAngle(_worldUp, yawOffset);
    target.quaternion.copy(_slopeQuat).multiply(_yawQuat);

    if (outFirePos) {
      outFirePos.set(
        x + _targetUp.x * 0.24,
        y + _targetUp.y * 0.24,
        z + _targetUp.z * 0.24,
      );
    }
  }

  private allocateFreshEntry(): PlacedCampfireEntry {
    const root = new THREE.Group();
    const emberMesh = new THREE.Mesh(this.emberGeo, this.emberUnlitMat);
    const stoneMesh = new THREE.Mesh(this.stoneGeo, this.stoneMat);
    const barkMesh = new THREE.Mesh(this.barkGeo, this.barkMat);
    const capMesh = new THREE.Mesh(this.capGeo, this.capMat);

    const fireGroup = new THREE.Group();
    const flameMainMesh = new THREE.Mesh(this.flameMainGeo, this.flameFrameMats[0]);
    flameMainMesh.position.set(0, 0.015, 0);

    const flameInnerMesh = new THREE.Mesh(this.flameInnerGeo, this.flameFrameMats[7 % CAMPFIRE_FLAME_FRAME_COUNT]);
    flameInnerMesh.position.set(0, 0.022, 0);
    flameInnerMesh.rotation.y = Math.PI * 0.25;

    fireGroup.add(flameMainMesh, flameInnerMesh);
    fireGroup.visible = false;

    const glowSprite = new THREE.Sprite(this.glowMats[1]);
    glowSprite.position.set(0, 0.22, 0);
    glowSprite.scale.set(1.06, 0.94, 1);
    glowSprite.visible = false;

    root.add(emberMesh, stoneMesh, barkMesh, capMesh, fireGroup, glowSprite);
    root.visible = false;
    this.group.add(root);

    return {
      record: {
        id: '',
        x: 0,
        y: 0,
        z: 0,
        nx: 0,
        ny: 1,
        nz: 0,
        yawOffset: 0,
        fuel: 0,
        lit: false,
      },
      root,
      emberMesh,
      fireGroup,
      flameMainMesh,
      flameInnerMesh,
      lastMainFrame: 0,
      lastInnerFrame: 7 % CAMPFIRE_FLAME_FRAME_COUNT,
      glowSprite,
      firePos: new THREE.Vector3(),
      flickerSeed: 0,
      frameOffset: 0,
      glowStep: 1,
      smokeTimer: 0.5,
      sparkTimer: 0.7,
    };
  }

  private acquireEntry(record: SavedCampfire): PlacedCampfireEntry {
    const entry = this.freeEntries.pop() ?? this.allocateFreshEntry();
    const fuel = Math.max(0, Math.min(CAMPFIRE_MAX_FUEL_S, Number.isFinite(record.fuel) ? record.fuel : 0));
    const lit = Boolean(record.lit && fuel > 0);

    entry.record.id = record.id;
    entry.record.x = record.x;
    entry.record.y = record.y;
    entry.record.z = record.z;
    entry.record.nx = record.nx;
    entry.record.ny = record.ny;
    entry.record.nz = record.nz;
    entry.record.yawOffset = record.yawOffset;
    entry.record.fuel = fuel;
    entry.record.lit = lit;

    this.applyVisualLitState(entry, lit);
    this.applyPose(
      entry.root,
      record.x,
      record.y,
      record.z,
      record.nx,
      record.ny,
      record.nz,
      record.yawOffset,
      entry.firePos,
    );
    entry.flickerSeed = hashSeedFromId(record.id);
    entry.frameOffset = Math.floor(entry.flickerSeed * 13) % CAMPFIRE_FLAME_FRAME_COUNT;
    entry.smokeTimer = 0.4 + (entry.flickerSeed % 0.65);
    entry.sparkTimer = 0.45 + (entry.flickerSeed % 0.9);
    entry.root.visible = true;
    return entry;
  }

  private applyVisualLitState(entry: PlacedCampfireEntry, lit: boolean): void {
    entry.emberMesh.material = lit ? this.emberLitMat : this.emberUnlitMat;
    entry.fireGroup.visible = lit;
    entry.glowSprite.visible = lit;
    if (lit) {
      const burn = computeCampfireBurnFactor(entry.record.fuel);
      const sXZ = 0.22 + burn * 0.78;
      const sY = 0.14 + burn * 0.86;
      entry.fireGroup.scale.set(sXZ, sY, sXZ);
      entry.glowSprite.visible = burn > 0.05;
    } else {
      entry.fireGroup.scale.set(1, 1, 1);
    }
  }

  private releaseEntry(entry: PlacedCampfireEntry): void {
    entry.root.visible = false;
    entry.fireGroup.visible = false;
    entry.glowSprite.visible = false;
    this.freeEntries.push(entry);
  }

  getPreviewYawOffset(): number {
    return this.previewYawOffset;
  }

  rotatePreviewStep(): number {
    this.previewYawOffset = stepCampfireRotation(this.previewYawOffset, 1);
    return this.previewYawOffset;
  }

  getCount(): number {
    return this.campfires.size;
  }

  hasLitCampfire(): boolean {
    for (const entry of this.campfires.values()) {
      if (entry.record.lit) return true;
    }
    return false;
  }

  getRecordById(id: string): SavedCampfire | null {
    const entry = this.campfires.get(id);
    return entry ? { ...entry.record } : null;
  }

  getRecords(): SavedCampfire[] {
    const out: SavedCampfire[] = [];
    for (const entry of this.campfires.values()) {
      out.push({ ...entry.record });
    }
    return out;
  }

  clear(): void {
    for (const entry of this.campfires.values()) {
      this.releaseEntry(entry);
    }
    this.campfires.clear();
    for (let i = 0; i < this.lightPool.length; i++) {
      this.lightPool[i].intensity = 0;
      this.slotStates[i].torchId = null;
      this.slotStates[i].blend = 0;
    }
    for (let i = 0; i < this.smokePool.length; i++) {
      this.smokePool[i].active = false;
      this.smokePool[i].sprite.visible = false;
    }
    for (let i = 0; i < this.sparkPool.length; i++) {
      this.sparkPool[i].active = false;
      this.sparkPool[i].mesh.visible = false;
    }
    this.previewRoot.visible = false;
  }

  loadRecords(records: ReadonlyArray<SavedCampfire> | undefined): void {
    this.clear();
    if (!records || records.length === 0) return;
    let maxSeq = 1;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (!rec || !rec.id || this.campfires.has(rec.id)) continue;
      const m = /^cf_(\d+)$/.exec(rec.id);
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]) + 1);
      this.campfires.set(rec.id, this.acquireEntry(rec));
    }
    this.nextCampfireSeq = maxSeq;
  }

  evaluateAim(
    ox: number, oy: number, oz: number,
    dirX: number, dirY: number, dirZ: number,
    query: RaycastWorldQuery,
    canPreviewPlace: boolean,
    elapsed: number,
  ): CampfireAimEvaluation {
    // 1) Check placed campfires under reticle using scratch array (zero allocations)
    this.recordsScratch.length = 0;
    if (this.campfires.size > 0) {
      for (const entry of this.campfires.values()) {
        this.recordsScratch.push(entry.record);
      }
    }
    const aimed = this.recordsScratch.length > 0
      ? raycastPlacedCampfire(ox, oy, oz, dirX, dirY, dirZ, this.recordsScratch, CAMPFIRE_REACH_M)
      : null;

    // 2) Evaluate terrain placement when holding Campfire Kit
    const placement = canPreviewPlace
      ? evaluateCampfirePlacement(ox, oy, oz, dirX, dirY, dirZ, query, this.recordsScratch, CAMPFIRE_REACH_M)
      : null;

    if (placement && (!aimed || placement.dist + 0.12 < aimed.dist || !placement.valid)) {
      this.applyPose(
        this.previewRoot,
        placement.x,
        placement.y,
        placement.z,
        placement.nx,
        placement.ny,
        placement.nz,
        this.previewYawOffset,
      );
      const mat = placement.valid ? this.previewValidMat : this.previewInvalidMat;
      const pulse = (placement.valid ? 0.36 : 0.40) + (Math.sin(elapsed * 4.4) * 0.5 + 0.5) * 0.14;
      mat.opacity = pulse;
      for (let i = 0; i < this.previewMeshes.length; i++) {
        this.previewMeshes[i].material = mat;
      }
      this.previewRoot.visible = true;
    } else {
      this.previewRoot.visible = false;
    }

    return {
      aimedCampfireId: aimed ? aimed.campfire.id : null,
      aimedCampfireLit: aimed ? aimed.campfire.lit : false,
      aimedCampfireFuel: aimed ? aimed.campfire.fuel : 0,
      placement,
    };
  }

  hidePreview(): void {
    this.previewRoot.visible = false;
  }

  placeFromEval(ev: CampfirePlacementEval, initialFuelS: number): SavedCampfire {
    const id = `cf_${this.nextCampfireSeq++}`;
    const rec: SavedCampfire = {
      id,
      x: ev.x,
      y: ev.y,
      z: ev.z,
      nx: ev.nx,
      ny: ev.ny,
      nz: ev.nz,
      yawOffset: this.previewYawOffset,
      fuel: Math.max(0, Math.min(CAMPFIRE_MAX_FUEL_S, initialFuelS)),
      lit: false, // Campfire starts UNLIT by design
    };
    const entry = this.acquireEntry(rec);
    this.campfires.set(id, entry);
    return { ...rec };
  }

  /**
   * Toggles a campfire's lit state.
   * Returns `'lit'`, `'extinguished'`, `'no_fuel'`, or `null` if not found.
   */
  toggleLit(id: string): 'lit' | 'extinguished' | 'no_fuel' | null {
    const entry = this.campfires.get(id);
    if (!entry) return null;
    if (entry.record.lit) {
      entry.record.lit = false;
      this.applyVisualLitState(entry, false);
      this.spawnSmokeWisp(entry.firePos.x, entry.firePos.y, entry.firePos.z, 0.24);
      this.spawnSmokeWisp(entry.firePos.x + 0.05, entry.firePos.y + 0.07, entry.firePos.z - 0.04, 0.19);
      return 'extinguished';
    }
    if (entry.record.fuel <= 0) {
      return 'no_fuel';
    }
    entry.record.lit = true;
    this.applyVisualLitState(entry, true);
    for (let i = 0; i < 4; i++) {
      this.spawnSpark(entry.firePos.x, entry.firePos.y - 0.06, entry.firePos.z, true);
    }
    return 'lit';
  }

  /** Adds fuel (seconds) to a campfire, returning seconds actually added. */
  addFuel(id: string, amountS: number): number {
    const entry = this.campfires.get(id);
    if (!entry) return 0;
    const added = addFuelToCampfire(entry.record, amountS);
    if (added > 0 && entry.record.lit) {
      for (let i = 0; i < 3; i++) {
        this.spawnSpark(entry.firePos.x, entry.firePos.y - 0.05, entry.firePos.z, true);
      }
    }
    return added;
  }

  /** Removes a placed campfire from the world and returns its last saved record (for salvaged drops & persistence). */
  breakCampfire(id: string): SavedCampfire | null {
    const entry = this.campfires.get(id);
    if (!entry) return null;
    const snapshot: SavedCampfire = { ...entry.record };
    const px = entry.firePos.x;
    const py = entry.firePos.y;
    const pz = entry.firePos.z;
    this.campfires.delete(id);
    this.releaseEntry(entry);
    // Clear any light slot pointing at this broken campfire immediately
    for (let i = 0; i < this.slotStates.length; i++) {
      if (this.slotStates[i].torchId === id) {
        this.slotStates[i].torchId = null;
        this.slotStates[i].blend = 0;
        this.lightPool[i].intensity = 0;
      }
    }
    if (snapshot.lit) {
      this.spawnSmokeWisp(px, py, pz, 0.24);
      this.spawnSmokeWisp(px, py + 0.08, pz, 0.20);
      for (let i = 0; i < 3; i++) {
        this.spawnSpark(px, py - 0.04, pz, true);
      }
    } else {
      this.spawnSmokeWisp(px, py, pz, 0.16);
    }
    return snapshot;
  }

  private spawnSmokeWisp(x: number, y: number, z: number, baseScale = 0.17): void {
    for (let i = 0; i < this.smokePool.length; i++) {
      const w = this.smokePool[i];
      if (w.active) continue;
      w.active = true;
      w.life = 0;
      w.maxLife = 2.2 + Math.random() * 1.5;
      w.baseScale = baseScale + Math.random() * 0.05;
      w.vx = (Math.random() - 0.5) * 0.12;
      w.vy = 0.28 + Math.random() * 0.16;
      w.vz = (Math.random() - 0.5) * 0.12;
      w.matStep = 0;
      w.sprite.material = this.smokeMats[0];
      w.sprite.position.set(
        x + (Math.random() - 0.5) * 0.14,
        y + 0.16 + Math.random() * 0.06,
        z + (Math.random() - 0.5) * 0.14,
      );
      w.sprite.scale.set(w.baseScale, w.baseScale, 1);
      w.sprite.visible = true;
      return;
    }
  }

  private spawnSpark(x: number, y: number, z: number, burst = false): void {
    for (let i = 0; i < this.sparkPool.length; i++) {
      const sp = this.sparkPool[i];
      if (sp.active) continue;
      sp.active = true;
      sp.life = 0;
      sp.maxLife = burst ? 0.55 + Math.random() * 0.45 : 1.0 + Math.random() * 1.1;
      sp.phase = Math.random() * Math.PI * 2;
      const spread = burst ? 0.72 : 0.26;
      sp.vx = (Math.random() - 0.5) * spread;
      sp.vy = (burst ? 0.95 : 0.52) + Math.random() * (burst ? 0.65 : 0.42);
      sp.vz = (Math.random() - 0.5) * spread;
      sp.mesh.position.set(
        x + (Math.random() - 0.5) * 0.20,
        y + Math.random() * 0.10,
        z + (Math.random() - 0.5) * 0.20,
      );
      sp.mesh.scale.setScalar(burst ? 1.05 : 0.85);
      sp.mesh.visible = true;
      return;
    }
  }

  /**
   * Advances simulation fuel decay (ONLY when `dtSim > 0`), flips the animated
   * pixel flame texture frames on the static crossed X-planes, updates smoke/embers,
   * coal pulse, and the fixed PointLight pool.
   */
  update(
    dtSim: number,
    elapsed: number,
    camPos: THREE.Vector3,
    onAutoExtinguish?: (id: string) => void,
    farLights?: FarLightRegistry,
  ): void {
    const safeDt = Math.min(0.1, Math.max(0, dtSim));
    if (farLights) farLights.clearBySource('campfire');

    // Advance subtle smoke wisps
    for (let i = 0; i < this.smokePool.length; i++) {
      const w = this.smokePool[i];
      if (!w.active) continue;
      w.life += safeDt;
      if (w.life >= w.maxLife) {
        w.active = false;
        w.sprite.visible = false;
        continue;
      }
      const p = w.life / w.maxLife;
      const sway = Math.sin(elapsed * 0.95 + i * 2.1) * 0.065;
      w.sprite.position.x += (w.vx + sway) * safeDt;
      w.sprite.position.y += w.vy * safeDt;
      w.sprite.position.z += (w.vz + Math.cos(elapsed * 0.8 + i * 1.4) * 0.05) * safeDt;
      const s = w.baseScale * (1 + p * 1.9);
      w.sprite.scale.set(s, s * 1.06, 1);
      const step = p < 0.34 ? 0 : p < 0.70 ? 1 : 2;
      if (step !== w.matStep) {
        w.matStep = step;
        w.sprite.material = this.smokeMats[step];
      }
    }

    // Advance lazy meandering glowing ember pixels
    for (let i = 0; i < this.sparkPool.length; i++) {
      const sp = this.sparkPool[i];
      if (!sp.active) continue;
      sp.life += safeDt;
      if (sp.life >= sp.maxLife) {
        sp.active = false;
        sp.mesh.visible = false;
        continue;
      }
      const p = sp.life / sp.maxLife;
      const helicalX = Math.sin(elapsed * 3.4 + sp.phase + p * 4.5) * 0.24;
      const helicalZ = Math.cos(elapsed * 2.9 + sp.phase * 1.3 + p * 4.0) * 0.22;
      sp.mesh.position.x += (sp.vx + helicalX) * safeDt;
      sp.mesh.position.y += sp.vy * safeDt;
      sp.mesh.position.z += (sp.vz + helicalZ) * safeDt;
      sp.vy *= Math.max(0, 1 - 0.48 * safeDt);
      sp.mesh.scale.setScalar(Math.max(0.25, 1 - p * 0.78));
    }

    // Gentle shared charcoal bed breathing glow
    const emberBreath = Math.sin(elapsed * 1.45) * 0.5 + 0.5;
    this.emberLitMat.emissiveIntensity = 0.52 + emberBreath * 0.24;

    const baseFrame = Math.floor(elapsed * FLAME_ANIM_FPS);
    const frameCount = this.flameFrameMats.length;

    // Update each campfire: fuel decay (strictly dtSim), animated flame frame swap, glow, FX
    let candCount = 0;
    for (const entry of this.campfires.values()) {
      const r = entry.record;
      if (r.lit && safeDt > 0) {
        const res = stepCampfireFuel(r, safeDt);
        if (res.extinguished) {
          this.applyVisualLitState(entry, false);
          this.spawnSmokeWisp(entry.firePos.x, entry.firePos.y, entry.firePos.z, 0.24);
          onAutoExtinguish?.(r.id);
          continue;
        }
      }

      if (!r.lit) continue;

      const dSq =
        (entry.firePos.x - camPos.x) * (entry.firePos.x - camPos.x) +
        (entry.firePos.y - camPos.y) * (entry.firePos.y - camPos.y) +
        (entry.firePos.z - camPos.z) * (entry.firePos.z - camPos.z);

      // Full strength until the final 60s, then shrink fire, glow, smoke, and sparks smoothly to 0
      const burn = computeCampfireBurnFactor(r.fuel);

      // Crisp Minecraft-style animated texture flip on static crossed X-planes
      const mainFrame = (baseFrame + entry.frameOffset) % frameCount;
      const innerFrame = (baseFrame + entry.frameOffset + 7) % frameCount;
      if (mainFrame !== entry.lastMainFrame) {
        entry.lastMainFrame = mainFrame;
        entry.flameMainMesh.material = this.flameFrameMats[mainFrame];
      }
      if (innerFrame !== entry.lastInnerFrame) {
        entry.lastInnerFrame = innerFrame;
        entry.flameInnerMesh.material = this.flameFrameMats[innerFrame];
      }

      // Shrink both width and height smoothly during the last minute while base stays anchored on coals
      const sXZ = 0.22 + burn * 0.78;
      const sY = 0.14 + burn * 0.86;
      entry.fireGroup.scale.set(sXZ, sY, sXZ);

      const fl = computeCampfireLightFlicker(elapsed, entry.flickerSeed, burn);
      const glowStep = Math.min(3, Math.max(0, Math.floor(fl.warmthMix * 4)));
      if (glowStep !== entry.glowStep) {
        entry.glowStep = glowStep;
        entry.glowSprite.material = this.glowMats[glowStep];
      }
      entry.glowSprite.visible = burn > 0.05;
      const gs = (0.94 + fl.intensityMult * 0.22) * (0.20 + burn * 0.80);
      entry.glowSprite.scale.set(gs, gs * 0.88, 1);

      // Spawn subtle smoke & embers only while relatively close (within 36m), calming as the fire dies
      if (safeDt > 0 && dSq < 36 * 36) {
        if (burn > 0.06) {
          entry.smokeTimer -= safeDt;
          if (entry.smokeTimer <= 0) {
            const smokeSize = (0.14 + Math.random() * 0.08) * (0.45 + burn * 0.55);
            this.spawnSmokeWisp(entry.firePos.x, entry.firePos.y, entry.firePos.z, smokeSize);
            entry.smokeTimer = (0.65 + Math.random() * 0.60) * (1 + (1 - burn) * 1.4);
          }
        }
        if (burn > 0.12) {
          entry.sparkTimer -= safeDt;
          if (entry.sparkTimer <= 0) {
            this.spawnSpark(entry.firePos.x, entry.firePos.y - 0.05, entry.firePos.z, false);
            entry.sparkTimer = (0.55 + Math.random() * 0.80) * (1 + (1 - burn) * 2.0);
          }
        }
      }

      // Register with shared far-range light registry so ground light radius & beacon stay visible km away
      if (farLights && burn > 0.01) {
        farLights.upsertLight({
          id: `cf:${r.id}`,
          source: 'campfire',
          x: r.x,
          y: r.y,
          z: r.z,
          nx: r.nx,
          ny: r.ny,
          nz: r.nz,
          lightRadiusM: CAMPFIRE_FAR_LIGHT_RADIUS_M,
          flameHeightM: 0.34,
          colorHex: 0xef8c38,
          strength: 1.0,
          burnFactor: burn,
          flickerMult: fl.intensityMult,
        });
      }

      let slot = this.poolCandidatesScratch[candCount];
      if (!slot) {
        slot = { id: r.id, x: entry.firePos.x, y: entry.firePos.y, z: entry.firePos.z, lit: true };
        this.poolCandidatesScratch.push(slot);
      } else {
        slot.id = r.id;
        slot.x = entry.firePos.x;
        slot.y = entry.firePos.y;
        slot.z = entry.firePos.z;
        slot.lit = true;
      }
      candCount++;
    }

    // Assign nearest K lit campfires to the fixed light pool (kept active out to FAR_LIGHT_POOL_MAX_DIST_M)
    updateLightPoolSlots(
      camPos.x, camPos.y, camPos.z,
      this.poolCandidatesScratch,
      this.slotStates,
      safeDt,
      FAR_LIGHT_POOL_MAX_DIST_M,
      4.5,
      candCount,
    );

    for (let i = 0; i < this.lightPool.length; i++) {
      const pl = this.lightPool[i];
      const slot = this.slotStates[i];
      const entry = slot.torchId ? this.campfires.get(slot.torchId) : undefined;
      if (!entry || !entry.record.lit || slot.blend <= 0.005) {
        pl.intensity = 0;
        continue;
      }

      const burn = computeCampfireBurnFactor(entry.record.fuel);
      const lightFade = Math.pow(burn, 1.15);
      const fl = computeCampfireLightFlicker(elapsed, entry.flickerSeed, burn);
      _tmpPos.set(
        entry.firePos.x + fl.jitterX,
        entry.firePos.y + fl.jitterY,
        entry.firePos.z + fl.jitterZ,
      );
      pl.position.copy(_tmpPos);
      pl.intensity = CAMPFIRE_LIGHT_INTENSITY * slot.blend * fl.intensityMult * lightFade;

      _tmpColor.copy(this.coolColor).lerp(
        fl.warmthMix > 0.55 ? this.hotColor : this.baseColor,
        fl.warmthMix,
      );
      pl.color.copy(_tmpColor);
    }
  }

  dispose(): void {
    this.clear();
    for (const pl of this.lightPool) {
      pl.parent?.remove(pl);
    }
    this.lightPool.length = 0;
    this.slotStates.length = 0;
    this.freeEntries.length = 0;

    this.group.parent?.remove(this.group);
    this.fxGroup.parent?.remove(this.fxGroup);
    this.previewRoot.parent?.remove(this.previewRoot);

    this.emberGeo.dispose();
    this.stoneGeo.dispose();
    this.barkGeo.dispose();
    this.capGeo.dispose();
    this.flameMainGeo.dispose();
    this.flameInnerGeo.dispose();
    this.sparkGeo.dispose();

    this.emberLitTex.dispose();
    this.emberUnlitTex.dispose();
    this.stoneTex.dispose();
    this.barkTex.dispose();
    this.capTex.dispose();
    for (const t of this.flameFrameTexs) t.dispose();
    this.glowTex.dispose();
    this.smokeTex.dispose();

    this.emberLitMat.dispose();
    this.emberUnlitMat.dispose();
    this.stoneMat.dispose();
    this.barkMat.dispose();
    this.capMat.dispose();
    for (const m of this.flameFrameMats) m.dispose();
    for (const m of this.glowMats) m.dispose();
    for (const m of this.smokeMats) m.dispose();
    for (const m of this.sparkMats) m.dispose();
    this.previewValidMat.dispose();
    this.previewInvalidMat.dispose();
  }
}
