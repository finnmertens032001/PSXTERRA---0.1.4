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
  createPhysicalLogFromProcedural,
  deriveLogDimensionsFromTree,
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
  type SavedPhysicalLog,
} from './physicalLogState';
import type { TorchLogCollider } from './torchPlacement';
import type { FallenTreeTrunkEvent } from './woodChopping';
import type { ChoppableLogCollider } from './woodChoppingState';
import type { WoodTextureLibrary } from './woodTextures';

interface PhysicalLogEntry {
  data: SavedPhysicalLog;
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  /** Lightweight settling vertical velocity (m/s). */
  vy: number;
  /** True while gently settling down onto terrain after a drop or cut. */
  settling: boolean;
  /** Target resting world center Y computed from terrain slope fit. */
  targetY: number;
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

  private carriedId: string | null = null;
  private carryBobPhase = 0;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private carryInit = false;

  // Current smooth carried pose
  private readonly carriedPos = new THREE.Vector3();
  private carriedYaw = 0;
  private carriedPitch = 0;
  private carriedRoll = 0;

  // Scratch saved log used when raycasting procedural forest logs before promotion
  private tempProcLog: SavedPhysicalLog | null = null;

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

  private getMaterialsFor(woodItem: SavedPhysicalLog['woodItem']): THREE.Material[] {
    const e = this.woodLib.entries[woodItem];
    return [e.materials[0], e.materials[1]];
  }

  private addEntry(data: SavedPhysicalLog, settling = false, targetY?: number): PhysicalLogEntry {
    // Enforce hard cap by retiring the oldest non-carried log if full
    if (this.entries.size >= PHYSICAL_LOG_MAX_COUNT) {
      for (const [oldId] of this.entries) {
        if (oldId !== this.carriedId) {
          this.removeEntry(oldId);
          break;
        }
      }
    }

    const geo = buildNaturalLogGeometry(data);
    const mesh = new THREE.Mesh(geo, this.getMaterialsFor(data.woodItem));
    mesh.position.set(data.x, data.y, data.z);
    mesh.rotation.set(data.pitch, data.yaw, data.roll, 'YXZ');
    mesh.name = `physical-log-${data.id}`;
    this.group.add(mesh);

    const entry: PhysicalLogEntry = {
      data: { ...data },
      mesh,
      geo,
      vy: 0,
      settling,
      targetY: targetY ?? data.y,
    };
    this.entries.set(data.id, entry);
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
      this.addEntry(clean[i], false, clean[i].y);
    }
  }

  clear(): void {
    this.carriedId = null;
    this.carryInit = false;
    this.cutGuideGroup.visible = false;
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
      y: fitted ? fitted.cy + 0.12 : event.ay + dims.baseRadiusM + 0.12,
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

    const restY = fitted ? fitted.cy : event.ay + dims.baseRadiusM * 0.84;
    this.addEntry(data, true, restY);
    return data;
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
    this.addEntry(data, false, ground.y);
    return data;
  }

  /** Picks up a dynamic physical log by ID and attaches it into the player's hands. */
  pickUp(id: string): boolean {
    if (this.carriedId !== null) return false;
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.carriedId = id;
    entry.settling = false;
    entry.vy = 0;
    this.carryInit = false;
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

    entry.data.x = cx;
    entry.data.z = cz;
    entry.data.yaw = yaw;
    entry.data.pitch = ground.pitch;
    // Start slightly raised so it settles softly with believable weight
    entry.data.y = Math.max(ground.y + 0.14, entry.data.y - 0.1);
    entry.targetY = ground.y;
    entry.vy = -0.3;
    entry.settling = true;

    entry.mesh.position.set(entry.data.x, entry.data.y, entry.data.z);
    entry.mesh.rotation.set(entry.data.pitch, entry.data.yaw, entry.data.roll, 'YXZ');

    this.carriedId = null;
    this.carryInit = false;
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
   * Freeform-cuts an aimed dynamic or carried log at the exact cutting-guide position `hit.t01`.
   * Returns `{ a, b, cutWorld, keptInHandId }` so caller can spawn splinters and persist!
   */
  cutLog(
    targetId: string,
    cutFrac01: number,
    sampler: HeightSampler,
    cameraForward?: THREE.Vector3,
  ): {
    a: SavedPhysicalLog;
    b: SavedPhysicalLog;
    cutWorld: { x: number; y: number; z: number };
    keptInHandId: string | null;
  } | null {
    const entry = this.entries.get(targetId);
    if (!entry) return null;

    const wasCarried = this.carriedId === targetId;
    const idA = makeUniqueLogId('log');
    const idB = makeUniqueLogId('log');
    const split = splitPhysicalLogAt(entry.data, cutFrac01, idA, idB);
    if (!split) return null;

    // Remove & dispose parent geometry immediately
    this.removeEntry(targetId);

    if (wasCarried) {
      // Keep the larger half in the player's hands; drop the other half gently onto the ground!
      const lenA = computeSegmentLengthM(split.a);
      const lenB = computeSegmentLengthM(split.b);
      const keepA = lenA >= lenB;
      const kept = keepA ? split.a : split.b;
      const dropped = keepA ? split.b : split.a;

      const keptEntry = this.addEntry(kept, false, kept.y);
      this.carriedId = keptEntry.data.id;
      this.carryInit = true;
      this.carriedPos.set(kept.x, kept.y, kept.z);
      this.carriedYaw = kept.yaw;
      this.carriedPitch = kept.pitch;
      this.carriedRoll = kept.roll;

      // Gently nudge dropped segment outward away from kept half and settle to ground
      const ground = this.fitLogToGround(dropped, dropped.x, dropped.z, dropped.yaw, sampler, dropped.y);
      const nudgeX = cameraForward ? cameraForward.x * 0.22 : 0;
      const nudgeZ = cameraForward ? cameraForward.z * 0.22 : 0;
      dropped.x += nudgeX;
      dropped.z += nudgeZ;
      const fittedDropped = this.fitLogToGround(dropped, dropped.x, dropped.z, dropped.yaw, sampler, dropped.y);
      dropped.pitch = fittedDropped.pitch;
      const dropEntry = this.addEntry(dropped, true, Math.min(ground.y, fittedDropped.y));
      dropEntry.vy = -0.35;

      return {
        a: split.a,
        b: split.b,
        cutWorld: split.cutWorld,
        keptInHandId: keptEntry.data.id,
      };
    }

    // Ground cut: both halves stay right where they were sliced and settle softly onto terrain
    const groundA = this.fitLogToGround(split.a, split.a.x, split.a.z, split.a.yaw, sampler, split.a.y);
    const groundB = this.fitLogToGround(split.b, split.b.x, split.b.z, split.b.yaw, sampler, split.b.y);
    const entryA = this.addEntry(split.a, true, groundA.y);
    const entryB = this.addEntry(split.b, true, groundB.y);
    entryA.data.pitch = groundA.pitch;
    entryB.data.pitch = groundB.pitch;
    entryA.vy = -0.2;
    entryB.vy = -0.2;

    return {
      a: split.a,
      b: split.b,
      cutWorld: split.cutWorld,
      keptInHandId: null,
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
  ): void {
    const step = Math.min(0.05, Math.max(0, dt));

    // 1) Update settling logs on the ground
    for (const [id, entry] of this.entries) {
      if (id === this.carriedId || !entry.settling) continue;
      entry.vy -= 14.0 * step;
      entry.data.y += entry.vy * step;
      if (entry.data.y <= entry.targetY) {
        entry.data.y = entry.targetY;
        entry.vy = 0;
        entry.settling = false;
      }
      entry.mesh.position.set(entry.data.x, entry.data.y, entry.data.z);
      entry.mesh.rotation.set(entry.data.pitch, entry.data.yaw, entry.data.roll, 'YXZ');
    }

    // 2) Update carried log pose smoothly in front of camera
    if (this.carriedId) {
      const carried = this.entries.get(this.carriedId);
      if (!carried) {
        this.carriedId = null;
        this.carryInit = false;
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
        // Scale carry distance gently for thicker logs so nothing clips into the camera near plane
        const carryDist = PHYSICAL_LOG_CARRY_DIST_M + Math.min(0.65, avgR * 0.95 + Math.max(0, segLen - 2.0) * 0.08);
        const bobY = Math.sin(this.carryBobPhase) * 0.025;
        const bobX = Math.cos(this.carryBobPhase * 0.5) * 0.018;

        const targetX = _camPos.x + _camFwdFlat.x * carryDist + _camRight.x * bobX;
        const targetZ = _camPos.z + _camFwdFlat.z * carryDist + _camRight.z * bobX;
        const groundY = sampler.heightAt(targetX, targetZ) ?? playerPos.y;
        const desiredY = _camPos.y - 0.34 - Math.min(0.14, avgR * 0.25) + bobY;
        const targetY = Math.max(groundY + avgR + 0.08, desiredY);

        // Hold log horizontally across the front of the player
        const targetYaw = Math.atan2(_camFwdFlat.x, _camFwdFlat.z) + Math.PI * 0.5;
        const targetPitch = 0.0;
        const targetRoll = 0.06;

        if (!this.carryInit) {
          this.carriedPos.set(targetX, targetY, targetZ);
          this.carriedYaw = targetYaw;
          this.carriedPitch = targetPitch;
          this.carriedRoll = targetRoll;
          this.carryInit = true;
        } else {
          const blend = 1 - Math.exp(-16.0 * step);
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
      }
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
        out.push({
          ...entry.data,
          y: entry.settling ? entry.targetY : entry.data.y,
        });
      }
    }
    return out;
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
