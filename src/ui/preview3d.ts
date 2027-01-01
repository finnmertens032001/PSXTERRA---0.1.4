/**
 * Standalone 3D terrain preview for the Map Generator screen.
 * - Orbit 360°, zoom with wheel
 * - ~256x256 mesh colored with flat biome + smooth beach/bank colours
 * - Exact shared smooth vector river ribbons & optional sea-level plane
 * - Clear North (N) marker at -Z
 * - Receives precomputed MapPreviewData directly from mapWorker (<300 ms live updates)
 */

import * as THREE from 'three';
import { tileKey } from '../core/geo';
import { clamp } from '../core/math';
import type { DemDiagnostics, DemTileSource } from '../data/types';
import { buildAllImpostorBlocks, TREE_ROOT_SINK_M } from '../terrain/bakedTrees';
import { createCenteredOrigin, sampleHeightfieldWorld } from '../terrain/heightfield';
import { buildLakesGeometry } from '../terrain/lakeGeometry';
import { buildWaterMeshFromSdf } from '../terrain/waterMeshBuilder';
import {
  BANK_FLAT_COLORS,
  BIOME_FLAT_COLORS,
  BIOME_WATER,
  type BakedTreeData,
  type BankCode,
  type BiomeCode,
  type MapPreviewData,
} from '../terrain/mapTypes';
import {
  computeBlendedForestViewRgb,
  computeMapEcology,
  FOREST_TYPE_SUNNY_GLADE,
  FOREST_WEIGHT_COUNT,
  getBiomeViewColor,
  getBiomeViewWaterColor,
  type ForestTypeCode,
} from '../world/biomeEcology';
import { computeSnowRgb, evaluateSnowAt } from '../world/snowZones';
import { fbm2D } from '../core/noise';
import type { AtmosphereState } from '../world/atmosphere';
import { buildCirrusStreakTex, buildCloudPuffImpostorTex } from '../world/sky/cloudTextures';

interface PreviewCloudPiece {
  mesh: THREE.Mesh;
  baseX: number;
  baseY: number;
  baseZ: number;
  layer: 'low' | 'mid' | 'high';
  billboard: boolean;
  wrapHalf: number;
  seedPhase: number;
}

interface PreviewPrecipState {
  points: THREE.Points;
  velocities: Float32Array;
  baseY: number;
  topY: number;
  halfSpan: number;
  isSnow: boolean;
}

export class Preview3D {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly resizeObserver: ResizeObserver;
  private readonly northLabel: HTMLElement;

  private terrainMesh: THREE.Mesh | null = null;
  private riverMesh: THREE.Mesh | null = null;
  private lakeMesh: THREE.Mesh | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private bakedTreesMesh: THREE.InstancedMesh | null = null;
  private highlightGroup: THREE.Group;
  private highlightMat: THREE.MeshBasicMaterial;
  private northGroup: THREE.Group | null = null;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly cloudPreviewGroup: THREE.Group;
  private cloudImpostorTex: THREE.DataTexture | null = null;
  private cirrusTex: THREE.DataTexture | null = null;
  private cloudPieces: PreviewCloudPiece[] = [];
  private cloudDisposables: Array<THREE.BufferGeometry | THREE.Material> = [];
  private precipState: PreviewPrecipState | null = null;
  private cloudPreviewEnabled = false;
  private previewAtmosphere: AtmosphereState | null = null;
  private lastTickMs = 0;
  private riverMat: THREE.MeshLambertMaterial;
  private seaMat: THREE.MeshBasicMaterial;
  private lastPreviewData: MapPreviewData | null = null;
  private viewMode: 'relief' | 'biome' = 'relief';
  private biomeLat = 45;
  private biomeLon = 0;
  private biomeTreeLineM = 1800;
  private snowConfig: { enabled: boolean; baseSnowLineM: number; seed: number } = {
    enabled: false,
    baseSnowLineM: 1800,
    seed: 0,
  };
  private demDiagEnabled = false;
  private demDiag: DemDiagnostics | null = null;
  private demDiagZoom = 14;
  private demDiagTileSources = new Map<string, DemTileSource>();
  private selEditIds = new Set<string>();
  private selAutoRiverIds = new Set<number>();
  private selAutoLakeIds = new Set<string>();
  private currentSizeM = 0;
  private currentGridSize = 0;
  private centerY = 0;
  private yaw = 0.55;
  private pitch = 0.68;
  private distNorm = 1.25;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private rafId = 0;
  private resizeRaf: number | null = null;
  private lastW = 0;
  private lastH = 0;
  private lastDpr = 0;
  private disposed = false;

  private readonly onPointerDown: (e: PointerEvent) => void;
  private readonly onPointerMove: (e: PointerEvent) => void;
  private readonly onPointerUp: () => void;
  private readonly onWheel: (e: WheelEvent) => void;
  private readonly _projVec = new THREE.Vector3();

  constructor(container: HTMLElement) {
    this.container = container;
    this.container.classList.add('relative', 'overflow-hidden', 'select-none');

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = 'block h-full w-full cursor-grab active:cursor-grabbing';
    this.container.appendChild(this.renderer.domElement);

    this.northLabel = document.createElement('div');
    this.northLabel.textContent = 'N ▲';
    this.northLabel.className = 'hidden aq-hud-chip pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-bold tracking-wider';
    this.container.appendChild(this.northLabel);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0f2536);

    this.camera = new THREE.PerspectiveCamera(45, 1, 10, 40000);

    this.hemiLight = new THREE.HemisphereLight(0xd9e4f5, 0x453f34, 1.15);
    this.sunLight = new THREE.DirectionalLight(0xfff0d1, 1.35);
    this.sunLight.position.set(0.65, 1.0, -0.55);
    this.scene.add(this.hemiLight, this.sunLight);
    this.cloudPreviewGroup = new THREE.Group();
    this.cloudPreviewGroup.visible = false;
    this.scene.add(this.cloudPreviewGroup);

    this.riverMat = new THREE.MeshLambertMaterial({
      color: 0x3b7fb5,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    this.seaMat = new THREE.MeshBasicMaterial({
      color: 0x2e628e,
      transparent: true,
      opacity: 0.80,
      side: THREE.DoubleSide,
    });
    this.highlightMat = new THREE.MeshBasicMaterial({
      color: 0xf2cf8e,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -6,
    });
    this.highlightGroup = new THREE.Group();
    this.scene.add(this.highlightGroup);

    this.onPointerDown = (e) => {
      if (e.button !== 0) return;
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.renderer.domElement.setPointerCapture?.(e.pointerId);
    };
    this.onPointerMove = (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.yaw -= dx * 0.007;
      this.pitch = clamp(this.pitch + dy * 0.006, 0.18, 1.48);
    };
    this.onPointerUp = () => {
      this.dragging = false;
    };
    this.onWheel = (e) => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.1 : 0.91;
      this.distNorm = clamp(this.distNorm * factor, 0.35, 2.8);
    };

    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    dom.addEventListener('wheel', this.onWheel, { passive: false });

    this.resizeObserver = new ResizeObserver(() => this.scheduleResize());
    this.resizeObserver.observe(this.container);
    this.resize();
    this.startLoop();
  }

  private scheduleResize(): void {
    if (this.disposed || this.resizeRaf !== null) return;
    this.resizeRaf = requestAnimationFrame(() => {
      this.resizeRaf = null;
      if (!this.disposed) this.resize();
    });
  }

  private resize(): void {
    const cw = this.container.clientWidth;
    const ch = this.container.clientHeight;
    if (cw <= 0 || ch <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cw === this.lastW && ch === this.lastH && dpr === this.lastDpr) return;
    this.lastW = cw;
    this.lastH = ch;
    this.lastDpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(cw, ch, false);
    this.camera.aspect = cw / ch;
    this.camera.updateProjectionMatrix();
  }

  private ensureTerrainMesh(sizeM: number, n: number): void {
    if (this.terrainMesh && this.currentSizeM === sizeM && this.currentGridSize === n) return;
    this.clearMeshes();
    this.currentSizeM = sizeM;
    this.currentGridSize = n;

    const total = n * n;
    const positions = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const half = sizeM * 0.5;
    for (let iz = 0; iz < n; iz++) {
      const wz = -half + (iz / (n - 1)) * sizeM;
      for (let ix = 0; ix < n; ix++) {
        const wx = -half + (ix / (n - 1)) * sizeM;
        const idx = iz * n + ix;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = 0;
        positions[idx * 3 + 2] = wz;
      }
    }

    const seg = n - 1;
    const indices = new Uint32Array(seg * seg * 6);
    let ptr = 0;
    for (let iz = 0; iz < seg; iz++) {
      for (let ix = 0; ix < seg; ix++) {
        const i00 = iz * n + ix;
        const i10 = i00 + 1;
        const i01 = i00 + n;
        const i11 = i01 + 1;
        indices[ptr++] = i00;
        indices[ptr++] = i01;
        indices[ptr++] = i10;
        indices[ptr++] = i10;
        indices[ptr++] = i01;
        indices[ptr++] = i11;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.terrainMesh);

    const waterGeo = new THREE.PlaneGeometry(sizeM, sizeM, 1, 1);
    waterGeo.rotateX(-Math.PI / 2);
    this.waterMesh = new THREE.Mesh(waterGeo, this.seaMat);
    this.waterMesh.visible = false;
    this.scene.add(this.waterMesh);

    this.northGroup = new THREE.Group();
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0xe8be78 });
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(sizeM * 0.015, sizeM * 0.01, sizeM * 0.08), arrowMat);
    const head = new THREE.Mesh(new THREE.ConeGeometry(sizeM * 0.035, sizeM * 0.08, 4), arrowMat);
    head.rotation.x = -Math.PI / 2;
    head.position.z = -sizeM * 0.075;
    this.northGroup.add(shaft, head);
    this.northGroup.position.set(0, 0, -half - sizeM * 0.06);
    this.scene.add(this.northGroup);

    this.resetCamera();
  }

  setViewMode(mode: 'relief' | 'biome', lat?: number, treeLineM?: number, lon?: number): void {
    if (lat !== undefined) this.biomeLat = lat;
    if (lon !== undefined) this.biomeLon = lon;
    if (treeLineM !== undefined) this.biomeTreeLineM = treeLineM;
    this.viewMode = mode;
    if (this.lastPreviewData) {
      this.applyTerrainColors(this.lastPreviewData);
    }
  }

  /** Instant snow-line update in 3D preview without rebuilding geometry or water. */
  setSnowConfig(cfg: { enabled: boolean; baseSnowLineM: number; seed: number }): void {
    this.snowConfig = { ...cfg };
    if (this.lastPreviewData) {
      this.applyTerrainColors(this.lastPreviewData);
    }
  }

  /**
   * Dev-only diagnostic tint highlighting DEM tile provenance directly on the 3D terrain mesh:
   * green = normal DEM, amber = lower-zoom parent fallback, orange = neighbor-reconstructed,
   * red = generated fallback or missing/invalid tile. Zero cost when disabled.
   */
  setDemDiagnosticsOverlay(
    enabled: boolean,
    diagnostics: DemDiagnostics | null,
    demZoom: number,
    lat: number,
    lon: number,
  ): void {
    this.demDiagEnabled = enabled && diagnostics !== null;
    this.demDiag = diagnostics;
    this.demDiagZoom = demZoom;
    this.biomeLat = lat;
    this.biomeLon = lon;
    this.demDiagTileSources.clear();
    if (diagnostics) {
      for (const t of diagnostics.tiles) {
        this.demDiagTileSources.set(t.key, t.source);
      }
    }
    if (this.lastPreviewData) {
      this.applyTerrainColors(this.lastPreviewData);
    }
  }

  private applyTerrainColors(preview: MapPreviewData): void {
    if (!this.terrainMesh) return;
    const geo = this.terrainMesh.geometry;
    const colAttr = geo.getAttribute('color') as THREE.BufferAttribute;
    const colArr = colAttr.array as Float32Array;
    const total = preview.gridSize * preview.gridSize;
    const waterCol = BIOME_FLAT_COLORS[BIOME_WATER];

    const eco =
      this.viewMode === 'biome'
        ? (preview.ecology ??
            computeMapEcology({
              heights: preview.heights,
              gridSize: preview.gridSize,
              sizeM: preview.sizeM,
              biomeMask: preview.biomeMask,
              bankMask: preview.bankMask,
              bankWeight: new Uint8Array(preview.bankWeight.length).map((_, i) => Math.round(clamp(preview.bankWeight[i], 0, 1) * 255)),
              activeWaterSurface: preview.waterSurface,
              lat: this.biomeLat,
              lon: this.biomeLon,
              treeLineM: this.biomeTreeLineM,
              outSize: Math.min(128, preview.gridSize),
              sunnyGlades: preview.sunnyGlades,
              mountainConiferGlades: preview.mountainConiferGlades,
            }))
        : null;

    const gSize = preview.gridSize;
    const half = preview.sizeM * 0.5;
    const cellM = preview.sizeM / Math.max(1, gSize - 1);

    if (this.demDiagEnabled && this.demDiag) {
      const origin = createCenteredOrigin(this.biomeLat, this.biomeLon, this.demDiagZoom);
      const maxTiles = Math.pow(2, this.demDiagZoom);
      for (let i = 0; i < total; i++) {
        const ix = i % gSize;
        const iz = (i / gSize) | 0;
        const wx = -half + (ix / Math.max(1, gSize - 1)) * preview.sizeM;
        const wz = -half + (iz / Math.max(1, gSize - 1)) * preview.sizeM;
        const tx = (((Math.floor(origin.originTileX + wx / origin.tileSizeM)) % maxTiles) + maxTiles) % maxTiles;
        const ty = clamp(Math.floor(origin.originTileY + wz / origin.tileSizeM), 0, maxTiles - 1);
        const src = this.demDiagTileSources.get(tileKey(this.demDiagZoom, tx, ty));
        const h = preview.heights[i];
        let r = 218;
        let g = 46;
        let b = 46; // missing / invalid / fallback
        if (!Number.isFinite(h)) {
          r = 255; g = 0; b = 255; // non-finite magenta alert
        } else if (src === 'network' || src === 'cache') {
          r = 64; g = 152; b = 82;
        } else if (src === 'parent') {
          r = 228; g = 178; b = 52;
        } else if (src === 'neighbor') {
          r = 238; g = 112; b = 34;
        }
        // Subtle tile border gridline so individual DEM tiles stand out clearly
        const fx = origin.originTileX + wx / origin.tileSizeM;
        const fy = origin.originTileY + wz / origin.tileSizeM;
        const edge = Math.min(fx - Math.floor(fx), 1 - (fx - Math.floor(fx)), fy - Math.floor(fy), 1 - (fy - Math.floor(fy)));
        const gridDim = edge < 0.015 ? 0.52 : 1.0;
        colArr[i * 3] = (r * gridDim) / 255;
        colArr[i * 3 + 1] = (g * gridDim) / 255;
        colArr[i * 3 + 2] = (b * gridDim) / 255;
      }
      colAttr.needsUpdate = true;
      return;
    }

    const weights = new Float32Array(FOREST_WEIGHT_COUNT);
    const snowOn = this.snowConfig.enabled;
    const snowLine = this.snowConfig.baseSnowLineM;
    const snowSeed = this.snowConfig.seed;

    for (let i = 0; i < total; i++) {
      const h = preview.heights[i];
      const wSurf = preview.waterSurface[i];
      const isHydroWater = !Number.isNaN(wSurf);
      let isWater = isHydroWater;

      let r: number;
      let g: number;
      let b: number;

      if (eco) {
        const ix = i % gSize;
        const iz = (i / gSize) | 0;
        const ex = Math.min(eco.size - 1, Math.round((ix / Math.max(1, gSize - 1)) * (eco.size - 1)));
        const ez = Math.min(eco.size - 1, Math.round((iz / Math.max(1, gSize - 1)) * (eco.size - 1)));
        const ei = ez * eco.size + ex;
        const bCode = eco.warpedBiomeMask[ei] as BiomeCode;
        const fType = eco.forestTypes[ei] as ForestTypeCode;
        const edgeF = eco.edgeFactor[ei] / 255;
        const isOcean = eco.oceanMask?.[ei] === 1;
        const isShallow = eco.coastalShallowMask?.[ei] === 1;
        isWater = isHydroWater || isOcean;
        const bw = preview.bankWeight[i];

        let rgb: readonly [number, number, number];
        if (isWater) {
          rgb = getBiomeViewWaterColor(isOcean, isShallow);
        } else if (bCode === 1 && bw <= 0.42 && fType !== FOREST_TYPE_SUNNY_GLADE) {
          const wOff = ei * FOREST_WEIGHT_COUNT;
          for (let k = 0; k < FOREST_WEIGHT_COUNT; k++) weights[k] = eco.typeWeights[wOff + k] / 255;
          rgb = computeBlendedForestViewRgb(weights, edgeF);
        } else {
          rgb = getBiomeViewColor(
            bCode,
            preview.bankMask[i] as BankCode,
            bw,
            fType,
            edgeF,
            false,
          );
          if (!isWater && bw <= 0.42 && bCode === 2 && edgeF > 0.015 && fType !== FOREST_TYPE_SUNNY_GLADE) {
            const wOff = ei * FOREST_WEIGHT_COUNT;
            for (let k = 0; k < FOREST_WEIGHT_COUNT; k++) weights[k] = eco.typeWeights[wOff + k] / 255;
            const frgb = computeBlendedForestViewRgb(weights, edgeF * 0.45);
            const blend = clamp(edgeF * 1.65, 0, 0.58);
            rgb = [
              Math.round(rgb[0] + (frgb[0] - rgb[0]) * blend),
              Math.round(rgb[1] + (frgb[1] - rgb[1]) * blend),
              Math.round(rgb[2] + (frgb[2] - rgb[2]) * blend),
            ];
          }
        }
        r = rgb[0];
        g = rgb[1];
        b = rgb[2];
      } else {
        const rawCode = (preview.biomeMask[i] as BiomeCode) ?? 0;
        const safeCode = (rawCode === BIOME_WATER && !isWater ? 2 : rawCode) as BiomeCode;
        const base = BIOME_FLAT_COLORS[safeCode] ?? BIOME_FLAT_COLORS[0];
        r = base[0];
        g = base[1];
        b = base[2];

        const bw = preview.bankWeight[i];
        const bk = preview.bankMask[i] as BankCode;
        if (bw > 0.02 && bk !== 0) {
          const bc = BANK_FLAT_COLORS[bk];
          r = r + (bc[0] - r) * bw;
          g = g + (bc[1] - g) * bw;
          b = b + (bc[2] - b) * bw;
        }

        if (isWater) {
          r = r * 0.25 + waterCol[0] * 0.75;
          g = g * 0.25 + waterCol[1] * 0.75;
          b = b * 0.25 + waterCol[2] * 0.75;
        }
      }

      if (snowOn && !isWater && h > snowLine - 220) {
        const ix = i % gSize;
        const iz = (i / gSize) | 0;
        const ixL = Math.max(0, ix - 1);
        const ixR = Math.min(gSize - 1, ix + 1);
        const izU = Math.max(0, iz - 1);
        const izD = Math.min(gSize - 1, iz + 1);
        const hL = preview.heights[iz * gSize + ixL];
        const hR = preview.heights[iz * gSize + ixR];
        const hU = preview.heights[izU * gSize + ix];
        const hD = preview.heights[izD * gSize + ix];
        const dx = (hR - hL) / Math.max(1, (ixR - ixL) * cellM);
        const dz = (hD - hU) / Math.max(1, (izD - izU) * cellM);
        const nLen = Math.hypot(-dx, 1, -dz) || 1;
        const slopeDeg = Math.acos(clamp(1 / nLen, 0, 1)) * (180 / Math.PI);
        const northFacing = clamp(dz / nLen, -1, 1);
        const lap = (hL + hR + hU + hD) * 0.25 - h;
        const ridgeCurv = clamp((-lap / Math.max(1, cellM)) * 6.5, -1, 1);
        const wx = -half + (ix / Math.max(1, gSize - 1)) * preview.sizeM;
        const wz = -half + (iz / Math.max(1, gSize - 1)) * preview.sizeM;
        const s = evaluateSnowAt({
          wx,
          wz,
          elevM: h,
          slopeDeg,
          ridgeCurv,
          northFacing,
          baseSnowLineM: snowLine,
          enabled: true,
          seed: snowSeed,
        });
        if (s.coverage > 0.01) {
          const dN = fbm2D(wx * 0.008, wz * 0.008, 2, snowSeed + 601);
          const rN = Math.sin(wz * 0.03 + wx * 0.01) * 0.5 + 0.5;
          [r, g, b] = computeSnowRgb({
            coverage: s.coverage,
            dusting: s.dusting,
            deep: s.deep,
            ridgeCurv,
            detailNoise01: dN,
            rippleNoise01: rN,
            glintRoll01: 0,
            baseR: r,
            baseG: g,
            baseB: b,
          });
        }
      }

      colArr[i * 3] = r / 255;
      colArr[i * 3 + 1] = g / 255;
      colArr[i * 3 + 2] = b / 255;
    }

    colAttr.needsUpdate = true;
  }

  /** Fast update from worker-computed MapPreviewData (terrain + banks + exact rivers). */
  applyPreviewData(
    preview: MapPreviewData,
    lat?: number,
    treeLineM?: number,
    snowCfg?: { enabled: boolean; baseSnowLineM: number; seed: number },
    lon?: number,
  ): void {
    if (lat !== undefined) this.biomeLat = lat;
    if (lon !== undefined) this.biomeLon = lon;
    if (treeLineM !== undefined) this.biomeTreeLineM = treeLineM;
    if (snowCfg) this.snowConfig = { ...snowCfg };
    this.ensureTerrainMesh(preview.sizeM, preview.gridSize);
    if (!this.terrainMesh) return;

    const geo = this.terrainMesh.geometry;
    const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const total = preview.gridSize * preview.gridSize;
    for (let i = 0; i < total; i++) {
      posArr[i * 3 + 1] = preview.heights[i];
    }
    posAttr.needsUpdate = true;
    this.applyTerrainColors(preview);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    // Update single unified SDF water surface (zero overlap on bends, clean confluences!)
    if (this.riverMesh) {
      this.scene.remove(this.riverMesh);
      this.riverMesh.geometry.dispose();
      this.riverMesh = null;
    }
    if (this.lakeMesh) {
      this.scene.remove(this.lakeMesh);
      this.lakeMesh.geometry.dispose();
      this.lakeMesh = null;
    }
    this.centerY = (preview.minElev + preview.maxElev) * 0.5;

    this.lastPreviewData = preview;
    if (preview.waterSdf && preview.waterSdfLevel) {
      const previewCellM = preview.sizeM / Math.max(1, preview.gridSize - 1);
      const built = buildWaterMeshFromSdf(
        preview.waterSdf,
        preview.waterSdfLevel,
        preview.gridSize,
        preview.sizeM,
        0,
        0.02,
        Math.max(0.8, previewCellM * 0.65),
      );
      if (built) {
        this.riverMesh = new THREE.Mesh(built.geometry, this.riverMat);
        this.scene.add(this.riverMesh);
      }
      if (this.waterMesh) this.waterMesh.visible = false;
    } else {
      const builtLakes = buildLakesGeometry(preview.lakes ?? [], preview.sizeM, 0);
      if (builtLakes) {
        this.lakeMesh = new THREE.Mesh(builtLakes.geometry, this.seaMat);
        this.scene.add(this.lakeMesh);
      }
      if (this.waterMesh) {
        if (preview.seaLevelY !== null) {
          this.waterMesh.visible = true;
          this.waterMesh.position.y = preview.seaLevelY;
        } else {
          this.waterMesh.visible = false;
        }
      }
    }
    if (this.northGroup) {
      this.northGroup.position.y = preview.minElev + (preview.maxElev - preview.minElev) * 0.12;
    }
    this.rebuildSelectionHighlight();
    if (this.cloudPreviewEnabled && this.previewAtmosphere) {
      this.rebuildCloudPreview();
    }
  }

  /** Enables or updates the live 3D PS1 cloud & weather preview layer over the map. */
  setCloudPreview(
    enabled: boolean,
    atmosphere: AtmosphereState | null,
  ): void {
    this.cloudPreviewEnabled = enabled;
    this.previewAtmosphere = atmosphere;
    if (!enabled || !atmosphere) {
      this.clearCloudPreview();
      this.restoreDefaultMood();
      return;
    }
    this.rebuildCloudPreview();
  }

  private restoreDefaultMood(): void {
    this.scene.background = new THREE.Color(0x0f2536);
    this.scene.fog = null;
    this.hemiLight.color.setHex(0xd9e4f5);
    this.hemiLight.groundColor.setHex(0x453f34);
    this.hemiLight.intensity = 1.15;
    this.sunLight.color.setHex(0xfff0d1);
    this.sunLight.intensity = 1.35;
  }

  private clearCloudPreview(): void {
    this.cloudPreviewGroup.visible = false;
    while (this.cloudPreviewGroup.children.length > 0) {
      this.cloudPreviewGroup.remove(this.cloudPreviewGroup.children[0]);
    }
    for (const d of this.cloudDisposables) d.dispose();
    this.cloudDisposables = [];
    this.cloudPieces = [];
    this.precipState = null;
  }

  private createImpostorTileGeometry(tileIdx: number): THREE.PlaneGeometry {
    const geo = new THREE.PlaneGeometry(1, 1);
    // Shift base to y=0 so flat-bottomed clouds sit cleanly at their altitude
    geo.translate(0, 0.5, 0);
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const tx = tileIdx % 2;
    const ty = Math.floor(tileIdx / 2);
    const u0 = tx * 0.5 + 0.008;
    const u1 = (tx + 1) * 0.5 - 0.008;
    const v0 = ty * 0.5 + 0.008;
    const v1 = (ty + 1) * 0.5 - 0.008;
    uv.setXY(0, u0, v1);
    uv.setXY(1, u1, v1);
    uv.setXY(2, u0, v0);
    uv.setXY(3, u1, v0);
    uv.needsUpdate = true;
    return geo;
  }

  private rebuildCloudPreview(): void {
    this.clearCloudPreview();
    const atmo = this.previewAtmosphere;
    const preview = this.lastPreviewData;
    if (!this.cloudPreviewEnabled || !atmo || !preview) {
      this.restoreDefaultMood();
      return;
    }

    if (!this.cloudImpostorTex) {
      this.cloudImpostorTex = buildCloudPuffImpostorTex(64);
      this.cloudImpostorTex.magFilter = THREE.NearestFilter;
      this.cloudImpostorTex.minFilter = THREE.NearestFilter;
    }
    if (!this.cirrusTex) {
      this.cirrusTex = buildCirrusStreakTex(256);
      this.cirrusTex.magFilter = THREE.NearestFilter;
      this.cirrusTex.minFilter = THREE.NearestFilter;
      this.cirrusTex.wrapS = THREE.RepeatWrapping;
      this.cirrusTex.wrapT = THREE.RepeatWrapping;
    }

    const sizeM = Math.max(1000, preview.sizeM);
    const half = sizeM * 0.5;
    const elevSpan = Math.max(90, preview.maxElev - preview.minElev);
    const lowBaseY = preview.maxElev + sizeM * 0.075;
    const midBaseY = preview.maxElev + sizeM * 0.16;
    const highBaseY = preview.maxElev + sizeM * 0.25;
    const wrapHalf = half * 0.96;

    // 1. Atmospheric sky tint, sunlight dimming, and subtle mist/storm fog
    const cov = clamp(atmo.cloudCoverage, 0, 1);
    const storm = clamp(atmo.stormPotential, 0, 1);
    const mist = clamp(atmo.mistFactor, 0, 1);
    const snowF = clamp(atmo.snowFraction, 0, 1);
    const precip = clamp(atmo.precipPotential, 0, 1);

    const skyCol = new THREE.Color(0x3a6fa8);
    const overcastCol = new THREE.Color(0x7d8b99);
    const snowCol = new THREE.Color(0xa6b2bf);
    const stormCol = new THREE.Color(0x273242);
    const mistCol = new THREE.Color(0xbac6d1);

    skyCol.lerp(overcastCol, cov * 0.72);
    skyCol.lerp(snowCol, snowF * cov * 0.45);
    skyCol.lerp(stormCol, storm * 0.72);
    skyCol.lerp(mistCol, mist * 0.45);
    this.scene.background = skyCol;

    const fogStrength = clamp(mist * 0.65 + precip * 0.42 + storm * 0.25, 0, 0.9);
    if (fogStrength > 0.06) {
      const fogDensity = (0.000018 + fogStrength * 0.000055) * (7000 / sizeM);
      this.scene.fog = new THREE.FogExp2(skyCol.getHex(), fogDensity);
    } else {
      this.scene.fog = null;
    }

    const sunDim = clamp(1 - cov * 0.45 - storm * 0.35 - precip * 0.20, 0.35, 1.0);
    this.hemiLight.intensity = 1.15 * clamp(0.85 + (1 - storm) * 0.2, 0.65, 1.15);
    this.sunLight.intensity = 1.35 * sunDim;
    this.sunLight.color.setHex(0xfff0d1).lerp(new THREE.Color(0xbfc9d9), clamp(cov * 0.65 + storm * 0.3, 0, 0.9));

    // Deterministic seeded RNG from atmosphere seed
    let rng = (atmo.seed || 4111) >>> 0;
    const rand = () => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 4294967296;
    };

    // Cloud tint colors driven by storminess & snow phase
    const litBase = new THREE.Color(0xf4f7fb)
      .lerp(new THREE.Color(0xc5ced8), cov * 0.38)
      .lerp(new THREE.Color(0x6c7788), storm * 0.68)
      .lerp(new THREE.Color(0xdde6f0), snowF * 0.35);

    // Build shared tile geometries (no X-crossed impostors — clean single Y-billboards!)
    const tileGeos = [
      this.createImpostorTileGeometry(0), // fair-weather cumulus
      this.createImpostorTileGeometry(1), // stratocumulus roll
      this.createImpostorTileGeometry(2), // cumulonimbus / anvil
      this.createImpostorTileGeometry(3), // altocumulus / lenticular
    ];
    for (const g of tileGeos) this.cloudDisposables.push(g);

    const makeCloudMat = (opacity: number, tint: THREE.Color) => {
      const mat = new THREE.MeshBasicMaterial({
        map: this.cloudImpostorTex,
        color: tint,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        alphaTest: 0.06,
      });
      this.cloudDisposables.push(mat);
      return mat;
    };

    const spawnCluster = (
      tileIdx: number,
      count: number,
      layer: 'low' | 'mid' | 'high',
      yMin: number,
      yMax: number,
      wMin: number,
      wMax: number,
      hRatio: number,
      opacity: number,
      tint: THREE.Color,
      spreadFrac = 0.88,
    ) => {
      if (count <= 0) return;
      const mat = makeCloudMat(opacity, tint);
      const geo = tileGeos[tileIdx];
      for (let i = 0; i < count; i++) {
        const mesh = new THREE.Mesh(geo, mat);
        const w = (wMin + rand() * (wMax - wMin)) * sizeM;
        const h = w * hRatio * (0.8 + rand() * 0.4);
        const bx = (rand() * 2 - 1) * half * spreadFrac;
        const bz = (rand() * 2 - 1) * half * spreadFrac;
        const by = yMin + rand() * (yMax - yMin);
        mesh.position.set(bx, by, bz);
        mesh.scale.set(w, h, 1);
        this.cloudPreviewGroup.add(mesh);
        this.cloudPieces.push({
          mesh,
          baseX: bx,
          baseY: by,
          baseZ: bz,
          layer,
          billboard: true,
          wrapHalf,
          seedPhase: rand() * Math.PI * 2,
        });
      }
    };

    // 2. Low valley mist / stratus wisps
    const stratusAmount = clamp(Math.max(atmo.layers.stratus, atmo.mistFactor * 1.1), 0, 1);
    if (stratusAmount > 0.08) {
      const mistTint = new THREE.Color(0xd9e3ec).lerp(new THREE.Color(0x9eaab8), storm * 0.35);
      const count = Math.round(3 + stratusAmount * 8);
      spawnCluster(
        1,
        count,
        'low',
        preview.minElev + elevSpan * 0.12,
        preview.minElev + elevSpan * 0.42,
        0.24,
        0.42,
        0.22,
        clamp(0.18 + stratusAmount * 0.24, 0.18, 0.40),
        mistTint,
        0.78,
      );
    }

    // 3. Fair-weather Cumulus puffs (kept semi-transparent so terrain stays easy to read)
    const cuAmt = atmo.layers.cumulus;
    if (cuAmt > 0.06) {
      const count = Math.round(3 + cuAmt * 12);
      spawnCluster(
        0,
        count,
        'low',
        lowBaseY,
        lowBaseY + sizeM * 0.055,
        0.14,
        0.27,
        0.42,
        clamp(0.42 + cov * 0.24, 0.40, 0.68),
        litBase,
        0.86,
      );
    }

    // 4. Broad Stratocumulus rolls
    const scAmt = Math.max(atmo.layers.stratocumulus, atmo.layers.nimbostratus);
    if (scAmt > 0.10) {
      const scTint = litBase.clone().lerp(new THREE.Color(0x4a5566), clamp(atmo.layers.nimbostratus * 0.75 + storm * 0.4, 0, 0.85));
      const count = Math.round(2 + scAmt * 10);
      spawnCluster(
        1,
        count,
        'low',
        lowBaseY + sizeM * 0.015,
        lowBaseY + sizeM * 0.075,
        0.26,
        0.46,
        0.28,
        clamp(0.32 + scAmt * 0.26, 0.30, 0.58),
        scTint,
        0.88,
      );
    }

    // 5. Towering Cumulonimbus / storm anvil silhouettes
    const cbAmt = Math.max(atmo.layers.cumulonimbus, storm > 0.35 ? storm * 0.7 : 0);
    if (cbAmt > 0.10) {
      const cbTint = new THREE.Color(0x525d6e).lerp(new THREE.Color(0x2d3544), storm * 0.65);
      const count = Math.max(1, Math.round(1 + cbAmt * 5));
      spawnCluster(
        2,
        count,
        'mid',
        lowBaseY,
        lowBaseY + sizeM * 0.04,
        0.28,
        0.44,
        0.58,
        clamp(0.56 + storm * 0.20, 0.52, 0.76),
        cbTint,
        0.72,
      );
    }

    // 6. Altocumulus / lenticular mid-altitude puffs
    const acAmt = atmo.layers.altocumulus;
    if (acAmt > 0.08) {
      const count = Math.round(2 + acAmt * 9);
      spawnCluster(
        3,
        count,
        'mid',
        midBaseY,
        midBaseY + sizeM * 0.045,
        0.18,
        0.34,
        0.22,
        clamp(0.28 + acAmt * 0.24, 0.26, 0.50),
        litBase.clone().lerp(new THREE.Color(0xffffff), 0.18),
        0.92,
      );
    }

    // 7. High wispy Cirrus flat streak deck (translucent so orbit view reads terrain cleanly)
    const ciAmt = atmo.layers.cirrus;
    if (ciAmt > 0.08) {
      const ciGeo = new THREE.PlaneGeometry(sizeM * 1.12, sizeM * 1.12);
      ciGeo.rotateX(-Math.PI / 2);
      const ciMat = new THREE.MeshBasicMaterial({
        map: this.cirrusTex,
        color: new THREE.Color(0xf0f6ff).lerp(new THREE.Color(0x9eaaba), storm * 0.4),
        transparent: true,
        opacity: clamp(0.16 + ciAmt * 0.28, 0.16, 0.44),
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.cloudDisposables.push(ciGeo, ciMat);
      const ciMesh = new THREE.Mesh(ciGeo, ciMat);
      ciMesh.position.set(0, highBaseY, 0);
      ciMesh.rotation.y = Math.atan2(atmo.winds.high.dirX, atmo.winds.high.dirZ);
      this.cloudPreviewGroup.add(ciMesh);
      this.cloudPieces.push({
        mesh: ciMesh,
        baseX: 0,
        baseY: highBaseY,
        baseZ: 0,
        layer: 'high',
        billboard: false,
        wrapHalf: half * 1.2,
        seedPhase: 0,
      });
    }

    // 8. Soft rain or snow particle hint when precipitation is active
    if (precip > 0.10) {
      const isSnow = snowF > 0.5;
      const count = Math.round(140 + precip * 340);
      const positions = new Float32Array(count * 3);
      const velocities = new Float32Array(count);
      const topY = lowBaseY + sizeM * 0.02;
      const baseY = preview.minElev;
      const halfSpan = half * 0.85;
      for (let i = 0; i < count; i++) {
        positions[i * 3] = (rand() * 2 - 1) * halfSpan;
        positions[i * 3 + 1] = baseY + rand() * (topY - baseY);
        positions[i * 3 + 2] = (rand() * 2 - 1) * halfSpan;
        velocities[i] = isSnow ? sizeM * (0.045 + rand() * 0.03) : sizeM * (0.28 + rand() * 0.14);
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const pMat = new THREE.PointsMaterial({
        color: isSnow ? 0xf2f7ff : 0xa9c5e0,
        size: isSnow ? sizeM * 0.011 : sizeM * 0.008,
        transparent: true,
        opacity: isSnow ? 0.72 : 0.48,
        depthWrite: false,
        sizeAttenuation: true,
      });
      this.cloudDisposables.push(pGeo, pMat);
      const pts = new THREE.Points(pGeo, pMat);
      this.cloudPreviewGroup.add(pts);
      this.precipState = { points: pts, velocities, baseY, topY, halfSpan, isSnow };
    }

    this.cloudPreviewGroup.visible = true;
  }

  /** Renders the exact baked 16 m tree impostor blocks matching the game world 1:1. */
  setBakedTrees(
    bakedTrees: BakedTreeData | null | undefined,
    heights: Float32Array,
    gridSize: number,
    sizeM: number,
    removedTreeIds?: ReadonlyArray<number>,
  ): void {
    this.clearBakedTrees();
    if (!bakedTrees || bakedTrees.totalTrees === 0 || bakedTrees.cells.length === 0) return;

    const removedSet = removedTreeIds && removedTreeIds.length > 0 ? new Set(removedTreeIds) : undefined;
    const heightAt = (wx: number, wz: number) => sampleHeightfieldWorld(heights, gridSize, sizeM, wx, wz);
    const blocks = buildAllImpostorBlocks(bakedTrees, heightAt, removedSet);
    if (blocks.length === 0) return;

    // Crossed tapered tree-cluster silhouette (base y=0, top y=1, width 1) for full 360-deg orbit parity
    const geo = new THREE.ConeGeometry(0.5, 1.0, 4, 1);
    geo.translate(0, 0.5, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const mesh = new THREE.InstancedMesh(geo, mat, blocks.length);
    mesh.frustumCulled = false;

    const m4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const col = new THREE.Color();

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      pos.set(b.wx, b.wy - TREE_ROOT_SINK_M, b.wz);
      quat.identity();
      scale.set(b.widthM, b.heightM, b.widthM);
      m4.compose(pos, quat, scale);
      mesh.setMatrixAt(i, m4);
      col.setRGB(b.r, b.g, b.b);
      mesh.setColorAt(i, col);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    this.bakedTreesMesh = mesh;
    this.scene.add(mesh);
  }

  clearBakedTrees(): void {
    if (!this.bakedTreesMesh) return;
    this.scene.remove(this.bakedTreesMesh);
    this.bakedTreesMesh.geometry.dispose();
    (this.bakedTreesMesh.material as THREE.Material).dispose();
    this.bakedTreesMesh = null;
  }

  /** Instantly highlights all selected automatic rivers, auto lakes/ponds, user rivers, fill-lakes & ponds in 3D. */
  setSelectedWater(
    editIds: ReadonlySet<string>,
    autoRiverIds: ReadonlySet<number>,
    autoLakeIds: ReadonlySet<string> = new Set(),
  ): void {
    this.selEditIds = new Set(editIds);
    this.selAutoRiverIds = new Set(autoRiverIds);
    this.selAutoLakeIds = new Set(autoLakeIds);
    this.rebuildSelectionHighlight();
  }

  private clearHighlightGroup(): void {
    while (this.highlightGroup.children.length > 0) {
      const obj = this.highlightGroup.children.pop() as THREE.Mesh;
      if (obj.geometry) obj.geometry.dispose();
    }
  }

  private rebuildSelectionHighlight(): void {
    this.clearHighlightGroup();
    const preview = this.lastPreviewData;
    if (!preview || (this.selEditIds.size === 0 && this.selAutoRiverIds.size === 0 && this.selAutoLakeIds.size === 0)) return;

    const half = preview.sizeM * 0.5;
    const minHalfW = Math.max(12, (preview.sizeM / Math.max(1, preview.gridSize - 1)) * 0.9);
    const pos: number[] = [];

    const pushRibbon = (pts: ReadonlyArray<{ x: number; y: number; z: number; hw: number }>, yLift: number, closed = false) => {
      const count = pts.length;
      if (count < 2) return;
      const segs = closed ? count : count - 1;
      for (let i = 0; i < segs; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % count];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-3) continue;
        const nx = (-dz / len) * a.hw;
        const nz = (dx / len) * a.hw;
        const bx = (-dz / len) * b.hw;
        const bz = (dx / len) * b.hw;
        const ay = a.y + yLift;
        const by = b.y + yLift;
        pos.push(
          a.x + nx, ay, a.z + nz,
          a.x - nx, ay, a.z - nz,
          b.x + bx, by, b.z + bz,
          b.x + bx, by, b.z + bz,
          a.x - nx, ay, a.z - nz,
          b.x - bx, by, b.z - bz,
        );
      }
    };

    for (const r of preview.rivers) {
      const selected = r.isUser
        ? r.editId !== undefined && this.selEditIds.has(r.editId)
        : this.selAutoRiverIds.has(r.id);
      if (!selected || r.points.length < 2) continue;
      const rPts = r.points.map((p) => ({
        x: Math.max(-half, Math.min(half, p.x)),
        y: p.y,
        z: Math.max(-half, Math.min(half, p.z)),
        hw: Math.max(minHalfW, p.widthM * 0.56),
      }));
      pushRibbon(rPts, 2.4);
    }

    for (const lake of preview.lakes) {
      const isSelLake = this.selEditIds.has(lake.editId) || (!!lake.isAuto && this.selAutoLakeIds.has(lake.editId));
      if (!isSelLake) continue;
      if (lake.type === 'pond' && lake.outline.length >= 3) {
        const ring = lake.outline.map((p) => ({
          x: Math.max(-half, Math.min(half, p.x)),
          y: lake.levelM,
          z: Math.max(-half, Math.min(half, p.z)),
          hw: minHalfW * 0.75,
        }));
        pushRibbon(ring, 2.6, true);
      } else if (lake.type === 'fillLake' && lake.outline.length > 0) {
        const dotHalf = Math.max(14, minHalfW * 0.85);
        for (const p of lake.outline) {
          if (Math.abs(p.x) > half || Math.abs(p.z) > half) continue;
          const y = lake.levelM + 2.8;
          pos.push(
            p.x - dotHalf, y, p.z - dotHalf,
            p.x - dotHalf, y, p.z + dotHalf,
            p.x + dotHalf, y, p.z - dotHalf,
            p.x + dotHalf, y, p.z - dotHalf,
            p.x - dotHalf, y, p.z + dotHalf,
            p.x + dotHalf, y, p.z + dotHalf,
          );
        }
      }
    }

    if (pos.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mesh = new THREE.Mesh(geo, this.highlightMat);
    this.highlightGroup.add(mesh);
  }

  resetCamera(): void {
    this.yaw = 0.55;
    this.pitch = 0.68;
    this.distNorm = 1.25;
  }

  private startLoop(): void {
    this.lastTickMs = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTickMs) * 0.001));
      this.lastTickMs = now;
      const size = Math.max(1000, this.currentSizeM);
      const radius = size * this.distNorm;
      const cosP = Math.cos(this.pitch);
      this.camera.position.set(
        Math.sin(this.yaw) * cosP * radius,
        this.centerY + Math.sin(this.pitch) * radius,
        Math.cos(this.yaw) * cosP * radius,
      );
      this.camera.lookAt(0, this.centerY, 0);

      // Animate drifting PS1 clouds & precipitation when Cloud Preview is active
      if (this.cloudPreviewEnabled && this.cloudPreviewGroup.visible && this.previewAtmosphere) {
        const atmo = this.previewAtmosphere;
        const speedScale = size * 0.0085;
        for (let i = 0; i < this.cloudPieces.length; i++) {
          const p = this.cloudPieces[i];
          const w = p.layer === 'high' ? atmo.winds.high : p.layer === 'mid' ? atmo.winds.mid : atmo.winds.low;
          if (p.billboard) {
            p.baseX += w.dirX * w.speedNorm * speedScale * dt;
            p.baseZ += w.dirZ * w.speedNorm * speedScale * dt;
            if (p.baseX > p.wrapHalf) p.baseX -= p.wrapHalf * 2;
            if (p.baseX < -p.wrapHalf) p.baseX += p.wrapHalf * 2;
            if (p.baseZ > p.wrapHalf) p.baseZ -= p.wrapHalf * 2;
            if (p.baseZ < -p.wrapHalf) p.baseZ += p.wrapHalf * 2;
            p.mesh.position.set(
              p.baseX,
              p.baseY + Math.sin(now * 0.0005 + p.seedPhase) * size * 0.0025,
              p.baseZ,
            );
            // Single Y-axis camera-facing billboard (zero X-crossed impostors)
            const ang = Math.atan2(this.camera.position.x - p.baseX, this.camera.position.z - p.baseZ);
            p.mesh.rotation.set(0, ang, 0);
          } else if (this.cirrusTex) {
            this.cirrusTex.offset.x += w.dirX * 0.006 * w.speedNorm * dt;
            this.cirrusTex.offset.y += w.dirZ * 0.006 * w.speedNorm * dt;
          }
        }

        if (this.precipState) {
          const ps = this.precipState;
          const posAttr = ps.points.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          const w = atmo.winds.surface;
          const windX = w.dirX * w.speedNorm * size * (ps.isSnow ? 0.018 : 0.012) * dt;
          const windZ = w.dirZ * w.speedNorm * size * (ps.isSnow ? 0.018 : 0.012) * dt;
          for (let i = 0; i < ps.velocities.length; i++) {
            const idx = i * 3;
            arr[idx] += windX;
            arr[idx + 1] -= ps.velocities[i] * dt;
            arr[idx + 2] += windZ;
            if (arr[idx + 1] < ps.baseY) arr[idx + 1] = ps.topY;
            if (arr[idx] > ps.halfSpan) arr[idx] -= ps.halfSpan * 2;
            if (arr[idx] < -ps.halfSpan) arr[idx] += ps.halfSpan * 2;
            if (arr[idx + 2] > ps.halfSpan) arr[idx + 2] -= ps.halfSpan * 2;
            if (arr[idx + 2] < -ps.halfSpan) arr[idx + 2] += ps.halfSpan * 2;
          }
          posAttr.needsUpdate = true;
        }
      }

      this.renderer.render(this.scene, this.camera);

      if (this.northGroup && this.currentSizeM > 0) {
        this._projVec.set(0, this.northGroup.position.y + size * 0.04, -size * 0.5 - size * 0.14);
        this._projVec.project(this.camera);
        if (this._projVec.z >= -1 && this._projVec.z <= 1) {
          const w = this.container.clientWidth;
          const h = this.container.clientHeight;
          this.northLabel.style.left = `${(this._projVec.x * 0.5 + 0.5) * w}px`;
          this.northLabel.style.top = `${(-this._projVec.y * 0.5 + 0.5) * h}px`;
          this.northLabel.classList.remove('hidden');
        } else {
          this.northLabel.classList.add('hidden');
        }
      } else {
        this.northLabel.classList.add('hidden');
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private clearMeshes(): void {
    this.clearBakedTrees();
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
      (this.terrainMesh.material as THREE.Material).dispose();
      this.terrainMesh = null;
    }
    if (this.riverMesh) {
      this.scene.remove(this.riverMesh);
      this.riverMesh.geometry.dispose();
      this.riverMesh = null;
    }
    if (this.lakeMesh) {
      this.scene.remove(this.lakeMesh);
      this.lakeMesh.geometry.dispose();
      this.lakeMesh = null;
    }
    if (this.waterMesh) {
      this.scene.remove(this.waterMesh);
      this.waterMesh.geometry.dispose();
      this.waterMesh = null;
    }
    if (this.northGroup) {
      this.scene.remove(this.northGroup);
      this.northGroup.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material) (m.material as THREE.Material).dispose();
      });
      this.northGroup = null;
    }
    this.currentSizeM = 0;
    this.currentGridSize = 0;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    if (this.resizeRaf !== null) {
      cancelAnimationFrame(this.resizeRaf);
      this.resizeRaf = null;
    }
    this.resizeObserver.disconnect();
    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('wheel', this.onWheel);
    this.clearCloudPreview();
    this.cloudImpostorTex?.dispose();
    this.cloudImpostorTex = null;
    this.cirrusTex?.dispose();
    this.cirrusTex = null;
    this.clearHighlightGroup();
    this.clearMeshes();
    this.riverMat.dispose();
    this.seaMat.dispose();
    this.highlightMat.dispose();
    this.northLabel.remove();
    dom.remove();
    this.renderer.dispose();
  }
}
