/**
 * Bootstrapper for Real Terrain Walker PSX:
 * - Main Menu, Map Generator, Load Map (IndexedDB), Pause Menu (Esc), and unified tabbed Options
 * - Clean in-game viewport with zero HUD clutter (optional FPS counter, off by default)
 * - Bounded 4m heightfield worlds with deterministic baked trees, swimming, sky, weather & audio
 * - Full memory disposal when quitting maps
 */

import * as THREE from 'three';
import './index.css';
import {
  AmbienceAudio,
  type FootstepContext,
  type FootstepGait,
  type FootstepSurface,
} from './audio/ambience';
import { computeMountainTopFactor } from './audio/ambienceMixer';
import { CONFIG } from './config';
import { createWorldOrigin } from './core/geo';
import { clamp, lerp, smoothstep } from './core/math';
import { fbm2D, hash1D } from './core/noise';
import { PostProcessPass } from './style/postProcess';
import { createPsxSharedUniforms } from './style/psxShaderChunks';
import { LowResTarget } from './style/renderTarget';
import { createTexturePack } from './textures/pack';
import { computeMapTreeSeed } from './terrain/bakedTrees';
import { HeightSampler } from './terrain/heightSampler';
import { HeightfieldWorld } from './terrain/heightfieldWorld';
import { OuterLandscapeRenderer } from './terrain/outerLandscapeRenderer';
import {
  BIOME_FOREST,
  BIOME_GRASS,
  type BiomeCode,
  type GeneratedMapData,
  type SavedMapMeta,
} from './terrain/mapTypes';
import { saveMapToDb } from './storage/mapStore';
import {
  cloneOptions,
  FOG_START_RATIO,
  loadOptions,
  resolvePlacedTorchLightCount,
  resolveResolutionSize,
  saveOptions,
  type GameOptions,
} from './storage/optionsStore';
import { computeLocalTreeLineM } from './world/alpineZones';
import {
  computeOasisAtmosphereProfile,
  isOasisDateFruitingSeason,
} from './world/oasisBiome';
import {
  computeSavannaAtmosphereProfile,
  computeSavannaWetSeasonFactor,
} from './world/savannaBiome';
import {
  computeBiomeScaleFactor,
  computeBiomeSeed,
  domainWarpedFbm,
  estimateTemperatureAndMoisture,
  estimateTreeLineM,
  FOREST_TYPE_NONE,
  getSeasonFromDayOfYear,
  type ForestTypeCode,
} from './world/biomeEcology';
import { evaluateSnowAt, resolveMapSnowConfig } from './world/snowZones';
import {
  BIOME_TELEPORT_OPTIONS,
  findBiomeTeleportTarget,
  findGoldenHourHour,
  findSunnyGladeSites,
  MAX_ACTIVE_GLADES,
  type BiomeSearchEnv,
  type BiomeTeleportId,
  type SunnyGladeSite,
} from './world/sunnyGlade';
import {
  dominantClimateKind,
  estimateClimateWeights,
  isNeedleleavedOverrideActive,
  lookupClimateWeights,
  setActiveNeedleleavedShare,
} from './world/climate';
import {
  isDryTropicalCoastBlocked,
  lookupTropicalParadiseWeight,
  lookupTropicalVolcanicFactor,
} from './world/tropicalParadiseBiome';
import { computeTropicalParadiseAtmosphereProfile } from './world/tropicalParadiseFlora';
import { UnderwaterFx } from './world/underwaterFx';
import { formatCompassBearing } from './world/atmosphere';
import { computeLocalSnowBlend, isWarmLowlandClimate } from './world/weather';
import { WeatherFxSystem } from './world/weatherFx';
import { WorldBorder } from './world/worldBorder';
import { WorldManager } from './world/worldManager';
import { PlayerControls } from './player/controls';
import { stepPlayer, type ForestCollisionEnv, type PlayerState } from './player/collision';
import { FarLightRegistry } from './world/farLightSystem';
import { CLOUD_CAMERA_FAR_M, resolveCloudCameraNearFar } from './world/sky/cloudSystem';
import { BiomeTeleportPanel } from './ui/biomeTeleportPanel';
import { WeatherPanel } from './ui/weatherPanel';
import { HotbarUI } from './ui/hotbar';
import { InventoryPanel } from './ui/inventoryPanel';
import { MainMenu } from './ui/mainMenu';
import { OptionsPanel, type OptionsChangeMeta } from './ui/optionsPanel';
import { LoadMapPanel } from './ui/loadMapPanel';
import { PauseMenu } from './ui/pauseMenu';
import { MapGeneratorScreen } from './ui/mapGenerator';
import { RegionSelectorScreen } from './ui/regionSelector';
import { initUiTheme } from './ui/theme';
import {
  updateCampfireSaveStateInDb,
  updateLogStoolSaveStateInDb,
  updatePhysicalLogsSaveStateInDb,
  updateTorchSaveStateInDb,
} from './storage/mapStore';
import { computeNightLighting, lerpHex } from './world/nightLighting';
import { PlacedTorchManager, type AimEvaluation } from './world/placedTorches';
import { PlacedCampfireManager, type CampfireAimEvaluation } from './world/placedCampfires';
import { PlacedLogStoolManager, type LogStoolAimEvaluation } from './world/placedLogStools';
import { PhysicalLogManager, type PhysicalLogAimResult } from './world/physicalLogs';
import type { LogStoolInvalidReason } from './world/logStoolState';
import {
  CAMPFIRE_INITIAL_FUEL_S,
  chooseCampfireFuelItem,
  computeCampfireBreakDrops,
  formatCampfireFuel,
  type CampfireInvalidReason,
} from './world/campfireState';
import { SunShadowController, type SunShadowQuality } from './world/sunShadows';
import { TorchSystem } from './world/torch';
import type {
  RaycastWorldQuery,
  TorchRockCollider,
  TorchStumpCollider,
  TorchTreeCollider,
} from './world/torchPlacement';
import type { PhysicsCylinderObstacle } from './world/physicsState';
import type { GroundContext, LogCollider, TrunkCollider } from './world/vegetation';
import { ChopProgressBar } from './ui/chopProgressBar';
import { WoodChoppingSystem } from './world/woodChopping';
import { createWoodTextureLibrary } from './world/woodTextures';
import { HeldItemSystem } from './world/heldItem';
import { isWoodItemId, speciesToWoodItemId, type WoodItemId } from './world/woodTypes';
import { DEFAULT_INITIAL_TORCHES, isStoneToolItemId } from './world/hotbarState';
import {
  CHOP_REACH_M,
  ChopProgressTracker,
  computeFallDirectionXZ,
  computeTreeStickDropCount,
  getChopCooldownForItem,
  getChopDamageForItem,
  raycastChoppableTarget,
  type ChoppableLogCollider,
  type ChoppableSaplingCollider,
  type ChoppableStoneCollider,
  type ChoppableStumpCollider,
  type ChopTargetHit,
} from './world/woodChoppingState';

type AppScreen = 'menu' | 'region' | 'generator' | 'game';
type OverlayReturnTarget = 'menu' | 'pause';

interface SaveSnapshot {
  x: number;
  y: number;
  z: number;
  flyMode: boolean;
  timeHour: number;
  removedCount: number;
  removedWoodCount: number;
  torchCount: number;
  hotbarSig: string;
  placedTorchSig: string;
  placedCampfireSig: string;
  placedLogStoolSig: string;
}

const isSoftwareGl = (() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '').trim();
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
})();

initUiTheme();

const canvasRoot = document.getElementById('canvas-root')!;
const hudRoot = document.getElementById('hud-root')!;

// Minimal corner FPS readout (hidden unless Graphics → Show FPS is enabled)
const fpsReadout = document.createElement('div');
fpsReadout.className =
  'hidden aq-hud-chip pointer-events-none fixed right-3 top-2.5 z-20 px-2 py-0.5 text-[11px] font-bold';
fpsReadout.textContent = '60 FPS';
hudRoot.appendChild(fpsReadout);

const hotbar = new HotbarUI(hudRoot, {}, 1);
const chopBar = new ChopProgressBar(hudRoot);
const inventoryPanel = new InventoryPanel(hudRoot, hotbar.state, {
  getItemIconUrl: (item) => hotbar.getItemIconUrl(item),
  onOpenChange: (open) => {
    if (open) {
      biomePanel.setOpen(false);
      weatherPanel.setOpen(false);
      releasePointerLockSilently();
      controls.enabled = false;
      controls.clearInputs();
      chopBar.hide();
      torchHintEl.classList.add('hidden');
      campfireHintEl.classList.add('hidden');
    } else if (
      appScreen === 'game' &&
      !paused &&
      !optionsPanel.isOpen() &&
      !loadMapPanel.isOpen() &&
      !biomePanel.isOpen() &&
      !weatherPanel.isOpen()
    ) {
      controls.enabled = true;
      controls.suppressMouseActions(240);
      prevMs = performance.now();
      controls.requestLock();
    }
  },
  onInventoryMutated: (touchedHotbar) => {
    hotbar.syncSlots(touchedHotbar);
    if (currentMapData) {
      currentMapData.hotbarSlots = hotbar.state.getSlotsSnapshot();
      currentMapData.bagSlots = hotbar.state.getBagSnapshot();
      currentMapData.torchCount = hotbar.state.getTorchCount();
    }
    persistTorchState();
  },
  onCraftSuccess: () => {
    audio.playWoodPickup();
  },
});

// Minimalist "E" hint displayed ONLY while aiming directly at a placed torch within 3 m
const torchHintEl = document.createElement('div');
torchHintEl.className =
  'hidden aq-hud-chip pointer-events-none fixed left-1/2 top-[53%] z-20 -translate-x-1/2 px-2 py-0.5 text-[11px] font-bold leading-none text-[#e8f9ff]';
torchHintEl.textContent = 'E';
hudRoot.appendChild(torchHintEl);

// Compact contextual hint shown when aiming at a campfire or over invalid placement ground
const campfireHintEl = document.createElement('div');
campfireHintEl.className =
  'hidden aq-hud-chip pointer-events-none fixed left-1/2 top-[53%] z-20 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 font-mono text-[10.5px] font-bold leading-none text-[#f4e4c4]';
hudRoot.appendChild(campfireHintEl);

const CAMPFIRE_INVALID_LABELS: Readonly<Record<CampfireInvalidReason, string>> = {
  water: 'Cannot place in water',
  steep: 'Too steep',
  uneven: 'Ground uneven',
  tree: 'Blocked by tree',
  rock: 'Blocked by rock',
  log: 'Blocked by log',
  stump: 'Blocked by stump',
  campfire: 'Too close to campfire',
  border: 'Too close to border',
};

const LOG_STOOL_INVALID_LABELS: Readonly<Record<LogStoolInvalidReason, string>> = {
  water: 'Cannot place in water',
  steep: 'Too steep',
  tree: 'Blocked by tree',
  rock: 'Blocked by rock',
  log: 'Blocked by log',
  stump: 'Blocked by stump',
  campfire: 'Too close to campfire',
  stool: 'Too close to log seat',
  border: 'Too close to border',
};

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
canvasRoot.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const fog = new THREE.Fog(CONFIG.FOG_COLOR, CONFIG.FOG_START_M, CONFIG.FOG_END_M);
scene.background = new THREE.Color(CONFIG.FOG_COLOR);
scene.fog = fog;

const camera = new THREE.PerspectiveCamera(68, CONFIG.INTERNAL_W / CONFIG.INTERNAL_H, 0.55, CLOUD_CAMERA_FAR_M);
camera.rotation.order = 'YXZ';
let lastCamNear = camera.near;

const hemi = new THREE.HemisphereLight(0x9ab8e0, 0x6a6a4a, 0.84);
const sun = new THREE.DirectionalLight(0xffe2b0, 1.62);
scene.add(hemi, sun, sun.target);
const sunShadows = new SunShadowController(renderer, sun);

const supportsHalfFloatTarget =
  renderer.capabilities.isWebGL2 &&
  (renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float'));
const lowRes = new LowResTarget(CONFIG.INTERNAL_W, CONFIG.INTERNAL_H, supportsHalfFloatTarget);
const post = new PostProcessPass(lowRes, CONFIG);
const sharedUniforms = createPsxSharedUniforms(
  CONFIG.INTERNAL_W,
  CONFIG.INTERNAL_H,
  CONFIG.FOG_COLOR,
  CONFIG.FOG_START_M,
  CONFIG.FOG_END_M,
  CONFIG.ENABLE_VERTEX_SNAP,
  CONFIG.ENABLE_AFFINE_WARP,
);

const tex = createTexturePack();
const sampler = new HeightSampler();
const heightfieldWorld = new HeightfieldWorld(
  scene,
  sampler,
  tex.ground,
  tex.cliff,
  tex.water,
  sharedUniforms,
  tex.foliage,
);
heightfieldWorld.setVisible(false);

const BORDER_PAD_M = 0.8;
const outerLandscape = new OuterLandscapeRenderer(scene, sharedUniforms, tex.foliage);
outerLandscape.setVisible(false);
const worldBorder = new WorldBorder(scene);

const woodLib = createWoodTextureLibrary();
const world = new WorldManager(scene, sampler, tex, CONFIG, woodLib);
sharedUniforms.uCloudShadowTex.value = world.sky.getCloudShadowTex();
sharedUniforms.uCloudShadowScale.value = world.sky.getCloudShadowScale();
world.bakedTrees.setWaterDistProvider((x, z) => heightfieldWorld.getWaterSignedDistance(x, z));
sharedUniforms.uTreeLineM.value = estimateTreeLineM(CONFIG.DEFAULT_LAT);
sharedUniforms.uForestMidRadiusM.value = CONFIG.FOREST_MID_RADIUS_M;
world.sky.setCloudDetailLevel(CONFIG.CLOUD_DETAIL_LEVEL);

let userOptions: GameOptions = loadOptions();
const _moonLightColor = new THREE.Color(0x88a4dc);
const _nightAmbientSky = new THREE.Color(0x0e1424);
const _nightAmbientGround = new THREE.Color(0x030407);
const _activeLightDir = new THREE.Vector3(0.4, 0.7, 0.3);
const underwaterFx = new UnderwaterFx(scene);
const weatherFx = new WeatherFxSystem(scene, sampler);
const torch = new TorchSystem(scene);
const placedTorches = new PlacedTorchManager(
  scene,
  torch,
  resolvePlacedTorchLightCount(userOptions.graphics.placedTorchLights),
);
const placedCampfires = new PlacedCampfireManager(scene);
const farLights = new FarLightRegistry(scene);
let prevTorchYaw = 0;
let prevTorchPitch = 0;
const _emptyAimEval: AimEvaluation = { aimedTorchId: null, aimedTorchLit: false, placementHit: null };
let lastAimEval: AimEvaluation = _emptyAimEval;
const _emptyCampfireAim: CampfireAimEvaluation = {
  aimedCampfireId: null,
  aimedCampfireLit: false,
  aimedCampfireFuel: 0,
  placement: null,
};
let lastCampfireAim: CampfireAimEvaluation = _emptyCampfireAim;
let lastCampfireHintText = '';
const placedLogStools = new PlacedLogStoolManager(scene, woodLib);
const physicalLogs = new PhysicalLogManager(scene, woodLib);
let lastPhysicalLogAim: PhysicalLogAimResult | null = null;
const _emptyLogStoolAim: LogStoolAimEvaluation = { aimedStoolId: null, placement: null };
let lastLogStoolAim: LogStoolAimEvaluation = _emptyLogStoolAim;
let sittingStoolId: string | null = null;
let sitReturnX = 0;
let sitReturnZ = 0;
let sitEnteredAtMs = 0;
const heldItem = new HeldItemSystem(woodLib);
const woodChopping = new WoodChoppingSystem(scene, sampler, tex.foliage, woodLib);
const chopTracker = new ChopProgressTracker();
const _chopTreesScratch: TorchTreeCollider[] = [];
const _chopLogsScratch: ChoppableLogCollider[] = [];
const _chopStumpsScratch: ChoppableStumpCollider[] = [];
const _chopStonesScratch: ChoppableStoneCollider[] = [];
const _chopSaplingsScratch: ChoppableSaplingCollider[] = [];
const _physicsTrunksScratch: TrunkCollider[] = [];
const _physicsTreesScratch: PhysicsCylinderObstacle[] = [];
const _physicsTreesPool: PhysicsCylinderObstacle[] = [];
let _physicsTreesDirty = true;
let _lastPhysicsTreesX = NaN;
let _lastPhysicsTreesZ = NaN;
const _dropSurfacesScratch: PhysicsCylinderObstacle[] = [];
const _grassLogsScratch: LogCollider[] = [];
const _grassStoolsScratch: Array<{ x: number; z: number; radius: number }> = [];
const _dropSurfacesPool: PhysicsCylinderObstacle[] = [];
let _dropSurfacesDirty = true;
let _lastDropSurfX = NaN;
let _lastDropSurfZ = NaN;
let lastChopTarget: ChopTargetHit | null = null;
let chopPunchTimer = 0;

const audio = new AmbienceAudio(CONFIG.ENABLE_AUDIO, CONFIG.AUDIO_VOLUME);
const _stepPropsScratch = {
  onWood: false,
  onRock: false,
  inTallGrass: false,
  inLeafLitter: false,
  inConiferLitter: false,
};
const unlockAudio = () => audio.unlock();
window.addEventListener('pointerdown', unlockAudio, { passive: true });
window.addEventListener('keydown', unlockAudio, { passive: true });
let appScreen: AppScreen = 'menu';
let paused = false;
let needsPausedRender = false;
let ignoreNextUnlockPause = false;
let optionsReturnTo: OverlayReturnTarget = 'menu';
let loadReturnTo: OverlayReturnTarget = 'menu';

let currentMapData: GeneratedMapData | null = null;
let currentMapMeta: SavedMapMeta | null = null;
let savedSnapshot: SaveSnapshot | null = null;

let origin = createWorldOrigin(CONFIG.DEFAULT_LAT, CONFIG.DEFAULT_LON, CONFIG.CHUNK_ZOOM);
const player: PlayerState = {
  x: 0,
  y: 1200,
  z: 0,
  vy: 0,
  grounded: false,
  waitingForTerrain: true,
  slopeDeg: 0,
  crouchOffset: 0,
};
const _playerVec = new THREE.Vector3();
let camUnderwater = false;
let camWaterSurfaceY = 0;

let lastGoldenHourFactor = 0;
let lastSunElevDeg = 0;
let lastActiveGladeId = -1;

const controls = new PlayerControls(renderer.domElement, (locked) => {
  if (!locked && appScreen === 'game' && !paused) {
    if (ignoreNextUnlockPause) {
      ignoreNextUnlockPause = false;
      return;
    }
    if (!optionsPanel.isOpen() && !loadMapPanel.isOpen() && !biomePanel.isOpen() && !weatherPanel.isOpen() && !inventoryPanel.isOpen()) {
      openPauseMenu();
    }
  }
});

function releasePointerLockSilently(): void {
  if (document.pointerLockElement) {
    ignoreNextUnlockPause = true;
    document.exitPointerLock?.();
  }
}

function resetPlayerWaterState(): void {
  player.swimming = false;
  player.wading = false;
  player.waterDepth = 0;
  player.waterSurfaceY = undefined;
  player.swimVx = 0;
  player.swimVz = 0;
  player.wasInWater = false;
  player.splashEvent = 0;
  player.strokeEvent = false;
  player.crouchOffset = 0;
}

function resetUnderwaterVisuals(): void {
  camUnderwater = false;
  camWaterSurfaceY = 0;
  sharedUniforms.uUnderwater.value = 0;
  sharedUniforms.uWaterSurfaceY.value = 0;
  sharedUniforms.uUnderwaterNight.value = 0;
  post.setUnderwater(0, 0, 0, CONFIG);
  post.setCloudWhiteout(0, 0.9, 0.93, 0.96);
  underwaterFx.reset();
  audio.setUnderwater(false, 0);
}

function syncGladeUniforms(sites: ReadonlyArray<SunnyGladeSite>): void {
  const capped = sites.slice(0, MAX_ACTIVE_GLADES);
  world.setSunnyGlades(capped);
  sharedUniforms.uGladeCount.value = capped.length;
  const arr = sharedUniforms.uGladeCenters.value;
  for (let i = 0; i < MAX_ACTIVE_GLADES; i++) {
    if (i < capped.length) {
      const s = capped[i];
      arr[i].set(s.cx, s.cz, s.radiusM * s.aspect * 0.92, 1.0);
    } else {
      arr[i].set(0, 0, 1, 0);
    }
  }
}

function computeTerrainSlopeDeg(x: number, z: number): number {
  const e = 8;
  const hW = sampler.heightAt(x - e, z);
  const hE = sampler.heightAt(x + e, z);
  const hN = sampler.heightAt(x, z - e);
  const hS = sampler.heightAt(x, z + e);
  if (hW === null || hE === null || hN === null || hS === null) return 99;
  const gx = (hE - hW) / (2 * e);
  const gz = (hS - hN) / (2 * e);
  return (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
}

function getDefaultSaveName(): string {
  if (currentMapMeta?.name) return currentMapMeta.name;
  if (currentMapData) {
    return `Map ${currentMapData.params.lat.toFixed(3)}, ${currentMapData.params.lon.toFixed(3)}`;
  }
  return 'Saved Map';
}

function placedTorchSignature(): string {
  const recs = placedTorches.getRecords();
  if (recs.length === 0) return '';
  return recs.map((r) => `${r.id}:${r.lit ? 1 : 0}:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.z.toFixed(1)}`).join('|');
}

function placedCampfireSignature(): string {
  const recs = placedCampfires.getRecords();
  if (recs.length === 0) return '';
  return recs
    .map((r) => `${r.id}:${r.lit ? 1 : 0}:${Math.round(r.fuel)}:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.z.toFixed(1)}`)
    .join('|');
}

function placedLogStoolSignature(): string {
  const recs = placedLogStools.getRecords();
  if (recs.length === 0) return '';
  return recs
    .map((r) => `${r.id}:${r.woodItem}:${r.variant}:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.z.toFixed(1)}`)
    .join('|');
}

function hotbarSignature(): string {
  const hb = hotbar.state.getSlotsSnapshot().map((s) => `${s.index}:${s.item}:${s.count}`).join('|');
  const bag = hotbar.state.getBagSnapshot().map((s) => `${s.index}:${s.item}:${s.count}`).join('|');
  return `${hb}#${bag}`;
}

function captureSnapshot(): SaveSnapshot {
  const clock = world.clock.getState();
  return {
    x: player.x,
    y: player.y,
    z: player.z,
    flyMode: controls.flyMode,
    timeHour: clock.hour,
    removedCount: world.getRemovedTreeIds().length,
    removedWoodCount:
      world.getRemovedLogKeys().length +
      world.getRemovedStumpKeys().length +
      world.getRemovedStoneKeys().length +
      world.getRemovedSaplingKeys().length,
    torchCount: hotbar.state.getTorchCount(),
    hotbarSig: hotbarSignature(),
    placedTorchSig: placedTorchSignature(),
    placedCampfireSig: placedCampfireSignature(),
    placedLogStoolSig: placedLogStoolSignature(),
  };
}

function isGameDirty(): boolean {
  if (!currentMapData) return false;
  if (!savedSnapshot) return true;
  const moved = Math.hypot(
    player.x - savedSnapshot.x,
    player.y - savedSnapshot.y,
    player.z - savedSnapshot.z,
  );
  if (moved > 1.0) return true;
  if (controls.flyMode !== savedSnapshot.flyMode) return true;
  if (world.getRemovedTreeIds().length !== savedSnapshot.removedCount) return true;
  if (
    world.getRemovedLogKeys().length +
      world.getRemovedStumpKeys().length +
      world.getRemovedStoneKeys().length +
      world.getRemovedSaplingKeys().length !==
    savedSnapshot.removedWoodCount
  ) return true;
  if (hotbar.state.getTorchCount() !== savedSnapshot.torchCount) return true;
  if (hotbarSignature() !== savedSnapshot.hotbarSig) return true;
  if (placedTorchSignature() !== savedSnapshot.placedTorchSig) return true;
  if (placedCampfireSignature() !== savedSnapshot.placedCampfireSig) return true;
  if (placedLogStoolSignature() !== savedSnapshot.placedLogStoolSig) return true;
  const curHour = world.clock.getState().hour;
  let hourDiff = Math.abs(curHour - savedSnapshot.timeHour);
  if (hourDiff > 12) hourDiff = 24 - hourDiff;
  if (hourDiff > 0.03) return true;
  return false;
}

let torchSaveTimer: number | null = null;
let torchSaveDirty = false;

function flushPendingTorchSave(): void {
  if (torchSaveTimer !== null) {
    window.clearTimeout(torchSaveTimer);
    torchSaveTimer = null;
  }
  if (!torchSaveDirty || !currentMapMeta?.id || !currentMapData) return;
  torchSaveDirty = false;
  const recs = currentMapData.placedTorches ?? placedTorches.getRecords();
  const cnt = currentMapData.torchCount ?? hotbar.state.getTorchCount();
  void updateTorchSaveStateInDb(currentMapMeta.id, recs, cnt);
}

function persistTorchState(): void {
  const recs = placedTorches.getRecords();
  const cnt = hotbar.state.getTorchCount();
  if (currentMapData) {
    currentMapData.placedTorches = recs;
    currentMapData.torchCount = cnt;
  }
  if (currentMapMeta?.id) {
    torchSaveDirty = true;
    if (torchSaveTimer !== null) window.clearTimeout(torchSaveTimer);
    torchSaveTimer = window.setTimeout(() => {
      torchSaveTimer = null;
      flushPendingTorchSave();
    }, 600);
  }
}

let campfireSaveTimer: number | null = null;
let campfireSaveDirty = false;
let campfireBurnFlushAccum = 0;

function flushPendingCampfireSave(): void {
  if (campfireSaveTimer !== null) {
    window.clearTimeout(campfireSaveTimer);
    campfireSaveTimer = null;
  }
  if (!campfireSaveDirty || !currentMapMeta?.id || !currentMapData) return;
  campfireSaveDirty = false;
  const recs = placedCampfires.getRecords();
  currentMapData.placedCampfires = recs;
  void updateCampfireSaveStateInDb(currentMapMeta.id, recs);
}

function persistCampfireState(): void {
  const recs = placedCampfires.getRecords();
  if (currentMapData) {
    currentMapData.placedCampfires = recs;
  }
  if (currentMapMeta?.id) {
    campfireSaveDirty = true;
    if (campfireSaveTimer !== null) window.clearTimeout(campfireSaveTimer);
    campfireSaveTimer = window.setTimeout(() => {
      campfireSaveTimer = null;
      flushPendingCampfireSave();
    }, 600);
  }
}

let logStoolSaveTimer: number | null = null;
let logStoolSaveDirty = false;

function flushPendingLogStoolSave(): void {
  if (logStoolSaveTimer !== null) {
    window.clearTimeout(logStoolSaveTimer);
    logStoolSaveTimer = null;
  }
  if (!logStoolSaveDirty || !currentMapMeta?.id || !currentMapData) return;
  logStoolSaveDirty = false;
  const recs = placedLogStools.getRecords();
  currentMapData.placedLogStools = recs;
  void updateLogStoolSaveStateInDb(currentMapMeta.id, recs);
}

function persistLogStoolState(): void {
  const recs = placedLogStools.getRecords();
  if (currentMapData) {
    currentMapData.placedLogStools = recs;
  }
  if (currentMapMeta?.id) {
    logStoolSaveDirty = true;
    if (logStoolSaveTimer !== null) window.clearTimeout(logStoolSaveTimer);
    logStoolSaveTimer = window.setTimeout(() => {
      logStoolSaveTimer = null;
      flushPendingLogStoolSave();
    }, 600);
  }
}

let physicalLogSaveTimer: number | null = null;
let physicalLogSaveDirty = false;

function flushPendingPhysicalLogsSave(): void {
  if (physicalLogSaveTimer !== null) {
    window.clearTimeout(physicalLogSaveTimer);
    physicalLogSaveTimer = null;
  }
  if (!physicalLogSaveDirty || !currentMapMeta?.id || !currentMapData) return;
  physicalLogSaveDirty = false;
  camera.getWorldDirection(_aimDir);
  const recs = physicalLogs.getRecordsForSave(_playerVec, _aimDir, sampler);
  currentMapData.physicalLogs = recs;
  void updatePhysicalLogsSaveStateInDb(currentMapMeta.id, recs);
}

function persistPhysicalLogsState(): void {
  if (currentMapMeta?.id) {
    physicalLogSaveDirty = true;
    if (physicalLogSaveTimer !== null) window.clearTimeout(physicalLogSaveTimer);
    physicalLogSaveTimer = window.setTimeout(() => {
      physicalLogSaveTimer = null;
      flushPendingPhysicalLogsSave();
    }, 600);
  } else if (currentMapData) {
    physicalLogSaveDirty = true;
  }
}

function standUpFromLogStool(): void {
  if (!sittingStoolId) return;
  const pose = placedLogStools.getSeatPose(sittingStoolId);
  sittingStoolId = null;
  let tx = sitReturnX;
  let tz = sitReturnZ;
  if (pose && Math.hypot(tx - pose.x, tz - pose.z) < pose.radiusM + 0.48) {
    const dx = tx - pose.x;
    const dz = tz - pose.z;
    const len = Math.hypot(dx, dz);
    const nx = len > 0.01 ? dx / len : -Math.sin(controls.yaw);
    const nz = len > 0.01 ? dz / len : -Math.cos(controls.yaw);
    tx = pose.x + nx * (pose.radiusM + 0.62);
    tz = pose.z + nz * (pose.radiusM + 0.62);
  }
  const gh = sampler.heightAt(tx, tz) ?? (pose ? pose.y : player.y - CONFIG.PLAYER_EYE_HEIGHT_M);
  player.x = tx;
  player.z = tz;
  player.y = gh + CONFIG.PLAYER_EYE_HEIGHT_M;
  player.vy = 0;
  player.grounded = true;
  player.crouchOffset = 0;
  player.bobOffsetY = 0;
}

/** Removes a baked tree and automatically returns any torches attached to it to the hotbar. */
function removeWorldTreeById(treeId: number): number[] {
  const removedIds = world.removeTreeById(treeId);
  _physicsTreesDirty = true;
  const refunded = placedTorches.removeAttachedToTreeIds(new Set([treeId]), appScreen === 'game');
  if (refunded.length > 0) {
    hotbar.state.addTorch(refunded.length);
    hotbar.syncCount();
    if (appScreen === 'game') audio.playTorchBreak();
    persistTorchState();
  }
  return removedIds;
}
void removeWorldTreeById;

async function saveCurrentGame(
  nameOverride?: string,
): Promise<{ ok: boolean; message: string; needsName?: boolean }> {
  if (!currentMapData) {
    return { ok: false, message: 'No active map to save.' };
  }
  flushPendingTorchSave();
  flushPendingCampfireSave();
  flushPendingLogStoolSave();
  flushPendingPhysicalLogsSave();
  const existingId = currentMapMeta?.id;
  if (!existingId && !nameOverride) {
    return { ok: false, message: '', needsName: true };
  }
  const name = (nameOverride ?? currentMapMeta?.name ?? getDefaultSaveName()).trim() || getDefaultSaveName();
  const clock = world.clock.getState();
  currentMapData.removedTreeIds = world.getRemovedTreeIds();
  currentMapData.removedLogKeys = world.getRemovedLogKeys();
  currentMapData.removedStumpKeys = world.getRemovedStumpKeys();
  currentMapData.removedStoneKeys = world.getRemovedStoneKeys();
  currentMapData.removedSaplingKeys = world.getRemovedSaplingKeys();
  currentMapData.placedTorches = placedTorches.getRecords();
  currentMapData.placedCampfires = placedCampfires.getRecords();
  currentMapData.placedLogStools = placedLogStools.getRecords();
  camera.getWorldDirection(_aimDir);
  currentMapData.physicalLogs = physicalLogs.getRecordsForSave(_playerVec, _aimDir, sampler);
  currentMapData.torchCount = hotbar.state.getTorchCount();
  currentMapData.hotbarSlots = hotbar.state.getSlotsSnapshot();
  currentMapData.bagSlots = hotbar.state.getBagSnapshot();
  currentMapData.playerState = {
    x: player.x,
    y: player.y,
    z: player.z,
    yaw: controls.yaw,
    pitch: controls.pitch,
    flyMode: controls.flyMode,
    timeHour: clock.hour,
    timeDateIso: clock.date.toISOString(),
  };
  try {
    const meta = await saveMapToDb(name, currentMapData, existingId);
    currentMapMeta = meta;
    savedSnapshot = captureSnapshot();
    return { ok: true, message: `Saved "${meta.name}".` };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Failed to save game.',
    };
  }
}

function buildBiomeSearchEnv(): BiomeSearchEnv {
  const loaded = heightfieldWorld.loadedMap;
  const halfM = loaded ? loaded.halfM : 1200;
  return {
    halfM,
    playerX: player.x,
    playerZ: player.z,
    glades: world.getSunnyGlades(),
    getHeight: (x, z) => sampler.heightAt(x, z),
    isInWater: (x, z) => heightfieldWorld.getWaterAt(x, z) !== null,
    getWaterDistM: (x, z) => heightfieldWorld.getWaterSignedDistance(x, z),
    getBiomeCode: loaded
      ? (x, z) => {
          const gx = clamp(
            Math.round(((x + loaded.halfM) / loaded.sizeM) * (loaded.gridSize - 1)),
            0,
            loaded.gridSize - 1,
          );
          const gz = clamp(
            Math.round(((z + loaded.halfM) / loaded.sizeM) * (loaded.gridSize - 1)),
            0,
            loaded.gridSize - 1,
          );
          const eco = loaded.ecology;
          if (eco && eco.warpedBiomeMask.length === eco.size * eco.size) {
            const ex = clamp(
              Math.round(((x + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            const ez = clamp(
              Math.round(((z + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            return eco.warpedBiomeMask[ez * eco.size + ex] as BiomeCode;
          }
          return loaded.biomeMask[gz * loaded.gridSize + gx] as BiomeCode;
        }
      : undefined,
    getForestType: (x, z) =>
      (world.vegetation.sampleForestAt(x, z)?.forestType ?? FOREST_TYPE_NONE) as ForestTypeCode,
    getForestDensity: (x, z) => world.vegetation.sampleForestAt(x, z)?.density ?? 0,
    getSurfaceEcology:
      loaded?.ecology?.surfaceRgba && loaded.ecology.surfaceRgba.length === loaded.ecology.size * loaded.ecology.size * 4
        ? (x, z) => {
            const eco = loaded.ecology!;
            const surf = eco.surfaceRgba!;
            const ex = clamp(
              Math.round(((x + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            const ez = clamp(
              Math.round(((z + loaded.halfM) / loaded.sizeM) * (eco.size - 1)),
              0,
              eco.size - 1,
            );
            const o = (ez * eco.size + ex) * 4;
            return [surf[o] / 255, surf[o + 1] / 255, surf[o + 2] / 255, surf[o + 3] / 255] as const;
          }
        : undefined,
    getSeaDistM: (x, z) => heightfieldWorld.getSeaSignedDistanceAndDir(x, z).distM,
    getSeaDir: (x, z) => {
      const s = heightfieldWorld.getSeaSignedDistanceAndDir(x, z);
      return [s.dirX, s.dirZ] as const;
    },
    getParadiseWeight: () => heightfieldWorld.getTropicalParadiseWeight(),
    getSeaLvl: () => heightfieldWorld.getSeaLevelM(),
  };
}

function getActiveCoords(): { lat: number; lon: number } {
  if (heightfieldWorld.loadedMap) {
    return {
      lat: heightfieldWorld.loadedMap.params.lat,
      lon: heightfieldWorld.loadedMap.params.lon,
    };
  }
  return { lat: origin.lat, lon: origin.lon };
}

function refreshBiomePanelDistances(): void {
  const env = buildBiomeSearchEnv();
  const distances: Partial<Record<BiomeTeleportId, number | null>> = {};
  for (const opt of BIOME_TELEPORT_OPTIONS) {
    const target = findBiomeTeleportTarget(opt.id, env);
    distances[opt.id] = target ? target.distanceM : null;
  }
  const glades = world.getSunnyGlades();
  const organicGladeCount = glades.filter((g) => g.organic).length;
  biomePanel.syncState({
    sunElevationDeg: lastSunElevDeg,
    goldenHourFactor: lastGoldenHourFactor,
    activeGladeId: lastActiveGladeId,
    organicGladeCount,
    totalGladeCount: glades.length,
    distances,
  });
}

// Hidden biome teleport panel (toggled quietly with B; intentionally unlisted everywhere)
const biomePanel = new BiomeTeleportPanel(hudRoot, {
  onOpenChange: (open) => {
    if (open) {
      weatherPanel.setOpen(false);
      inventoryPanel.setOpen(false);
      releasePointerLockSilently();
      controls.enabled = false;
      controls.clearInputs();
      refreshBiomePanelDistances();
    } else if (appScreen === 'game' && !paused && !optionsPanel.isOpen() && !loadMapPanel.isOpen() && !weatherPanel.isOpen() && !inventoryPanel.isOpen()) {
      controls.enabled = true;
      prevMs = performance.now();
    }
  },
  onJumpGoldenHour: (preferEvening) => {
    const { lat, lon } = getActiveCoords();
    const hour = findGoldenHourHour(lat, lon, world.clock.getState().date, preferEvening, 9.0);
    world.clock.setTime(hour);
    sunShadows.markDirty();
    const label = preferEvening ? 'evening' : 'morning';
    biomePanel.setStatus(`Jumped to ${label} Golden Hour (${world.clock.getState().formattedTime}).`);
    refreshBiomePanelDistances();
  },
  onJumpNoon: () => {
    world.clock.setTime(12.5);
    sunShadows.markDirty();
    biomePanel.setStatus('Jumped to midday (12:30).');
    refreshBiomePanelDistances();
  },
  onTeleport: (id) => {
    const m = heightfieldWorld.loadedMap;
    if (!m) return;
    if (id === 'sunnyGlade' && world.getSunnyGlades().length === 0) {
      const { lat, lon } = getActiveCoords();
      const baseCw = estimateClimateWeights(lat, lon, 0.1);
      if (baseCw.tropicalParadise > 0.25) {
        biomePanel.setStatus('No Sunny Glade biome found on this map.', true);
        return;
      }
      const treeLineM = estimateTreeLineM(lat);
      const snowCfg = resolveMapSnowConfig(m.params, lat, treeLineM, lon);
      const gladeSeed = computeMapTreeSeed(m.params.lat, m.params.lon);
      const fallbackSites = findSunnyGladeSites({
        halfM: m.halfM,
        seedLat: m.params.lat,
        seedLon: m.params.lon,
        treeLineM,
        getHeight: (x, z) => sampler.heightAt(x, z),
        getWaterDistM: (x, z) => heightfieldWorld.getWaterSignedDistance(x, z),
        getSlopeDeg: computeTerrainSlopeDeg,
        isSnowy: (x, z) => {
          if (!snowCfg.enabled) return false;
          const h = sampler.heightAt(x, z);
          if (h === null || !Number.isFinite(h)) return false;
          return (
            evaluateSnowAt({
              wx: x,
              wz: z,
              elevM: h,
              slopeDeg: computeTerrainSlopeDeg(x, z),
              baseSnowLineM: snowCfg.baseSnowLineM,
              enabled: true,
              seed: gladeSeed,
            }).coverage > 0.04
          );
        },
        isForestOrGrass: (x, z) => {
          const gx = clamp(Math.round(((x + m.halfM) / m.sizeM) * (m.gridSize - 1)), 0, m.gridSize - 1);
          const gz = clamp(Math.round(((z + m.halfM) / m.sizeM) * (m.gridSize - 1)), 0, m.gridSize - 1);
          const b = m.biomeMask[gz * m.gridSize + gx];
          return b === BIOME_FOREST || b === BIOME_GRASS;
        },
        maxSites: 2,
        ensureOneFallback: true,
      });
      syncGladeUniforms(fallbackSites);
    }
    const target = findBiomeTeleportTarget(id, buildBiomeSearchEnv());
    if (!target) {
      const label = BIOME_TELEPORT_OPTIONS.find((o) => o.id === id)?.label ?? id;
      biomePanel.setStatus(`No ${label} biome found on this map.`, true);
      return;
    }

    const groundY = sampler.heightAt(target.x, target.z) ?? target.y;
    player.x = target.x;
    player.z = target.z;
    player.y = groundY + CONFIG.PLAYER_EYE_HEIGHT_M + 0.35;
    player.vy = 0;
    player.grounded = false;
    player.waitingForTerrain = false;
    controls.flyMode = false;
    resetPlayerWaterState();
    resetUnderwaterVisuals();
    if (target.lookX !== undefined && target.lookZ !== undefined) {
      controls.yaw = Math.atan2(-(target.lookX - target.x), -(target.lookZ - target.z));
      controls.pitch = 0.04;
    }
    world.bakedTrees.warmAround(player.x, player.z);
    outerLandscape.warmAround(player.x, player.z);
    sunShadows.markDirty();
    const distTag =
      target.distanceM < 1000 ? `${Math.round(target.distanceM)}m` : `${(target.distanceM / 1000).toFixed(1)}km`;
    biomePanel.setStatus(`Teleported to ${target.label} (${distTag})`);
    refreshBiomePanelDistances();
  },
});

function refreshWeatherPanelState(): void {
  const ws = world.weather.getState();
  const atmo = world.weather.getAtmosphereState();
  const cStats = world.sky.getCloudStats();
  const activeLayerParts: string[] = [];
  if (atmo.layers.stratus > 0.14) activeLayerParts.push('St');
  if (atmo.layers.stratocumulus > 0.14) activeLayerParts.push('Sc');
  if (atmo.layers.cumulus > 0.14) activeLayerParts.push('Cu');
  if (atmo.layers.altocumulus > 0.14) activeLayerParts.push('Ac');
  if (atmo.layers.cirrus > 0.14) activeLayerParts.push('Ci');
  if (atmo.layers.nimbostratus > 0.12) activeLayerParts.push('Ns');
  if (atmo.layers.cumulonimbus > 0.12) activeLayerParts.push('Cb');
  weatherPanel.syncState({
    mode: ws.mode,
    activeKind: ws.activeKind,
    intensityTarget: ws.intensityTarget,
    precipAmount: ws.precipAmount,
    localSnowFactor: ws.localSnowFactor,
    windSpeed: ws.windSpeed,
    wetness: ws.wetness,
    atmosphere: {
      tempC: atmo.temperatureC,
      cloudBaseTempC: atmo.cloudBaseTempC,
      humidityPct: Math.round(atmo.humidity * 100),
      pressureHpa: atmo.pressureHpa,
      pressureTrend: atmo.pressureTrend,
      surfaceWindMps: atmo.winds.surface.speedMps,
      surfaceWindDir: formatCompassBearing(atmo.winds.surface.bearingDeg),
      highWindMps: atmo.winds.high.speedMps,
      highWindDir: formatCompassBearing(atmo.winds.high.bearingDeg),
      cloudCoveragePct: Math.round(atmo.cloudCoverage * 100),
      visibilityKm: atmo.visibilityM / 1000,
      mistPct: Math.round(atmo.mistFactor * 100),
      frontLabel: atmo.frontLabel,
      regimeLabel: atmo.regimeLabel,
      activeLayers: activeLayerParts.length > 0 ? activeLayerParts.join('·') : 'None',
      activeClouds: cStats.activeClouds,
    },
  });
}

// Hidden weather selector panel (toggled quietly with P; intentionally unlisted everywhere)
const weatherPanel = new WeatherPanel(hudRoot, {
  onOpenChange: (open) => {
    if (open) {
      biomePanel.setOpen(false);
      inventoryPanel.setOpen(false);
      releasePointerLockSilently();
      controls.enabled = false;
      controls.clearInputs();
      refreshWeatherPanelState();
    } else if (appScreen === 'game' && !paused && !optionsPanel.isOpen() && !loadMapPanel.isOpen() && !biomePanel.isOpen() && !inventoryPanel.isOpen()) {
      controls.enabled = true;
      prevMs = performance.now();
    }
  },
  onSelectMode: (mode) => {
    world.weather.setMode(mode);
    refreshWeatherPanelState();
  },
  onIntensityChange: (intensity01) => {
    world.weather.setIntensity(intensity01);
    refreshWeatherPanelState();
  },
  onTriggerThunder: () => {
    const ws = world.weather.getState();
    const distant = ws.activeKind === 'distant_thunder';
    world.weather.triggerLightning(distant ? true : undefined);
  },
});

function applyOptions(opts: GameOptions, meta?: OptionsChangeMeta): void {
  userOptions = cloneOptions(opts);
  saveOptions(userOptions);

  // Controls
  controls.sensitivity = userOptions.controls.mouseSensitivity;
  CONFIG.AUDIO_VOLUME = userOptions.controls.volume;
  audio.setVolume(userOptions.controls.volume);

  // Picture
  CONFIG.EXPOSURE_LIFT = userOptions.picture.exposure;
  CONFIG.SATURATION = userOptions.picture.saturation;
  CONFIG.FOG_DENSITY = userOptions.picture.fog;
  CONFIG.CLOUD_COVERAGE = userOptions.picture.clouds;
  const cloudOpt = userOptions.graphics.clouds;
  CONFIG.ENABLE_CLOUDS = userOptions.picture.clouds > 0.01 && cloudOpt !== 'off';
  CONFIG.CLOUD_DETAIL_LEVEL =
    !CONFIG.ENABLE_CLOUDS ? 0 : cloudOpt === 'low' ? 1 : 2;
  world.weather.setCoverageOverride(userOptions.picture.clouds);
  world.sky.setCloudQuality(cloudOpt);
  if (meta?.timeChanged) {
    world.clock.setTime(userOptions.picture.timeHour);
  }

  // Forest (never moves or removes individual baked trees)
  CONFIG.FOREST_DENSITY_SCALE = userOptions.forest.undergrowthDensity;
  CONFIG.FOREST_NEAR_RADIUS_M = userOptions.forest.fullTreeDistM;
  CONFIG.FOREST_MID_RADIUS_M = userOptions.forest.billboardDistM;
  sharedUniforms.uForestMidRadiusM.value = userOptions.forest.billboardDistM;
  world.bakedTrees.setTierDistances(
    userOptions.forest.fullTreeDistM,
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  outerLandscape.setTierDistances(
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  world.vegetation.setUndergrowthDensityScale(userOptions.forest.undergrowthDensity);
  world.livingGrass.setDensityScale(userOptions.forest.undergrowthDensity);

  // Graphics
  CONFIG.FOG_END_M = userOptions.graphics.viewDistanceM;
  CONFIG.FOG_START_M = Math.round(userOptions.graphics.viewDistanceM * FOG_START_RATIO);
  const shadowOpt = userOptions.graphics.shadows;
  const realSunShadowsOn = shadowOpt !== 'off';
  CONFIG.SHADOW_MODE = realSunShadowsOn ? 'REAL' : 'OFF';
  const sunShadowQuality: SunShadowQuality =
    shadowOpt === 'low' || shadowOpt === 'blob' ? 'low' : shadowOpt === 'high' ? 'high' : 'medium';
  sunShadows.setConfig(realSunShadowsOn, sunShadowQuality);
  if (meta?.timeChanged) {
    sunShadows.markDirty();
  }

  const resSize = resolveResolutionSize(
    userOptions.graphics.resolution,
    window.innerWidth,
    window.innerHeight,
  );
  CONFIG.INTERNAL_W = resSize.w;
  CONFIG.INTERNAL_H = resSize.h;
  lowRes.resize(resSize.w, resSize.h);
  sharedUniforms.uResolution.value.set(resSize.w, resSize.h);
  camera.aspect = lowRes.width / lowRes.height;
  camera.updateProjectionMatrix();
  torch.setAspect(camera.aspect);
  heldItem.setAspect(camera.aspect);

  outerLandscape.setVisible(userOptions.graphics.outsideLandscape);
  fpsReadout.classList.toggle('hidden', !userOptions.graphics.showFps || appScreen !== 'game');

  // PS1 filter
  CONFIG.ENABLE_PS1_FILTER = userOptions.ps1.enabled;
  CONFIG.DITHER_STRENGTH = userOptions.ps1.ditherStrength;
  CONFIG.QUANTIZE_BITS = Math.round(clamp(userOptions.ps1.colorDepthBits, 4, 8));
  CONFIG.ENABLE_VERTEX_SNAP = userOptions.ps1.enabled && userOptions.ps1.vertexSnap;
  CONFIG.ENABLE_AFFINE_WARP = userOptions.ps1.enabled && userOptions.ps1.affineWarp;
  sharedUniforms.uSnapEnabled.value = CONFIG.ENABLE_VERTEX_SNAP ? 1.0 : 0.0;
  sharedUniforms.uAffineEnabled.value = CONFIG.ENABLE_AFFINE_WARP ? 1.0 : 0.0;

  post.updateConfig(CONFIG);
  if (paused) needsPausedRender = true;
}

const mainMenu = new MainMenu(document.body, {
  onNewMap: () => showScreen('region'),
  onLoadMap: () => {
    loadReturnTo = 'menu';
    mainMenu.hide();
    loadMapPanel.show();
  },
  onOptions: () => {
    optionsReturnTo = 'menu';
    mainMenu.hide();
    optionsPanel.show(userOptions);
  },
});

const pauseMenu = new PauseMenu(document.body, {
  onResume: () => resumeGame(),
  onOptions: () => {
    optionsReturnTo = 'pause';
    pauseMenu.hide();
    optionsPanel.show(userOptions, world.clock.getState().hour);
  },
  onSave: (nameOverride) => saveCurrentGame(nameOverride),
  onLoad: () => {
    loadReturnTo = 'pause';
    pauseMenu.hide();
    loadMapPanel.show();
  },
  onQuitToMaps: () => {
    unloadActiveWorld();
    showScreen('menu');
    loadReturnTo = 'menu';
    mainMenu.hide();
    loadMapPanel.show();
  },
  onQuitToGenerator: () => {
    unloadActiveWorld();
    showScreen('generator');
  },
  isDirty: () => isGameDirty(),
  getDefaultSaveName: () => getDefaultSaveName(),
  hasSavedId: () => currentMapMeta !== null,
});

const optionsPanel = new OptionsPanel(document.body, userOptions, {
  onApply: (next, meta) => applyOptions(next, meta),
  onBack: () => {
    optionsPanel.hide();
    if (optionsReturnTo === 'pause' && appScreen === 'game') {
      pauseMenu.show(currentMapMeta?.name ?? getDefaultSaveName());
    } else {
      mainMenu.show();
    }
  },
});

const loadMapPanel = new LoadMapPanel(
  document.body,
  {
    onLoadMap: (data, meta) => {
      loadMapPanel.hide();
      unloadActiveWorld();
      startGeneratedMap(data, meta);
    },
    onBack: () => {
      loadMapPanel.hide();
      if (loadReturnTo === 'pause' && appScreen === 'game') {
        pauseMenu.show(currentMapMeta?.name ?? getDefaultSaveName());
      } else {
        mainMenu.show();
      }
    },
  },
  CONFIG.CHUNK_ZOOM,
  CONFIG.DEM_ZOOM,
);

const regionSelector = new RegionSelectorScreen(
  document.body,
  CONFIG.DEFAULT_LAT,
  CONFIG.DEFAULT_LON,
  {
    onNext: (selection) => {
      showScreen('generator');
      mapGenerator.openWithSelection(selection, true);
    },
    onBack: () => showScreen('menu'),
  },
);

const mapGenerator = new MapGeneratorScreen(
  document.body,
  CONFIG.DEFAULT_LAT,
  CONFIG.DEFAULT_LON,
  CONFIG.CHUNK_ZOOM,
  {
    onStartGame: (data) => {
      unloadActiveWorld();
      startGeneratedMap(data, null);
    },
    onBack: () => {
      mapGenerator.releaseWorker();
      showScreen('region');
    },
  },
  CONFIG.DEM_ZOOM,
);

function openPauseMenu(): void {
  if (appScreen !== 'game' || paused) return;
  paused = true;
  controls.enabled = false;
  controls.clearInputs();
  biomePanel.setOpen(false);
  weatherPanel.setOpen(false);
  inventoryPanel.setOpen(false);
  releasePointerLockSilently();
  pauseMenu.show(currentMapMeta?.name ?? getDefaultSaveName());
}

function resumeGame(): void {
  if (appScreen !== 'game') return;
  paused = false;
  pauseMenu.hide();
  optionsPanel.hide();
  loadMapPanel.hide();
  biomePanel.setOpen(false);
  weatherPanel.setOpen(false);
  inventoryPanel.setOpen(false);
  controls.enabled = true;
  controls.suppressMouseActions(240);
  prevMs = performance.now();
  controls.requestLock();
}

function unloadActiveWorld(): void {
  flushPendingTorchSave();
  flushPendingCampfireSave();
  flushPendingLogStoolSave();
  flushPendingPhysicalLogsSave();
  sittingStoolId = null;
  paused = false;
  needsPausedRender = false;
  pauseMenu.hide();
  biomePanel.setOpen(false);
  weatherPanel.setOpen(false);
  inventoryPanel.setOpen(false);
  torchHintEl.classList.add('hidden');
  campfireHintEl.classList.add('hidden');
  lastCampfireHintText = '';
  placedTorches.clear();
  placedCampfires.clear();
  farLights.clear();
  placedLogStools.clear();
  physicalLogs.clear();
  lastPhysicalLogAim = null;
  woodChopping.clear();
  chopTracker.reset();
  chopBar.hide();
  lastChopTarget = null;
  chopPunchTimer = 0;
  lastAimEval = _emptyAimEval;
  lastCampfireAim = _emptyCampfireAim;
  lastLogStoolAim = _emptyLogStoolAim;
  campfireBurnFlushAccum = 0;
  releasePointerLockSilently();
  controls.enabled = false;
  controls.clearInputs();
  resetPlayerWaterState();
  resetUnderwaterVisuals();
  world.setBakedMap(null);
  world.bakedTrees.setSnowConfig(false, 1800, 0);
  world.vegetation.setSnowConfig(false, 1800);
  world.livingGrass.setSnowConfig(false, 1800);
  sharedUniforms.uSnowEnabled.value = 0;
  sharedUniforms.uTropicalParadise.value = 0;
  sharedUniforms.uTropicalVolcanic.value = 0;
  sharedUniforms.uSnowLineM.value = 1800;
  sharedUniforms.uSnowSeed.value = 0;
  world.resetForOrigin();
  syncGladeUniforms([]);
  heightfieldWorld.clear();
  heightfieldWorld.setVisible(false);
  outerLandscape.clear();
  outerLandscape.setVisible(false);
  worldBorder.clear();
  mapGenerator.releaseWorker();
  currentMapData = null;
  currentMapMeta = null;
  savedSnapshot = null;
  setActiveNeedleleavedShare(null);
  delete document.body.dataset.mode;
}

function showScreen(next: AppScreen): void {
  appScreen = next;
  document.body.dataset.screen = next;

  optionsPanel.hide();
  loadMapPanel.hide();
  pauseMenu.hide();
  if (next !== 'game') {
    paused = false;
    biomePanel.setOpen(false);
    weatherPanel.setOpen(false);
    inventoryPanel.setOpen(false);
  }
  fpsReadout.classList.toggle('hidden', !userOptions.graphics.showFps || next !== 'game');
  hotbar.setVisible(next === 'game');
  chopBar.setReticleVisible(next === 'game');
  if (next !== 'game') chopBar.hide();

  if (next === 'menu') {
    releasePointerLockSilently();
    controls.enabled = false;
    controls.clearInputs();
    resetUnderwaterVisuals();
    canvasRoot.classList.add('hidden');
    regionSelector.hide();
    mapGenerator.hide();
    mainMenu.show();
  } else if (next === 'region') {
    releasePointerLockSilently();
    controls.enabled = false;
    controls.clearInputs();
    resetUnderwaterVisuals();
    canvasRoot.classList.add('hidden');
    mainMenu.hide();
    mapGenerator.hide();
    regionSelector.show();
  } else if (next === 'generator') {
    releasePointerLockSilently();
    controls.enabled = false;
    controls.clearInputs();
    resetUnderwaterVisuals();
    canvasRoot.classList.add('hidden');
    mainMenu.hide();
    regionSelector.hide();
    mapGenerator.show();
  } else {
    mainMenu.hide();
    regionSelector.hide();
    mapGenerator.hide();
    canvasRoot.classList.remove('hidden');
    paused = false;
    controls.enabled = true;
    controls.suppressMouseActions(240);
    handleResize();
    prevMs = performance.now();
  }
}

function startGeneratedMap(data: GeneratedMapData, meta: SavedMapMeta | null): void {
  currentMapData = data;
  currentMapMeta = meta;
  setActiveNeedleleavedShare(data.params.needleleavedShare ?? null);
  origin = createWorldOrigin(data.params.lat, data.params.lon, CONFIG.CHUNK_ZOOM);

  world.resetForOrigin();
  world.setTerrainMode(true);
  world.vegetation.setVisible(true);

  const forestField = heightfieldWorld.loadMap(data, CONFIG);
  heightfieldWorld.setVisible(true);
  outerLandscape.load(data.outerLandscape, computeMapTreeSeed(data.params.lat, data.params.lon));
  outerLandscape.setTierDistances(
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  outerLandscape.setVisible(userOptions.graphics.outsideLandscape);
  worldBorder.build(data, BORDER_PAD_M);
  world.setWaterSampleProvider(() => heightfieldWorld.getWaterSamples());
  const treeLineM = estimateTreeLineM(data.params.lat);
  const mapSeed = computeBiomeSeed(data.params.lat, data.params.lon);
  const snowCfg = resolveMapSnowConfig(data.params, data.params.lat, treeLineM, data.params.lon);
  sharedUniforms.uSnowEnabled.value = snowCfg.enabled ? 1 : 0;
  sharedUniforms.uSnowLineM.value = snowCfg.baseSnowLineM;
  sharedUniforms.uSnowSeed.value = mapSeed;
  const loadClimate = lookupClimateWeights(data.params.lat, data.params.lon);
  const tpActive =
    isNeedleleavedOverrideActive() || isDryTropicalCoastBlocked(loadClimate)
      ? 0
      : lookupTropicalParadiseWeight(data.params.lat, data.params.lon);
  sharedUniforms.uTropicalParadise.value = tpActive;
  sharedUniforms.uTropicalVolcanic.value =
    tpActive > 0.01 ? lookupTropicalVolcanicFactor(data.params.lat, data.params.lon) : 0;
  const loadClimateKind = dominantClimateKind(estimateClimateWeights(data.params.lat, data.params.lon, 0.25));
  const loadClock = world.clock.getState();
  const atmoSeed =
    data.atmosphereSeed !== undefined
      ? data.atmosphereSeed
      : mapSeed ^ ((Date.now() >>> 0) & 0x0fff);
  world.weather.seedRng(atmoSeed);
  world.initializeAtmosphereForMap(
    {
      seed: atmoSeed,
      climate: loadClimateKind,
      latDeg: data.params.lat,
      lonDeg: data.params.lon,
      meanElevM: (data.minElev + data.maxElev) * 0.5,
      minElevM: data.minElev,
      maxElevM: data.maxElev,
      dayOfYear: loadClock.dayOfYear,
      startHour: loadClock.hour,
      snowEnabled: snowCfg.enabled,
      baseSnowLineM: snowCfg.baseSnowLineM,
    },
    data.initialAtmosphere,
  );
  world.vegetation.setSnowConfig(snowCfg.enabled, snowCfg.baseSnowLineM);
  world.livingGrass.setSnowConfig(snowCfg.enabled, snowCfg.baseSnowLineM);
  const eco = data.ecology;
  const hasEcoMask = !!(eco && eco.warpedBiomeMask.length === eco.size * eco.size);
  const gridN = data.gridSize;
  const hasBankMask = data.bankMask && data.bankMask.length === gridN * gridN;
  const hasBankWeight = data.bankWeight && data.bankWeight.length === gridN * gridN;

  const ecoScale = computeBiomeScaleFactor(data.sizeM);
  const regionWaveM = lerp(520, 1380, hash1D(mapSeed, 5101)) * ecoScale;
  const subRegionWaveM = lerp(380, 760, hash1D(mapSeed, 5113)) * ecoScale;
  const regionFreq = 1.0 / Math.max(120, regionWaveM);
  const subRegionFreq = 1.0 / Math.max(100, subRegionWaveM);
  const regionWarpAmpM = lerp(110, 260, hash1D(mapSeed, 5129)) * ecoScale;
  const ecoSizeRef = eco?.size ?? Math.min(gridN, 128);
  const ecoCellM = data.sizeM / Math.max(1, ecoSizeRef - 1);
  const texSizeRef = Math.min(512, gridN);
  // Match heightfieldWorld.ts domain-warped biome mask upsampling so ground flora never forms square texel blocks
  const upsampleWarpM = eco && eco.size < texSizeRef ? Math.min(68, ecoCellM * 1.15) : 0;
  const biomeWarpFreq = 0.0095 * (55 / Math.max(16, ecoCellM));
  const biomeWarpSeed = ((Math.round(data.params.lat * 1000) * 73856093) ^ (Math.round(data.params.lon * 1000) * 19349663)) >>> 0;
  const valStep = Math.max(2, Math.min(4, Math.round(ecoSizeRef / 48)));
  const valDistM = Math.max(12, ecoCellM * valStep);
  const absLatConst = Math.abs(data.params.lat);
  let cachedSeasonDay = -1;
  let cachedRawSeason: ReturnType<typeof getSeasonFromDayOfYear> = 'summer';

  world.vegetation.setWaterExclusion((wx, wz) => heightfieldWorld.getWaterSignedDistance(wx, wz), 5);
  world.vegetation.setChunkField('hf', -data.halfM, -data.halfM, data.sizeM, forestField);
  const groundCtxProvider = (wx: number, wz: number, out: GroundContext): void => {
    const u = clamp((wx + data.halfM) / data.sizeM, 0, 1);
    const v = clamp((wz + data.halfM) / data.sizeM, 0, 1);
    const bx = clamp(Math.round(u * (gridN - 1)), 0, gridN - 1);
    const bz = clamp(Math.round(v * (gridN - 1)), 0, gridN - 1);
    const bi = bz * gridN + bx;
    const bankCode = hasBankMask ? data.bankMask[bi] : 0;
    const bankWByte = hasBankWeight ? data.bankWeight[bi] : 0;
    out.bankCode = bankCode;
    out.bankWeight = bankWByte / 255;

    const wDist = heightfieldWorld.getWaterSignedDistance(wx, wz);
    out.waterDistM = wDist;

    if (hasEcoMask && eco) {
      let uBiome = u;
      let vBiome = v;
      if (upsampleWarpM > 0 && bankWByte <= 60 && wDist > 0.8) {
        const dxM = (fbm2D(wx * biomeWarpFreq, wz * biomeWarpFreq, 2, biomeWarpSeed + 131) - 0.5) * 2.0 * upsampleWarpM;
        const dzM = (fbm2D(wx * biomeWarpFreq + 17.3, wz * biomeWarpFreq - 11.7, 2, biomeWarpSeed + 277) - 0.5) * 2.0 * upsampleWarpM;
        uBiome = clamp(u + dxM / data.sizeM, 0, 1);
        vBiome = clamp(v + dzM / data.sizeM, 0, 1);
      }
      const ex = clamp(Math.round(uBiome * (eco.size - 1)), 0, eco.size - 1);
      const ez = clamp(Math.round(vBiome * (eco.size - 1)), 0, eco.size - 1);
      out.biomeCode = eco.warpedBiomeMask[ez * eco.size + ex];
    } else {
      out.biomeCode = data.biomeMask[bi];
    }

    const elev = sampler.heightAt(wx, wz) ?? data.minElev;
    // 4-tap macro aspect & valley concavity matching computeMapEcology
    const vhL = sampler.heightAt(wx - valDistM, wz) ?? elev;
    const vhR = sampler.heightAt(wx + valDistM, wz) ?? elev;
    const vhU = sampler.heightAt(wx, wz - valDistM) ?? elev;
    const vhD = sampler.heightAt(wx, wz + valDistM) ?? elev;
    const vdz = (vhD - vhU) / (2 * valDistM);
    const vdx = (vhR - vhL) / (2 * valDistM);
    const vnLen = Math.hypot(-vdx, 1, -vdz) || 1;
    const macroNorth = clamp(vdz / vnLen, -1, 1);
    const ringMean = (vhL + vhR + vhU + vhD) * 0.25;
    const valley = clamp((ringMean - elev) / Math.max(10, valDistM * 0.16), -0.5, 1.0);
    out.valley = valley;

    // Fine 8m slope lookup (falls back cleanly inside height bounds)
    const slope = computeTerrainSlopeDeg(wx, wz);
    out.slopeDeg = slope;
    const localTl = computeLocalTreeLineM(wx, wz, treeLineM, mapSeed);
    const altR = clamp(elev / Math.max(80, localTl), 0, 1.5);
    out.altRatio = altR;

    // Deterministic macro + sub-region noise matching computeMapEcology
    const macroNoise = domainWarpedFbm(wx, wz, regionFreq, regionWarpAmpM, mapSeed + 5119, 2);
    const subNoise = fbm2D(wx * subRegionFreq, wz * subRegionFreq, 2, mapSeed + 5237);
    const blendNoise = clamp(macroNoise * 0.72 + subNoise * 0.28, 0, 1);

    const climate = estimateTemperatureAndMoisture({
      absLat: absLatConst,
      altRatio: altR,
      northFacing: macroNorth,
      waterDistM: wDist,
      valley,
      slopeDeg: slope,
      noise: blendNoise,
    });
    out.moisture = climate.moistureNorm;
    out.tempNorm = climate.tempNorm;
    out.absLat = absLatConst;

    const doy = world.clock.getState().dayOfYear;
    if (doy !== cachedSeasonDay) {
      cachedSeasonDay = doy;
      cachedRawSeason = getSeasonFromDayOfYear(doy, data.params.lat);
    }
    const rawSeason = cachedRawSeason;

    if (snowCfg.enabled && elev > snowCfg.baseSnowLineM - 160) {
      const ridgeCurv = clamp(-((ringMean - elev) / valDistM) * 6.5, -1, 1);
      const s = evaluateSnowAt({
        wx,
        wz,
        elevM: elev,
        slopeDeg: slope,
        ridgeCurv,
        northFacing: macroNorth,
        baseSnowLineM: snowCfg.baseSnowLineM,
        enabled: true,
        seed: mapSeed,
      });
      out.snowCoverage = s.coverage;
      out.snowDeep = s.deep;
    } else {
      out.snowCoverage = 0;
      out.snowDeep = 0;
    }
    // World terrain & foliage stay green below the snowline regardless of real-world wall-clock date;
    // keep strict winter gating on snowy patches while letting snow-free forests grow autumn fungi/flora.
    out.season = rawSeason === 'winter' && out.snowCoverage <= 0.08 && out.snowDeep <= 0.05 ? 'autumn' : rawSeason;
  };
  world.vegetation.setGroundContext(mapSeed, groundCtxProvider);
  world.livingGrass.setContextProviders(
    mapSeed,
    (wx, wz) => world.vegetation.sampleForestAt(wx, wz),
    groundCtxProvider,
  );

  const mapParadiseCw = lookupClimateWeights(data.params.lat, data.params.lon);
  const isParadiseMap =
    mapParadiseCw.tropicalParadise > 0.25 && !isDryTropicalCoastBlocked(mapParadiseCw);
  const isForestPointForGlade = (x: number, z: number): boolean => {
    const h = sampler.heightAt(x, z);
    if (h === null || !Number.isFinite(h) || h >= treeLineM * 0.90) return false;
    if (heightfieldWorld.getWaterSignedDistance(x, z) <= 14) return false;
    if (computeTerrainSlopeDeg(x, z) >= 34) return false;
    const eco = data.ecology;
    if (eco && eco.warpedBiomeMask.length === eco.size * eco.size) {
      const ex = clamp(Math.round(((x + data.halfM) / data.sizeM) * (eco.size - 1)), 0, eco.size - 1);
      const ez = clamp(Math.round(((z + data.halfM) / data.sizeM) * (eco.size - 1)), 0, eco.size - 1);
      return eco.warpedBiomeMask[ez * eco.size + ex] === BIOME_FOREST;
    }
    const gx = clamp(Math.round(((x + data.halfM) / data.sizeM) * (data.gridSize - 1)), 0, data.gridSize - 1);
    const gz = clamp(Math.round(((z + data.halfM) / data.sizeM) * (data.gridSize - 1)), 0, data.gridSize - 1);
    return data.biomeMask[gz * data.gridSize + gx] === BIOME_FOREST;
  };
  const isGladeSurrounded = (g: { cx: number; cz: number; radiusM: number; aspect: number; angle: number }): boolean => {
    const ca = Math.cos(g.angle);
    const sa = Math.sin(g.angle);
    const rxBase = g.radiusM * Math.max(1, g.aspect);
    const rzBase = g.radiusM;
    let innerHits = 0;
    let outerHits = 0;
    for (let k = 0; k < 8; k++) {
      const theta = (k * Math.PI) / 4;
      const lx = Math.cos(theta) * rxBase;
      const lz = Math.sin(theta) * rzBase;
      const rx = lx * ca - lz * sa;
      const rz = lx * sa + lz * ca;
      if (isForestPointForGlade(g.cx + rx * 1.22, g.cz + rz * 1.22)) innerHits++;
      if (isForestPointForGlade(g.cx + rx * 1.55, g.cz + rz * 1.55)) outerHits++;
    }
    return innerHits >= 6 && outerHits >= 6;
  };

  if (isParadiseMap) {
    syncGladeUniforms([]);
  } else if (data.sunnyGlades !== undefined) {
    syncGladeUniforms(data.sunnyGlades.filter(isGladeSurrounded));
  } else {
    const organicGlades = findSunnyGladeSites({
      halfM: data.halfM,
      seedLat: data.params.lat,
      seedLon: data.params.lon,
      treeLineM,
      getHeight: (x, z) => sampler.heightAt(x, z),
      getWaterDistM: (x, z) => heightfieldWorld.getWaterSignedDistance(x, z),
      getSlopeDeg: computeTerrainSlopeDeg,
      isSnowy: (x, z) => {
        if (!snowCfg.enabled) return false;
        const h = sampler.heightAt(x, z);
        if (h === null || !Number.isFinite(h)) return false;
        return (
          evaluateSnowAt({
            wx: x,
            wz: z,
            elevM: h,
            slopeDeg: computeTerrainSlopeDeg(x, z),
            baseSnowLineM: snowCfg.baseSnowLineM,
            enabled: true,
            seed: mapSeed,
          }).coverage > 0.04
        );
      },
      isForest: isForestPointForGlade,
      isForestOrGrass: (x, z) => {
        const gx = clamp(Math.round(((x + data.halfM) / data.sizeM) * (data.gridSize - 1)), 0, data.gridSize - 1);
        const gz = clamp(Math.round(((z + data.halfM) / data.sizeM) * (data.gridSize - 1)), 0, data.gridSize - 1);
        const eco = data.ecology;
        if (eco && eco.warpedBiomeMask.length === eco.size * eco.size) {
          const ex = clamp(Math.round(((x + data.halfM) / data.sizeM) * (eco.size - 1)), 0, eco.size - 1);
          const ez = clamp(Math.round(((z + data.halfM) / data.sizeM) * (eco.size - 1)), 0, eco.size - 1);
          const b = eco.warpedBiomeMask[ez * eco.size + ex];
          return b === BIOME_FOREST || b === BIOME_GRASS;
        }
        const b = data.biomeMask[gz * data.gridSize + gx];
        return b === BIOME_FOREST || b === BIOME_GRASS;
      },
      maxSites: 2,
      ensureOneFallback: false,
    });
    syncGladeUniforms(organicGlades);
  }

  world.setBakedMap(
    data.bakedTrees ?? null,
    data.removedTreeIds ?? [],
    data.halfM,
    userOptions.forest.farForestDistM,
  );
  world.bakedTrees.setSnowConfig(snowCfg.enabled, snowCfg.baseSnowLineM, mapSeed);
  world.bakedTrees.setTierDistances(
    userOptions.forest.fullTreeDistM,
    userOptions.forest.billboardDistM,
    userOptions.forest.farForestDistM,
  );
  world.vegetation.setUndergrowthDensityScale(userOptions.forest.undergrowthDensity);
  world.livingGrass.setDensityScale(userOptions.forest.undergrowthDensity);

  // Restore saved player state when present, otherwise use safe spawn
  resetPlayerWaterState();
  resetUnderwaterVisuals();
  if (data.playerState) {
    const ps = data.playerState;
    player.x = ps.x;
    player.y = ps.y;
    player.z = ps.z;
    player.vy = 0;
    player.grounded = false;
    player.waitingForTerrain = false;
    controls.yaw = ps.yaw;
    controls.pitch = ps.pitch;
    controls.flyMode = ps.flyMode;
    world.clock.setTime(ps.timeHour);
    const parsedDate = new Date(ps.timeDateIso);
    if (!Number.isNaN(parsedDate.getTime())) world.clock.setDate(parsedDate);
  } else {
    const spawn = heightfieldWorld.getSafeSpawnPoint();
    const groundY = sampler.heightAt(spawn.x, spawn.z) ?? spawn.y ?? data.minElev;
    player.x = spawn.x;
    player.z = spawn.z;
    player.y = groundY + CONFIG.PLAYER_EYE_HEIGHT_M + 0.35;
    player.vy = 0;
    player.grounded = false;
    player.waitingForTerrain = false;
    controls.yaw = 0.25;
    controls.pitch = -0.06;
    controls.flyMode = false;
    world.clock.setTime(userOptions.picture.timeHour);
  }

  // Apply configured placed-torch light pool budget strictly on map load (never mid-play)
  placedTorches.setLightBudgetForLoad(resolvePlacedTorchLightCount(userOptions.graphics.placedTorchLights));
  _aimQuery.mapHalfM = data.halfM;

  // Restore saved removed fallen logs / stumps / ground stones / saplings
  world.setRemovedWoodKeys(data.removedLogKeys ?? [], data.removedStumpKeys ?? []);
  world.setRemovedStoneKeys(data.removedStoneKeys ?? []);
  world.setRemovedSaplingKeys(data.removedSaplingKeys ?? []);

  // Restore saved torches & full 1..9 hotbar slots (backward-safe defaults: [] and 16 torches)
  const loadedCount =
    typeof data.torchCount === 'number' && Number.isFinite(data.torchCount)
      ? data.torchCount
      : DEFAULT_INITIAL_TORCHES;
  hotbar.state.loadSlotsSnapshot(data.hotbarSlots, loadedCount);
  hotbar.state.loadBagSnapshot(data.bagSlots);
  placedTorches.loadRecords(data.placedTorches);
  placedCampfires.loadRecords(data.placedCampfires);
  placedLogStools.loadRecords(data.placedLogStools);
  physicalLogs.loadRecords(data.physicalLogs);
  _physicsTreesDirty = true;
  _dropSurfacesDirty = true;
  for (const st of placedLogStools.getRecords()) {
    physicalLogs.wakeNear(st.x, st.z, 2.5);
  }
  if (data.removedTreeIds && data.removedTreeIds.length > 0) {
    const refunded = placedTorches.removeAttachedToTreeIds(new Set(data.removedTreeIds), false);
    if (refunded.length > 0) {
      hotbar.state.addTorch(refunded.length);
    }
  }
  hotbar.syncSlots();

  world.bakedTrees.warmAround(player.x, player.z);
  world.livingGrass.warmAround(player.x, player.z);
  outerLandscape.warmAround(player.x, player.z);
  // Loaded maps start clean; unsaved newly generated maps prompt before leaving
  savedSnapshot = meta ? captureSnapshot() : null;

  document.body.dataset.mode = 'generated';
  showScreen('game');
  // Pre-compile all active scene shaders & perform initial sun shadow bake during load
  // so shadow re-bakes and placing/selecting torches never stutter mid-play.
  sunShadows.markDirty();
  woodChopping.warmMaterials();
  renderer.compile(scene, camera);
  renderWorldFrame(0);
}

// Approved hotkeys only: F (fly in controls), Esc (pause), plus hidden B (biomes) & P (weather)
controls.onToggle('pause', () => {
  if (appScreen !== 'game') return;
  if (optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen() || inventoryPanel.isOpen() || pauseMenu.isOpen()) return;
  openPauseMenu();
});

controls.onToggle('biomes', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen()) return;
  biomePanel.toggle();
});

controls.onToggle('weather', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen()) return;
  weatherPanel.toggle();
});

controls.onToggle('torchRotate', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen() || inventoryPanel.isOpen()) return;
  if (physicalLogs.isCarrying()) {
    physicalLogs.rotateCarriedStep();
    return;
  }
  if (hotbar.state.isCampfireHeld()) {
    placedCampfires.rotatePreviewStep();
    return;
  }
  if (isWoodItemId(hotbar.state.getHeldHandItem())) {
    placedLogStools.rotatePreviewStep();
    return;
  }
  if (!hotbar.state.isTorchHeld()) return;
  placedTorches.rotatePreviewStep();
});

// Claim KeyF while aiming directly at a placed campfire (or while seated) so F adds fuel / never toggles fly on a stool
controls.setFlyGuard(() => (
  appScreen === 'game' &&
  !paused &&
  controls.isLocked &&
  !camUnderwater &&
  !optionsPanel.isOpen() &&
  !loadMapPanel.isOpen() &&
  !biomePanel.isOpen() &&
  !weatherPanel.isOpen() &&
  !inventoryPanel.isOpen() &&
  (lastCampfireAim.aimedCampfireId !== null || sittingStoolId !== null)
));

controls.onToggle('campfireFuel', () => {
  if (appScreen !== 'game' || paused || !controls.isLocked || camUnderwater || inventoryPanel.isOpen()) return;
  const cfId = lastCampfireAim.aimedCampfireId;
  if (!cfId) return;
  const fuelSrc = chooseCampfireFuelItem(hotbar.state);
  if (!fuelSrc) return;
  const added = placedCampfires.addFuel(cfId, fuelSrc.seconds);
  if (added <= 0) return;
  const consumed = hotbar.state.consumeInventoryItem(fuelSrc.item, 1);
  if (!consumed.ok) return;
  hotbar.syncSlots(consumed.touchedHotbar);
  if (currentMapData) {
    currentMapData.hotbarSlots = hotbar.state.getSlotsSnapshot();
    currentMapData.bagSlots = hotbar.state.getBagSnapshot();
    currentMapData.torchCount = hotbar.state.getTorchCount();
  }
  audio.playCampfireFuel();
  persistCampfireState();
  persistTorchState();
});

controls.onToggle('torchToggle', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen()) return;
  // Already sitting on a log stool: E toggles an aimed campfire, otherwise stands back up cleanly
  if (sittingStoolId) {
    if (controls.isLocked && !camUnderwater && !inventoryPanel.isOpen() && lastCampfireAim.aimedCampfireId) {
      const result = placedCampfires.toggleLit(lastCampfireAim.aimedCampfireId);
      if (result === 'lit') {
        audio.playCampfireLight();
        persistCampfireState();
      } else if (result === 'extinguished') {
        audio.playCampfireExtinguish();
        persistCampfireState();
      }
      return;
    }
    standUpFromLogStool();
    return;
  }
  // Currently carrying a physical fallen log: E sets it down cleanly in front of the player
  if (controls.isLocked && !inventoryPanel.isOpen() && physicalLogs.isCarrying()) {
    camera.getWorldDirection(_aimDir);
    const placed = physicalLogs.dropCarried(_playerVec, _aimDir, sampler);
    if (placed) {
      audio.playWoodPickup();
      persistPhysicalLogsState();
    }
    return;
  }
  // Aiming directly at a campfire lets E light/extinguish it
  if (controls.isLocked && !camUnderwater && !inventoryPanel.isOpen() && lastCampfireAim.aimedCampfireId) {
    const result = placedCampfires.toggleLit(lastCampfireAim.aimedCampfireId);
    if (result === 'lit') {
      audio.playCampfireLight();
      persistCampfireState();
    } else if (result === 'extinguished') {
      audio.playCampfireExtinguish();
      persistCampfireState();
    }
    return;
  }
  // Aiming directly at a placed log stool lets E sit down on it
  if (controls.isLocked && !camUnderwater && !inventoryPanel.isOpen() && lastLogStoolAim.aimedStoolId) {
    const pose = placedLogStools.getSeatPose(lastLogStoolAim.aimedStoolId);
    if (pose) {
      controls.flyMode = false;
      sitReturnX = player.x;
      sitReturnZ = player.z;
      sitEnteredAtMs = performance.now();
      sittingStoolId = pose.id;
      player.vy = 0;
      player.grounded = true;
      player.crouchOffset = 0;
      player.bobOffsetY = 0;
      return;
    }
  }
  // Aiming directly at a placed torch keeps E toggling/relighting it
  if (controls.isLocked && !camUnderwater && !inventoryPanel.isOpen() && lastAimEval.aimedTorchId) {
    const nowLit = placedTorches.toggleLit(lastAimEval.aimedTorchId);
    if (nowLit !== null) {
      if (nowLit) audio.playTorchRelight();
      else audio.playTorchExtinguish();
      persistTorchState();
    }
    return;
  }
  // Aiming at a natural fallen log (dynamic or procedural) lets E pick it up bare-handed
  if (
    controls.isLocked &&
    !camUnderwater &&
    !inventoryPanel.isOpen() &&
    lastPhysicalLogAim &&
    lastPhysicalLogAim.source !== 'carried'
  ) {
    let targetId = lastPhysicalLogAim.id;
    if (lastPhysicalLogAim.source === 'procedural' && lastPhysicalLogAim.procedural) {
      const proc = lastPhysicalLogAim.procedural;
      const promoted = physicalLogs.promoteProceduralLog(proc, sampler);
      world.removeLogByKey(proc.key);
      if (currentMapData) currentMapData.removedLogKeys = world.getRemovedLogKeys();
      targetId = promoted.id;
    }
    if (targetId && physicalLogs.pickUp(targetId)) {
      audio.playWoodPickup();
      persistPhysicalLogsState();
      return;
    }
  }
  inventoryPanel.toggle();
});

controls.onMouseAction('secondary', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen() || inventoryPanel.isOpen()) return;
  if (camUnderwater || sittingStoolId) return;
  if (hotbar.state.isCampfireHeld()) {
    const ev = lastCampfireAim.placement;
    if (!ev || !ev.valid) return;
    const consumed = hotbar.state.consumeInventoryItem('campfire', 1);
    if (!consumed.ok) return;
    placedCampfires.placeFromEval(ev, CAMPFIRE_INITIAL_FUEL_S);
    _dropSurfacesDirty = true;
    hotbar.syncSlots(consumed.touchedHotbar);
    if (currentMapData) {
      currentMapData.hotbarSlots = hotbar.state.getSlotsSnapshot();
      currentMapData.bagSlots = hotbar.state.getBagSnapshot();
    }
    audio.playCampfirePlace();
    persistCampfireState();
    return;
  }
  const heldWood = hotbar.state.getHeldHandItem();
  if (isWoodItemId(heldWood)) {
    const ev = lastLogStoolAim.placement;
    if (!ev || !ev.valid) return;
    const consumed = hotbar.state.consumeInventoryItem(heldWood, 1);
    if (!consumed.ok) return;
    placedLogStools.placeFromEval(ev, heldWood);
    _physicsTreesDirty = true;
    physicalLogs.wakeNear(ev.x, ev.z, 2.5);
    hotbar.syncSlots(consumed.touchedHotbar);
    if (currentMapData) {
      currentMapData.hotbarSlots = hotbar.state.getSlotsSnapshot();
      currentMapData.bagSlots = hotbar.state.getBagSnapshot();
    }
    audio.playWoodChop();
    persistLogStoolState();
    return;
  }
  if (!hotbar.state.isTorchHeld()) return;
  const hit = lastAimEval.placementHit;
  if (!hit) return;
  if (!hotbar.state.consumeTorch()) return;
  placedTorches.placeFromHit(hit);
  _physicsTreesDirty = true;
  hotbar.syncCount();
  audio.playTorchPlace();
  persistTorchState();
});

function performChopHit(): void {
  if (camUnderwater) return;
  const held = hotbar.state.getHeldHandItem();
  if (!lastChopTarget) {
    if (isStoneToolItemId(held)) {
      heldItem.triggerSwing(held === 'stone_sword' ? 0.24 : 0.26);
    }
    return;
  }
  const hit = lastChopTarget;
  const cooldownS = getChopCooldownForItem(held, hit.kind);
  if (!chopTracker.canSwing(elapsed, cooldownS)) return;

  // Breakable ground stones break in 1 hit with NO progress bar and drop 1 stone item
  if (hit.kind === 'stone') {
    chopTracker.applyHit(hit, elapsed);
    chopPunchTimer = held === 'stone_pickaxe' ? 0.08 : 0.09;
    heldItem.triggerSwing(held === 'stone_pickaxe' ? 0.22 : 0.24);
    audio.playStoneBreak();
    woodChopping.spawnHitSplinters(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, 5, 'stone');
    woodChopping.spawnHitSplinters(hit.x, hit.y + 0.04, hit.z, 0, 1, 0, 2, 'dust');
    chopBar.hide();
    world.removeStoneByKey(hit.key);
    _dropSurfacesDirty = true;
    woodChopping.spawnWoodDropsBurst(
      hit.originX,
      hit.originY + 0.18,
      hit.originZ,
      hit.originX,
      hit.originY + 0.18,
      hit.originZ,
      1,
      'stone',
    );
    lastChopTarget = null;
    return;
  }

  // Small saplings/little trees break easily in 1-2 hits and drop only sticks (max 4-5)
  if (hit.kind === 'sapling') {
    const damage = getChopDamageForItem(held, hit.kind);
    const res = chopTracker.applyHit(hit, elapsed, damage);
    chopPunchTimer = held === 'stone_axe' ? 0.08 : 0.10;
    heldItem.triggerSwing(held === 'stone_axe' ? 0.21 : 0.25);
    audio.playWoodChop();
    woodChopping.spawnHitSplinters(
      hit.x,
      hit.y,
      hit.z,
      hit.nx,
      hit.ny,
      hit.nz,
      res.broken ? 5 : 3,
      'wood',
      'wood_oak',
    );
    woodChopping.spawnHitSplinters(
      hit.x,
      hit.y + 0.12,
      hit.z,
      hit.nx,
      hit.ny,
      hit.nz,
      res.broken ? 6 : 3,
      'leaf',
      'wood_oak',
    );

    if (!res.broken) {
      chopBar.show(
        {
          label: res.label,
          hp: res.hp,
          maxHp: res.maxHp,
          remainingRatio: res.remainingRatio,
        },
        true,
      );
      return;
    }

    chopBar.hide();
    audio.playWoodBreak();
    if (hit.treeId !== undefined) {
      removeWorldTreeById(hit.treeId);
    } else {
      world.removeSaplingByKey(hit.key);
    }
    woodChopping.spawnWoodDropsBurst(
      hit.originX - 0.18,
      hit.originY + 0.45,
      hit.originZ - 0.18,
      hit.originX + 0.18,
      hit.originY + 0.45,
      hit.originZ + 0.18,
      res.dropCount,
      'stick',
    );
    lastChopTarget = null;
    return;
  }

  const treeInfo = hit.kind === 'tree' && hit.treeId !== undefined
    ? world.getTreeVisualInfo(hit.treeId)
    : null;
  const woodItem: WoodItemId = hit.kind === 'tree'
    ? (treeInfo ? speciesToWoodItemId(treeInfo.species) : 'wood_oak')
    : (hit.woodItem ?? 'wood_oak');

  const damage = getChopDamageForItem(held, hit.kind);
  const res = chopTracker.applyHit(hit, elapsed, damage);
  chopPunchTimer = held === 'stone_axe' ? 0.08 : 0.11;
  heldItem.triggerSwing(held === 'stone_axe' ? 0.21 : 0.26);
  audio.playWoodChop();
  woodChopping.spawnHitSplinters(
    hit.x,
    hit.y,
    hit.z,
    hit.nx,
    hit.ny,
    hit.nz,
    res.broken ? 7 : 4,
    'wood',
    woodItem,
  );

  if (!res.broken) {
    chopBar.show(
      {
        label: res.label,
        hp: res.hp,
        maxHp: res.maxHp,
        remainingRatio: res.remainingRatio,
      },
      true,
    );
    return;
  }

  chopBar.hide();
  audio.playWoodBreak();
  if (hit.kind === 'tree' && hit.treeId !== undefined) {
    removeWorldTreeById(hit.treeId);
    const stickDrops = computeTreeStickDropCount(hit.heightM, hit.radiusM);
    if (treeInfo) {
      woodChopping.spawnFallingTree(treeInfo, _playerVec.x, _playerVec.z, res.dropCount, stickDrops);
    } else {
      const fDir = computeFallDirectionXZ(hit.originX, hit.originZ, _playerVec.x, _playerVec.z, hit.treeId);
      const startDist = 1.0;
      const endDist = Math.min(hit.heightM * 0.65, 10.5);
      const ax = hit.originX + fDir.dx * startDist;
      const az = hit.originZ + fDir.dz * startDist;
      const bx = hit.originX + fDir.dx * endDist;
      const bz = hit.originZ + fDir.dz * endDist;
      const ay = sampler.heightAt(ax, az) ?? hit.originY;
      const by = sampler.heightAt(bx, bz) ?? hit.originY;
      physicalLogs.spawnFromFallenTree(
        {
          treeId: hit.treeId,
          woodItem,
          species: 1,
          heightM: hit.heightM,
          trunkRadiusM: hit.radiusM,
          ax,
          ay,
          az,
          bx,
          by,
          bz,
          seed: ((hit.treeId * 0.61803398875) % 1 + 1) % 1,
        },
        sampler,
      );
      persistPhysicalLogsState();
      if (stickDrops > 0) {
        woodChopping.spawnWoodDropsBurst(
          hit.originX + 0.4,
          hit.originY + 0.6,
          hit.originZ - 0.3,
          hit.originX + 1.8,
          hit.originY + 0.6,
          hit.originZ + 0.3,
          stickDrops,
          'stick',
        );
      }
    }
  } else if (hit.kind === 'log') {
    world.removeLogByKey(hit.key);
    woodChopping.spawnWoodDropsBurst(
      hit.ax ?? hit.originX,
      hit.ay ?? hit.originY,
      hit.az ?? hit.originZ,
      hit.bx ?? hit.originX,
      hit.by ?? hit.originY,
      hit.bz ?? hit.originZ,
      res.dropCount,
      woodItem,
    );
  } else {
    world.removeStumpByKey(hit.key);
    _physicsTreesDirty = true;
    _dropSurfacesDirty = true;
    woodChopping.spawnWoodDropsBurst(
      hit.originX - 0.25,
      hit.originY + 0.35,
      hit.originZ - 0.25,
      hit.originX + 0.25,
      hit.originY + 0.35,
      hit.originZ + 0.25,
      res.dropCount,
      woodItem,
    );
  }
  lastChopTarget = null;
}

function performCampfireHit(cfId: string): void {
  if (camUnderwater) return;
  const rec = placedCampfires.getRecordById(cfId);
  if (!rec) return;
  const held = hotbar.state.getHeldHandItem();
  const cooldownS = getChopCooldownForItem(held, 'campfire');
  if (!chopTracker.canSwing(elapsed, cooldownS)) return;

  const hit: ChopTargetHit = {
    kind: 'campfire',
    key: `cf:${cfId}`,
    label: 'Campfire',
    dist: 0,
    x: rec.x,
    y: rec.y + 0.22,
    z: rec.z,
    nx: 0,
    ny: 1,
    nz: 0,
    originX: rec.x,
    originY: rec.y,
    originZ: rec.z,
    heightM: 0.5,
    radiusM: 0.56,
  };
  const damage = getChopDamageForItem(held, 'campfire');
  const res = chopTracker.applyHit(hit, elapsed, damage);
  chopPunchTimer = held === 'stone_axe' ? 0.08 : 0.11;
  heldItem.triggerSwing(held === 'stone_axe' ? 0.21 : 0.26);
  audio.playWoodChop();
  woodChopping.spawnHitSplinters(
    rec.x,
    rec.y + 0.20,
    rec.z,
    0,
    1,
    0,
    res.broken ? 5 : 3,
    'wood',
    'wood_oak',
  );
  woodChopping.spawnHitSplinters(
    rec.x,
    rec.y + 0.12,
    rec.z,
    0,
    1,
    0,
    res.broken ? 5 : 2,
    'stone',
  );

  if (!res.broken) {
    chopBar.show(
      {
        label: res.label,
        hp: res.hp,
        maxHp: res.maxHp,
        remainingRatio: res.remainingRatio,
      },
      true,
    );
    return;
  }

  chopBar.hide();
  const broken = placedCampfires.breakCampfire(cfId);
  if (!broken) return;
  _dropSurfacesDirty = true;
  audio.playWoodBreak();
  audio.playStoneBreak();
  woodChopping.spawnHitSplinters(broken.x, broken.y + 0.08, broken.z, 0, 1, 0, 3, 'dust');
  const drops = computeCampfireBreakDrops();
  woodChopping.spawnWoodDropsBurst(
    broken.x - 0.35,
    broken.y + 0.24,
    broken.z - 0.35,
    broken.x + 0.35,
    broken.y + 0.24,
    broken.z + 0.35,
    drops.sticks,
    'stick',
  );
  woodChopping.spawnWoodDropsBurst(
    broken.x - 0.42,
    broken.y + 0.18,
    broken.z + 0.32,
    broken.x + 0.42,
    broken.y + 0.18,
    broken.z - 0.32,
    drops.stones,
    'stone',
  );
  lastCampfireAim = _emptyCampfireAim;
  persistCampfireState();
}

function performLogStoolHit(stoolId: string): void {
  if (camUnderwater) return;
  const rec = placedLogStools.getRecordById(stoolId);
  if (!rec) return;
  const held = hotbar.state.getHeldHandItem();
  const cooldownS = getChopCooldownForItem(held, 'log_stool');
  if (!chopTracker.canSwing(elapsed, cooldownS)) return;

  const hit: ChopTargetHit = {
    kind: 'log_stool',
    key: `ls:${stoolId}`,
    label: 'Log Seat',
    dist: 0,
    x: rec.x,
    y: rec.y + 0.25,
    z: rec.z,
    nx: 0,
    ny: 1,
    nz: 0,
    originX: rec.x,
    originY: rec.y,
    originZ: rec.z,
    heightM: 0.48,
    radiusM: 0.23,
  };
  const damage = getChopDamageForItem(held, 'log_stool');
  const res = chopTracker.applyHit(hit, elapsed, damage);
  chopPunchTimer = held === 'stone_axe' ? 0.08 : 0.11;
  heldItem.triggerSwing(held === 'stone_axe' ? 0.21 : 0.26);
  audio.playWoodChop();
  woodChopping.spawnHitSplinters(
    rec.x,
    rec.y + 0.24,
    rec.z,
    0,
    1,
    0,
    res.broken ? 6 : 3,
    'wood',
    rec.woodItem,
  );

  if (!res.broken) {
    chopBar.show(
      {
        label: res.label,
        hp: res.hp,
        maxHp: res.maxHp,
        remainingRatio: res.remainingRatio,
      },
      true,
    );
    return;
  }

  chopBar.hide();
  if (sittingStoolId === stoolId) standUpFromLogStool();
  const broken = placedLogStools.breakLogStool(stoolId);
  if (!broken) return;
  _physicsTreesDirty = true;
  audio.playWoodBreak();
  woodChopping.spawnWoodDropsBurst(
    broken.x - 0.15,
    broken.y + 0.30,
    broken.z - 0.15,
    broken.x + 0.15,
    broken.y + 0.30,
    broken.z + 0.15,
    1,
    broken.woodItem,
  );
  lastLogStoolAim = _emptyLogStoolAim;
  persistLogStoolState();
}

controls.onMouseAction('primary', () => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen() || inventoryPanel.isOpen()) return;
  // 1) Breaking a placed torch takes priority when aimed directly at it (click only, not hold)
  const id = lastAimEval.aimedTorchId;
  if (id) {
    const broken = placedTorches.breakTorch(id);
    if (!broken) return;
    _physicsTreesDirty = true;
    const res = hotbar.state.addItem('torch', 1, undefined, true);
    hotbar.syncSlots(res.touchedSlots);
    audio.playTorchBreak();
    persistTorchState();
    return;
  }

  // 2) Breaking a placed campfire in max 2 hits (drops sticks and 3-4 stones)
  if (lastCampfireAim.aimedCampfireId) {
    performCampfireHit(lastCampfireAim.aimedCampfireId);
    return;
  }

  // 3) Breaking a placed log seat in max 2 hits (returns the matching wood log)
  if (lastLogStoolAim.aimedStoolId && lastLogStoolAim.aimedStoolId !== sittingStoolId) {
    performLogStoolHit(lastLogStoolAim.aimedStoolId);
    return;
  }

  // 4) Bare-hand freeform cutting & wood-resource harvesting on any fallen log (ground, procedural, or carried)
  if (lastPhysicalLogAim) {
    if (!lastPhysicalLogAim.hit.canCut && !lastPhysicalLogAim.hit.canHarvest) return;
    camera.getWorldDirection(_aimDir);
    let targetId = lastPhysicalLogAim.id;
    if (lastPhysicalLogAim.source === 'procedural' && lastPhysicalLogAim.procedural) {
      const proc = lastPhysicalLogAim.procedural;
      const promoted = physicalLogs.promoteProceduralLog(proc, sampler);
      world.removeLogByKey(proc.key);
      if (currentMapData) currentMapData.removedLogKeys = world.getRemovedLogKeys();
      targetId = promoted.id;
    }
    if (!targetId) return;

    if (!lastPhysicalLogAim.hit.canCut && lastPhysicalLogAim.hit.canHarvest) {
      const harvested = physicalLogs.harvestLog(targetId);
      if (harvested) {
        woodChopping.spawnWoodDropsBurst(
          harvested.ep.ax,
          harvested.ep.ay,
          harvested.ep.az,
          harvested.ep.bx,
          harvested.ep.by,
          harvested.ep.bz,
          harvested.yieldCount,
          harvested.log.woodItem,
        );
        woodChopping.spawnHitSplinters(
          harvested.ep.cx,
          harvested.ep.cy,
          harvested.ep.cz,
          0,
          1,
          0,
          8,
          'wood',
          harvested.log.woodItem,
        );
        chopPunchTimer = 0.14;
        audio.playWoodBreak();
        persistPhysicalLogsState();
      }
      return;
    }

    const cut = physicalLogs.cutLog(targetId, lastPhysicalLogAim.hit.t01, sampler, _aimDir);
    if (cut) {
      for (let i = 0; i < cut.harvested.length; i++) {
        const h = cut.harvested[i];
        woodChopping.spawnWoodDropsBurst(
          h.ep.ax,
          h.ep.ay,
          h.ep.az,
          h.ep.bx,
          h.ep.by,
          h.ep.bz,
          h.yieldCount,
          h.log.woodItem,
        );
      }
      woodChopping.spawnHitSplinters(
        cut.cutWorld.x,
        cut.cutWorld.y,
        cut.cutWorld.z,
        0,
        1,
        0,
        7,
        'wood',
        cut.a.woodItem,
      );
      chopPunchTimer = 0.14;
      audio.playWoodChop();
      persistPhysicalLogsState();
    }
    return;
  }

  // 5) Wood chopping: hit any standing tree, stump, or stone within reach
  performChopHit();
});

const handleHotbarKeyDown = (e: KeyboardEvent) => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen() || inventoryPanel.isOpen()) {
    return;
  }
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
    return;
  }
  if (e.code.startsWith('Digit') && e.code.length === 6) {
    const num = Number(e.code.charCodeAt(5) - 48);
    if (num >= 1 && num <= 9) hotbar.selectSlot(num - 1);
  } else if (e.code.startsWith('Numpad') && e.code.length === 7) {
    const num = Number(e.code.charCodeAt(6) - 48);
    if (num >= 1 && num <= 9) hotbar.selectSlot(num - 1);
  }
};
const handleHotbarWheel = (e: WheelEvent) => {
  if (appScreen !== 'game' || paused || optionsPanel.isOpen() || loadMapPanel.isOpen() || biomePanel.isOpen() || weatherPanel.isOpen() || inventoryPanel.isOpen()) {
    return;
  }
  if (Math.abs(e.deltaY) < 4) return;
  if (physicalLogs.isCarrying()) {
    physicalLogs.adjustCarryDistance(e.deltaY);
    return;
  }
  hotbar.cycle(e.deltaY > 0 ? 1 : -1);
};
window.addEventListener('keydown', handleHotbarKeyDown);
window.addEventListener('wheel', handleHotbarWheel, { passive: true });

function handleResize(): void {
  renderer.setSize(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight), true);
  if (userOptions.graphics.resolution === 'native') {
    const resSize = resolveResolutionSize('native', window.innerWidth, window.innerHeight);
    CONFIG.INTERNAL_W = resSize.w;
    CONFIG.INTERNAL_H = resSize.h;
    lowRes.resize(resSize.w, resSize.h);
    sharedUniforms.uResolution.value.set(resSize.w, resSize.h);
    post.updateConfig(CONFIG);
  }
  camera.aspect = lowRes.width / lowRes.height;
  camera.updateProjectionMatrix();
  torch.setAspect(camera.aspect);
  heldItem.setAspect(camera.aspect);
  if (paused) needsPausedRender = true;
}
window.addEventListener('resize', handleResize);
handleResize();

applyOptions(userOptions);
showScreen('menu');

let rafId = 0;
let disposed = false;
let prevMs = performance.now();
let elapsed = 0;
let fpsAccum = 0;
let smoothedFps = 60;

function afterDraw(cb: () => void): void {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  const poll = () => {
    if (disposed) return;
    if (sync && gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) {
      rafId = window.setTimeout(poll, 5);
    } else {
      if (sync) gl.deleteSync(sync);
      rafId = window.setTimeout(cb, 80);
    }
  };
  rafId = window.setTimeout(poll, 5);
}

const _forestFogTint = new THREE.Color(0x283623);
const _twilightHazeColor = new THREE.Color(0x9a989e);
const _gladeFogColor = new THREE.Color(0xf5d694);
const _gladeHemiSky = new THREE.Color(0xbfd9ff);
const _gladeHemiGround = new THREE.Color(0x9ea846);
const _gladeSunColor = new THREE.Color(0xffe49c);
const _oasisWhiteSunColor = new THREE.Color(0xfffdf5);
const _oasisDustFogColor = new THREE.Color(0xd9bd94);
const _oasisColdNightFogColor = new THREE.Color(0x162448);
const _oasisColdNightSky = new THREE.Color(0x284070);
const _savannaGoldenHazeColor = new THREE.Color(0xe6be78);
const _savannaDryDustColor = new THREE.Color(0xd99e62);
const _savannaOrangeSunsetColor = new THREE.Color(0xf27d32);
const _savannaWarmSunColor = new THREE.Color(0xffe19e);
const _tpHumidHazeColor = new THREE.Color(0xa6dce8);
const _tpPinkOrangeSunsetColor = new THREE.Color(0xff8e6b);
const _tpWarmSunColor = new THREE.Color(0xfff1cc);
const _tpWarmNightFogColor = new THREE.Color(0x1c2840);
const _tpWarmNightSkyColor = new THREE.Color(0x32466e);
const _uwFogColor = new THREE.Color(CONFIG.UNDERWATER_FOG_COLOR);
const _uwDeepColor = new THREE.Color(0x061b24);
const _uwNightColor = new THREE.Color(0x02080e);
const _cloudHorizonColor = new THREE.Color(CONFIG.FOG_COLOR);
const _torchBounceSky = new THREE.Color(0x5c5347);
const _torchBounceGround = new THREE.Color(0x3b3328);
const _stormFogRain = new THREE.Color(0x525d69);
const _stormFogSnow = new THREE.Color(0xa6b5c4);
const _stormFogDistant = new THREE.Color(0x4c5061);
const _stormAmbientTint = new THREE.Color(0x637180);
const _lightningFlashColor = new THREE.Color(0xdbe8ff);
const _distantFlashColor = new THREE.Color(0xb2bdd6);
const _stormBlendFog = new THREE.Color();
const _torchWorldPos = new THREE.Vector3();
const _aimDir = new THREE.Vector3();
const _aimTreesScratch: TorchTreeCollider[] = [];
const _aimLogsScratch: LogCollider[] = [];
const _aimStumpsScratch: TorchStumpCollider[] = [];
const _aimRocksScratch: TorchRockCollider[] = [];
const _aimQuery: RaycastWorldQuery = {
  heightAt: (x, z) => sampler.heightAt(x, z),
  normalAt: (x, z, out) => sampler.normalAt(x, z, out),
  isWaterAt: (x, z, y) => {
    const w = heightfieldWorld.getWaterAt(x, z);
    return w !== null && y <= w.surfaceY + 0.06;
  },
  isSnowAt: (_x, _z, y) =>
    sharedUniforms.uSnowEnabled.value > 0.5 && y >= sharedUniforms.uSnowLineM.value,
  mapHalfM: 3500,
  trees: _aimTreesScratch,
  logs: _aimLogsScratch,
  stumps: _aimStumpsScratch,
  rocks: _aimRocksScratch,
};
const _waterQuery = (wx: number, wz: number) => heightfieldWorld.getWaterAt(wx, wz);
const _waterSurfaceQuery = (wx: number, wz: number) => heightfieldWorld.getWaterAt(wx, wz)?.surfaceY ?? null;
const _forestEnv: ForestCollisionEnv = {
  collectTrunks: (px, pz, rad, out) => {
    world.collectNearbyTrunks(px, pz, rad, out);
    placedLogStools.collectColliders(px, pz, rad, out, sittingStoolId);
  },
  collectLogs: (px, pz, rad, out) => {
    world.collectNearbyLogs(px, pz, rad, out);
    physicalLogs.collectNearbyColliders(px, pz, rad, out);
  },
  shrubDensityAt: (px, pz) => world.vegetation.sampleForestAt(px, pz)?.shrubDensity ?? 0,
};

function renderWorldFrame(dtSim: number): void {
  _playerVec.set(
    player.x,
    player.y - (player.crouchOffset ?? 0) + (player.bobOffsetY ?? 0),
    player.z,
  );
  camera.position.copy(_playerVec);
  camera.rotation.y = controls.yaw;
  if (chopPunchTimer > 0) {
    chopPunchTimer = Math.max(0, chopPunchTimer - dtSim);
    const p = Math.sin((chopPunchTimer / 0.11) * Math.PI);
    camera.rotation.x = controls.pitch - p * 0.042;
    camera.rotation.z = p * 0.022;
  } else {
    camera.rotation.x = controls.pitch;
    camera.rotation.z = 0;
  }

  // Waterline transition with ±3 cm hysteresis so bobbing at the surface never flickers
  const wasCamUnderwater = camUnderwater;
  const camWater = heightfieldWorld.getWaterAt(_playerVec.x, _playerVec.z);
  if (camUnderwater) {
    if (!camWater || _playerVec.y > camWater.surfaceY + 0.03) {
      camUnderwater = false;
    } else {
      camWaterSurfaceY = camWater.surfaceY;
    }
  } else if (camWater && _playerVec.y < camWater.surfaceY - 0.03) {
    camUnderwater = true;
    camWaterSurfaceY = camWater.surfaceY;
  }

  const baseElevM = heightfieldWorld.loadedMap?.minElev ?? 0;
  const groundAtPlayer = sampler.heightAt(player.x, player.z);
  const altAboveGround = Math.max(0, _playerVec.y - (groundAtPlayer ?? baseElevM));
  const nearFar = resolveCloudCameraNearFar(altAboveGround);
  if (Math.abs(nearFar.near - lastCamNear) > 0.05) {
    camera.near = nearFar.near;
    camera.far = nearFar.far;
    camera.updateProjectionMatrix();
    lastCamNear = nearFar.near;
  }

  sharedUniforms.uCameraPos.value.copy(_playerVec);
  const activeLat = heightfieldWorld.loadedMap?.params.lat ?? origin.lat;
  sharedUniforms.uTreeLineM.value = estimateTreeLineM(activeLat);
  sharedUniforms.uBaseElevation.value = baseElevM;
  sharedUniforms.uForestMidRadiusM.value = userOptions.forest.billboardDistM;

  const yawVel = dtSim > 0.001 ? clamp((controls.yaw - prevTorchYaw) / dtSim, -6, 6) : 0;
  const pitchVel = dtSim > 0.001 ? clamp((controls.pitch - prevTorchPitch) / dtSim, -6, 6) : 0;
  prevTorchYaw = controls.yaw;
  prevTorchPitch = controls.pitch;
  hotbar.tick(dtSim);
  chopBar.tick(dtSim);

  torch.update({
    equipped: hotbar.state.isTorchHeld(),
    elapsed,
    dt: dtSim,
    camera,
    camPos: _playerVec,
    moveSpeed: player.moveSpeed ?? 0,
    sprinting: controls.input.run,
    crouching: controls.input.crouch,
    yawVel,
    pitchVel,
    underwater: camUnderwater,
    groundY: groundAtPlayer ?? undefined,
  });

  // Update placed torches (fixed 1/2/4-light pool + far-range ground light radius & beacon)
  placedTorches.update(dtSim, elapsed, _playerVec, farLights);

  // Update placed campfires (fuel burns strictly on dtSim > 0, never while paused)
  let anyCampfireExtinguished = false;
  placedCampfires.update(dtSim, elapsed, _playerVec, () => {
    anyCampfireExtinguished = true;
  }, farLights);
  if (anyCampfireExtinguished) {
    audio.playCampfireExtinguish();
    persistCampfireState();
  } else if (dtSim > 0 && placedCampfires.hasLitCampfire()) {
    campfireBurnFlushAccum += dtSim;
    if (campfireBurnFlushAccum >= 10) {
      campfireBurnFlushAccum = 0;
      persistCampfireState();
    }
  } else {
    campfireBurnFlushAccum = 0;
  }

  // Evaluate 3 m aim target for placement preview, break, wood chopping, and tiny "E" hint
  const canAim = appScreen === 'game' && !paused && !camUnderwater && !optionsPanel.isOpen() && !loadMapPanel.isOpen() && !biomePanel.isOpen() && !weatherPanel.isOpen() && !inventoryPanel.isOpen();
  if (canAim) {
    camera.getWorldDirection(_aimDir);
    world.collectNearbyTorchTrees(_playerVec.x, _playerVec.z, 5.5, _aimTreesScratch);
    _aimLogsScratch.length = 0;
    world.collectNearbyLogs(_playerVec.x, _playerVec.z, 6.5, _aimLogsScratch);
    physicalLogs.collectNearbyColliders(_playerVec.x, _playerVec.z, 6.5, _aimLogsScratch);
    world.collectNearbyTorchStumps(_playerVec.x, _playerVec.z, 5.0, _aimStumpsScratch);
    world.collectNearbyTorchRocks(_playerVec.x, _playerVec.z, 5.5, _aimRocksScratch);
    lastAimEval = placedTorches.evaluateAim(
      _playerVec.x, _playerVec.y, _playerVec.z,
      _aimDir.x, _aimDir.y, _aimDir.z,
      _aimQuery,
      hotbar.state.isTorchHeld(),
      elapsed,
    );
    lastCampfireAim = placedCampfires.evaluateAim(
      _playerVec.x, _playerVec.y, _playerVec.z,
      _aimDir.x, _aimDir.y, _aimDir.z,
      _aimQuery,
      hotbar.state.isCampfireHeld(),
      elapsed,
    );
    const heldForStool = hotbar.state.getHeldHandItem();
    lastLogStoolAim = placedLogStools.evaluateAim(
      _playerVec.x, _playerVec.y, _playerVec.z,
      _aimDir.x, _aimDir.y, _aimDir.z,
      _aimQuery,
      placedCampfires.getRecords(),
      !sittingStoolId && isWoodItemId(heldForStool),
      elapsed,
    );

    // Physical & procedural fallen log aim (bare-hand pickup with E & freeform cutting with Click)
    world.collectNearbyChoppableLogs(_playerVec.x, _playerVec.z, 7.0, _chopLogsScratch);
    lastPhysicalLogAim = physicalLogs.findAimedLog(_playerVec, _aimDir, _chopLogsScratch);

    if (lastCampfireAim.aimedCampfireId !== null) {
      const fuelText = formatCampfireFuel(lastCampfireAim.aimedCampfireFuel);
      const fuelSrc = chooseCampfireFuelItem(hotbar.state);
      const actionText = lastCampfireAim.aimedCampfireLit
        ? 'E Extinguish'
        : lastCampfireAim.aimedCampfireFuel > 0
          ? 'E Light'
          : 'No Fuel';
      const addText = fuelSrc ? ` · F +${fuelSrc.item === 'stick' ? 'Stick' : 'Wood'}` : '';
      const msg = `${actionText}${addText} (${fuelText})`;
      if (msg !== lastCampfireHintText) {
        lastCampfireHintText = msg;
        campfireHintEl.textContent = msg;
      }
      campfireHintEl.classList.remove('hidden');
      torchHintEl.classList.add('hidden');
    } else if (lastLogStoolAim.aimedStoolId !== null && lastLogStoolAim.aimedStoolId !== sittingStoolId) {
      const msg = 'E Sit';
      if (msg !== lastCampfireHintText) {
        lastCampfireHintText = msg;
        campfireHintEl.textContent = msg;
      }
      campfireHintEl.classList.remove('hidden');
      torchHintEl.classList.add('hidden');
    } else if (physicalLogs.isCarrying()) {
      const msg =
        lastPhysicalLogAim && lastPhysicalLogAim.source === 'carried' && lastPhysicalLogAim.hit.canCut
          ? 'Click Cut · E Drop Log · R Rotate'
          : lastPhysicalLogAim && lastPhysicalLogAim.source === 'carried' && lastPhysicalLogAim.hit.canHarvest
            ? 'Click Collect Wood · E Drop Log · R Rotate'
            : 'E Drop Log · R Rotate';
      if (msg !== lastCampfireHintText) {
        lastCampfireHintText = msg;
        campfireHintEl.textContent = msg;
      }
      campfireHintEl.classList.remove('hidden');
      torchHintEl.classList.add('hidden');
    } else if (lastPhysicalLogAim && lastPhysicalLogAim.source !== 'carried') {
      const msg = lastPhysicalLogAim.hit.canCut
        ? 'E Pick up · Click Cut'
        : lastPhysicalLogAim.hit.canHarvest
          ? 'E Pick up · Click Collect Wood'
          : 'E Pick up Log';
      if (msg !== lastCampfireHintText) {
        lastCampfireHintText = msg;
        campfireHintEl.textContent = msg;
      }
      campfireHintEl.classList.remove('hidden');
      torchHintEl.classList.add('hidden');
    } else if (hotbar.state.isCampfireHeld() && lastCampfireAim.placement && !lastCampfireAim.placement.valid) {
      const rKey = lastCampfireAim.placement.reason;
      const msg = rKey ? CAMPFIRE_INVALID_LABELS[rKey] : 'Invalid spot';
      if (msg !== lastCampfireHintText) {
        lastCampfireHintText = msg;
        campfireHintEl.textContent = msg;
      }
      campfireHintEl.classList.remove('hidden');
      torchHintEl.classList.add('hidden');
    } else if (isWoodItemId(heldForStool) && lastLogStoolAim.placement && !lastLogStoolAim.placement.valid) {
      const rKey = lastLogStoolAim.placement.reason;
      const msg = rKey ? LOG_STOOL_INVALID_LABELS[rKey] : 'Invalid spot';
      if (msg !== lastCampfireHintText) {
        lastCampfireHintText = msg;
        campfireHintEl.textContent = msg;
      }
      campfireHintEl.classList.remove('hidden');
      torchHintEl.classList.add('hidden');
    } else {
      campfireHintEl.classList.add('hidden');
      torchHintEl.classList.toggle('hidden', lastAimEval.aimedTorchId === null);
    }

    // Choppable target raycast (standing trees, saplings, stumps, and ground stones; fallen logs handled above)
    world.collectNearbyChoppableTrees(_playerVec.x, _playerVec.z, 6.0, _chopTreesScratch);
    world.collectNearbyChoppableStumps(_playerVec.x, _playerVec.z, 5.5, _chopStumpsScratch);
    world.collectNearbyChoppableStones(_playerVec.x, _playerVec.z, 5.5, _chopStonesScratch);
    world.collectNearbyChoppableSaplings(_playerVec.x, _playerVec.z, 5.5, _chopSaplingsScratch);
    lastChopTarget = raycastChoppableTarget(
      _playerVec.x, _playerVec.y, _playerVec.z,
      _aimDir.x, _aimDir.y, _aimDir.z,
      _chopTreesScratch,
      [],
      _chopStumpsScratch,
      CHOP_REACH_M,
      _chopStonesScratch,
      _chopSaplingsScratch,
    );
    chopBar.setReticleHighlight(
      lastCampfireAim.aimedCampfireId ||
        lastAimEval.aimedTorchId ||
        (lastLogStoolAim.aimedStoolId && lastLogStoolAim.aimedStoolId !== sittingStoolId) ||
        lastPhysicalLogAim !== null
        ? 'torch'
        : lastChopTarget
          ? 'chop'
          : 'none',
    );

    // Hold-to-chop: swing at aimed campfire, log seat, or non-log chop target (fallen log cutting is click-only)
    if (controls.isPrimaryHeld && !lastAimEval.aimedTorchId && !lastPhysicalLogAim) {
      if (lastCampfireAim.aimedCampfireId) {
        const heldCooldown = getChopCooldownForItem(hotbar.state.getHeldHandItem(), 'campfire');
        if (chopTracker.canSwing(elapsed, heldCooldown)) {
          performCampfireHit(lastCampfireAim.aimedCampfireId);
        }
      } else if (lastLogStoolAim.aimedStoolId && lastLogStoolAim.aimedStoolId !== sittingStoolId) {
        const heldCooldown = getChopCooldownForItem(hotbar.state.getHeldHandItem(), 'log_stool');
        if (chopTracker.canSwing(elapsed, heldCooldown)) {
          performLogStoolHit(lastLogStoolAim.aimedStoolId);
        }
      } else if (lastChopTarget && lastChopTarget.kind !== 'log') {
        const heldCooldown = getChopCooldownForItem(hotbar.state.getHeldHandItem(), lastChopTarget.kind);
        if (chopTracker.canSwing(elapsed, heldCooldown)) {
          performChopHit();
        }
      }
    }
  } else {
    placedTorches.hidePreview();
    placedCampfires.hidePreview();
    placedLogStools.hidePreview();
    lastAimEval = _emptyAimEval;
    lastCampfireAim = _emptyCampfireAim;
    lastLogStoolAim = _emptyLogStoolAim;
    lastPhysicalLogAim = null;
    lastChopTarget = null;
    chopBar.setReticleHighlight('none');
    torchHintEl.classList.add('hidden');
    campfireHintEl.classList.add('hidden');
  }
  const needPhysicsTrees =
    physicalLogs.hasAwakeLogs() ||
    woodChopping.hasAwakeDrops() ||
    physicalLogs.isCarrying() ||
    Math.hypot(player.moveVx ?? 0, player.moveVz ?? 0) > 0.12;
  if (needPhysicsTrees) {
    const movedSq =
      (_playerVec.x - _lastPhysicsTreesX) * (_playerVec.x - _lastPhysicsTreesX) +
      (_playerVec.z - _lastPhysicsTreesZ) * (_playerVec.z - _lastPhysicsTreesZ);
    if (_physicsTreesDirty || !(movedSq <= 4.0)) {
      _physicsTreesDirty = false;
      _lastPhysicsTreesX = _playerVec.x;
      _lastPhysicsTreesZ = _playerVec.z;
      _physicsTrunksScratch.length = 0;
      _physicsTreesScratch.length = 0;
      world.collectNearbyTrunks(_playerVec.x, _playerVec.z, 22, _physicsTrunksScratch);
      for (let i = 0; i < _physicsTrunksScratch.length; i++) {
        const tr = _physicsTrunksScratch[i];
        const baseY = sampler.heightAt(tr.x, tr.z) ?? _playerVec.y;
        let obs = _physicsTreesPool[i];
        if (!obs) {
          obs = { x: tr.x, baseY, z: tr.z, radius: tr.radius, height: 10 };
          _physicsTreesPool.push(obs);
        } else {
          obs.x = tr.x;
          obs.baseY = baseY;
          obs.z = tr.z;
          obs.radius = tr.radius;
          obs.height = 10;
        }
        _physicsTreesScratch.push(obs);
      }
      placedLogStools.collectPhysicsObstacles(_playerVec.x, _playerVec.z, 22, _physicsTreesScratch);
      placedTorches.collectPhysicsObstacles(_playerVec.x, _playerVec.z, 22, _physicsTreesScratch);
    }
  }
  if (physicalLogs.isCarrying()) {
    const dropMovedSq =
      (_playerVec.x - _lastDropSurfX) * (_playerVec.x - _lastDropSurfX) +
      (_playerVec.z - _lastDropSurfZ) * (_playerVec.z - _lastDropSurfZ);
    if (_dropSurfacesDirty || !(dropMovedSq <= 0.56)) {
      _dropSurfacesDirty = false;
      _lastDropSurfX = _playerVec.x;
      _lastDropSurfZ = _playerVec.z;
      _dropSurfacesScratch.length = 0;
      let poolIdx = 0;
      const pushDropObs = (x: number, baseY: number, z: number, radius: number, height: number) => {
        let obs = _dropSurfacesPool[poolIdx];
        if (!obs) {
          obs = { x, baseY, z, radius, height };
          _dropSurfacesPool.push(obs);
        } else {
          obs.x = x;
          obs.baseY = baseY;
          obs.z = z;
          obs.radius = radius;
          obs.height = height;
        }
        poolIdx++;
        _dropSurfacesScratch.push(obs);
      };
      world.collectNearbyTorchStumps(_playerVec.x, _playerVec.z, 9.0, _aimStumpsScratch);
      for (let i = 0; i < _aimStumpsScratch.length; i++) {
        const st = _aimStumpsScratch[i];
        pushDropObs(st.x, st.baseY, st.z, st.radiusM, st.heightM);
      }
      world.collectNearbyTorchRocks(_playerVec.x, _playerVec.z, 9.0, _aimRocksScratch);
      for (let i = 0; i < _aimRocksScratch.length; i++) {
        const rk = _aimRocksScratch[i];
        pushDropObs(rk.x, rk.y, rk.z, rk.radiusM, rk.heightM);
      }
      const campfires = placedCampfires.getRecords();
      for (let i = 0; i < campfires.length; i++) {
        const cf = campfires[i];
        const dx = cf.x - _playerVec.x;
        const dz = cf.z - _playerVec.z;
        if (dx * dx + dz * dz <= 81) {
          pushDropObs(cf.x, cf.y, cf.z, 0.52, 0.18);
        }
      }
    }
  } else {
    _dropSurfacesScratch.length = 0;
  }
  physicalLogs.update(
    dtSim,
    camera,
    _playerVec,
    sampler,
    lastPhysicalLogAim,
    canAim && !lastAimEval.aimedTorchId && !lastCampfireAim.aimedCampfireId && !lastLogStoolAim.aimedStoolId,
    _physicsTreesScratch,
    _waterSurfaceQuery,
    _dropSurfacesScratch,
    _chopLogsScratch,
    player.y - CONFIG.PLAYER_EYE_HEIGHT_M,
    player.moveVx ?? 0,
    player.moveVz ?? 0,
  );

  // Localized living grass interaction bend field: player feet, dynamic resting/moving logs,
  // procedural fallen logs, placed stools, and campfires (zero per-blade CPU physics).
  if (appScreen === 'game') {
    world.livingGrass.beginInteractionFrame(dtSim, player.x, player.z, player.grounded);
    const bendField = world.livingGrass.interactionField;
    const dynBodies = physicalLogs.getDynamicBodies();
    const fieldHalf = bendField.worldSizeM * 0.5 + 4.0;
    for (let i = 0; i < dynBodies.length; i++) {
      const body = dynBodies[i];
      const ep = body._ep;
      if (Math.abs(ep.cx - player.x) > fieldHalf || Math.abs(ep.cz - player.z) > fieldHalf) continue;
      // Only press grass when log is resting on or skimming close to terrain surface
      const gY = sampler.heightAt(ep.cx, ep.cz);
      if (gY !== null && ep.cy - body.avgRadius > gY + 0.55) continue;
      const spd = Math.hypot(body.vx, body.vz);
      const strength = clamp(0.84 + Math.min(0.14, body.massKg * 0.0012), 0.84, 0.98);
      const persist = spd > 0.25 ? 0.58 : 0.88;
      bendField.stampCapsule(
        ep.ax,
        ep.az,
        ep.bx,
        ep.bz,
        body.avgRadius,
        body.vx,
        body.vz,
        strength,
        persist,
      );
    }
    _grassLogsScratch.length = 0;
    world.collectNearbyLogs(player.x, player.z, 17, _grassLogsScratch);
    for (let i = 0; i < _grassLogsScratch.length; i++) {
      const lg = _grassLogsScratch[i];
      bendField.stampCapsule(lg.ax, lg.az, lg.bx, lg.bz, lg.radius, 0, 0, 0.88, 0.85);
    }
    _grassStoolsScratch.length = 0;
    placedLogStools.collectColliders(player.x, player.z, 17, _grassStoolsScratch, null);
    for (let i = 0; i < _grassStoolsScratch.length; i++) {
      const st = _grassStoolsScratch[i];
      bendField.stampCircle(st.x, st.z, st.radius + 0.24, 0, 0, 0.90, 0.86, 1.0);
    }
    const gCampfires = placedCampfires.getRecords();
    for (let i = 0; i < gCampfires.length; i++) {
      const cf = gCampfires[i];
      if (Math.abs(cf.x - player.x) <= fieldHalf && Math.abs(cf.z - player.z) <= fieldHalf) {
        bendField.stampCircle(cf.x, cf.z, 0.82, 0, 0, 0.94, 0.92, 1.0);
      }
    }
    world.livingGrass.commitInteractionFrame();
  }

  // Advance chopping progress auto-hide & 3D falling trees / dropped logs / auto-pickup
  chopTracker.pruneStale(elapsed);
  const activeChop = chopTracker.getActiveProgress(elapsed);
  if (appScreen === 'game' && !paused && activeChop) {
    chopBar.show(
      {
        label: activeChop.label,
        hp: activeChop.hp,
        maxHp: activeChop.maxHp,
        remainingRatio: activeChop.remainingRatio,
      },
      false,
    );
  } else {
    chopBar.hide();
  }
  woodChopping.update(
    dtSim,
    elapsed,
    _playerVec,
    (woodItem, count) => {
      const addedRes = hotbar.state.addItem(woodItem, count, undefined, true);
      if (addedRes.added > 0) {
        hotbar.syncSlots(addedRes.touchedSlots);
        if (inventoryPanel.isOpen()) inventoryPanel.syncVisuals();
        audio.playWoodPickup();
      }
      return addedRes.added;
    },
    () => {
      audio.playTreeFall();
    },
    (event) => {
      physicalLogs.spawnFromFallenTree(event, sampler);
      persistPhysicalLogsState();
    },
    physicalLogs.getDynamicBodies(),
    _physicsTreesScratch,
    _waterSurfaceQuery,
  );

  torch.getWorldPosition(_torchWorldPos);
  const torchGlow = torch.getGlow();
  world.setTorchShadowState(
    !camUnderwater && torchGlow > 0.02,
    _torchWorldPos.x,
    _torchWorldPos.z,
    22,
    torchGlow,
  );

  const activeLon = heightfieldWorld.loadedMap?.params.lon ?? origin.lon;
  const loadedMinElev = heightfieldWorld.loadedMap?.minElev ?? 0;
  const loadedMaxElev = heightfieldWorld.loadedMap?.maxElev ?? 1000;
  const playerAltRatio = clamp((_playerVec.y - loadedMinElev) / Math.max(100, loadedMaxElev - loadedMinElev), 0, 1);
  const playerClimate = dominantClimateKind(estimateClimateWeights(activeLat, activeLon, playerAltRatio));
  world.weather.setClimateKind(playerClimate, false);
  const warmLowland = isWarmLowlandClimate(playerClimate, _playerVec.y, sharedUniforms.uSnowLineM.value);

  const targetSnowBlend = computeLocalSnowBlend({
    elevM: _playerVec.y,
    baseSnowLineM: sharedUniforms.uSnowLineM.value,
    snowEnabled: sharedUniforms.uSnowEnabled.value > 0.5,
    latDeg: activeLat,
    snowModeBlend: world.weather.getState().snowModeBlend,
    wx: _playerVec.x,
    wz: _playerVec.z,
    seed: sharedUniforms.uSnowSeed.value,
    warmLowland,
  });
  world.weather.updateLocalColdness(targetSnowBlend, dtSim);

  const wf = world.updateFrame(dtSim, elapsed, camera, _playerVec, origin, true, baseElevM);
  const wState = wf.weather;
  const pal = wf.palette;
  const nf = wf.celestial.nightFactor;
  const localSnow = wState.localSnowFactor;
  // Strictly forbid rain inside snowy zones and snow in warm lowlands (auto mode).
  const rainPrecip = localSnow >= 0.72 ? 0 : wState.rainIntensity * (1 - smoothstep(0.18, 0.72, localSnow));
  const snowPrecip =
    warmLowland && wState.mode === 'auto'
      ? 0
      : wState.precipAmount * smoothstep(0.10, 0.78, localSnow);
  const stormAmt = wState.stormIntensity;
  const fogBoost = wState.fogBoost;
  const flash = wState.lightningFlash;
  const activeSeason = getSeasonFromDayOfYear(world.clock.getState().dayOfYear, activeLat);
  world.bakedTrees.setDateFruitingAutumn(isOasisDateFruitingSeason(activeSeason));
  const savWet = computeSavannaWetSeasonFactor(world.clock.getState().dayOfYear, activeLat);
  sharedUniforms.uSavannaWetness.value = savWet;
  world.vegetation.setSavannaWetSeason(savWet);

  const nightLight = computeNightLighting(wf.celestial, wState.cloudCoverage);
  const cloudLight = world.sky.getCloudLighting();
  const atmo = wf.skyAtmosphere;
  const effHorizonHex = lerpHex(lerpHex(pal.horizon, nightLight.skyHorizonHex, nf), atmo.horizonHex, atmo.twilightWeight);
  const effFogHex = lerpHex(lerpHex(pal.fog, nightLight.fogHex, nf), atmo.fogHex, Math.max(0.65, atmo.twilightWeight));
  _cloudHorizonColor.setHex(effHorizonHex);
  heightfieldWorld.setWaterLighting(effHorizonHex, nf, rainPrecip, wState.windSpeed);
  sharedUniforms.uWetness.value = wState.wetness;
  sharedUniforms.uRainIntensity.value = rainPrecip;
  sharedUniforms.uWeatherTime.value = elapsed;
  sharedUniforms.uWindDir.value.set(wState.windDirX, wState.windDirZ);
  sharedUniforms.uWindStrength.value = wState.windSpeed;

  const fogScale = Math.max(0.25, CONFIG.FOG_DENSITY);
  lastGoldenHourFactor = wf.goldenHourFactor;
  lastSunElevDeg = wf.celestial.sunElevationDeg;
  lastActiveGladeId = wf.activeGladeId;
  sharedUniforms.uGladeGolden.value = wf.goldenHourFactor * (1 - clamp(stormAmt * 0.85, 0, 1));

  const canopyHeightFade =
    groundAtPlayer !== null ? clamp(1 - (player.y - groundAtPlayer - 10) / 22, 0, 1) : 0;
  const canopyDim = CONFIG.ENABLE_DENSE_FOREST
    ? clamp((wf.forestCover - 0.30) / 0.60, 0, 1) * canopyHeightFade
    : 0;

  // Use the softer atmospheric fog palette rather than the blazing horizon glow so distant
  // green hills recede into natural mist instead of dense saturated sunset orange.
  fog.color
    .setHex(effFogHex)
    .lerp(_cloudHorizonColor, 0.18 * (1 - atmo.twilightWeight * 0.85))
    .lerp(_twilightHazeColor, atmo.twilightWeight * 0.28 * (1 - nf * 0.7))
    .lerp(_forestFogTint, canopyDim * 0.14 * (1 - nf * 0.92));
  const baseFogNear = CONFIG.FOG_START_M / fogScale;
  const baseFogFar = CONFIG.FOG_END_M / fogScale;
  fog.near = baseFogNear * 1.75 * (1 - canopyDim * 0.18);
  fog.far = baseFogFar * 1.08 * (1 - canopyDim * 0.12);

  // Weather atmospheric haze, mist & visibility: driven coherently by AtmosphereState
  const atmoSim = wf.atmosphere;
  const mistClose = clamp(atmoSim.mistFactor * 0.72 + atmoSim.hazeFactor * 0.18, 0, 0.78);
  const visScale = clamp(atmoSim.visibilityM / 18000, 0.28, 1.08);
  fog.near *= lerp(1.0, 0.42, mistClose);
  fog.far *= Math.min(lerp(1.0, 0.52, mistClose), Math.max(0.45, visScale));
  if (stormAmt > 0.01 || snowPrecip > 0.01 || fogBoost > 0.01) {
    const snowHazeMix = clamp(localSnow * (0.4 + snowPrecip * 0.6), 0, 1);
    const isDryThunder = wState.activeKind === 'distant_thunder';
    _stormBlendFog.copy(isDryThunder ? _stormFogDistant : _stormFogRain).lerp(_stormFogSnow, snowHazeMix);
    const dayKeep = 1 - nf * 0.78;
    const fogTintMix = clamp((stormAmt * 0.68 + snowPrecip * 0.45) * dayKeep, 0, 0.84);
    fog.color.lerp(_stormBlendFog, fogTintMix);
    fog.near *= 1 - fogBoost * 0.56;
    fog.far *= 1 - fogBoost * (0.42 + snowPrecip * 0.14);
  }
  fog.far = Math.max(fog.near + 45, fog.far);

  _nightAmbientSky.setHex(nightLight.ambientSkyHex);
  _nightAmbientGround.setHex(nightLight.ambientGroundHex);
  hemi.color.setHex(lerpHex(pal.ambientSky, atmo.ambientSkyHex, atmo.twilightWeight * 0.85)).lerp(_nightAmbientSky, nf * (1 - atmo.twilightWeight * 0.65));
  hemi.groundColor.setHex(lerpHex(pal.ambientGround, atmo.ambientGroundHex, atmo.twilightWeight * 0.85)).lerp(_nightAmbientGround, nf * (1 - atmo.twilightWeight * 0.65));
  const effAmbientInt = lerp(pal.ambientIntensity, nightLight.ambientIntensity, nf);
  hemi.intensity = effAmbientInt * userOptions.picture.ambient * (1 - canopyDim * 0.22);
  if (stormAmt > 0.01) {
    hemi.color.lerp(_stormAmbientTint, stormAmt * 0.42 * (1 - nf * 0.75));
    hemi.intensity *= 1 - stormAmt * 0.22 * (1 - nf * 0.5);
  }

  // Subtle torch-only bounce at night so surfaces facing away from the flame never crush to pure black.
  // Strictly zero in daytime (nf === 0) or when the torch is holstered (torchGlow === 0).
  const torchNightMix = !camUnderwater ? clamp(torchGlow * nf, 0, 1) : 0;
  if (torchNightMix > 0.005) {
    hemi.color.lerp(_torchBounceSky, torchNightMix * 0.65);
    hemi.groundColor.lerp(_torchBounceGround, torchNightMix * 0.75);
    hemi.intensity = Math.max(hemi.intensity, 0.085 * torchNightMix * userOptions.picture.ambient);
  }
  sun.color.setHex(lerpHex(pal.lightColor, atmo.lightColorHex, atmo.twilightWeight));
  const effSunInt = lerp(pal.lightIntensity, nightLight.moonLightIntensity, nf);
  const overheadCloud = CONFIG.ENABLE_CLOUDS
    ? world.sky.sampleOverheadCloudDensity(_playerVec.x, _playerVec.z)
    : 0;
  const overheadDim = 1 - overheadCloud * 0.34 * (1 - nf * 0.65);
  const stormSunAtten = 1 - clamp(stormAmt * 0.72 + wState.precipAmount * 0.35, 0, 0.88);
  sun.intensity = effSunInt * userOptions.picture.sun * (1 - canopyDim * 0.28) * stormSunAtten * overheadDim;

  // Lightning flash briefly illuminates sky, fog, ambient, and ground
  if (flash > 0.01 && !camUnderwater) {
    const fCol = wState.lightningIsDistant ? _distantFlashColor : _lightningFlashColor;
    const fPow = wState.lightningIsDistant ? flash * 0.42 : flash;
    fog.color.lerp(fCol, clamp(fPow * (wState.lightningIsDistant ? 0.34 : 0.62), 0, 0.78));
    hemi.color.lerp(fCol, clamp(fPow * 0.65, 0, 0.85));
    hemi.intensity += fPow * (wState.lightningIsDistant ? 0.35 : 1.05);
    sun.intensity += fPow * (wState.lightningIsDistant ? 0.15 : 0.95);
  }

  if (!camUnderwater && wf.gladeAura > 0.005) {
    const ga = wf.gladeAura * (1 - clamp(stormAmt * 0.85, 0, 1));
    fog.color.lerp(_gladeFogColor, ga * 0.48);
    fog.near = lerp(fog.near, Math.max(fog.near, 110), ga * 0.45);
    fog.far = lerp(fog.far, Math.max(fog.far, 580), ga * 0.28);
    hemi.color.lerp(_gladeHemiSky, ga * 0.42);
    hemi.groundColor.lerp(_gladeHemiGround, ga * 0.55);
    hemi.intensity *= 1 + ga * 0.28;
    sun.color.lerp(_gladeSunColor, ga * 0.48);
    sun.intensity *= 1 + ga * 0.24;
    post.setGladeAura(ga);
  } else {
    post.setGladeAura(0);
  }
  if (playerClimate === 'hotDesert' && !camUnderwater) {
    const oasisAtmo = computeOasisAtmosphereProfile(nf, stormAmt);
    sun.color.lerp(_oasisWhiteSunColor, oasisAtmo.dayHardLightMix);
    sun.intensity *= oasisAtmo.sunIntensityMult;
    hemi.intensity *= oasisAtmo.ambientIntensityMult;
    if (oasisAtmo.warmDustMix > 0.01) {
      fog.color.lerp(_oasisDustFogColor, oasisAtmo.warmDustMix);
    }
    if (oasisAtmo.coldNightMix > 0.01) {
      fog.color.lerp(_oasisColdNightFogColor, oasisAtmo.coldNightMix * 0.45);
      hemi.color.lerp(_oasisColdNightSky, oasisAtmo.coldNightMix * 0.50);
      fog.near *= oasisAtmo.nightClarityMult;
      fog.far *= oasisAtmo.nightClarityMult;
    }
  }
  if (playerClimate === 'savanna' && !camUnderwater) {
    const savAtmo = computeSavannaAtmosphereProfile(nf, savWet, stormAmt, wf.celestial.sunElevationDeg);
    sun.color.lerp(_savannaWarmSunColor, savAtmo.warmSunMix);
    sun.intensity *= savAtmo.sunIntensityMult;
    hemi.intensity *= savAtmo.bigSkyAmbientMult;
    fog.near *= savAtmo.bigSkyFogMult;
    fog.far *= savAtmo.bigSkyFogMult;
    if (savAtmo.goldenHazeMix > 0.01) {
      fog.color.lerp(_savannaGoldenHazeColor, savAtmo.goldenHazeMix);
    }
    if (savAtmo.dryDustMix > 0.01) {
      fog.color.lerp(_savannaDryDustColor, savAtmo.dryDustMix);
    }
    if (savAtmo.orangeSunsetMix > 0.01) {
      fog.color.lerp(_savannaOrangeSunsetColor, savAtmo.orangeSunsetMix * 0.72);
      sun.color.lerp(_savannaOrangeSunsetColor, savAtmo.orangeSunsetMix * 0.65);
    }
  }
  let tpCloudFloor = 0;
  if (playerClimate === 'tropicalParadise' && !camUnderwater) {
    const tpAtmo = computeTropicalParadiseAtmosphereProfile(nf, stormAmt, wf.celestial.sunElevationDeg);
    sun.color.lerp(_tpWarmSunColor, (1 - nf) * 0.25);
    sun.intensity *= tpAtmo.sunIntensityMult;
    hemi.intensity *= tpAtmo.ambientIntensityMult;
    fog.near *= tpAtmo.fogDistMult;
    fog.far *= tpAtmo.fogDistMult;
    tpCloudFloor = tpAtmo.puffyCloudFloor;
    if (tpAtmo.humidHazeMix > 0.01) {
      fog.color.lerp(_tpHumidHazeColor, tpAtmo.humidHazeMix);
    }
    if (tpAtmo.pinkOrangeSunsetMix > 0.01) {
      fog.color.lerp(_tpPinkOrangeSunsetColor, tpAtmo.pinkOrangeSunsetMix * 0.72);
      sun.color.lerp(_tpPinkOrangeSunsetColor, tpAtmo.pinkOrangeSunsetMix * 0.68);
    }
    if (tpAtmo.warmNightMix > 0.01) {
      fog.color.lerp(_tpWarmNightFogColor, tpAtmo.warmNightMix * 0.55);
      hemi.color.lerp(_tpWarmNightSkyColor, tpAtmo.warmNightMix * 0.45);
    }
  }
  (scene.background as THREE.Color).copy(fog.color);

  if (camUnderwater) {
    const camDepth = Math.max(0, camWaterSurfaceY - _playerVec.y);
    const depthT = clamp(camDepth / Math.max(1, CONFIG.UNDERWATER_ABSORPTION_DEPTH_M), 0, 1);
    _uwFogColor
      .setHex(CONFIG.UNDERWATER_FOG_COLOR)
      .lerp(_uwDeepColor, depthT * 0.78)
      .lerp(_uwNightColor, wf.celestial.nightFactor * 0.75);
    fog.color.copy(_uwFogColor);
    fog.near = CONFIG.UNDERWATER_FOG_NEAR_M * (1 - depthT * 0.42);
    fog.far = Math.max(8, CONFIG.UNDERWATER_FOG_FAR_M * (1 - depthT * 0.40 - wf.celestial.nightFactor * 0.26));
    (scene.background as THREE.Color).copy(_uwFogColor);
    hemi.intensity *= 0.85 - depthT * 0.28;
    sun.intensity *= 0.78 - depthT * 0.35;

    sharedUniforms.uUnderwater.value = 1.0;
    sharedUniforms.uWaterSurfaceY.value = camWaterSurfaceY;
    sharedUniforms.uUnderwaterTime.value = elapsed;
    sharedUniforms.uUnderwaterNight.value = wf.celestial.nightFactor;
    post.setUnderwater(1.0, camDepth, wf.celestial.nightFactor, CONFIG);
    audio.setUnderwater(true, camDepth);

    if (!wasCamUnderwater && dtSim > 0) {
      underwaterFx.spawnBubbles(_playerVec.x, _playerVec.y - 0.15, _playerVec.z, 18, 0.55);
    }
    if (dtSim > 0) {
      underwaterFx.update(
        dtSim,
        elapsed,
        true,
        _playerVec,
        camWaterSurfaceY,
        player.moveSpeed ?? 0,
        wf.celestial.nightFactor,
      );
    }
  } else {
    if (wasCamUnderwater && dtSim > 0) {
      audio.playSurfaceGasp();
      resetUnderwaterVisuals();
    } else {
      sharedUniforms.uUnderwater.value = 0;
      post.setUnderwater(0, 0, 0, CONFIG);
      if (dtSim > 0) underwaterFx.update(dtSim, elapsed, false, _playerVec, 0, 0, 0);
    }
  }

  sharedUniforms.uFogColor.value.copy(fog.color);
  sharedUniforms.uFogStart.value = fog.near;
  sharedUniforms.uFogEnd.value = fog.far;
  farLights.update(_playerVec, nf, camUnderwater);

  const useMoonDir = nf > 0.72 && nightLight.moonLightIntensity > 0.004 && wf.celestial.moonDir.y > 0.02;
  if (useMoonDir) {
    _activeLightDir.set(wf.celestial.moonDir.x, wf.celestial.moonDir.y, wf.celestial.moonDir.z).normalize();
    sun.color.lerp(_moonLightColor, 0.85);
    sun.intensity = nightLight.moonLightIntensity * userOptions.picture.sun * (1 - canopyDim * 0.28);
  } else {
    _activeLightDir.set(
      wf.celestial.sunDir.x,
      Math.max(0.03, wf.celestial.sunDir.y),
      wf.celestial.sunDir.z,
    ).normalize();
    if (nf > 0.85) {
      sun.intensity = 0;
    }
  }
  heightfieldWorld.setWaterSun(_activeLightDir, sun.color);
  const shadowTargetY =
    groundAtPlayer !== null && Math.abs(_playerVec.y - groundAtPlayer) < 25
      ? groundAtPlayer
      : _playerVec.y;
  sunShadows.update(
    _playerVec.x,
    shadowTargetY,
    _playerVec.z,
    _activeLightDir.x,
    _activeLightDir.y,
    _activeLightDir.z,
    sun.intensity,
    useMoonDir,
  );
  world.bakedTrees.setLightingState(_activeLightDir, nf);
  outerLandscape.setLightingState(_activeLightDir, nf);
  outerLandscape.update(dtSim, camera, _playerVec);
  worldBorder.update(_playerVec, elapsed);

  sharedUniforms.uCloudShadowOffset.value.copy(world.sky.getCloudShadowOffset());
  sharedUniforms.uCloudCoverage.value = Math.max(wf.weather.cloudCoverage, tpCloudFloor);
  sharedUniforms.uCloudShadowsOn.value =
    CONFIG.ENABLE_CLOUDS && CONFIG.ENABLE_CLOUD_SHADOWS && world.sky.getCloudQualityConfig().shadowEnabled
      ? 1.0
      : 0.0;
  world.vegetation.setCloudShadowState(
    sharedUniforms.uCloudShadowTex.value,
    sharedUniforms.uCloudShadowOffset.value,
    sharedUniforms.uCloudShadowScale.value,
    sharedUniforms.uCloudCoverage.value,
    sharedUniforms.uCloudShadowsOn.value,
  );
  world.livingGrass.setCloudShadowState(
    sharedUniforms.uCloudShadowTex.value,
    sharedUniforms.uCloudShadowOffset.value,
    sharedUniforms.uCloudShadowScale.value,
    sharedUniforms.uCloudCoverage.value,
    sharedUniforms.uCloudShadowsOn.value,
  );

  // Blinding full-screen cloud whiteout disabled so visibility stays crisp when inside a cloud
  post.setCloudWhiteout(0, cloudLight.lit.r, cloudLight.lit.g, cloudLight.lit.b);

  // Rain streaks, fluttering snow, splashes, lightning bolts & horizon sheet glow
  weatherFx.update(
    dtSim,
    elapsed,
    _playerVec,
    wState,
    nf,
    camUnderwater,
    (wx, wz) => heightfieldWorld.getWaterAt(wx, wz)?.surfaceY ?? null,
  );

  if (dtSim > 0) {
    const forestDensity = world.vegetation.sampleForestAt(player.x, player.z)?.density ?? 0;
    const mountainTopFactor = computeMountainTopFactor(
      _playerVec.y,
      sharedUniforms.uTreeLineM.value,
      loadedMinElev,
      loadedMaxElev,
    );
    audio.update(
      dtSim,
      wState.windSpeed,
      wf.celestial.nightFactor,
      wf.waterDistM,
      wf.gladeAura,
      rainPrecip,
      snowPrecip,
      stormAmt,
      forestDensity,
      mountainTopFactor,
    );
    if (wState.pendingThunder) {
      const ev = wState.pendingThunder;
      audio.playThunder(ev.intensity, ev.distance, ev.isDistant);
    }
    if (player.splashEvent && player.splashEvent > 0) {
      audio.playSplash(player.splashEvent);
      if (camUnderwater || player.swimming) {
        underwaterFx.spawnBubbles(
          _playerVec.x,
          _playerVec.y - 0.25,
          _playerVec.z,
          Math.round(10 + player.splashEvent * 18),
          0.65,
        );
      }
    }
    if (player.strokeEvent) {
      audio.playSwimStroke();
      if (camUnderwater) {
        underwaterFx.spawnBubbles(_playerVec.x, _playerVec.y - 0.25, _playerVec.z, 6, 0.35);
      }
    }
    const landImpact = player.landEvent ?? 0;
    if (player.stepEvent || landImpact > 0) {
      const ground = heightfieldWorld.getSurfaceAt(
        player.x,
        player.z,
        player.slopeDeg,
        wState.wetness,
      );
      world.vegetation.sampleFootstepPropsAt(player.x, player.z, _stepPropsScratch);

      let surf: FootstepSurface = ground.material;
      let tallGrassOverlay = _stepPropsScratch.inTallGrass || ground.hasReeds;

      if (player.wading) {
        surf = 'water';
        tallGrassOverlay = ground.hasReeds || _stepPropsScratch.inTallGrass;
      } else if (_stepPropsScratch.onWood && ground.snowDepth < 0.72) {
        surf = 'wood';
      } else if (ground.material === 'snow') {
        surf = 'snow';
      } else if (_stepPropsScratch.onRock) {
        surf = 'rock';
      } else if (_stepPropsScratch.inConiferLitter && ground.material !== 'mud') {
        surf = 'pine_needles';
      } else if (_stepPropsScratch.inLeafLitter && ground.material !== 'mud') {
        surf = 'forest';
      } else if (tallGrassOverlay && surf === 'grass') {
        surf = 'tall_grass';
        tallGrassOverlay = false;
      }

      const ctx: FootstepContext = {
        wetness: ground.wetness,
        snowDepth: ground.snowDepth,
        waterDepthM: player.waterDepth ?? 0.18,
        tallGrassOverlay,
        underwaterBed: ground.underwaterBed,
      };

      if (landImpact > 0) {
        ctx.impactStrength = landImpact;
        audio.playFootstep(surf, 'land', ctx);
      } else if (player.stepEvent) {
        const gait: FootstepGait = controls.input.crouch
          ? 'crouch'
          : controls.input.run
            ? 'run'
            : controls.input.slowWalk
              ? 'slowWalk'
              : 'walk';
        audio.playFootstep(surf, gait, ctx);
      }
    }
  }

  post.setTorchNightMix(torchNightMix);
  post.setTime(elapsed);
  const flashExpBoost = !camUnderwater ? flash * (wState.lightningIsDistant ? 0.14 : 0.34) : 0;
  post.setFrameExposure(pal.exposure * CONFIG.EXPOSURE_LIFT * (1 + flashExpBoost));
  const worldLightLvl = clamp(hemi.intensity * 0.9 + sun.intensity * 0.45, 0.22, 1.15);
  woodChopping.setParticleLightLevel(worldLightLvl);
  heldItem.update({
    item: hotbar.state.getHeldHandItem(),
    dt: dtSim,
    moveSpeed: player.moveSpeed ?? 0,
    sprinting: controls.input.run,
    crouching: controls.input.crouch,
    yawVel,
    pitchVel,
    underwater: camUnderwater,
    lightLevel: worldLightLvl,
  });
  renderer.setRenderTarget(lowRes.target);
  renderer.clear();
  renderer.render(scene, camera);
  torch.renderViewmodel(renderer);
  heldItem.renderViewmodel(renderer);
  post.render(renderer, renderer.domElement.width, renderer.domElement.height);
}

function tick(): void {
  if (disposed) return;

  if (appScreen !== 'game') {
    prevMs = performance.now();
    rafId = window.setTimeout(tick, 120);
    return;
  }

  if (paused) {
    prevMs = performance.now();
    if (needsPausedRender) {
      needsPausedRender = false;
      renderWorldFrame(0);
    }
    rafId = window.setTimeout(tick, 80);
    return;
  }

  const now = performance.now();
  const rawFrameMs = Math.max(0.01, now - prevMs);
  const dt = Math.min(0.1, Math.max(0.001, rawFrameMs / 1000));
  prevMs = now;
  elapsed += dt;
  smoothedFps = smoothedFps * 0.9 + (1 / dt) * 0.1;

  const loadedForBounds = heightfieldWorld.loadedMap;
  const worldBounds = loadedForBounds ? { halfM: loadedForBounds.halfM, padM: BORDER_PAD_M } : undefined;
  if (sittingStoolId !== null) {
    const inp = controls.input;
    const wantsStand =
      performance.now() - sitEnteredAtMs > 220 &&
      (inp.forward || inp.back || inp.left || inp.right || inp.jump);
    const pose = placedLogStools.getSeatPose(sittingStoolId);
    if (!pose || wantsStand) {
      standUpFromLogStool();
    } else {
      const k = Math.min(1, dt * 11.5);
      player.x = lerp(player.x, pose.x, k);
      player.y = lerp(player.y, pose.eyeY, k);
      player.z = lerp(player.z, pose.z, k);
      player.vy = 0;
      player.grounded = true;
      player.bobOffsetY = 0;
      player.crouchOffset = 0;
    }
  } else {
    stepPlayer(player, controls, sampler, CONFIG, dt, undefined, _forestEnv, _waterQuery, worldBounds);
  }
  heightfieldWorld.update(player.x, player.z, dt);

  renderWorldFrame(dt);

  fpsAccum += dt;
  if (fpsAccum >= 0.25) {
    fpsAccum = 0;
    if (userOptions.graphics.showFps) {
      fpsReadout.textContent = `${Math.round(smoothedFps)} FPS`;
    }
    if (biomePanel.isOpen()) refreshBiomePanelDistances();
    if (weatherPanel.isOpen()) refreshWeatherPanelState();
  }

  if (isSoftwareGl) afterDraw(tick);
  else rafId = requestAnimationFrame(tick);
}

if (isSoftwareGl) afterDraw(tick);
else rafId = requestAnimationFrame(tick);

(window as unknown as Record<string, unknown>).__psxDebug = {
  stepSim: (seconds: number, substeps = 24) => {
    const dt = seconds / Math.max(1, substeps);
    for (let i = 0; i < substeps; i++) {
      elapsed += dt;
      world.weather.update(dt);
      weatherFx.update(
        dt,
        elapsed,
        camera.position,
        world.weather.getState(),
        0,
        camUnderwater,
      );
      if (i % 6 === 5) {
        const baseElevM = heightfieldWorld.loadedMap?.minElev ?? 0;
        world.updateFrame(dt * 6, elapsed, camera, _playerVec, origin, true, baseElevM);
      }
    }
    renderWorldFrame(dt);
    if (weatherPanel.isOpen()) refreshWeatherPanelState();
  },
  setLook: (yaw: number, pitch: number) => {
    controls.yaw = yaw;
    controls.pitch = clamp(pitch, -1.45, 1.45);
    renderWorldFrame(0.016);
  },
  getState: () => ({
    yaw: controls.yaw,
    pitch: controls.pitch,
    weather: { ...world.weather.getState() },
  }),
};

window.addEventListener('pagehide', flushPendingTorchSave);
window.addEventListener('pagehide', flushPendingCampfireSave);

window.addEventListener('beforeunload', () => {
  disposed = true;
  cancelAnimationFrame(rafId);
  clearTimeout(rafId);
  window.removeEventListener('pagehide', flushPendingTorchSave);
  window.removeEventListener('pagehide', flushPendingCampfireSave);
  window.removeEventListener('resize', handleResize);
  window.removeEventListener('pointerdown', unlockAudio);
  window.removeEventListener('keydown', unlockAudio);
  window.removeEventListener('keydown', handleHotbarKeyDown);
  window.removeEventListener('wheel', handleHotbarWheel);
  unloadActiveWorld();
  inventoryPanel.dispose();
  hotbar.dispose();
  chopBar.dispose();
  torchHintEl.remove();
  campfireHintEl.remove();
  woodChopping.dispose();
  heldItem.dispose();
  woodLib.dispose();
  placedTorches.dispose();
  placedCampfires.dispose();
  farLights.dispose();
  placedLogStools.dispose();
  physicalLogs.dispose();
  torch.dispose();
  mainMenu.dispose();
  pauseMenu.dispose();
  optionsPanel.dispose();
  loadMapPanel.dispose();
  regionSelector.dispose();
  mapGenerator.dispose();
  biomePanel.dispose();
  weatherPanel.dispose();
  controls.dispose();
  world.dispose();
  heightfieldWorld.dispose();
  outerLandscape.dispose();
  worldBorder.dispose();
  underwaterFx.dispose();
  weatherFx.dispose();
  audio.dispose();
  tex.dispose();
  lowRes.dispose();
  post.dispose();
  renderer.dispose();
});
