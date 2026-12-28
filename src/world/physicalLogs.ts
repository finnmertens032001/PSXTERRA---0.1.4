/**
 * Dynamic natural fallen log manager:
 *   - Reuses shared `woodLib.entries[woodItem].materials` (`[barkMat, endCapMat]`) — zero cloning
 *   - Manages pickup/carry/place of physical fallen logs (world objects, NOT inventory items)
 *   - Renders a thin translucent perpendicular cutting guide right at the exact ray-hit point
 *   - Splits logs at arbitrary positions into two independent, watertight, sealed-ring segments
 *     preserving original bark/ring textures, species, taper, curvature, and seed identity
 *   - Seamless promotion of procedural fallen logs & spawning of real trunks from chopped trees
 *   - Disposes obsolete BufferGeometries on every cut/remove/clear/dispose (zero memory leaks)
 */

import * as THREE from 'three';
import type { HeightSampler } from '../terrain/heightSampler';
import { fitFallenLogToTerrain, SPECIES_BROADLEAF, type ForestSpeciesCode } from './forestField';
import { buildNaturalLogGeometry } from './physicalLogMesh';
import {
  computeSegmentLengthM,
  computeSegmentWoodYield,
  createPhysicalLogFromProcedural,
  deriveLogDimensionsFromTree,
  isCollectibleLogSegment,
  PHYSICAL_LOG_CARRY_DIST_M,
  PHYSICAL_LOG_MAX_COUNT,
  PHYSICAL_LOG_REACH_M,
  raycastPhysicalLog,
  rotateLocalYXZ,
  sampleTrunkSpine,
  sanitizeSavedPhysicalLogs,
  segmentEndpointsWorld,
  splitPhysicalLogAt,
  type LogRayHit,
  type LogWorldEndpoints,
  type SavedPhysicalLog,
} from './physicalLogState';
import {
  applyPlayerPushToLog,
  clampLogAboveTerrain,
  computeLogCarryResponsiveness,
  createPhysicalLogBody,
  projectPointOntoDropSurface,
  resolveLogLogCollision,
  resolveLogTreeCollision,
  stepPhysicalLogBody,
  wakeLogBody,
  type DropLogSurface,
  type PhysicalLogBody,
  type PhysicsCylinderObstacle,
} from './physicsState';
import type { TorchLogCollider } from './torchPlacement';
import type { FallenTreeTrunkEvent } from './woodChopping';
import type { ChoppableLogCollider } from './woodChoppingState';
import type { WoodTextureLibrary } from './woodTextures';

interface PhysicalLogEntry {
  data: SavedPhysicalLog;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  body: PhysicalLogBody;
}

const LOG_PHYSICS_SUBSTEPS = 3;
const LOG_SOLVER_ITERS = 8;
const DROP_SHADOW_STATIONS = 6;
const CARRY_DIST_OFFSET_MIN = -1.25;
const CARRY_DIST_OFFSET_MAX = 2.8;
const CARRY_DIST_MIN_M = 1.25;
const CARRY_DIST_MAX_M = 6.2;

function createDropShadowTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, w, h);
    // Crisp soft dark contact shadow core + subtle bright rim so it reads on dark soil & night scenes
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 4, w * 0.5, h * 0.5, w * 0.48);
    grad.addColorStop(0.0, 'rgba(8, 10, 12, 0.86)');
    grad.addColorStop(0.68, 'rgba(8, 10, 12, 0.58)');
    grad.addColorStop(0.92, 'rgba(8, 10, 12, 0.16)');
    grad.addColorStop(1.0, 'rgba(8, 10, 12, 0.0)');
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.scale(1, h / w);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, w * 0.48, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Subtle crisp outline capsule so drop position stays clear against dark ground or shadows
    ctx.strokeStyle = 'rgba(255, 240, 200, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.5, w * 0.44, h * 0.36, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export interface HarvestedLogPiece {
  log: SavedPhysicalLog;
  yieldCount: number;
  ep: LogWorldEndpoints;
}

export interface PhysicalLogAimResult {
  source: 'dynamic' | 'procedural' | 'carried';
  id?: string;
  procedural?: ChoppableLogCollider;
  hit: LogRayHit;
}

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _upZ = new THREE.Vector3(0, 0, 1);
const _tangent = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _camFwdFlat = new THREE.Vector3();
const _camPos = new THREE.Vector3();

function makeUniqueLogId(prefix = 'log'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export class PhysicalLogManager {
  private readonly group = new THREE.Group();
  private readonly entries = new Map<string, PhysicalLogEntry>();
  private readonly woodLib: WoodTextureLibrary;

  // Translucent perpendicular freeform cutting guide (shared geometry & materials)
  private readonly cutGuideGroup = new THREE.Group();
  private readonly cutGuideDiscGeo: THREE.CircleGeometry;
  private readonly cutGuideRingGeo: THREE.RingGeometry;
  private readonly cutGuideDiscMat: THREE.MeshBasicMaterial;
  private readonly cutGuideRingMat: THREE.MeshBasicMaterial;

  // Surface-draping drop shadow indicator rendered beneath the carried log
  private readonly dropShadowGeo: THREE.BufferGeometry;
  private readonly dropShadowTex: THREE.CanvasTexture;
  private readonly dropShadowMat: THREE.MeshBasicMaterial;
  private readonly dropShadowMesh: THREE.Mesh;
  private readonly dropLogSurfacesScratch: DropLogSurface[] = [];
  private readonly dropObstaclesScratch: PhysicsCylinderObstacle[] = [];

  private carriedId: string | null = null;
  private carryBobPhase = 0;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private carryInit = false;
  private carryDistOffset = 0;
  private carryYawOffset = 0;
  private dropOverElevated = false;

  // Current smooth carried pose
  private readonly carriedPos = new THREE.Vector3();
  private carriedYaw = 0;
  private carriedPitch = 0;
  private carriedRoll = 0;

  // Scratch saved log used when raycasting procedural forest logs before promotion
  private tempProcLog: SavedPhysicalLog | null = null;
  private readonly bodyListScratch: PhysicalLogBody[] = [];
  private lastCarryPlayerX = 0;
  private lastCarryPlayerZ = 0;
  private playerVelInit = false;

  constructor(scene: THREE.Scene, woodLib: WoodTextureLibrary) {
    this.woodLib = woodLib;
    this.group.name = 'physical-logs';
    scene.add(this.group);

    this.cutGuideDiscGeo = new THREE.CircleGeometry(1.0, 20);
    this.cutGuideRingGeo = new THREE.RingGeometry(0.92, 1.12, 20);
    this.cutGuideDiscMat = new THREE.MeshBasicMaterial({
      color: 0xffd27d,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.cutGuideRingMat = new THREE.MeshBasicMaterial({
      color: 0xffe4a8,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });

    const disc = new THREE.Mesh(this.cutGuideDiscGeo, this.cutGuideDiscMat);
    const ring = new THREE.Mesh(this.cutGuideRingGeo, this.cutGuideRingMat);
    this.cutGuideGroup.add(disc, ring);
    this.cutGuideGroup.renderOrder = 10;
    this.cutGuideGroup.visible = false;
    this.group.add(this.cutGuideGroup);

    // Build reusable 12-vertex ribbon geometry for universal surface-draping drop shadow
    const vertCount = DROP_SHADOW_STATIONS * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const indices: number[] = [];
    for (let i = 0; i < DROP_SHADOW_STATIONS; i++) {
      const u = i / (DROP_SHADOW_STATIONS - 1);
      uvs[i * 4 + 0] = u;
      uvs[i * 4 + 1] = 0;
      uvs[i * 4 + 2] = u;
      uvs[i * 4 + 3] = 1;
      if (i < DROP_SHADOW_STATIONS - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, c, b, b, c, d);
      }
    }
    this.dropShadowGeo = new THREE.BufferGeometry();
    this.dropShadowGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.dropShadowGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.dropShadowGeo.setIndex(indices);
    this.dropShadowTex = createDropShadowTexture();
    this.dropShadowMat = new THREE.MeshBasicMaterial({
      map: this.dropShadowTex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.dropShadowMesh = new THREE.Mesh(this.dropShadowGeo, this.dropShadowMat);
    this.dropShadowMesh.frustumCulled = false;
    this.dropShadowMesh.renderOrder = 8;
    this.dropShadowMesh.visible = false;
    this.group.add(this.dropShadowMesh);
  }

  /** Rotates the carried physical log horizontally by 15° steps for precise stacking (e.g. parallel racks or cabin cross-stacks). */
  rotateCarriedStep(): number {
    this.carryYawOffset += Math.PI / 12;
    while (this.carryYawOffset >= Math.PI * 2) this.carryYawOffset -= Math.PI * 2;
    return this.carryYawOffset;
  }

  /** Adjusts how far ahead a carried log is held via the mouse wheel (scroll up = farther, down = closer). */
  adjustCarryDistance(deltaY: number): void {
    const dir = deltaY < 0 ? 1 : -1;
    this.carryDistOffset = Math.max(
      CARRY_DIST_OFFSET_MIN,
      Math.min(CARRY_DIST_OFFSET_MAX, this.carryDistOffset + dir * 0.28),
    );
  }

  getCarriedLogId(): string | null {
    return this.carriedId;
  }

  isCarrying(): boolean {
    return this.carriedId !== null && this.entries.has(this.carriedId);
  }

  getCount(): number {
    return this.entries.size;
  }

  getLogMassKg(id: string): number | null {
    const entry = this.entries.get(id);
    return entry ? entry.body.massKg : null;
  }

  /** Returns active ground (non-carried) dynamic physical log bodies for cross-system item collision. */
  getDynamicBodies(): ReadonlyArray<PhysicalLogBody> {
    this.bodyListScratch.length = 0;
    for (const [id, entry] of this.entries) {
      if (id === this.carriedId) continue;
      this.bodyListScratch.push(entry.body);
    }
    return this.bodyListScratch;
  }

  private getMaterialsFor(woodItem: SavedPhysicalLog['woodItem']): THREE.Material[] {
    const e = this.woodLib.entries[woodItem];
    return [e.materials[0], e.materials[1]];
  }

  private addEntry(data: SavedPhysicalLog, awake = false): PhysicalLogEntry {
    // Enforce hard cap by retiring the oldest non-carried log if full
    if (this.entries.size >= PHYSICAL_LOG_MAX_COUNT) {
      for (const [oldId] of this.entries) {
        if (oldId !== this.carriedId) {
          this.removeEntry(oldId);
          break;
        }
      }
    }

    const cloned: SavedPhysicalLog = { ...data };
    const geo = buildNaturalLogGeometry(cloned);
    const mesh = new THREE.Mesh(geo, this.getMaterialsFor(cloned.woodItem));
    mesh.position.set(cloned.x, cloned.y, cloned.z);
    mesh.rotation.set(cloned.pitch, cloned.yaw, cloned.roll, 'YXZ');
    mesh.name = `physical-log-${cloned.id}`;
    this.group.add(mesh);

    const body = createPhysicalLogBody(cloned);
    body.sleeping = !awake;

    const entry: PhysicalLogEntry = {
      data: cloned,
      mesh,
      geo,
      body,
    };
    this.entries.set(cloned.id, entry);
    return entry;
  }

  private removeEntry(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.group.remove(entry.mesh);
    entry.geo.dispose();
    this.entries.delete(id);
    if (this.carriedId === id) {
      this.carriedId = null;
      this.carryInit = false;
    }
  }

  loadRecords(records: ReadonlyArray<SavedPhysicalLog> | undefined): void {
    this.clear();
    const clean = sanitizeSavedPhysicalLogs(records);
    for (let i = 0; i < clean.length; i++) {
      this.addEntry(clean[i], false);
    }
  }

  clear(): void {
    this.carriedId = null;
    this.carryInit = false;
    this.carryDistOffset = 0;
    this.cutGuideGroup.visible = false;
    this.dropShadowMesh.visible = false;
    for (const [, entry] of this.entries) {
      this.group.remove(entry.mesh);
      entry.geo.dispose();
    }
    this.entries.clear();
  }

  dispose(): void {
    this.clear();
    this.cutGuideDiscGeo.dispose();
    this.cutGuideRingGeo.dispose();
    this.cutGuideDiscMat.dispose();
    this.cutGuideRingMat.dispose();
    this.dropShadowGeo.dispose();
    this.dropShadowTex.dispose();
    this.dropShadowMat.dispose();
    this.group.parent?.remove(this.group);
  }

  /**
   * Computes ground-fitted resting `(y, pitch)` for a physical log at `(cx, cz)` with given yaw.
   * Ensures both ends & midpoint sit naturally on terrain with slight organic sink.
   */
  private fitLogToGround(
    data: SavedPhysicalLog,
    cx: number,
    cz: number,
    yaw: number,
    sampler: HeightSampler,
    fallbackY: number,
  ): { y: number; pitch: number } {
    const segLen = Math.max(0.32, computeSegmentLengthM(data));
    const rA = sampleTrunkSpine(data, data.u0).radius;
    const rB = sampleTrunkSpine(data, data.u1).radius;
    const avgR = (rA + rB) * 0.5;
    const dirX = Math.sin(yaw);
    const dirZ = Math.cos(yaw);
    const halfL = segLen * 0.5;

    const hCenter = sampler.heightAt(cx, cz) ?? fallbackY;
    const hA = sampler.heightAt(cx - dirX * halfL, cz - dirZ * halfL) ?? hCenter;
    const hB = sampler.heightAt(cx + dirX * halfL, cz + dirZ * halfL) ?? hCenter;
    const hMidA = sampler.heightAt(cx - dirX * halfL * 0.5, cz - dirZ * halfL * 0.5) ?? (hA + hCenter) * 0.5;
    const hMidB = sampler.heightAt(cx + dirX * halfL * 0.5, cz + dirZ * halfL * 0.5) ?? (hB + hCenter) * 0.5;

    const pitch = -Math.atan2(hB - hA, Math.max(0.25, segLen));
    const clampedPitch = Math.max(-0.55, Math.min(0.55, pitch));
    // Seat along the slope line so no end floats and the middle sits snugly on the dirt
    const avgGroundY = (hA + hMidA + hCenter + hMidB + hB) * 0.2;
    const sinkM = avgR * 0.16;
    const y = Math.max(avgGroundY, (hA + hB) * 0.5) + avgR - sinkM;
    return { y, pitch: clampedPitch };
  }

  /**
   * Spawns a natural physical fallen trunk log directly matching a freshly chopped tree's
   * species, height, trunk radius, and fall direction.
   */
  spawnFromFallenTree(event: FallenTreeTrunkEvent, sampler: HeightSampler): SavedPhysicalLog {
    const dims = deriveLogDimensionsFromTree(event.woodItem, event.heightM, event.trunkRadiusM, event.seed);
    const vx = event.bx - event.ax;
    const vz = event.bz - event.az;
    const horiz = Math.hypot(vx, vz) || 1;
    const dirX = vx / horiz;
    const dirZ = vz / horiz;
    const yaw = Math.atan2(dirX, dirZ);

    // Center the fallen trunk nicely along the tree's fall path starting ~1.1m past the stump
    const startOffset = 1.1 + dims.lengthM * 0.5;
    const cx = event.ax + dirX * (startOffset - 1.0);
    const cz = event.az + dirZ * (startOffset - 1.0);

    const fitted = fitFallenLogToTerrain({
      cx,
      cz,
      yaw,
      lengthM: dims.lengthM,
      radiusM: (dims.baseRadiusM + dims.tipRadiusM) * 0.5,
      heightAt: (wx, wz) => sampler.heightAt(wx, wz),
      sampleCount: 7,
      maxGapM: 0.55,
      maxPitchDeg: 34,
      maxCrossSlopeDeg: 40,
      sinkFraction: 0.16,
    });

    const data: SavedPhysicalLog = {
      id: makeUniqueLogId('trunk'),
      woodItem: event.woodItem,
      species: event.species,
      x: fitted ? fitted.cx : cx,
      y: fitted ? fitted.cy + 0.24 : event.ay + dims.baseRadiusM + 0.24,
      z: fitted ? fitted.cz : cz,
      yaw,
      pitch: fitted ? fitted.pitch : 0,
      roll: (event.seed - 0.5) * 0.45,
      lengthM: dims.lengthM,
      baseRadiusM: dims.baseRadiusM,
      tipRadiusM: dims.tipRadiusM,
      bendX: dims.bendX,
      bendY: dims.bendY,
      seed: event.seed,
      u0: 0,
      u1: 1,
    };

    const entry = this.addEntry(data, true);
    // Give freshly felled trunks realistic downward & slight outward momentum so they thud and roll on hillsides
    entry.body.vy = -1.6;
    entry.body.vx = dirX * 0.45;
    entry.body.vz = dirZ * 0.45;
    entry.body.rollVel = (event.seed - 0.5) * 0.8;
    return { ...entry.data };
  }

  /** Converts a procedural forest fallen log into a managed dynamic SavedPhysicalLog. */
  promoteProceduralLog(proc: ChoppableLogCollider, sampler: HeightSampler): SavedPhysicalLog {
    const seed = Math.abs(Math.sin(proc.ax * 12.9898 + proc.az * 78.233) * 43758.5453) % 1;
    const sp = (proc.species ?? SPECIES_BROADLEAF) as ForestSpeciesCode;
    const data = createPhysicalLogFromProcedural(
      makeUniqueLogId('flog'),
      proc.ax,
      proc.ay,
      proc.az,
      proc.bx,
      proc.by,
      proc.bz,
      proc.radius,
      proc.lengthM,
      proc.woodItem ?? 'wood_oak',
      sp,
      seed,
    );
    const ground = this.fitLogToGround(data, data.x, data.z, data.yaw, sampler, data.y);
    data.y = ground.y;
    data.pitch = ground.pitch;
    this.addEntry(data, false);
    return data;
  }

  /** Picks up a dynamic physical log by ID and attaches it into the player's hands. */
  pickUp(id: string): boolean {
    if (this.carriedId !== null) return false;
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.carriedId = id;
    entry.body.sleeping = true;
    entry.body.vx = 0;
    entry.body.vy = 0;
    entry.body.vz = 0;
    entry.body.rollVel = 0;
    entry.body.pitchVel = 0;
    entry.body.yawVel = 0;
    this.carryInit = false;
    this.carryDistOffset = 0;
    this.carryYawOffset = 0;
    this.dropOverElevated = false;
    // Wake logs previously resting on top of this log so they settle naturally onto whatever remains
    this.wakeNear(entry.data.x, entry.data.z, entry.body.segLen * 0.65 + 1.5);
    return true;
  }

  /** Places the currently carried log cleanly on the terrain in front of the player. */
  dropCarried(playerPos: THREE.Vector3, camForward: THREE.Vector3, sampler: HeightSampler): SavedPhysicalLog | null {
    if (!this.carriedId) return null;
    const entry = this.entries.get(this.carriedId);
    if (!entry) {
      this.carriedId = null;
      return null;
    }

    const fwdX = camForward.x;
    const fwdZ = camForward.z;
    const fwdLen = Math.hypot(fwdX, fwdZ) || 1;
    const nx = fwdX / fwdLen;
    const nz = fwdZ / fwdLen;

    const placeDist = 1.65;
    const cx = playerPos.x + nx * placeDist;
    const cz = playerPos.z + nz * placeDist;
    // Place perpendicular to the player's view so it's easy to inspect, sit beside, or cut
    const yaw = Math.atan2(nx, nz) + Math.PI * 0.5;
    const ground = this.fitLogToGround(entry.data, cx, cz, yaw, sampler, entry.data.y);

    // Release from actual carried world pose with real slight forward toss — gravity & collisions handle the rest!
    const releaseX = this.carriedPos.x || cx;
    const releaseY = Math.max(ground.y + entry.body.avgRadius * 0.45, this.carriedPos.y || ground.y + 0.38);
    const releaseZ = this.carriedPos.z || cz;

    entry.data.x = releaseX;
    entry.data.y = releaseY;
    entry.data.z = releaseZ;
    entry.data.yaw = this.carriedYaw;
    entry.data.pitch = this.carriedPitch;
    entry.data.roll = this.carriedRoll;

    // Zero horizontal toss when dropping onto another log/stool/obstacle so stacks stay pixel-accurate
    if (this.dropOverElevated) {
      entry.body.vx = 0;
      entry.body.vy = -0.15;
      entry.body.vz = 0;
      entry.body.rollVel = 0;
    } else {
      const carryFeel = computeLogCarryResponsiveness(entry.body.massKg);
      const tossSpeed = 0.04 + carryFeel * 0.08;
      entry.body.vx = nx * tossSpeed;
      entry.body.vy = -0.18;
      entry.body.vz = nz * tossSpeed;
      // Match exact right-hand-rule roll direction for the carried log's axis (+Z rotated by carriedYaw)
      const epDrop = segmentEndpointsWorld(entry.data);
      const axLenXZ = Math.hypot(epDrop.dirX, epDrop.dirZ) || 1;
      const sideX = epDrop.dirZ / axLenXZ;
      const sideZ = -epDrop.dirX / axLenXZ;
      const vLat = entry.body.vx * sideX + entry.body.vz * sideZ;
      entry.body.rollVel = -vLat / Math.max(0.055, entry.body.avgRadius);
    }
    entry.body.pitchVel = 0;
    entry.body.yawVel = 0;
    wakeLogBody(entry.body);

    // Wake any nearby resting logs so stacks react immediately when this log lands on them
    const wakeR = entry.body.segLen * 0.6 + 3.0;
    const wakeRSq = wakeR * wakeR;
    for (const [otherId, other] of this.entries) {
      if (otherId === this.carriedId) continue;
      const dx = other.data.x - releaseX;
      const dz = other.data.z - releaseZ;
      if (dx * dx + dz * dz <= wakeRSq) wakeLogBody(other.body);
    }

    entry.mesh.position.set(entry.data.x, entry.data.y, entry.data.z);
    entry.mesh.rotation.set(entry.data.pitch, entry.data.yaw, entry.data.roll, 'YXZ');

    this.carriedId = null;
    this.carryInit = false;
    this.dropShadowMesh.visible = false;
    return { ...entry.data };
  }

  /**
   * Finds the closest physical, carried, or procedural fallen log under the center-screen ray.
   * Returns exact surface hit, spine tangent, local radius, and cut validity.
   */
  findAimedLog(
    rayOrigin: THREE.Vector3,
    rayDir: THREE.Vector3,
    proceduralLogs: ReadonlyArray<ChoppableLogCollider>,
    maxDist = PHYSICAL_LOG_REACH_M,
  ): PhysicalLogAimResult | null {
    let best: PhysicalLogAimResult | null = null;
    let bestDist = maxDist;

    // 1) Dynamic ground physical logs (distance-gated for speed)
    for (const [id, entry] of this.entries) {
      if (id === this.carriedId) continue;
      const dSq =
        (entry.data.x - rayOrigin.x) ** 2 +
        (entry.data.y - rayOrigin.y) ** 2 +
        (entry.data.z - rayOrigin.z) ** 2;
      const maxCheckR = entry.data.lengthM * 0.65 + maxDist;
      if (dSq > maxCheckR * maxCheckR) continue;

      const hit = raycastPhysicalLog(
        rayOrigin.x,
        rayOrigin.y,
        rayOrigin.z,
        rayDir.x,
        rayDir.y,
        rayDir.z,
        entry.data,
        bestDist,
      );
      if (hit && hit.dist < bestDist) {
        bestDist = hit.dist;
        best = { source: 'dynamic', id, hit };
      }
    }

    // 2) Procedural fallen logs nearby (not yet promoted)
    for (let i = 0; i < proceduralLogs.length; i++) {
      const proc = proceduralLogs[i];
      const cx = (proc.ax + proc.bx) * 0.5;
      const cy = (proc.ay + proc.by) * 0.5;
      const cz = (proc.az + proc.bz) * 0.5;
      const dSq = (cx - rayOrigin.x) ** 2 + (cy - rayOrigin.y) ** 2 + (cz - rayOrigin.z) ** 2;
      const maxCheckR = proc.lengthM * 0.65 + maxDist;
      if (dSq > maxCheckR * maxCheckR) continue;

      const seed = Math.abs(Math.sin(proc.ax * 12.9898 + proc.az * 78.233) * 43758.5453) % 1;
      const temp = createPhysicalLogFromProcedural(
        '__probe__',
        proc.ax,
        proc.ay,
        proc.az,
        proc.bx,
        proc.by,
        proc.bz,
        proc.radius,
        proc.lengthM,
        proc.woodItem ?? 'wood_oak',
        (proc.species ?? SPECIES_BROADLEAF) as ForestSpeciesCode,
        seed,
      );
      this.tempProcLog = temp;
      const hit = raycastPhysicalLog(
        rayOrigin.x,
        rayOrigin.y,
        rayOrigin.z,
        rayDir.x,
        rayDir.y,
        rayDir.z,
        this.tempProcLog,
        bestDist,
      );
      if (hit && hit.dist < bestDist) {
        bestDist = hit.dist;
        best = { source: 'procedural', procedural: proc, hit };
      }
    }

    // 3) Currently carried log (checked cleanly so player can cut what they're holding!)
    if (this.carriedId) {
      const carried = this.entries.get(this.carriedId);
      if (carried) {
        const hit = raycastPhysicalLog(
          rayOrigin.x,
          rayOrigin.y,
          rayOrigin.z,
          rayDir.x,
          rayDir.y,
          rayDir.z,
          carried.data,
          Math.max(maxDist, 2.8),
          0.09,
        );
        // Prefer carried log when player is looking right at it
        if (hit && hit.dist < 2.6 && (!best || hit.dist <= bestDist + 0.15)) {
          best = { source: 'carried', id: this.carriedId, hit };
        }
      }
    }

    return best;
  }

  /**
   * Converts a short physical log (`<= PHYSICAL_LOG_COLLECTIBLE_LEN_M`) into collectible
   * inventory wood drops by removing the physical segment and returning its species,
   * world endpoints, and volume-scaled yield count.
   */
  harvestLog(targetId: string): HarvestedLogPiece | null {
    const entry = this.entries.get(targetId);
    if (!entry) return null;
    const segLen = computeSegmentLengthM(entry.data);
    if (!isCollectibleLogSegment(segLen)) return null;

    const ep = segmentEndpointsWorld(entry.data);
    const yieldCount = Math.max(1, computeSegmentWoodYield(entry.data));
    const snapshot = { ...entry.data };

    if (this.carriedId === targetId) {
      this.carriedId = null;
      this.carryInit = false;
    }
    this.removeEntry(targetId);
    this.wakeNear(snapshot.x, snapshot.z, ep.segLen * 0.65 + 1.5);

    return { log: snapshot, yieldCount, ep };
  }

  /**
   * Freeform-cuts an aimed dynamic or carried log at the exact cutting-guide position `hit.t01`.
   * Any resulting segment short enough (`<= PHYSICAL_LOG_COLLECTIBLE_LEN_M`) is immediately
   * returned in `harvested` so the caller spawns collectible inventory wood drops with real
   * physics instead of leaving an unusable stub behind.
   */
  cutLog(
    targetId: string,
    cutFrac01: number,
    _sampler: HeightSampler,
    cameraForward?: THREE.Vector3,
  ): {
    a: SavedPhysicalLog;
    b: SavedPhysicalLog;
    cutWorld: { x: number; y: number; z: number };
    keptInHandId: string | null;
    harvested: HarvestedLogPiece[];
  } | null {
    const entry = this.entries.get(targetId);
    if (!entry) return null;

    const wasCarried = this.carriedId === targetId;
    const parentVx = entry.body.vx;
    const parentVy = entry.body.vy;
    const parentVz = entry.body.vz;
    const parentRollVel = entry.body.rollVel;
    const idA = makeUniqueLogId('log');
    const idB = makeUniqueLogId('log');
    const split = splitPhysicalLogAt(entry.data, cutFrac01, idA, idB);
    if (!split) return null;

    // Remove & dispose parent geometry immediately
    this.removeEntry(targetId);
    this.wakeNear(entry.data.x, entry.data.z, entry.body.segLen * 0.65 + 1.5);

    const epA = segmentEndpointsWorld(split.a);
    const epB = segmentEndpointsWorld(split.b);
    const lenA = computeSegmentLengthM(split.a);
    const lenB = computeSegmentLengthM(split.b);
    const harvestA = isCollectibleLogSegment(lenA);
    const harvestB = isCollectibleLogSegment(lenB);
    const harvested: HarvestedLogPiece[] = [];
    if (harvestA) {
      harvested.push({ log: split.a, yieldCount: Math.max(1, computeSegmentWoodYield(split.a)), ep: epA });
    }
    if (harvestB) {
      harvested.push({ log: split.b, yieldCount: Math.max(1, computeSegmentWoodYield(split.b)), ep: epB });
    }

    const dirX = epA.dirX;
    const dirZ = epA.dirZ;

    if (wasCarried) {
      // If both halves are short enough to harvest, empty the player's hands cleanly
      if (harvestA && harvestB) {
        this.carriedId = null;
        this.carryInit = false;
        return {
          a: split.a,
          b: split.b,
          cutWorld: split.cutWorld,
          keptInHandId: null,
          harvested,
        };
      }

      // Otherwise keep the remaining physical half (or the longer one if both remain physical)
      const keepA = harvestB ? true : harvestA ? false : lenA >= lenB;
      const kept = keepA ? split.a : split.b;
      const keptEntry = this.addEntry(kept, false);
      this.carriedId = keptEntry.data.id;
      this.carryInit = true;
      this.carriedPos.set(kept.x, kept.y, kept.z);
      this.carriedYaw = kept.yaw;
      this.carriedPitch = kept.pitch;
      this.carriedRoll = kept.roll;

      if (!harvestA && !harvestB) {
        const dropped = keepA ? split.b : split.a;
        const sign = keepA ? 1 : -1;
        const dropEntry = this.addEntry(dropped, true);
        const pushScale = Math.min(1.6, 0.5 + 14 / Math.max(6, dropEntry.body.massKg));
        dropEntry.body.vx = dirX * sign * 0.55 * pushScale + (cameraForward ? cameraForward.x * 0.45 : 0);
        dropEntry.body.vy = 0.25;
        dropEntry.body.vz = dirZ * sign * 0.55 * pushScale + (cameraForward ? cameraForward.z * 0.45 : 0);
        dropEntry.body.rollVel = sign * 0.9;
      }

      return {
        a: split.a,
        b: split.b,
        cutWorld: split.cutWorld,
        keptInHandId: keptEntry.data.id,
        harvested,
      };
    }

    // Ground cut: spawn only non-harvested halves solidly in place with minimal recoil
    const entryA = harvestA ? null : this.addEntry(split.a, true);
    const entryB = harvestB ? null : this.addEntry(split.b, true);
    const recoil = 0.10;
    if (entryA && entryB) {
      const invSum = entryA.body.invMass + entryB.body.invMass || 1;
      const pushA = (entryA.body.invMass / invSum) * recoil;
      const pushB = (entryB.body.invMass / invSum) * recoil;

      entryA.body.vx = parentVx - dirX * pushA;
      entryA.body.vy = Math.min(parentVy, 0);
      entryA.body.vz = parentVz - dirZ * pushA;
      entryA.body.rollVel = parentRollVel;

      entryB.body.vx = parentVx + dirX * pushB;
      entryB.body.vy = Math.min(parentVy, 0);
      entryB.body.vz = parentVz + dirZ * pushB;
      entryB.body.rollVel = parentRollVel;
    } else if (entryA) {
      entryA.body.vx = parentVx - dirX * recoil * 0.3;
      entryA.body.vy = Math.min(parentVy, 0);
      entryA.body.vz = parentVz - dirZ * recoil * 0.3;
      entryA.body.rollVel = parentRollVel;
    } else if (entryB) {
      entryB.body.vx = parentVx + dirX * recoil * 0.3;
      entryB.body.vy = Math.min(parentVy, 0);
      entryB.body.vz = parentVz + dirZ * recoil * 0.3;
      entryB.body.rollVel = parentRollVel;
    }

    return {
      a: split.a,
      b: split.b,
      cutWorld: split.cutWorld,
      keptInHandId: null,
      harvested,
    };
  }

  /** Exports lightweight collision capsules for all ground physical logs (skips carried log). */
  collectNearbyColliders(px: number, pz: number, radiusM: number, out: TorchLogCollider[]): void {
    const rPad = radiusM + 6.5;
    const rSq = rPad * rPad;
    for (const [id, entry] of this.entries) {
      if (id === this.carriedId) continue;
      const dx = entry.data.x - px;
      const dz = entry.data.z - pz;
      if (dx * dx + dz * dz > rSq) continue;
      const ep = segmentEndpointsWorld(entry.data);
      out.push({
        ax: ep.ax,
        ay: ep.ay,
        az: ep.az,
        bx: ep.bx,
        by: ep.by,
        bz: ep.bz,
        radius: ep.avgRadius,
      });
    }
  }

  /**
   * Per-frame update:
   *   - Smoothly positions carried log horizontally in front of the player camera (no clipping!)
   *   - Settles dropped/cut logs gently onto terrain
   *   - Updates translucent perpendicular cutting guide at exact ray hit position
   */
  update(
    dt: number,
    camera: THREE.PerspectiveCamera,
    playerPos: THREE.Vector3,
    sampler: HeightSampler,
    activeAim: PhysicalLogAimResult | null,
    showCutGuide: boolean,
    treeObstacles?: ReadonlyArray<PhysicsCylinderObstacle>,
    waterSurfaceAt?: (wx: number, wz: number) => number | null,
    extraDropObstacles?: ReadonlyArray<PhysicsCylinderObstacle>,
    extraDropLogs?: ReadonlyArray<ChoppableLogCollider>,
  ): void {
    const step = Math.min(0.05, Math.max(0, dt));
    const heightAt = (wx: number, wz: number) => sampler.heightAt(wx, wz);

    // Track player horizontal velocity for gentle mass-weighted nudging of ground logs
    let playerVx = 0;
    let playerVz = 0;
    if (this.playerVelInit && step > 1e-4) {
      playerVx = (playerPos.x - this.lastCarryPlayerX) / step;
      playerVz = (playerPos.z - this.lastCarryPlayerZ) / step;
      if (Math.hypot(playerVx, playerVz) > 18) {
        playerVx = 0;
        playerVz = 0;
      }
    }
    this.lastCarryPlayerX = playerPos.x;
    this.lastCarryPlayerZ = playerPos.z;
    this.playerVelInit = true;

    // 1) Multi-substep real rigid-body physics for all ground logs
    const dynBodies: PhysicalLogBody[] = [];
    for (const [id, entry] of this.entries) {
      if (id === this.carriedId) continue;
      dynBodies.push(entry.body);
    }

    if (dynBodies.length > 0 && step > 0) {
      // Allow player walking into logs to gently push light logs (heavy trunks barely budge)
      if (Math.hypot(playerVx, playerVz) > 0.25) {
        for (let i = 0; i < dynBodies.length; i++) {
          const b = dynBodies[i];
          const dSq = (b.data.x - playerPos.x) ** 2 + (b.data.z - playerPos.z) ** 2;
          if (dSq > 36) continue;
          applyPlayerPushToLog(b, playerPos.x, playerPos.y, playerPos.z, playerVx, playerVz);
        }
      }

      const subDt = step / LOG_PHYSICS_SUBSTEPS;
      for (let sub = 0; sub < LOG_PHYSICS_SUBSTEPS; sub++) {
        for (let i = 0; i < dynBodies.length; i++) {
          stepPhysicalLogBody(dynBodies[i], subDt, heightAt, waterSurfaceAt);
        }

        // Damped Gauss-Seidel solver iterations + floor re-clamp prevent clipping, jumping, and underground shoving
        for (let iter = 0; iter < LOG_SOLVER_ITERS; iter++) {
          for (let i = 0; i < dynBodies.length; i++) {
            for (let j = i + 1; j < dynBodies.length; j++) {
              resolveLogLogCollision(dynBodies[i], dynBodies[j]);
            }
          }
          if (treeObstacles && treeObstacles.length > 0) {
            for (let i = 0; i < dynBodies.length; i++) {
              if (dynBodies[i].sleeping) continue;
              for (let t = 0; t < treeObstacles.length; t++) {
                resolveLogTreeCollision(dynBodies[i], treeObstacles[t]);
              }
            }
          }
          for (let i = 0; i < dynBodies.length; i++) {
            clampLogAboveTerrain(dynBodies[i], heightAt);
          }
        }
      }

      // Sync solved rigid-body poses to meshes
      for (const [id, entry] of this.entries) {
        if (id === this.carriedId) continue;
        entry.mesh.position.set(entry.data.x, entry.data.y, entry.data.z);
        entry.mesh.rotation.set(entry.data.pitch, entry.data.yaw, entry.data.roll, 'YXZ');
      }
    }

    // 2) Update carried log pose smoothly in front of camera (adjustable distance + universal drop shadow!)
    if (this.carriedId) {
      const carried = this.entries.get(this.carriedId);
      if (!carried) {
        this.carriedId = null;
        this.carryInit = false;
        this.dropShadowMesh.visible = false;
      } else {
        const movedXZ = Math.hypot(playerPos.x - this.lastPlayerX, playerPos.z - this.lastPlayerZ);
        if (movedXZ > 0.002 && movedXZ < 2.0) {
          this.carryBobPhase += movedXZ * 2.8;
        }
        this.lastPlayerX = playerPos.x;
        this.lastPlayerZ = playerPos.z;

        camera.getWorldPosition(_camPos);
        camera.getWorldDirection(_camFwd);
        _camFwdFlat.set(_camFwd.x, 0, _camFwd.z);
        if (_camFwdFlat.lengthSq() > 1e-6) _camFwdFlat.normalize();
        else _camFwdFlat.set(0, 0, -1);
        _camRight.crossVectors(_camFwdFlat, THREE.Object3D.DEFAULT_UP).normalize();

        const avgR = Math.max(carried.data.baseRadiusM, carried.data.tipRadiusM);
        const segLen = computeSegmentLengthM(carried.data);
        const carryResp = computeLogCarryResponsiveness(carried.body.massKg);
        const bobScale = 0.72 + (1 - carryResp) * 0.75;

        // Default carry distance scales generously with log length & thickness so it never covers the screen,
        // and the mouse wheel shifts it closer/farther cleanly.
        const baseCarryDist =
          PHYSICAL_LOG_CARRY_DIST_M + 0.72 + Math.min(2.15, avgR * 1.45 + Math.max(0, segLen - 1.2) * 0.34);
        const carryDist = Math.max(
          CARRY_DIST_MIN_M,
          Math.min(CARRY_DIST_MAX_M, baseCarryDist + this.carryDistOffset),
        );
        const bobY = Math.sin(this.carryBobPhase) * 0.022 * bobScale;
        const bobX = Math.cos(this.carryBobPhase * 0.5) * 0.016 * bobScale;

        const targetX = _camPos.x + _camFwdFlat.x * carryDist + _camRight.x * bobX;
        const targetZ = _camPos.z + _camFwdFlat.z * carryDist + _camRight.z * bobX;
        const groundY = sampler.heightAt(targetX, targetZ) ?? playerPos.y;
        const weightDroop = (1 - carryResp) * 0.14;
        const desiredY = _camPos.y - 0.36 - Math.min(0.14, avgR * 0.25) - weightDroop + bobY;
        const targetY = Math.max(groundY + avgR + 0.16, desiredY);

        // Hold log horizontally across the front of the player (+ optional R-key rotation offset)
        const targetYaw = Math.atan2(_camFwdFlat.x, _camFwdFlat.z) + Math.PI * 0.5 + this.carryYawOffset;
        const targetPitch = 0.0;
        const targetRoll = 0.0;

        if (!this.carryInit) {
          this.carriedPos.set(targetX, targetY, targetZ);
          this.carriedYaw = targetYaw;
          this.carriedPitch = targetPitch;
          this.carriedRoll = targetRoll;
          this.carryInit = true;
        } else {
          // Real weight feel: light 40 cm logs respond crisply, massive 4 m trunks carry with heavy inertia!
          const followRate = 7.0 + carryResp * 13.0;
          const blend = 1 - Math.exp(-followRate * step);
          this.carriedPos.x += (targetX - this.carriedPos.x) * blend;
          this.carriedPos.y += (targetY - this.carriedPos.y) * blend;
          this.carriedPos.z += (targetZ - this.carriedPos.z) * blend;
          let dyaw = targetYaw - this.carriedYaw;
          while (dyaw > Math.PI) dyaw -= Math.PI * 2;
          while (dyaw < -Math.PI) dyaw += Math.PI * 2;
          this.carriedYaw += dyaw * blend;
          this.carriedPitch += (targetPitch - this.carriedPitch) * blend;
          this.carriedRoll += (targetRoll - this.carriedRoll) * blend;
        }

        carried.data.x = this.carriedPos.x;
        carried.data.y = this.carriedPos.y;
        carried.data.z = this.carriedPos.z;
        carried.data.yaw = this.carriedYaw;
        carried.data.pitch = this.carriedPitch;
        carried.data.roll = this.carriedRoll;

        carried.mesh.position.copy(this.carriedPos);
        _euler.set(this.carriedPitch, this.carriedYaw, this.carriedRoll, 'YXZ');
        carried.mesh.quaternion.setFromEuler(_euler);

        // Project universal drop shadow ribbon directly underneath onto ANY surface (ground, logs, stools, rocks, campfires, water)
        this.dropLogSurfacesScratch.length = 0;
        for (let i = 0; i < dynBodies.length; i++) {
          const ep = segmentEndpointsWorld(dynBodies[i].data);
          this.dropLogSurfacesScratch.push({
            ax: ep.ax,
            ay: ep.ay,
            az: ep.az,
            bx: ep.bx,
            by: ep.by,
            bz: ep.bz,
            radius: ep.avgRadius,
          });
        }
        if (extraDropLogs) {
          for (let i = 0; i < extraDropLogs.length; i++) {
            const pl = extraDropLogs[i];
            this.dropLogSurfacesScratch.push({
              ax: pl.ax,
              ay: pl.ay,
              az: pl.az,
              bx: pl.bx,
              by: pl.by,
              bz: pl.bz,
              radius: pl.radius,
            });
          }
        }
        this.dropObstaclesScratch.length = 0;
        if (treeObstacles) {
          for (let i = 0; i < treeObstacles.length; i++) {
            this.dropObstaclesScratch.push(treeObstacles[i]);
          }
        }
        if (extraDropObstacles) {
          for (let i = 0; i < extraDropObstacles.length; i++) {
            this.dropObstaclesScratch.push(extraDropObstacles[i]);
          }
        }

        const epCarried = segmentEndpointsWorld(carried.data);
        const axXZ = Math.hypot(epCarried.dirX, epCarried.dirZ) || 1;
        const sideX = epCarried.dirZ / axXZ;
        const sideZ = -epCarried.dirX / axXZ;
        const posAttr = this.dropShadowGeo.attributes.position as THREE.BufferAttribute;
        let totalDrop = 0;
        let waterHits = 0;

        for (let i = 0; i < DROP_SHADOW_STATIONS; i++) {
          const t = i / (DROP_SHADOW_STATIONS - 1);
          const u = carried.data.u0 + (carried.data.u1 - carried.data.u0) * t;
          const sp = sampleTrunkSpine(carried.data, u);
          const rel = rotateLocalYXZ(sp.x, sp.y, sp.z, carried.data.pitch, carried.data.yaw, carried.data.roll);
          const cx = carried.data.x + rel.x;
          const cy = carried.data.y + rel.y;
          const cz = carried.data.z + rel.z;
          const halfW = sp.radius * 1.18;

          const maxSurfaceY = cy - sp.radius * 0.25;
          const hL = projectPointOntoDropSurface(
            cx - sideX * halfW,
            cz - sideZ * halfW,
            maxSurfaceY,
            heightAt,
            waterSurfaceAt,
            this.dropObstaclesScratch,
            this.dropLogSurfacesScratch,
          );
          const hC = projectPointOntoDropSurface(
            cx,
            cz,
            maxSurfaceY,
            heightAt,
            waterSurfaceAt,
            this.dropObstaclesScratch,
            this.dropLogSurfacesScratch,
          );
          const hR = projectPointOntoDropSurface(
            cx + sideX * halfW,
            cz + sideZ * halfW,
            maxSurfaceY,
            heightAt,
            waterSurfaceAt,
            this.dropObstaclesScratch,
            this.dropLogSurfacesScratch,
          );

          const lift = 0.032;
          const yL = Math.max(hL.y, hC.y - 0.14) + lift;
          const yR = Math.max(hR.y, hC.y - 0.14) + lift;
          const baseIdx = i * 2;
          posAttr.setXYZ(baseIdx, cx - sideX * halfW, yL, cz - sideZ * halfW);
          posAttr.setXYZ(baseIdx + 1, cx + sideX * halfW, yR, cz + sideZ * halfW);

          totalDrop += Math.max(0, cy - sp.radius - hC.y);
          if (hC.isWater) waterHits++;
        }

        posAttr.needsUpdate = true;
        this.dropShadowGeo.computeBoundingSphere();
        // Track whether the carried log sits above another log/stool/obstacle for zero-toss vertical stacking
        const centerGroundY = sampler.heightAt(carried.data.x, carried.data.z) ?? -1e6;
        const midDropHit = projectPointOntoDropSurface(
          carried.data.x,
          carried.data.z,
          carried.data.y - epCarried.avgRadius * 0.2,
          heightAt,
          waterSurfaceAt,
          this.dropObstaclesScratch,
          this.dropLogSurfacesScratch,
        );
        this.dropOverElevated = !midDropHit.isWater && midDropHit.y > centerGroundY + 0.06;
        const avgDrop = totalDrop / DROP_SHADOW_STATIONS;
        const heightFade = Math.max(0.32, Math.min(0.84, 0.84 - avgDrop * 0.14));
        this.dropShadowMat.opacity = heightFade;
        this.dropShadowMat.color.setHex(waterHits >= DROP_SHADOW_STATIONS * 0.5 ? 0xb5dcff : 0xffffff);
        this.dropShadowMesh.visible = true;
      }
    } else {
      this.dropShadowMesh.visible = false;
      this.dropOverElevated = false;
    }

    // 3) Update translucent perpendicular cutting guide at exact ray intersection point
    if (showCutGuide && activeAim) {
      const hit = activeAim.hit;
      this.cutGuideGroup.position.set(hit.spineX, hit.spineY, hit.spineZ);
      _tangent.set(hit.tangentX, hit.tangentY, hit.tangentZ).normalize();
      this.cutGuideGroup.quaternion.setFromUnitVectors(_upZ, _tangent);
      const guideRadius = Math.max(0.09, hit.localRadius * 1.18);
      this.cutGuideGroup.scale.set(guideRadius, guideRadius, 1);

      if (hit.canCut) {
        this.cutGuideDiscMat.color.setHex(0xffd27d);
        this.cutGuideDiscMat.opacity = 0.22;
        this.cutGuideRingMat.color.setHex(0xffe6a8);
        this.cutGuideRingMat.opacity = 0.82;
      } else if (hit.canHarvest) {
        this.cutGuideDiscMat.color.setHex(0xa8e070);
        this.cutGuideDiscMat.opacity = 0.24;
        this.cutGuideRingMat.color.setHex(0xd2f5a0);
        this.cutGuideRingMat.opacity = 0.86;
      } else {
        this.cutGuideDiscMat.color.setHex(0xc96452);
        this.cutGuideDiscMat.opacity = 0.14;
        this.cutGuideRingMat.color.setHex(0xde7a66);
        this.cutGuideRingMat.opacity = 0.55;
      }
      this.cutGuideGroup.visible = true;
    } else {
      this.cutGuideGroup.visible = false;
    }
  }

  /**
   * Returns a safe snapshot of all physical logs for IndexedDB / .psxmap persistence.
   * If a log is currently being carried, serializes it safely resting in front of the player
   * so it is never lost or saved floating in mid-air.
   */
  getRecordsForSave(
    playerPos: THREE.Vector3,
    camForward: THREE.Vector3,
    sampler: HeightSampler,
  ): SavedPhysicalLog[] {
    const out: SavedPhysicalLog[] = [];
    for (const [id, entry] of this.entries) {
      if (id === this.carriedId) {
        const fwdLen = Math.hypot(camForward.x, camForward.z) || 1;
        const nx = camForward.x / fwdLen;
        const nz = camForward.z / fwdLen;
        const cx = playerPos.x + nx * 1.65;
        const cz = playerPos.z + nz * 1.65;
        const yaw = Math.atan2(nx, nz) + Math.PI * 0.5;
        const ground = this.fitLogToGround(entry.data, cx, cz, yaw, sampler, playerPos.y);
        out.push({
          ...entry.data,
          x: cx,
          y: ground.y,
          z: cz,
          yaw,
          pitch: ground.pitch,
        });
      } else {
        out.push({ ...entry.data });
      }
    }
    return out;
  }

  /** Wakes resting physical logs near `(x, z)` so newly placed obstacles (e.g. log stools) resolve collisions cleanly. */
  wakeNear(x: number, z: number, radiusM = 3.5): void {
    const r = Math.max(0.5, radiusM);
    for (const [id, entry] of this.entries) {
      if (id === this.carriedId) continue;
      const reach = r + entry.body.segLen * 0.55;
      const dx = entry.data.x - x;
      const dz = entry.data.z - z;
      if (dx * dx + dz * dz <= reach * reach) {
        wakeLogBody(entry.body);
      }
    }
  }

  /** Utility helper for world-space point checks in tests/callers. */
  getEndpointWorld(id: string): ReturnType<typeof segmentEndpointsWorld> | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    return segmentEndpointsWorld(entry.data);
  }

  /** Re-exports rotation helper so callers stay in sync with mesh transforms. */
  static rotateLocalPoint(log: SavedPhysicalLog, lx: number, ly: number, lz: number) {
    return rotateLocalYXZ(lx, ly, lz, log.pitch, log.yaw, log.roll);
  }
}
