/**
 * Placed Wood Log Stools Manager:
 * - Authentic low-poly PS1 wide log seats (no plank tops):
 *   0) Classic stout wide barked round log stool
 *   1) Wide flared root-buttress stump stool (with asymmetric ground roots)
 *   2) Chunky weathered tapered stub
 *   3) Broad low knotted stump seat
 *   4) Taller wide split-side log stool (chipped flat side bevel)
 * - Uses PSXterra's existing crisp 32x32 NearestFilter wood bark and growth-ring cap textures
 *   with subtle per-stool scale, lean, yaw, and brightness tint variation so no two seats look identical.
 * - Terrain-following translucent valid/invalid placement preview with R-key rotation.
 * - Clean collision export, seat pose lookup, break removal, clear(), and dispose().
 */

import * as THREE from 'three';
import { hash2D } from '../core/noise';
import type { TrunkCircle } from '../player/collision';
import type { SavedLogStool } from '../terrain/mapTypes';
import {
  evaluateLogStoolPlacement,
  LOG_STOOL_EYE_ABOVE_SEAT_M,
  LOG_STOOL_REACH_M,
  LOG_STOOL_VARIANT_COUNT,
  raycastPlacedLogStool,
  resolveLogStoolVariation,
  stepLogStoolRotation,
  type LogStoolPlacementEval,
} from './logStoolState';
import type { PhysicsCylinderObstacle } from './physicsState';
import type { RaycastWorldQuery } from './torchPlacement';
import type { WoodTextureLibrary } from './woodTextures';
import { WOOD_ITEM_IDS, type WoodItemId } from './woodTypes';

const _worldUp = new THREE.Vector3(0, 1, 0);
const _targetUp = new THREE.Vector3();
const _slopeQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _leanQuat = new THREE.Quaternion();
const _leanEuler = new THREE.Euler();

const SHADE_MULTS = [1.0, 0.90, 1.07] as const;

function buildTrunkGeo(variant: number): THREE.BufferGeometry {
  if (variant === 0) {
    // Classic stout wide 8-sided round log stool with gentle oval irregularity
    const geo = new THREE.CylinderGeometry(0.252, 0.272, 0.505, 8, 2, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      const y = pos.getY(i);
      let z = pos.getZ(i);
      const ang = Math.atan2(z, x);
      const t = y / 0.505 + 0.5;
      const wobble = 0.95 + Math.sin(ang * 2 + 0.6) * 0.08 + Math.cos(ang * 3 - 0.8) * 0.04;
      x *= wobble * 1.07;
      z *= wobble * 0.94;
      const waist = 1.0 - Math.sin(t * Math.PI) * 0.04;
      x *= waist;
      z *= waist;
      pos.setXYZ(i, x, y + 0.1975, z); // bottom at -0.055, top at +0.450
    }
    geo.computeVertexNormals();
    return geo;
  }

  if (variant === 1) {
    // Wide flared root-buttress stump stool
    const geo = new THREE.CylinderGeometry(0.246, 0.292, 0.525, 9, 3, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      const y = pos.getY(i);
      let z = pos.getZ(i);
      const ang = Math.atan2(z, x);
      const t = Math.max(0, Math.min(1, y / 0.525 + 0.5)); // 0 bottom, 1 top
      const rootEnv = Math.pow(1 - t, 1.9);
      const lobeA = Math.pow(Math.max(0, Math.cos(ang - 0.45)), 3.2) * 0.165 * rootEnv;
      const lobeB = Math.pow(Math.max(0, Math.cos(ang + 2.25)), 3.0) * 0.115 * rootEnv;
      const rough = 0.95 + hash2D(Math.round(ang * 3), Math.round(t * 4), 211) * 0.07;
      const r = Math.hypot(x, z);
      if (r > 0.005) {
        const nextR = r * rough + lobeA + lobeB;
        x = (x / r) * nextR;
        z = (z / r) * nextR;
      }
      pos.setXYZ(i, x, y + 0.2075, z); // bottom at -0.055, top at +0.470
    }
    geo.computeVertexNormals();
    return geo;
  }

  if (variant === 2) {
    // Chunky wide weathered tapered stub with subtle crook & slightly uneven top rim
    const geo = new THREE.CylinderGeometry(0.240, 0.274, 0.485, 7, 2, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const ang = Math.atan2(z, x);
      const t = Math.max(0, Math.min(1, y / 0.485 + 0.5));
      const warp = 0.92 + Math.sin(ang * 2 + 1.9) * 0.10;
      x = x * warp + Math.sin(t * Math.PI) * 0.020;
      z = z * warp * 0.96 - Math.sin(t * Math.PI) * 0.014;
      if (t > 0.92) {
        y += Math.sin(ang + 0.4) * 0.009;
      }
      pos.setXYZ(i, x, y + 0.1875, z); // bottom at -0.055, top at +0.430
    }
    geo.computeVertexNormals();
    return geo;
  }

  if (variant === 3) {
    // Broad low knotted log seat (natural solid wood — replaces plank-topped stool)
    const geo = new THREE.CylinderGeometry(0.268, 0.288, 0.465, 9, 2, false);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      const y = pos.getY(i);
      let z = pos.getZ(i);
      const ang = Math.atan2(z, x);
      const t = Math.max(0, Math.min(1, y / 0.465 + 0.5));
      const knot = Math.pow(Math.max(0, Math.cos(ang + 1.15)), 4.0) * 0.052 * Math.sin(t * Math.PI);
      const wobble = 0.96 + Math.sin(ang * 3 - 0.5) * 0.05 + Math.cos(ang * 2 + 0.9) * 0.04;
      const r = Math.hypot(x, z);
      if (r > 0.005) {
        const nextR = r * wobble + knot;
        x = (x / r) * nextR * 1.04;
        z = (z / r) * nextR * 0.95;
      }
      pos.setXYZ(i, x, y + 0.1775, z); // bottom at -0.055, top at +0.410
    }
    geo.computeVertexNormals();
    return geo;
  }

  // Variant 4: Taller wide split-side log stool with one flat stripped bark face
  const geo = new THREE.CylinderGeometry(0.228, 0.252, 0.555, 8, 2, false);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    const y = pos.getY(i);
    let z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    if (x > 0.148) x = 0.148 + (x - 0.148) * 0.32;
    const rough = 0.96 + Math.cos(ang * 3 + 0.7) * 0.05;
    pos.setXYZ(i, x * rough, y + 0.2225, z * rough); // bottom at -0.055, top at +0.500
  }
  geo.computeVertexNormals();
  return geo;
}

interface PlacedStoolEntry {
  record: SavedLogStool;
  root: THREE.Group;
  trunkMesh: THREE.Mesh;
  colliderRadiusM: number;
  seatHeightM: number;
}

export interface LogStoolAimEvaluation {
  aimedStoolId: string | null;
  placement: LogStoolPlacementEval | null;
}

export interface LogStoolSeatPose {
  id: string;
  x: number;
  y: number;
  z: number;
  eyeY: number;
  radiusM: number;
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export class PlacedLogStoolManager {
  private readonly group = new THREE.Group();
  private readonly variantGeos: THREE.BufferGeometry[] = [];
  private readonly matsByWood = new Map<
    WoodItemId,
    Array<{
      bark: THREE.MeshLambertMaterial;
      cap: THREE.MeshLambertMaterial;
      trunkSet: [THREE.MeshLambertMaterial, THREE.MeshLambertMaterial, THREE.MeshLambertMaterial];
    }>
  >();
  private readonly previewValidMat: THREE.MeshBasicMaterial;
  private readonly previewInvalidMat: THREE.MeshBasicMaterial;
  private readonly previewRoot = new THREE.Group();
  private readonly previewTrunk: THREE.Mesh;
  private readonly stools = new Map<string, PlacedStoolEntry>();
  private readonly recordsScratch: SavedLogStool[] = [];
  private nextSeq = 1;
  private previewYawOffset = 0;
  private nextPreviewVariant = 0;
  private nextPreviewSeed = 0.37;

  constructor(scene: THREE.Scene, woodLib: WoodTextureLibrary) {
    this.group.name = 'placed-log-stools';
    this.previewRoot.name = 'log-stool-placement-preview';
    this.previewRoot.visible = false;

    for (let v = 0; v < LOG_STOOL_VARIANT_COUNT; v++) {
      this.variantGeos.push(buildTrunkGeo(v));
    }

    for (const wid of WOOD_ITEM_IDS) {
      const entry = woodLib.entries[wid];
      const shades: Array<{
        bark: THREE.MeshLambertMaterial;
        cap: THREE.MeshLambertMaterial;
        trunkSet: [THREE.MeshLambertMaterial, THREE.MeshLambertMaterial, THREE.MeshLambertMaterial];
      }> = [];
      for (const mult of SHADE_MULTS) {
        const tint = new THREE.Color(mult, mult * (mult > 1 ? 0.98 : 1.0), mult * (mult < 1 ? 0.95 : 1.0));
        const bark = new THREE.MeshLambertMaterial({ map: entry.barkTex, color: tint, flatShading: true });
        const cap = new THREE.MeshLambertMaterial({ map: entry.endCapTex, color: tint, flatShading: true });
        shades.push({ bark, cap, trunkSet: [bark, cap, cap] });
      }
      this.matsByWood.set(wid, shades);
    }

    this.previewValidMat = new THREE.MeshBasicMaterial({
      color: 0x76d67a,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.previewInvalidMat = new THREE.MeshBasicMaterial({
      color: 0xd95f52,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });

    this.previewTrunk = new THREE.Mesh(this.variantGeos[0], this.previewValidMat);
    this.previewRoot.add(this.previewTrunk);

    scene.add(this.group);
    scene.add(this.previewRoot);
    this.rollNextPreview();
  }

  private rollNextPreview(): void {
    this.nextPreviewVariant = (this.nextPreviewVariant + 1 + Math.floor(Math.random() * 2)) % LOG_STOOL_VARIANT_COUNT;
    this.nextPreviewSeed = Math.random() * 999;
  }

  private applyPose(
    target: THREE.Group,
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    yawOffset: number,
    leanX: number,
    leanZ: number,
    scaleXZ: number,
    scaleY: number,
  ): void {
    target.position.set(x, y, z);
    _targetUp.set(nx, ny, nz).normalize();
    _slopeQuat.setFromUnitVectors(_worldUp, _targetUp);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(_slopeQuat.w)));
    if (angle > 0.24) {
      _slopeQuat.slerp(new THREE.Quaternion(), 1 - 0.24 / angle);
    }
    _yawQuat.setFromAxisAngle(_worldUp, yawOffset);
    _leanEuler.set(leanX, 0, leanZ);
    _leanQuat.setFromEuler(_leanEuler);
    target.quaternion.copy(_slopeQuat).multiply(_yawQuat).multiply(_leanQuat);
    target.scale.set(scaleXZ, scaleY, scaleXZ);
  }

  private createEntry(record: SavedLogStool): PlacedStoolEntry {
    const spec = resolveLogStoolVariation(record.variant, record.seed);
    const geo = this.variantGeos[spec.variant];
    const matSet = this.matsByWood.get(record.woodItem)?.[spec.shadeIdx] ?? this.matsByWood.get('wood_oak')![0];

    const root = new THREE.Group();
    const trunkMesh = new THREE.Mesh(geo, matSet.trunkSet);
    trunkMesh.castShadow = false;
    trunkMesh.receiveShadow = true;
    root.add(trunkMesh);

    this.applyPose(
      root,
      record.x,
      record.y,
      record.z,
      record.nx,
      record.ny,
      record.nz,
      record.yawOffset,
      spec.leanX,
      spec.leanZ,
      spec.scaleXZ,
      spec.scaleY,
    );
    this.group.add(root);

    return {
      record: { ...record },
      root,
      trunkMesh,
      colliderRadiusM: spec.colliderRadiusM,
      seatHeightM: spec.seatHeightM,
    };
  }

  rotatePreviewStep(): number {
    this.previewYawOffset = stepLogStoolRotation(this.previewYawOffset, 1);
    return this.previewYawOffset;
  }

  hidePreview(): void {
    this.previewRoot.visible = false;
  }

  getCount(): number {
    return this.stools.size;
  }

  getRecordById(id: string): SavedLogStool | null {
    const entry = this.stools.get(id);
    return entry ? { ...entry.record } : null;
  }

  getRecords(): SavedLogStool[] {
    const out: SavedLogStool[] = [];
    for (const entry of this.stools.values()) {
      out.push({ ...entry.record });
    }
    return out;
  }

  getSeatPose(id: string): LogStoolSeatPose | null {
    const entry = this.stools.get(id);
    if (!entry) return null;
    const r = entry.record;
    return {
      id: r.id,
      x: r.x,
      y: r.y,
      z: r.z,
      eyeY: r.y + entry.seatHeightM + LOG_STOOL_EYE_ABOVE_SEAT_M,
      radiusM: entry.colliderRadiusM,
    };
  }

  collectColliders(px: number, pz: number, radiusM: number, out: TrunkCircle[], ignoreId: string | null = null): void {
    if (this.stools.size === 0) return;
    const limSq = (radiusM + 0.7) * (radiusM + 0.7);
    for (const entry of this.stools.values()) {
      if (ignoreId && entry.record.id === ignoreId) continue;
      const dx = entry.record.x - px;
      const dz = entry.record.z - pz;
      if (dx * dx + dz * dz > limSq) continue;
      out.push({ x: entry.record.x, z: entry.record.z, radius: entry.colliderRadiusM });
    }
  }

  /** Exports tight cylinder obstacles so physical logs & dropped items rest cleanly against/on stools without clipping or gaps. */
  collectPhysicsObstacles(px: number, pz: number, radiusM: number, out: PhysicsCylinderObstacle[]): void {
    if (this.stools.size === 0) return;
    const limSq = (radiusM + 0.7) * (radiusM + 0.7);
    for (const entry of this.stools.values()) {
      const r = entry.record;
      const dx = r.x - px;
      const dz = r.z - pz;
      if (dx * dx + dz * dz > limSq) continue;
      out.push({
        x: r.x,
        baseY: r.y,
        z: r.z,
        radius: entry.colliderRadiusM * 0.96,
        height: entry.seatHeightM,
      });
    }
  }

  placeFromEval(ev: LogStoolPlacementEval, woodItem: WoodItemId): SavedLogStool {
    const id = `ls_${this.nextSeq++}`;
    const record: SavedLogStool = {
      id,
      x: ev.x,
      y: ev.y,
      z: ev.z,
      nx: ev.nx,
      ny: ev.ny,
      nz: ev.nz,
      yawOffset: this.previewYawOffset + (hashSeed(id) - 0.5) * 0.25,
      woodItem,
      variant: this.nextPreviewVariant,
      seed: this.nextPreviewSeed,
    };
    this.stools.set(id, this.createEntry(record));
    this.rollNextPreview();
    return { ...record };
  }

  breakLogStool(id: string): SavedLogStool | null {
    const entry = this.stools.get(id);
    if (!entry) return null;
    const snap = { ...entry.record };
    this.stools.delete(id);
    entry.root.parent?.remove(entry.root);
    return snap;
  }

  clear(): void {
    for (const entry of this.stools.values()) {
      entry.root.parent?.remove(entry.root);
    }
    this.stools.clear();
    this.previewRoot.visible = false;
  }

  loadRecords(records: ReadonlyArray<SavedLogStool> | undefined): void {
    this.clear();
    if (!records || records.length === 0) return;
    let maxSeq = 1;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (!rec || !rec.id || this.stools.has(rec.id)) continue;
      const m = /^ls_(\d+)$/.exec(rec.id);
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]) + 1);
      this.stools.set(rec.id, this.createEntry(rec));
    }
    this.nextSeq = maxSeq;
  }

  evaluateAim(
    ox: number, oy: number, oz: number,
    dirX: number, dirY: number, dirZ: number,
    query: RaycastWorldQuery,
    existingCampfires: Iterable<{ x: number; y: number; z: number }>,
    canPreviewPlace: boolean,
    elapsed: number,
  ): LogStoolAimEvaluation {
    this.recordsScratch.length = 0;
    if (this.stools.size > 0) {
      for (const entry of this.stools.values()) {
        this.recordsScratch.push(entry.record);
      }
    }
    const aimed = this.recordsScratch.length > 0
      ? raycastPlacedLogStool(ox, oy, oz, dirX, dirY, dirZ, this.recordsScratch, LOG_STOOL_REACH_M)
      : null;

    const previewSpec = resolveLogStoolVariation(this.nextPreviewVariant, this.nextPreviewSeed);
    const placement = canPreviewPlace
      ? evaluateLogStoolPlacement(
          ox, oy, oz, dirX, dirY, dirZ, query, existingCampfires, this.recordsScratch,
          LOG_STOOL_REACH_M, previewSpec.colliderRadiusM,
        )
      : null;

    if (placement && (!aimed || placement.dist + 0.1 < aimed.dist || !placement.valid)) {
      const spec = previewSpec;
      const geo = this.variantGeos[spec.variant];
      this.previewTrunk.geometry = geo;
      const mat = placement.valid ? this.previewValidMat : this.previewInvalidMat;
      mat.opacity = (placement.valid ? 0.36 : 0.42) + (Math.sin(elapsed * 4.4) * 0.5 + 0.5) * 0.12;
      this.previewTrunk.material = mat;
      this.applyPose(
        this.previewRoot,
        placement.x,
        placement.y,
        placement.z,
        placement.nx,
        placement.ny,
        placement.nz,
        this.previewYawOffset,
        spec.leanX,
        spec.leanZ,
        spec.scaleXZ,
        spec.scaleY,
      );
      this.previewRoot.visible = true;
    } else {
      this.previewRoot.visible = false;
    }

    return {
      aimedStoolId: aimed ? aimed.stool.id : null,
      placement,
    };
  }

  dispose(): void {
    this.clear();
    this.group.parent?.remove(this.group);
    this.previewRoot.parent?.remove(this.previewRoot);
    for (const geo of this.variantGeos) {
      geo.dispose();
    }
    this.variantGeos.length = 0;
    for (const shades of this.matsByWood.values()) {
      for (const sh of shades) {
        sh.bark.dispose();
        sh.cap.dispose();
      }
    }
    this.matsByWood.clear();
    this.previewValidMat.dispose();
    this.previewInvalidMat.dispose();
  }
}
