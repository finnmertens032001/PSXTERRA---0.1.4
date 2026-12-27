/**
 * First-person PS1 Held Item Viewmodel (for wood log types):
 * - Mirrors TorchSystem's dedicated clearDepth viewmodel scene, camera offset,
 *   equip/holster drop, walk/sprint bob, crouch offset, and yaw/pitch lag sway.
 * - Shows the exact chunky 8-sided octagonal log with matching bark & growth-ring
 *   textures for whichever wood type is currently selected in the hotbar.
 * - Plays a subtle crisp retro chop-swing dip when hitting wood.
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import type { WoodTextureLibrary } from './woodTextures';
import {
  FLOOR_TO_WOOD_ID,
  isFloorItemId,
  isPlankItemId,
  PLANK_TO_WOOD_ID,
  type FloorItemId,
  type PlankItemId,
  type WoodItemId,
} from './woodTypes';

export type HeldHandItemId = WoodItemId | PlankItemId | FloorItemId | 'stick' | 'stone';

export interface HeldItemUpdateContext {
  item: HeldHandItemId | null;
  dt: number;
  moveSpeed: number;
  sprinting: boolean;
  crouching: boolean;
  yawVel: number;
  pitchVel: number;
  underwater: boolean;
  /** Ambient daylight brightness multiplier [0.18..1.15] so the held item matches the world mood. */
  lightLevel?: number;
}

export class HeldItemSystem {
  private readonly viewScene = new THREE.Scene();
  private readonly viewCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 10);
  private readonly pivot = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly logMesh: THREE.Mesh;
  private readonly plankMesh: THREE.Mesh;
  private readonly floorMesh: THREE.Mesh;
  private readonly stickMesh: THREE.Mesh;
  private readonly stoneMesh: THREE.Mesh;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly woodLib: WoodTextureLibrary;

  private activeItem: HeldHandItemId | null = null;
  private displayItem: HeldHandItemId | null = null;
  private equipMix = 0;
  private swayX = 0;
  private swayY = 0;
  private bobPhase = 0;
  private swingTimer = 0;

  constructor(woodLib: WoodTextureLibrary) {
    this.woodLib = woodLib;

    this.hemiLight = new THREE.HemisphereLight(0xd8e0e6, 0x2c241b, 0.85);
    this.keyLight = new THREE.DirectionalLight(0xffe8c6, 1.15);
    this.keyLight.position.set(1.2, 2.2, 1.6);
    this.viewScene.add(this.hemiLight, this.keyLight);

    this.logMesh = new THREE.Mesh(woodLib.logGeo, woodLib.entries.wood_oak.materials);
    this.logMesh.scale.set(0.84, 0.84, 0.84);

    this.plankMesh = new THREE.Mesh(woodLib.plankGeo, woodLib.entries.wood_oak.plankMat);
    this.plankMesh.scale.set(0.92, 0.92, 0.92);
    this.plankMesh.rotation.set(0.18, 0.12, 0.1);
    this.plankMesh.visible = false;

    this.floorMesh = new THREE.Mesh(woodLib.floorGeo, woodLib.entries.wood_oak.floorMaterials);
    this.floorMesh.scale.set(0.76, 0.76, 0.76);
    this.floorMesh.rotation.set(0.45, 0.1, 0.12);
    this.floorMesh.visible = false;

    this.stickMesh = new THREE.Mesh(woodLib.stickGeo, woodLib.stickMaterials);
    this.stickMesh.scale.set(0.92, 0.92, 0.92);
    this.stickMesh.rotation.set(-0.22, 0.0, -0.35);
    this.stickMesh.visible = false;

    this.stoneMesh = new THREE.Mesh(woodLib.stoneGeo, woodLib.stoneMat);
    this.stoneMesh.scale.set(0.92, 0.92, 0.92);
    this.stoneMesh.visible = false;

    this.body.rotation.set(0.32, 0.88, -0.24);
    this.body.add(this.logMesh, this.plankMesh, this.floorMesh, this.stickMesh, this.stoneMesh);
    this.pivot.add(this.body);
    this.pivot.visible = false;
    this.viewScene.add(this.pivot);
  }

  setAspect(aspect: number): void {
    this.viewCamera.aspect = Math.max(0.2, aspect);
    this.viewCamera.updateProjectionMatrix();
  }

  triggerSwing(): void {
    this.swingTimer = 0.22;
  }

  update(ctx: HeldItemUpdateContext): void {
    const dt = Math.min(0.1, Math.max(0, ctx.dt));
    const targetItem = ctx.underwater ? null : ctx.item;

    // Swap mesh/material immediately when switching between held items
    if (targetItem && targetItem !== this.displayItem) {
      this.displayItem = targetItem;
      this.logMesh.visible = false;
      this.plankMesh.visible = false;
      this.floorMesh.visible = false;
      this.stickMesh.visible = false;
      this.stoneMesh.visible = false;

      if (targetItem === 'stone') {
        this.stoneMesh.visible = true;
      } else if (targetItem === 'stick') {
        this.stickMesh.visible = true;
      } else if (isPlankItemId(targetItem)) {
        this.plankMesh.material = this.woodLib.entries[PLANK_TO_WOOD_ID[targetItem]].plankMat;
        this.plankMesh.visible = true;
      } else if (isFloorItemId(targetItem)) {
        this.floorMesh.material = this.woodLib.entries[FLOOR_TO_WOOD_ID[targetItem]].floorMaterials;
        this.floorMesh.visible = true;
      } else {
        this.logMesh.material = this.woodLib.entries[targetItem].materials;
        this.logMesh.visible = true;
      }
      if (this.activeItem !== null) {
        // Quick re-equip bounce when changing item slot
        this.equipMix = Math.min(this.equipMix, 0.28);
      }
    }
    this.activeItem = targetItem;

    const targetEquip = targetItem ? 1 : 0;
    const dampK = 1 - Math.exp(-dt * 12);
    this.equipMix = dt > 0 ? this.equipMix + (targetEquip - this.equipMix) * dampK : targetEquip;

    const show = this.equipMix > 0.015 && this.displayItem !== null;
    this.pivot.visible = show;
    if (!show) {
      this.swingTimer = 0;
      return;
    }

    const walkFactor = clamp(ctx.moveSpeed / (ctx.sprinting ? 14 : 9), 0, 1.3);
    this.bobPhase += dt * (ctx.sprinting ? 11.5 : 8.2) * Math.max(0.22, walkFactor);
    const bobX = Math.sin(this.bobPhase * 0.5) * (0.014 * walkFactor + 0.0025);
    const bobY = Math.abs(Math.cos(this.bobPhase * 0.5)) * (0.018 * walkFactor + 0.003);

    const swayTargetX = clamp(-ctx.yawVel * 0.032, -0.045, 0.045);
    const swayTargetY = clamp(ctx.pitchVel * 0.025, -0.035, 0.035);
    const swayDamp = 1 - Math.exp(-dt * 10);
    this.swayX += (swayTargetX - this.swayX) * swayDamp;
    this.swayY += (swayTargetY - this.swayY) * swayDamp;

    // Subtle crisp chop swing motion when punching/chopping while holding a wood item
    let swingX = 0;
    let swingY = 0;
    let swingZ = 0;
    let swingRotX = 0;
    let swingRotZ = 0;
    if (this.swingTimer > 0) {
      this.swingTimer = Math.max(0, this.swingTimer - dt);
      const u = 1 - this.swingTimer / 0.22;
      const arc = Math.sin(u * Math.PI);
      swingX = -arc * 0.085;
      swingY = -arc * 0.055;
      swingZ = -arc * 0.095;
      swingRotX = arc * 0.52;
      swingRotZ = arc * 0.28;
    }

    const dropY = (1 - this.equipMix) * -0.44;
    const crouchDrop = ctx.crouching ? -0.025 : 0;
    this.pivot.position.set(
      0.30 + bobX + this.swayX + swingX,
      -0.25 + bobY + this.swayY + dropY + crouchDrop + swingY,
      -0.50 + swingZ,
    );
    this.body.rotation.set(0.32 + swingRotX, 0.88, -0.24 + swingRotZ);

    const lvl = clamp(ctx.lightLevel ?? 0.9, 0.16, 1.15);
    this.hemiLight.intensity = 0.88 * lvl;
    this.keyLight.intensity = 1.12 * lvl;
  }

  renderViewmodel(renderer: THREE.WebGLRenderer): void {
    if (!this.pivot.visible) return;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.viewScene, this.viewCamera);
    renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.pivot.visible = false;
  }
}
