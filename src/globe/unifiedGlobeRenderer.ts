/**
 * Unified Continuous PS1-Era 3D Earth Globe Renderer.
 * ONE scene. ONE camera. ONE mode. ZERO transitions or mode switches!
 *
 * Seamlessly zooms continuously from full-planet orbit (18,500 km) straight down to
 * a tiny lake, pond, or mountain ridge (220 m) using:
 * - Disjoint Web Mercator quadtree tiles (z=2 .. z=14) — ZERO overlapping layers, ZERO z-fighting
 * - Atomic parent -> 4 children swap with downward edge skirts — ZERO holes, ZERO cracks
 * - Double-precision local tangent anchoring — ZERO float32 jitter at pond scale
 * - Tile-local geometries reused across frames via matrix updates — ZERO per-frame mesh rebuilds
 * - Real AWS Terrarium DEM elevation + Esri World Topo water mask (oceans, lakes, ponds, rivers)
 * - Crisp PS1 Bayer 4×4 dithered retro topographic shading with hillshade, slope rock & snowline
 */

import * as THREE from 'three';
import { tileKey, type TileCoord } from '../core/geo';
import { clamp, lerp } from '../core/math';
import { sampleDemBilinear } from '../data/elevation';
import { createCenteredOrigin } from '../terrain/heightfield';
import {
  clampSelectionCenterForMapSize,
  greatCircleAngleRad,
  normalizeLon,
  sampleFootprintPerimeter,
  shortestLonDelta,
  slerpLatLon,
  wrapTileX,
  type MapSizeChoice,
} from './globeGeo';
import { evaluateRetroTopoRgb } from './retroTopoStyle';
import type { GlobeTileProvider } from './tileProvider';
import {
  closestPointOnTileBounds,
  computeAltitudeForFootprint,
  computeAtmosphereFactor,
  computeMaxTiltForAltitude,
  computeTangentBasisEcef,
  computeTileGeoBounds,
  deltaToLocalTangent,
  EARTH_RADIUS_M,
  horizonDotThreshold,
  isTileVisibleFromHorizon,
  lerpAltitudeLog,
  localTangentToLatLon,
  MAX_ALTITUDE_M,
  MAX_TILE_ZOOM,
  MIN_ALTITUDE_M,
  MIN_TILE_ZOOM,
  shouldSplitTile,
  sphereDot,
  tileXToLon,
  tileYToLat,
  type TileGeoBounds,
} from './unifiedEarthMath';

export interface UnifiedCameraState {
  lat: number;
  lon: number;
  altitudeM: number;
  pitch: number; // 0 = top-down nadir, ~1.26 = low sweeping 3D mountain view
  yaw: number;   // 0 = North up
}

export interface UnifiedGlobeCallbacks {
  onSelect?: (lat: number, lon: number, elevM: number) => void;
  onElevationUpdate?: (elevM: number) => void;
  onCameraChange?: (state: UnifiedCameraState) => void;
  onStatusChange?: (status: { pending: number; maxZoom: number; altitudeM: number }) => void;
  onNorthMarker?: (screenX: number, screenY: number, visible: boolean) => void;
}

const GRID_SEG = 16; // 17×17 vertices per tile + 4-edge downward skirt
const GRID_N = GRID_SEG + 1;
const MAX_VISIBLE_LEAVES = 76;
const MAX_CACHED_TILES = 168;
const WATER_MIN_ZOOM = 6;
const TILE_RETRY_DELAY_MS = 4_000;
const BUILD_BUDGET_MS = 9;
const FOOTPRINT_SAMPLES_PER_EDGE = 24;
const DRAG_CLICK_PX = 5;
const VELOCITY_WINDOW_MS = 85;
const DEFAULT_ALT = 15_500_000;
const MIN_PITCH_RAD = 0.003; // avoids North-up pole flip while visually straight-down

interface TileNode {
  key: string;
  z: number;
  x: number;
  y: number;
  bounds: TileGeoBounds;
  basis: ReturnType<typeof computeTangentBasisEcef>;
  geo: THREE.BufferGeometry;
  tex: THREE.DataTexture;
  texRes: number;
  texRgba: Uint8Array;
  mat: THREE.MeshLambertMaterial;
  mesh: THREE.Mesh;
  demLoaded: boolean;
  demRequested: boolean;
  waterLoaded: boolean;
  waterRequested: boolean;
  needsRebuild: boolean;
  needsTexOnly: boolean;
  lastUsedFrame: number;
  meanElevM: number;
  maxElevM: number;
  demRetryAfterMs: number;
  waterRetryAfterMs: number;
  hasRealSurface: boolean;
  childrenKeys: [string, string, string, string] | null;
}

interface VelocitySample {
  t: number;
  dxM: number;
  dzM: number;
}

const _spaceBg = new THREE.Color(0x051322);
const _atmoBg = new THREE.Color(0x286796);
const _tmpBg = new THREE.Color();
const _tmpMat4 = new THREE.Matrix4();
const _tmpVecA = new THREE.Vector3();
const _tmpVecB = new THREE.Vector3();
const _tmpVecC = new THREE.Vector3();
const _tmpProj = new THREE.Vector3();

/** Helper: converts a 3×3 basis relative to camera anchor into `_tmpMat4`. */
function setRelativeRotationMatrix(
  mat: THREE.Matrix4,
  anchor: ReturnType<typeof computeTangentBasisEcef>,
  target: ReturnType<typeof computeTangentBasisEcef>,
): void {
  const dot = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
    a.x * b.x + a.y * b.y + a.z * b.z;
  // Columns are target basis vectors expressed in anchor basis (east=+X, up=+Y, south=+Z)
  mat.makeBasis(
    _tmpVecA.set(dot(anchor.east, target.east), dot(anchor.up, target.east), dot(anchor.south, target.east)),
    _tmpVecB.set(dot(anchor.east, target.up), dot(anchor.up, target.up), dot(anchor.south, target.up)),
    _tmpVecC.set(dot(anchor.east, target.south), dot(anchor.up, target.south), dot(anchor.south, target.south)),
  );
}

/** Shared indexed topology (identical for every 17×17 + 4-edge skirt tile). */
function buildSharedTileIndices(): Uint16Array {
  const coreTris = GRID_SEG * GRID_SEG * 2;
  const skirtTris = 4 * GRID_SEG * 2;
  const indices = new Uint16Array((coreTris + skirtTris) * 3);
  let p = 0;

  // Core surface (+Y outward normal, CCW from above)
  for (let iz = 0; iz < GRID_SEG; iz++) {
    for (let ix = 0; ix < GRID_SEG; ix++) {
      const i00 = iz * GRID_N + ix;
      const i10 = i00 + 1;
      const i01 = i00 + GRID_N;
      const i11 = i01 + 1;
      indices[p++] = i00;
      indices[p++] = i01;
      indices[p++] = i10;
      indices[p++] = i10;
      indices[p++] = i01;
      indices[p++] = i11;
    }
  }

  // Downward 4-edge skirts eliminate hairline cracks between neighboring LOD levels
  let base = GRID_N * GRID_N;
  const addSkirtStrip = (flip: boolean) => {
    for (let i = 0; i < GRID_SEG; i++) {
      const t0 = base + i * 2;
      const b0 = t0 + 1;
      const t1 = t0 + 2;
      const b1 = t0 + 3;
      if (!flip) {
        indices[p++] = t0;
        indices[p++] = b0;
        indices[p++] = t1;
        indices[p++] = t1;
        indices[p++] = b0;
        indices[p++] = b1;
      } else {
        indices[p++] = t0;
        indices[p++] = t1;
        indices[p++] = b0;
        indices[p++] = t1;
        indices[p++] = b1;
        indices[p++] = b0;
      }
    }
    base += GRID_N * 2;
  };
  addSkirtStrip(false); // North edge (-Z)
  addSkirtStrip(true);  // East edge (+X)
  addSkirtStrip(true);  // South edge (+Z)
  addSkirtStrip(false); // West edge (-X)
  return indices;
}

function buildSharedTileUvs(): Float32Array {
  const coreVerts = GRID_N * GRID_N;
  const totalVerts = coreVerts + 4 * GRID_N * 2;
  const uvs = new Float32Array(totalVerts * 2);
  for (let iz = 0; iz < GRID_N; iz++) {
    const v = iz / GRID_SEG;
    for (let ix = 0; ix < GRID_N; ix++) {
      const idx = iz * GRID_N + ix;
      uvs[idx * 2] = ix / GRID_SEG;
      uvs[idx * 2 + 1] = v;
    }
  }
  let ptr = coreVerts * 2;
  // North edge
  for (let i = 0; i < GRID_N; i++) {
    const u = i / GRID_SEG;
    uvs[ptr++] = u; uvs[ptr++] = 0;
    uvs[ptr++] = u; uvs[ptr++] = 0;
  }
  // East edge
  for (let i = 0; i < GRID_N; i++) {
    const v = i / GRID_SEG;
    uvs[ptr++] = 1; uvs[ptr++] = v;
    uvs[ptr++] = 1; uvs[ptr++] = v;
  }
  // South edge
  for (let i = 0; i < GRID_N; i++) {
    const u = i / GRID_SEG;
    uvs[ptr++] = u; uvs[ptr++] = 1;
    uvs[ptr++] = u; uvs[ptr++] = 1;
  }
  // West edge
  for (let i = 0; i < GRID_N; i++) {
    const v = i / GRID_SEG;
    uvs[ptr++] = 0; uvs[ptr++] = v;
    uvs[ptr++] = 0; uvs[ptr++] = v;
  }
  return uvs;
}

export class UnifiedGlobeRenderer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly domElement: HTMLCanvasElement;
  private readonly tiles: GlobeTileProvider;
  private readonly cb: UnifiedGlobeCallbacks;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly fog: THREE.Fog;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();

  // Shared immutable tile topology
  private readonly sharedIndices: THREE.BufferAttribute;
  private readonly sharedUvs: THREE.BufferAttribute;

  // Reusable scratch buffers for tile texture synthesis (zero GC churn)
  private readonly scratchElev128 = new Float32Array(128 * 128);
  private readonly scratchWater128 = new Float32Array(128 * 128);
  private readonly scratchElev256 = new Float32Array(256 * 256);
  private readonly scratchWater256 = new Float32Array(256 * 256);

  // Quadtree tile node cache & visible list
  private readonly tileNodes = new Map<string, TileNode>();
  private readonly visibleMeshes: THREE.Mesh[] = [];
  private readonly earthGroup = new THREE.Group();

  // Polar caps (fill |lat| > 85.05° smoothly so zero hole exists at the poles)
  private readonly northCapMesh: THREE.Mesh;
  private readonly southCapMesh: THREE.Mesh;
  private readonly polarGeos: THREE.BufferGeometry[] = [];
  private readonly polarMats: THREE.Material[] = [];
  private readonly northCapBasis = computeTangentBasisEcef(90, 0);
  private readonly southCapBasis = computeTangentBasisEcef(-90, 0);

  // Atmosphere halo & starfield
  private readonly atmoGeo: THREE.SphereGeometry;
  private readonly atmoMat: THREE.ShaderMaterial;
  private readonly atmoMesh: THREE.Mesh;
  private readonly starGeo: THREE.BufferGeometry;
  private readonly starMat: THREE.PointsMaterial;
  private readonly starPoints: THREE.Points;

  // Selection beacon & terrain-hugging footprint square
  private readonly beaconGroup: THREE.Group;
  private readonly beaconGeos: THREE.BufferGeometry[] = [];
  private readonly beaconMats: THREE.Material[] = [];
  private readonly borderLineGeo: THREE.BufferGeometry;
  private readonly borderLineMat: THREE.LineBasicMaterial;
  private readonly borderLine: THREE.LineLoop;
  private readonly ribbonGeo: THREE.BufferGeometry;
  private readonly ribbonMat: THREE.MeshBasicMaterial;
  private readonly ribbonMesh: THREE.Mesh;

  // Unified camera state (double precision)
  private camLat = 45.8;
  private camLon = 10.6;
  private altitudeM = DEFAULT_ALT;
  private targetAltitudeM = DEFAULT_ALT;
  private pitch = MIN_PITCH_RAD;
  private targetPitch = MIN_PITCH_RAD;
  private yaw = 0;
  private targetYaw = 0;
  private anchorElevM = 0;
  private targetAnchorElevM = 0;

  // Fly-to animation
  private flyActive = false;
  private flyStartMs = 0;
  private flyDurationMs = 950;
  private flyFromLat = 0;
  private flyFromLon = 0;
  private flyFromAlt = DEFAULT_ALT;
  private flyFromPitch = MIN_PITCH_RAD;
  private flyFromYaw = 0;
  private flyToLat = 0;
  private flyToLon = 0;
  private flyToAlt = DEFAULT_ALT;
  private flyToPitch = MIN_PITCH_RAD;
  private flyToYaw = 0;

  // Selection state
  private selLat = 45.8;
  private selLon = 10.6;
  private selElevM = 0;
  private mapSizeKm: MapSizeChoice = 7;

  // Drag / inertia / touch tracking
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private readonly velSamples: VelocitySample[] = [];
  private primaryPointerId: number | null = null;
  private primaryButton = 0;
  private primaryShift = false;
  private movedDist = 0;
  private prevPinchDist: number | null = null;
  private velXM = 0;
  private velZM = 0;

  // Runtime state
  private viewportW = 800;
  private viewportH = 600;
  private frameCounter = 0;
  private elapsed = 0;
  private active = false;
  private disposed = false;
  private lastEmitMs = 0;
  private lastStatusSig = '';
  private maxVisibleZoom = MIN_TILE_ZOOM;
  private activePendingCount = 0;
  private lastAnchorElevCheckMs = 0;

  private readonly _onPointerDown: (e: PointerEvent) => void;
  private readonly _onPointerMove: (e: PointerEvent) => void;
  private readonly _onPointerUp: (e: PointerEvent) => void;
  private readonly _onWheel: (e: WheelEvent) => void;
  private readonly _onContextMenu: (e: MouseEvent) => void;

  constructor(
    renderer: THREE.WebGLRenderer,
    tiles: GlobeTileProvider,
    cb: UnifiedGlobeCallbacks = {},
  ) {
    this.renderer = renderer;
    this.domElement = renderer.domElement;
    this.tiles = tiles;
    this.cb = cb;

    this.scene = new THREE.Scene();
    this.scene.background = _spaceBg.clone();
    this.fog = new THREE.Fog(0x286796, 10, 80);
    this.scene.fog = this.fog;

    // Constant near:far ratio regardless of whether viewing planet space or a 220 m pond!
    this.camera = new THREE.PerspectiveCamera(44, 1.6, 0.015, 260);

    // High-ambient lighting paired with baked DEM hillshade keeps tile LOD seams invisible
    this.hemiLight = new THREE.HemisphereLight(0xeef8ff, 0x385878, 1.55);
    this.sunLight = new THREE.DirectionalLight(0xfff4de, 0.48);
    this.sunLight.position.set(-1.2, 2.2, -1.0);
    this.scene.add(this.hemiLight, this.sunLight);

    this.scene.add(this.earthGroup);

    this.sharedIndices = new THREE.BufferAttribute(buildSharedTileIndices(), 1);
    this.sharedUvs = new THREE.BufferAttribute(buildSharedTileUvs(), 2);

    // Polar ice caps so rotating over Arctic / Antarctica shows zero hole
    this.northCapMesh = this.createPolarCap(true);
    this.southCapMesh = this.createPolarCap(false);
    this.earthGroup.add(this.northCapMesh, this.southCapMesh);

    // Crisp Aqua Fresnel atmosphere rim (fades out cleanly as camera dives below 2,400 km)
    this.atmoGeo = new THREE.SphereGeometry(1.068, 44, 30);
    this.atmoMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      uniforms: {
        uColor: { value: new THREE.Color(0x47c2ff) },
        uOpacity: { value: 0.72 },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPos.xyz;
          vNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vec3 viewDir = normalize(vViewPos);
          float rim = pow(clamp(0.72 - dot(-vNormal, viewDir), 0.0, 1.0), 3.0);
          gl_FragColor = vec4(uColor, rim * uOpacity);
        }
      `,
    });
    this.atmoMesh = new THREE.Mesh(this.atmoGeo, this.atmoMat);
    this.atmoMesh.renderOrder = 1;
    this.atmoMesh.frustumCulled = false;
    this.scene.add(this.atmoMesh);

    // Retro orbital starfield (fades away naturally in atmosphere)
    const starCount = 340;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    let seed = 4242;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < starCount; i++) {
      const r = 90 + rand() * 55;
      const theta = Math.acos(2 * rand() - 1);
      const phi = rand() * Math.PI * 2;
      starPos[i * 3] = r * Math.sin(theta) * Math.cos(phi);
      starPos[i * 3 + 1] = r * Math.cos(theta);
      starPos[i * 3 + 2] = r * Math.sin(theta) * Math.sin(phi);
      const b = 0.55 + rand() * 0.45;
      starCol[i * 3] = b * 0.86;
      starCol[i * 3 + 1] = b * 0.95;
      starCol[i * 3 + 2] = b;
    }
    this.starGeo = new THREE.BufferGeometry();
    this.starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
    this.starMat = new THREE.PointsMaterial({
      size: 1.5,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      fog: false,
    });
    this.starPoints = new THREE.Points(this.starGeo, this.starMat);
    this.scene.add(this.starPoints);

    // Selection beacon pin (unit height, dynamically scaled with altitude)
    this.beaconGroup = new THREE.Group();
    const stemGeo = new THREE.CylinderGeometry(0.008, 0.004, 0.14, 8);
    stemGeo.translate(0, 0.07, 0);
    const stemMat = new THREE.MeshBasicMaterial({ color: 0xeaffff, fog: false });
    const headGeo = new THREE.OctahedronGeometry(0.026, 0);
    headGeo.translate(0, 0.155, 0);
    const headMat = new THREE.MeshBasicMaterial({ color: 0x45f2ff, fog: false });
    const ringGeo = new THREE.RingGeometry(0.036, 0.056, 24);
    ringGeo.rotateX(-Math.PI / 2);
    ringGeo.translate(0, 0.004, 0);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x66f5ff,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    });
    this.beaconGroup.add(
      new THREE.Mesh(stemGeo, stemMat),
      new THREE.Mesh(headGeo, headMat),
      new THREE.Mesh(ringGeo, ringMat),
    );
    this.beaconGroup.renderOrder = 8;
    this.beaconGeos.push(stemGeo, headGeo, ringGeo);
    this.beaconMats.push(stemMat, headMat, ringMat);
    this.scene.add(this.beaconGroup);

    // Exact terrain-hugging 7×7 / 15×15 km footprint border + glowing ribbon
    const perimVerts = FOOTPRINT_SAMPLES_PER_EDGE * 4;
    this.borderLineGeo = new THREE.BufferGeometry();
    this.borderLineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(perimVerts * 3), 3));
    this.borderLineMat = new THREE.LineBasicMaterial({
      color: 0x72f8ff,
      transparent: true,
      opacity: 0.95,
      fog: false,
    });
    this.borderLine = new THREE.LineLoop(this.borderLineGeo, this.borderLineMat);
    this.borderLine.renderOrder = 6;
    this.borderLine.frustumCulled = false;
    this.scene.add(this.borderLine);

    const ribbonVerts = (perimVerts + 1) * 2;
    const ribbonIdx: number[] = [];
    for (let i = 0; i < perimVerts; i++) {
      const a = i * 2;
      ribbonIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    this.ribbonGeo = new THREE.BufferGeometry();
    this.ribbonGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ribbonVerts * 3), 3));
    this.ribbonGeo.setIndex(ribbonIdx);
    this.ribbonMat = new THREE.MeshBasicMaterial({
      color: 0x3ce2ff,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
      fog: false,
    });
    this.ribbonMesh = new THREE.Mesh(this.ribbonGeo, this.ribbonMat);
    this.ribbonMesh.renderOrder = 5;
    this.ribbonMesh.frustumCulled = false;
    this.scene.add(this.ribbonMesh);

    // Input handlers
    this._onPointerDown = (e) => {
      if (!this.active) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        this.domElement.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore capture errors
      }
      this.flyActive = false;
      this.velXM = 0;
      this.velZM = 0;
      this.velSamples.length = 0;
      if (this.pointers.size === 1) {
        this.primaryPointerId = e.pointerId;
        this.primaryButton = e.button;
        this.primaryShift = e.shiftKey;
        this.movedDist = 0;
      } else if (this.pointers.size === 2) {
        this.prevPinchDist = this.getPinchDistance();
      }
    };

    this._onPointerMove = (e) => {
      if (!this.active || !this.pointers.has(e.pointerId)) return;
      const prev = this.pointers.get(e.pointerId)!;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;

      if (this.pointers.size === 2) {
        const pd = this.getPinchDistance();
        if (this.prevPinchDist !== null && pd > 1) {
          this.targetAltitudeM = clamp(
            this.targetAltitudeM * (this.prevPinchDist / pd),
            MIN_ALTITUDE_M,
            MAX_ALTITUDE_M,
          );
        }
        this.prevPinchDist = pd;
        this.movedDist += 20;
        return;
      }

      if (e.pointerId !== this.primaryPointerId) return;
      if (dx === 0 && dy === 0) return;
      this.movedDist += Math.hypot(dx, dy);

      const isTiltOrbit =
        this.primaryButton === 1 ||
        this.primaryButton === 2 ||
        (this.primaryButton === 0 && (this.primaryShift || e.shiftKey));

      if (isTiltOrbit) {
        const maxTilt = computeMaxTiltForAltitude(this.altitudeM);
        this.targetYaw -= dx * 0.0062;
        if (maxTilt > 0.01) {
          this.targetPitch = clamp(this.targetPitch - dy * 0.0054, MIN_PITCH_RAD, maxTilt);
        }
      } else {
        // 1:1 altitude-scaled ground drag aligned with current yaw heading
        const tanHalf = Math.tan(((this.camera.fov * 0.5) * Math.PI) / 180);
        const visibleSpanM = 2 * Math.max(180, this.altitudeM) * tanHalf;
        const mPerPx = visibleSpanM / Math.max(220, this.viewportH);
        const dragScale = this.altitudeM > 2_500_000 ? 0.92 : 1.0;
        const cosY = Math.cos(this.yaw);
        const sinY = Math.sin(this.yaw);
        const moveXM = (-dx * cosY - dy * sinY) * mPerPx * dragScale;
        const moveZM = (dx * sinY - dy * cosY) * mPerPx * dragScale;

        this.applyPanMeters(moveXM, moveZM);
        const now = performance.now();
        this.velSamples.push({ t: now, dxM: moveXM, dzM: moveZM });
        while (this.velSamples.length > 0 && now - this.velSamples[0].t > VELOCITY_WINDOW_MS) {
          this.velSamples.shift();
        }
        this.emitCameraThrottled();
      }
    };

    this._onPointerUp = (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      try {
        if (this.domElement.hasPointerCapture?.(e.pointerId)) {
          this.domElement.releasePointerCapture?.(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
      const wasPrimaryLeft =
        this.pointers.size === 1 &&
        e.pointerId === this.primaryPointerId &&
        this.primaryButton === 0;
      const clickDist = this.movedDist;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.prevPinchDist = null;

      if (this.pointers.size === 1) {
        this.primaryPointerId = this.pointers.keys().next().value ?? null;
        this.velSamples.length = 0;
        this.movedDist = 20;
        return;
      }

      if (this.pointers.size === 0) {
        this.primaryPointerId = null;
        if (this.active && wasPrimaryLeft && clickDist < DRAG_CLICK_PX) {
          this.velXM = 0;
          this.velZM = 0;
          this.handleClickPick(e.clientX, e.clientY);
        } else if (this.velSamples.length >= 2) {
          const newest = this.velSamples[this.velSamples.length - 1];
          const now = performance.now();
          if (now - newest.t <= 75) {
            const oldest = this.velSamples[0];
            const spanSec = Math.max(0.025, (newest.t - oldest.t) / 1000);
            let sumX = 0;
            let sumZ = 0;
            for (const s of this.velSamples) {
              sumX += s.dxM;
              sumZ += s.dzM;
            }
            const maxSpeed = this.altitudeM * 2.2;
            this.velXM = clamp(sumX / spanSec, -maxSpeed, maxSpeed);
            this.velZM = clamp(sumZ / spanSec, -maxSpeed, maxSpeed);
          }
        }
        this.velSamples.length = 0;
      }
    };

    this._onWheel = (e) => {
      if (!this.active) return;
      e.preventDefault();
      this.flyActive = false;
      const deltaNorm = clamp(Math.abs(e.deltaY) / 120, 0.25, 2.2);
      const factor = e.deltaY < 0 ? Math.pow(0.80, deltaNorm) : Math.pow(1.25, deltaNorm);
      this.targetAltitudeM = clamp(this.targetAltitudeM * factor, MIN_ALTITUDE_M, MAX_ALTITUDE_M);
    };

    this._onContextMenu = (e) => {
      if (this.active) e.preventDefault();
    };

    this.domElement.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
    this.domElement.addEventListener('lostpointercapture', this._onPointerUp);
    this.domElement.addEventListener('wheel', this._onWheel, { passive: false });
    this.domElement.addEventListener('contextmenu', this._onContextMenu);
  }

  private createPolarCap(isNorth: boolean): THREE.Mesh {
    const segs = 24;
    const poleLat = isNorth ? 90 : -90;
    const ringLat = isNorth ? 84.8 : -84.8;
    const elev = isNorth ? -10 : 2100;
    const pos = new Float32Array((segs + 1) * 3);
    pos[0] = 0;
    pos[1] = elev;
    pos[2] = 0;
    for (let i = 0; i < segs; i++) {
      const lon = -180 + (i / segs) * 360;
      const p = deltaToLocalTangent(poleLat, 0, 0, ringLat, lon, elev);
      pos[(i + 1) * 3] = p.x;
      pos[(i + 1) * 3 + 1] = p.y;
      pos[(i + 1) * 3 + 2] = p.z;
    }
    const idx: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = 1 + i;
      const b = 1 + ((i + 1) % segs);
      if (isNorth) {
        idx.push(0, b, a);
      } else {
        idx.push(0, a, b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({
      color: isNorth ? 0xbddcf2 : 0xe4eff8,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.polarGeos.push(geo);
    this.polarMats.push(mat);
    return mesh;
  }

  private getPinchDistance(): number {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
  }

  private applyPanMeters(dxM: number, dzM: number): void {
    // Clamp per-step chord so single fast drags stay smooth & safe
    const stepLen = Math.hypot(dxM, dzM);
    const maxStep = EARTH_RADIUS_M * 0.45;
    let sx = dxM;
    let sz = dzM;
    if (stepLen > maxStep) {
      const f = maxStep / stepLen;
      sx *= f;
      sz *= f;
    }
    const next = localTangentToLatLon(this.camLat, this.camLon, sx, sz);
    this.camLat = clamp(next.lat, -84, 84);
    this.camLon = normalizeLon(next.lon);
  }

  private getOrCreateNode(z: number, x: number, y: number): TileNode {
    const wx = wrapTileX(x, z);
    const key = tileKey(z, wx, y);
    const existing = this.tileNodes.get(key);
    if (existing) {
      existing.lastUsedFrame = this.frameCounter;
      return existing;
    }

    const bounds = computeTileGeoBounds(z, wx, y);
    const basis = computeTangentBasisEcef(bounds.centerLat, bounds.centerLon);
    const texRes = z >= 12 ? 256 : 128;
    const texRgba = new Uint8Array(texRes * texRes * 4);
    const tex = new THREE.DataTexture(texRgba, texRes, texRes, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;

    const coreVerts = GRID_N * GRID_N;
    const totalVerts = coreVerts + 4 * GRID_N * 2;
    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('uv', this.sharedUvs);
    geo.setIndex(this.sharedIndices);

    const mat = new THREE.MeshLambertMaterial({
      map: tex,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.earthGroup.add(mesh);

    const node: TileNode = {
      key,
      z,
      x: wx,
      y,
      bounds,
      basis,
      geo,
      tex,
      texRes,
      texRgba,
      mat,
      mesh,
      demLoaded: false,
      demRequested: false,
      waterLoaded: false,
      waterRequested: false,
      needsRebuild: true,
      needsTexOnly: false,
      lastUsedFrame: this.frameCounter,
      meanElevM: 0,
      maxElevM: 0,
      demRetryAfterMs: 0,
      waterRetryAfterMs: 0,
      hasRealSurface: false,
      childrenKeys: null,
    };
    this.tileNodes.set(key, node);

    // Build instant initial retro ocean / fallback surface for root z=2 tiles
    if (z === MIN_TILE_ZOOM) {
      this.rebuildTileGeometryAndTexture(node, false);
    }
    this.ensureNodeDataRequested(node);
    return node;
  }

  private computeTilePriority(bounds: TileGeoBounds, z: number): number {
    const closest = closestPointOnTileBounds(this.camLat, this.camLon, bounds);
    const dot = clamp(sphereDot(this.camLat, this.camLon, closest.lat, closest.lon), -1, 1);
    const angDist = Math.acos(dot);
    const viewAng = Math.max(0.0002, Math.acos(clamp(EARTH_RADIUS_M / (EARTH_RADIUS_M + this.altitudeM), -1, 1)));
    const distWeight = closest.inside ? 0 : Math.min(20, (angDist / viewAng) * 16);
    // Favor exact focus tile under the crosshair first, then lower ancestor zoom levels
    return distWeight + z * 1.4;
  }

  private ensureNodeDataRequested(node: TileNode, prioOverride?: number): void {
    const coord: TileCoord = { z: node.z, x: node.x, y: node.y };
    const now = performance.now();
    const prio = prioOverride ?? this.computeTilePriority(node.bounds, node.z);

    if (!node.demLoaded) {
      if (this.tiles.peekDem(node.z, node.x, node.y)) {
        node.demLoaded = true;
        node.demRequested = true;
        node.needsRebuild = true;
      } else if (!node.demRequested && now >= node.demRetryAfterMs) {
        node.demRequested = true;
        this.tiles
          .fetchDem(coord, prio)
          .then(() => {
            if (this.disposed || this.tileNodes.get(node.key) !== node) return;
            node.demLoaded = true;
            node.demRetryAfterMs = 0;
            node.needsRebuild = true;
          })
          .catch((err) => {
            if (this.disposed || this.tileNodes.get(node.key) !== node) return;
            const isAbort = err instanceof DOMException && err.name === 'AbortError';
            // Reset on abort so returning to this tile ALWAYS re-requests real DEM instead of freezing blank
            node.demRequested = false;
            if (!isAbort) {
              node.demRetryAfterMs = performance.now() + TILE_RETRY_DELAY_MS;
              if (node.z === MIN_TILE_ZOOM || this.tiles.peekDemWithFallback(node.z, node.x, node.y, MIN_TILE_ZOOM)) {
                node.needsRebuild = true;
              }
            }
          });
      } else if (node.demRequested) {
        this.tiles.updateDemPriority(node.z, node.x, node.y, prio);
      }
    }

    // Skip water masks on planet/continent scales (z <= 5) and pure deep-ocean tiles (saves ~40% HTTP traffic)
    if (node.z < WATER_MIN_ZOOM || (node.demLoaded && node.maxElevM < -15)) {
      node.waterLoaded = true;
      return;
    }

    if (!node.waterLoaded) {
      if (this.tiles.peekWaterMask(node.z, node.x, node.y)) {
        node.waterLoaded = true;
        node.waterRequested = true;
        if (node.hasRealSurface) node.needsTexOnly = true;
      } else if (!node.waterRequested && now >= node.waterRetryAfterMs) {
        node.waterRequested = true;
        this.tiles
          .fetchWaterMask(coord, prio + 3)
          .then(() => {
            if (this.disposed || this.tileNodes.get(node.key) !== node) return;
            node.waterLoaded = true;
            node.waterRetryAfterMs = 0;
            if (node.hasRealSurface) {
              node.needsTexOnly = true;
            }
          })
          .catch((err) => {
            if (this.disposed || this.tileNodes.get(node.key) !== node) return;
            const isAbort = err instanceof DOMException && err.name === 'AbortError';
            node.waterRequested = false;
            if (!isAbort) {
              node.waterRetryAfterMs = performance.now() + TILE_RETRY_DELAY_MS;
            }
          });
      } else if (node.waterRequested) {
        this.tiles.updateWaterPriority(node.z, node.x, node.y, prio + 3);
      }
    }
  }

  private rebuildTileGeometryAndTexture(node: TileNode, textureOnly: boolean): void {
    const { z, x, y, bounds, texRes } = node;
    const demMatch = this.tiles.peekDemWithFallback(z, x, y, MIN_TILE_ZOOM);
    const waterMatch = this.tiles.peekWaterMaskWithFallback(z, x, y, MIN_TILE_ZOOM);

    if (!textureOnly) {
      const posAttr = node.geo.getAttribute('position') as THREE.BufferAttribute;
      const coreVerts = GRID_N * GRID_N;
      const edgeElev = new Float32Array(4 * GRID_N);
      let elevSum = 0;
      let maxElev = -Infinity;

      for (let iz = 0; iz < GRID_N; iz++) {
        const v = iz / GRID_SEG;
        const lat = tileYToLat(y + v, z);
        for (let ix = 0; ix < GRID_N; ix++) {
          const u = ix / GRID_SEG;
          const lon = tileXToLon(x + u, z);
          let elevM = 0;
          if (demMatch) {
            const { tile, match } = demMatch;
            const sampled = sampleDemBilinear(
              tile,
              clamp(match.uOffset + u * match.uvScale, 0, 1),
              clamp(match.vOffset + v * match.uvScale, 0, 1),
            );
            elevM = Number.isFinite(sampled) ? sampled : 0;
          }
          if (elevM > maxElev) maxElev = elevM;
          // Subtle visual relief floor for ocean bathymetry so continents sit cleanly above seas
          const dispElev = elevM <= 0.5 ? 0 : elevM;
          const pt = deltaToLocalTangent(bounds.centerLat, bounds.centerLon, 0, lat, lon, dispElev);
          const idx = iz * GRID_N + ix;
          posAttr.setXYZ(idx, pt.x, pt.y, pt.z);
          elevSum += dispElev;

          if (iz === 0) edgeElev[ix] = dispElev;
          if (ix === GRID_SEG) edgeElev[GRID_N + iz] = dispElev;
          if (iz === GRID_SEG) edgeElev[GRID_N * 2 + ix] = dispElev;
          if (ix === 0) edgeElev[GRID_N * 3 + iz] = dispElev;
        }
      }
      node.meanElevM = elevSum / coreVerts;
      node.maxElevM = demMatch && maxElev > -Infinity ? maxElev : 0;

      // Write downward 4-edge skirts cleanly tucked underneath neighboring LOD levels
      const skirtDropM = clamp(bounds.spanMeters * 0.016, 18, 22_000);
      let ptr = coreVerts;
      const writeEdge = (lat: number, lon: number, h: number) => {
        const top = deltaToLocalTangent(bounds.centerLat, bounds.centerLon, 0, lat, lon, h);
        const bot = deltaToLocalTangent(bounds.centerLat, bounds.centerLon, 0, lat, lon, h - skirtDropM);
        posAttr.setXYZ(ptr++, top.x, top.y, top.z);
        posAttr.setXYZ(ptr++, bot.x, bot.y, bot.z);
      };
      for (let i = 0; i < GRID_N; i++) writeEdge(tileYToLat(y, z), tileXToLon(x + i / GRID_SEG, z), edgeElev[i]);
      for (let i = 0; i < GRID_N; i++) writeEdge(tileYToLat(y + i / GRID_SEG, z), tileXToLon(x + 1, z), edgeElev[GRID_N + i]);
      for (let i = 0; i < GRID_N; i++) writeEdge(tileYToLat(y + 1, z), tileXToLon(x + i / GRID_SEG, z), edgeElev[GRID_N * 2 + i]);
      for (let i = 0; i < GRID_N; i++) writeEdge(tileYToLat(y + i / GRID_SEG, z), tileXToLon(x, z), edgeElev[GRID_N * 3 + i]);

      posAttr.needsUpdate = true;
      node.geo.computeVertexNormals();
      node.geo.computeBoundingSphere();
    }

    // Shade retro PS1 topographic DataTexture from DEM + Esri World Topo water mask
    const elevBuf = texRes === 256 ? this.scratchElev256 : this.scratchElev128;
    const waterBuf = texRes === 256 ? this.scratchWater256 : this.scratchWater128;
    const totalPx = texRes * texRes;

    for (let py = 0; py < texRes; py++) {
      const v = (py + 0.5) / texRes;
      const rowOff = py * texRes;
      for (let px = 0; px < texRes; px++) {
        const u = (px + 0.5) / texRes;
        if (demMatch) {
          const { tile, match } = demMatch;
          const sampled = sampleDemBilinear(
            tile,
            clamp(match.uOffset + u * match.uvScale, 0, 1),
            clamp(match.vOffset + v * match.uvScale, 0, 1),
          );
          elevBuf[rowOff + px] = Number.isFinite(sampled) ? sampled : -1800;
        } else {
          elevBuf[rowOff + px] = -1800;
        }
        if (waterMatch) {
          const { tile, match } = waterMatch;
          const mu = clamp(match.uOffset + u * match.uvScale, 0, 0.9999);
          const mv = clamp(match.vOffset + v * match.uvScale, 0, 0.9999);
          const mx = Math.min(tile.width - 1, Math.floor(mu * tile.width));
          const my = Math.min(tile.height - 1, Math.floor(mv * tile.height));
          waterBuf[rowOff + px] = tile.mask[my * tile.width + mx] / 255;
        } else {
          waterBuf[rowOff + px] = 0;
        }
      }
    }

    const pxMeters = Math.max(2, bounds.spanMeters / texRes);
    const invTwoDx = 1 / (2 * pxMeters);
    const shadeBoost = z <= 4 ? 3.5 : z <= 7 ? 2.1 : 1.05;
    const levels = z <= 5 ? 16 : z <= 9 ? 20 : 24;
    const ditherStrength = z <= 5 ? 18 : z <= 9 ? 14 : 11;
    const contourStepM = z >= 10 ? 200 : 0;
    const rgba = node.texRgba;

    for (let py = 0; py < texRes; py++) {
      const rowOff = py * texRes;
      const pyN = Math.max(0, py - 1) * texRes;
      const pyS = Math.min(texRes - 1, py + 1) * texRes;
      const lat = tileYToLat(y + (py + 0.5) / texRes, z);
      const isGlobeGrid = z === MIN_TILE_ZOOM && !demMatch;

      for (let px = 0; px < texRes; px++) {
        const idx = rowOff + px;
        const h = elevBuf[idx];
        const pxW = Math.max(0, px - 1);
        const pxE = Math.min(texRes - 1, px + 1);
        const dhdx = (elevBuf[rowOff + pxE] - elevBuf[rowOff + pxW]) * invTwoDx * shadeBoost;
        const dhdz = (elevBuf[pyS + px] - elevBuf[pyN + px]) * invTwoDx * shadeBoost;
        const slope = Math.hypot(dhdx, dhdz);
        const gridHi = isGlobeGrid && ((px % 32 === 0) || (py % 32 === 0));
        const shade = gridHi ? 1.16 : clamp(0.95 - dhdx * 0.78 - dhdz * 0.62, 0.38, 1.32);

        const [r, g, b] = evaluateRetroTopoRgb({
          elevM: h,
          lat,
          shade,
          slope: h > 80 ? slope : 0,
          px,
          py,
          levels,
          ditherStrength,
          contourStepM,
          waterMask: waterBuf[idx],
        });
        const di = idx * 4;
        rgba[di] = r;
        rgba[di + 1] = g;
        rgba[di + 2] = b;
        rgba[di + 3] = 255;
      }
    }

    if (totalPx > 0) {
      node.tex.needsUpdate = true;
    }
    node.hasRealSurface = true;
    node.needsRebuild = false;
    node.needsTexOnly = false;
  }

  private sampleElevationAtLatLon(lat: number, lon: number): number | null {
    // Walk down from MAX_TILE_ZOOM to find the sharpest cached DEM tile covering (lat, lon)
    const latR = (clamp(lat, -85.05, 85.05) * Math.PI) / 180;
    const normU = (normalizeLon(lon) + 180) / 360;
    const normV = (1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) * 0.5;
    for (let z = MAX_TILE_ZOOM; z >= MIN_TILE_ZOOM; z--) {
      const n = Math.pow(2, z);
      const fx = normU * n;
      const fy = clamp(normV * n, 0, n - 0.0001);
      const tx = wrapTileX(Math.floor(fx), z);
      const ty = Math.floor(fy);
      const dem = this.tiles.peekDem(z, tx, ty);
      if (dem) {
        const h = sampleDemBilinear(dem, fx - Math.floor(fx), fy - ty);
        if (!Number.isFinite(h)) return 0;
        return h <= 0.5 ? 0 : h;
      }
    }
    return null;
  }

  private updateQuadtreeAndRenderTiles(worldScale: number, anchorBasis: ReturnType<typeof computeTangentBasisEcef>): void {
    // Hide all previously visible tiles before traversing disjoint leaves
    for (const m of this.visibleMeshes) {
      m.visible = false;
    }
    this.visibleMeshes.length = 0;

    const keepDem = new Set<string>();
    const keepWater = new Set<string>();
    const isInteracting = this.pointers.size > 0;
    const maxBuildsThisFrame = isInteracting ? 2 : 5;
    const buildStartMs = performance.now();
    let buildsDone = 0;
    let maxZoomSeen = MIN_TILE_ZOOM;
    let pendingCount = 0;

    const leavesToShow: TileNode[] = [];

    // Priority-driven quadtree refinement: split the tile with the highest screen-space error first
    // so zooming onto a tiny pond/lake ALWAYS reaches z=14 while distant horizon stays coarser.
    interface Candidate {
      node: TileNode;
      distM: number;
      score: number;
      wantsSplit: boolean;
    }

    const camX = Math.sin(this.pitch) * Math.sin(this.yaw) * this.altitudeM;
    const camY = Math.cos(this.pitch) * this.altitudeM;
    const camZ = Math.sin(this.pitch) * Math.cos(this.yaw) * this.altitudeM;
    const tanHalf = Math.tan(((this.camera.fov * 0.5) * Math.PI) / 180);

    const canBuildMore = () =>
      buildsDone < maxBuildsThisFrame &&
      (buildsDone === 0 || performance.now() - buildStartMs < BUILD_BUDGET_MS);

    const makeCandidate = (z: number, x: number, y: number): Candidate | null => {
      const bounds = computeTileGeoBounds(z, x, y);
      if (!isTileVisibleFromHorizon(this.camLat, this.camLon, this.altitudeM, bounds)) return null;
      const node = this.getOrCreateNode(z, x, y);
      this.ensureNodeDataRequested(node);
      if (!node.demLoaded || !node.waterLoaded) pendingCount++;
      keepDem.add(node.key);
      keepWater.add(node.key);
      if ((node.needsRebuild || node.needsTexOnly) && canBuildMore()) {
        this.rebuildTileGeometryAndTexture(node, !node.needsRebuild && node.needsTexOnly);
        buildsDone++;
      }
      const closest = closestPointOnTileBounds(this.camLat, this.camLon, bounds);
      const rel = deltaToLocalTangent(
        this.camLat,
        this.camLon,
        this.anchorElevM,
        closest.lat,
        closest.lon,
        node.meanElevM,
      );
      const distM = Math.max(120, Math.hypot(rel.x - camX, rel.y - camY, rel.z - camZ));
      const projectedPx = (bounds.spanMeters / (2 * distM * tanHalf)) * this.viewportH;
      const wantsSplit = shouldSplitTile({
        z,
        spanMeters: bounds.spanMeters,
        distMeters: distM,
        fovDeg: this.camera.fov,
        viewportH: this.viewportH,
        splitPxThreshold: z < 6 ? 240 : z < 11 ? 255 : 275,
      });
      return { node, distM, score: projectedPx, wantsSplit };
    };

    const frontier: Candidate[] = [];
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        const c = makeCandidate(MIN_TILE_ZOOM, x, y);
        if (c) frontier.push(c);
      }
    }

    // Safety net: guarantee the root z=2 tile containing the camera is never missing from frontier
    if (frontier.length === 0) {
      const n2 = 4;
      const camLatR = (clamp(this.camLat, -85.05, 85.05) * Math.PI) / 180;
      const rx = wrapTileX(Math.floor(((normalizeLon(this.camLon) + 180) / 360) * n2), MIN_TILE_ZOOM);
      const ry = clamp(Math.floor(((1 - Math.log(Math.tan(camLatR) + 1 / Math.cos(camLatR)) / Math.PI) * 0.5) * n2), 0, n2 - 1);
      const node = this.getOrCreateNode(MIN_TILE_ZOOM, rx, ry);
      this.ensureNodeDataRequested(node, 0);
      keepDem.add(node.key);
      keepWater.add(node.key);
      if (!node.hasRealSurface) {
        this.rebuildTileGeometryAndTexture(node, false);
      }
      frontier.push({ node, distM: this.altitudeM, score: 9999, wantsSplit: true });
    }

    while (frontier.length < MAX_VISIBLE_LEAVES) {
      // Pick the splittable leaf with the highest projected pixel size
      let bestIdx = -1;
      let bestScore = -1;
      for (let i = 0; i < frontier.length; i++) {
        const c = frontier[i];
        if (c.wantsSplit && c.score > bestScore) {
          bestScore = c.score;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;

      const parent = frontier[bestIdx];
      if (frontier.length + 3 > MAX_VISIBLE_LEAVES) break;

      const cz = parent.node.z + 1;
      const cx = parent.node.x * 2;
      const cy = parent.node.y * 2;
      const cCoords: [TileCoord, TileCoord, TileCoord, TileCoord] = [
        { z: cz, x: cx, y: cy },
        { z: cz, x: cx + 1, y: cy },
        { z: cz, x: cx, y: cy + 1 },
        { z: cz, x: cx + 1, y: cy + 1 },
      ];
      const builtChildren: Candidate[] = [];
      let allReady = true;
      for (const cc of cCoords) {
        const ch = makeCandidate(cc.z, cc.x, cc.y);
        if (ch) {
          builtChildren.push(ch);
          if (!ch.node.hasRealSurface || !ch.node.demLoaded) {
            allReady = false;
          }
        }
      }
      // ATOMIC SWAP: parent stays drawn until all visible children have real surfaces (ZERO holes/z-fighting!)
      if (allReady && builtChildren.length > 0) {
        frontier.splice(bestIdx, 1, ...builtChildren);
      } else {
        parent.wantsSplit = false;
      }
    }

    // Parallel focus-ray prefetch: fire requests straight down to the target zoom tile
    // containing (camLat, camLon) so zooming deep loads in ~1-2 round-trips instead of 10+ serial waits!
    const focusLatR = (clamp(this.camLat, -85.05, 85.05) * Math.PI) / 180;
    const focusU = (normalizeLon(this.camLon) + 180) / 360;
    const focusV = (1 - Math.log(Math.tan(focusLatR) + 1 / Math.cos(focusLatR)) / Math.PI) * 0.5;
    for (let pz = MIN_TILE_ZOOM + 1; pz <= MAX_TILE_ZOOM; pz++) {
      const pn = Math.pow(2, pz);
      const px = wrapTileX(Math.floor(focusU * pn), pz);
      const py = clamp(Math.floor(focusV * pn), 0, pn - 1);
      const pb = computeTileGeoBounds(pz, px, py);
      const pNode = this.tileNodes.get(tileKey(pz, px, py));
      const pKey = tileKey(pz, px, py);
      keepDem.add(pKey);
      if (pz >= WATER_MIN_ZOOM) keepWater.add(pKey);
      if (pNode) {
        this.ensureNodeDataRequested(pNode, pz * 0.8);
      } else {
        const pCoord: TileCoord = { z: pz, x: px, y: py };
        if (!this.tiles.peekDem(pz, px, py)) {
          if (this.tiles.isDemInFlight(pz, px, py)) {
            this.tiles.updateDemPriority(pz, px, py, pz * 0.8);
          } else if (!this.tiles.isDemInCooldown(pz, px, py)) {
            void this.tiles.fetchDem(pCoord, pz * 0.8).catch(() => {});
          }
        }
        if (pz >= WATER_MIN_ZOOM && !this.tiles.peekWaterMask(pz, px, py)) {
          if (this.tiles.isWaterInFlight(pz, px, py)) {
            this.tiles.updateWaterPriority(pz, px, py, pz * 0.8 + 4);
          } else if (!this.tiles.isWaterInCooldown(pz, px, py)) {
            void this.tiles.fetchWaterMask(pCoord, pz * 0.8 + 4).catch(() => {});
          }
        }
      }
      // Stop prefetching once tile spans less than ~300 px at current altitude
      if (
        !shouldSplitTile({
          z: pz - 1,
          spanMeters: pb.spanMeters * 2,
          distMeters: Math.max(120, this.altitudeM),
          fovDeg: this.camera.fov,
          viewportH: this.viewportH,
          splitPxThreshold: 240,
        })
      ) {
        break;
      }
    }

    for (const c of frontier) {
      if (c.node.hasRealSurface) {
        leavesToShow.push(c.node);
        if (c.node.z > maxZoomSeen) maxZoomSeen = c.node.z;
      }
    }

    // Place every visible leaf using double-precision anchor delta + exact basis rotation
    for (const node of leavesToShow) {
      const p = deltaToLocalTangent(
        this.camLat,
        this.camLon,
        this.anchorElevM,
        node.bounds.centerLat,
        node.bounds.centerLon,
        0,
      );
      node.mesh.position.set(p.x * worldScale, p.y * worldScale, p.z * worldScale);
      setRelativeRotationMatrix(_tmpMat4, anchorBasis, node.basis);
      node.mesh.quaternion.setFromRotationMatrix(_tmpMat4);
      node.mesh.scale.setScalar(worldScale);
      node.mesh.visible = true;
      this.visibleMeshes.push(node.mesh);
    }

    // Update polar ice caps
    const updateCap = (mesh: THREE.Mesh, isNorth: boolean, basis: ReturnType<typeof computeTangentBasisEcef>) => {
      const capLat = isNorth ? 90 : -90;
      const dot = sphereDot(this.camLat, this.camLon, capLat, 0);
      mesh.visible = dot > horizonDotThreshold(this.altitudeM, 0.14);
      if (!mesh.visible) return;
      const p = deltaToLocalTangent(this.camLat, this.camLon, this.anchorElevM, capLat, 0, 0);
      mesh.position.set(p.x * worldScale, p.y * worldScale, p.z * worldScale);
      setRelativeRotationMatrix(_tmpMat4, anchorBasis, basis);
      mesh.quaternion.setFromRotationMatrix(_tmpMat4);
      mesh.scale.setScalar(worldScale);
    };
    updateCap(this.northCapMesh, true, this.northCapBasis);
    updateCap(this.southCapMesh, false, this.southCapBasis);

    // Prune stale off-screen requests & evict oldest unused tile meshes
    if (this.frameCounter % 20 === 0) {
      this.tiles.pruneDemRequests(keepDem);
      this.tiles.pruneWaterRequests(keepWater);
      this.evictUnusedNodes();
    }

    this.maxVisibleZoom = maxZoomSeen;
    this.activePendingCount = pendingCount;
  }

  private evictUnusedNodes(): void {
    if (this.tileNodes.size <= MAX_CACHED_TILES) return;
    const candidates: TileNode[] = [];
    for (const node of this.tileNodes.values()) {
      if (node.z === MIN_TILE_ZOOM) continue;
      if (this.frameCounter - node.lastUsedFrame > 18) {
        candidates.push(node);
      }
    }
    candidates.sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
    const removeCount = this.tileNodes.size - MAX_CACHED_TILES;
    for (let i = 0; i < Math.min(removeCount, candidates.length); i++) {
      const n = candidates[i];
      this.earthGroup.remove(n.mesh);
      n.geo.dispose();
      n.tex.dispose();
      n.mat.dispose();
      this.tileNodes.delete(n.key);
    }
  }

  private updateOverlays(worldScale: number, anchorBasis: ReturnType<typeof computeTangentBasisEcef>): void {
    // Beacon pin sits flush on real displaced sphere elevation at (selLat, selLon)
    const selH = this.sampleElevationAtLatLon(this.selLat, this.selLon) ?? this.selElevM;
    this.selElevM = selH;
    const selDot = sphereDot(this.camLat, this.camLon, this.selLat, this.selLon);
    const pinVisible = selDot > horizonDotThreshold(this.altitudeM, 0.04);
    this.beaconGroup.visible = pinVisible;

    if (pinVisible) {
      const bp = deltaToLocalTangent(this.camLat, this.camLon, this.anchorElevM, this.selLat, this.selLon, selH);
      this.beaconGroup.position.set(bp.x * worldScale, bp.y * worldScale, bp.z * worldScale);
      const pinBasis = computeTangentBasisEcef(this.selLat, this.selLon);
      setRelativeRotationMatrix(_tmpMat4, anchorBasis, pinBasis);
      this.beaconGroup.quaternion.setFromRotationMatrix(_tmpMat4);
      const altFrac = clamp(Math.log(Math.max(1000, this.altitudeM) / 1000) / Math.log(15_500), 0, 1);
      const basePinScale = lerp(0.46, 0.25, altFrac);
      const pulse = 1 + Math.sin(this.elapsed * 2.8) * 0.08;
      this.beaconGroup.scale.setScalar(basePinScale * pulse);
      const head = this.beaconGroup.children[1];
      if (head) head.rotation.y = this.elapsed * 1.1;
    }

    // Terrain-hugging 7×7 / 15×15 km footprint smoothly blooms in below 650 km altitude
    const footOpacity = clamp((Math.log(650_000) - Math.log(this.altitudeM)) / (Math.log(650_000) - Math.log(120_000)), 0, 1);
    const showFootprint = footOpacity > 0.02 && pinVisible;
    this.borderLine.visible = showFootprint;
    this.ribbonMesh.visible = showFootprint;

    if (showFootprint) {
      this.borderLineMat.opacity = footOpacity * 0.96;
      const pulse = 0.88 + Math.sin(this.elapsed * 2.6) * 0.12;
      this.ribbonMat.opacity = footOpacity * (0.16 * pulse + 0.06);

      // Update footprint vertices in camera-anchor local tangent frame
      const perim = sampleFootprintPerimeter(
        this.selLat,
        this.selLon,
        this.mapSizeKm,
        createCenteredOrigin(this.selLat, this.selLon, 13),
        FOOTPRINT_SAMPLES_PER_EDGE,
        13,
      );
      const bPos = this.borderLineGeo.getAttribute('position') as THREE.BufferAttribute;
      const rPos = this.ribbonGeo.getAttribute('position') as THREE.BufferAttribute;
      const wallM = clamp(this.altitudeM * 0.015, 22, 240);
      const liftM = clamp(this.altitudeM * 0.004, 6, 48);

      for (let i = 0; i < perim.length; i++) {
        const pt = perim[i];
        const h = this.sampleElevationAtLatLon(pt.lat, pt.lon) ?? selH;
        const top = deltaToLocalTangent(this.camLat, this.camLon, this.anchorElevM, pt.lat, pt.lon, h + liftM);
        const rim = deltaToLocalTangent(this.camLat, this.camLon, this.anchorElevM, pt.lat, pt.lon, h + wallM);
        bPos.setXYZ(i, top.x * worldScale, top.y * worldScale, top.z * worldScale);
        rPos.setXYZ(i * 2, top.x * worldScale, top.y * worldScale, top.z * worldScale);
        rPos.setXYZ(i * 2 + 1, rim.x * worldScale, rim.y * worldScale, rim.z * worldScale);
      }
      if (perim.length > 0) {
        const p0 = perim[0];
        const h0 = this.sampleElevationAtLatLon(p0.lat, p0.lon) ?? selH;
        const top0 = deltaToLocalTangent(this.camLat, this.camLon, this.anchorElevM, p0.lat, p0.lon, h0 + liftM);
        const rim0 = deltaToLocalTangent(this.camLat, this.camLon, this.anchorElevM, p0.lat, p0.lon, h0 + wallM);
        rPos.setXYZ(perim.length * 2, top0.x * worldScale, top0.y * worldScale, top0.z * worldScale);
        rPos.setXYZ(perim.length * 2 + 1, rim0.x * worldScale, rim0.y * worldScale, rim0.z * worldScale);
      }
      bPos.needsUpdate = true;
      rPos.needsUpdate = true;
    }
  }

  private handleClickPick(clientX: number, clientY: number): void {
    const rect = this.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const hits = this.raycaster.intersectObjects(this.visibleMeshes, false);
    if (hits.length === 0) return;

    const pt = hits[0].point;
    const worldScale = 1 / Math.max(150, this.altitudeM);
    const wx = pt.x / worldScale;
    const wz = pt.z / worldScale;
    const raw = localTangentToLatLon(this.camLat, this.camLon, wx, wz);
    const clamped = clampSelectionCenterForMapSize(raw.lat, raw.lon, this.mapSizeKm);
    this.selLat = clamped.lat;
    this.selLon = clamped.lon;
    this.selElevM = this.sampleElevationAtLatLon(clamped.lat, clamped.lon) ?? 0;
    this.cb.onSelect?.(this.selLat, this.selLon, this.selElevM);
  }

  private emitCameraThrottled(): void {
    const now = performance.now();
    if (now - this.lastEmitMs > 120) {
      this.lastEmitMs = now;
      this.cb.onCameraChange?.(this.getState());
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.pointers.clear();
      this.primaryPointerId = null;
      this.prevPinchDist = null;
      this.velSamples.length = 0;
      this.velXM = 0;
      this.velZM = 0;
    }
  }

  getState(): UnifiedCameraState {
    return {
      lat: this.camLat,
      lon: this.camLon,
      altitudeM: this.altitudeM,
      pitch: this.pitch,
      yaw: this.yaw,
    };
  }

  setState(s: UnifiedCameraState): void {
    this.camLat = clamp(s.lat, -84, 84);
    this.camLon = normalizeLon(s.lon);
    this.altitudeM = clamp(s.altitudeM, MIN_ALTITUDE_M, MAX_ALTITUDE_M);
    this.targetAltitudeM = this.altitudeM;
    const maxTilt = computeMaxTiltForAltitude(this.altitudeM);
    this.pitch = clamp(s.pitch, MIN_PITCH_RAD, Math.max(MIN_PITCH_RAD, maxTilt));
    this.targetPitch = this.pitch;
    this.yaw = s.yaw;
    this.targetYaw = s.yaw;
    this.flyActive = false;
    this.velXM = 0;
    this.velZM = 0;
  }

  setSelection(lat: number, lon: number, mapSizeKm: MapSizeChoice): void {
    const clamped = clampSelectionCenterForMapSize(lat, lon, mapSizeKm);
    this.selLat = clamped.lat;
    this.selLon = clamped.lon;
    this.mapSizeKm = mapSizeKm;
    this.selElevM = this.sampleElevationAtLatLon(clamped.lat, clamped.lon) ?? this.selElevM;
    this.cb.onElevationUpdate?.(this.selElevM);
  }

  resetOverhead(): void {
    const targetAlt = Math.min(
      this.altitudeM,
      computeAltitudeForFootprint(this.mapSizeKm, this.camera.fov, this.camera.aspect, 0.62),
    );
    this.flyTo(this.selLat, this.selLon, targetAlt, MIN_PITCH_RAD, 0);
  }

  resetTilt3D(): void {
    const targetAlt = computeAltitudeForFootprint(this.mapSizeKm, this.camera.fov, this.camera.aspect, 0.56);
    this.flyTo(this.selLat, this.selLon, targetAlt, 0.86, 0.42);
  }

  flyTo(lat: number, lon: number, targetAltM?: number, targetPitch?: number, targetYaw?: number): void {
    this.flyFromLat = this.camLat;
    this.flyFromLon = this.camLon;
    this.flyFromAlt = this.altitudeM;
    this.flyFromPitch = this.pitch;
    this.flyFromYaw = this.yaw;

    this.flyToLat = clamp(lat, -84, 84);
    this.flyToLon = normalizeLon(lon);
    this.flyToAlt = clamp(targetAltM ?? Math.min(this.altitudeM, 180_000), MIN_ALTITUDE_M, MAX_ALTITUDE_M);
    const maxTilt = computeMaxTiltForAltitude(this.flyToAlt);
    this.flyToPitch = clamp(targetPitch ?? this.pitch, MIN_PITCH_RAD, Math.max(MIN_PITCH_RAD, maxTilt));
    this.flyToYaw = targetYaw ?? this.yaw;

    const angle = greatCircleAngleRad(
      { lat: this.flyFromLat, lon: this.flyFromLon },
      { lat: this.flyToLat, lon: this.flyToLon },
    );
    const altSpan = Math.abs(Math.log(this.flyToAlt) - Math.log(this.flyFromAlt));
    this.flyDurationMs = clamp(420 + angle * 450 + altSpan * 95, 450, 1450);
    this.flyStartMs = performance.now();
    this.flyActive = true;
    this.velXM = 0;
    this.velZM = 0;
    this.velSamples.length = 0;
  }

  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.viewportW = width;
    this.viewportH = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  updateAndRender(rawDt: number): void {
    if (this.disposed || !this.active) return;
    const dt = Math.min(0.033, Math.max(0.001, rawDt));
    this.elapsed += dt;
    this.frameCounter++;
    const now = performance.now();

    if (this.flyActive) {
      const tRaw = clamp((now - this.flyStartMs) / this.flyDurationMs, 0, 1);
      const t = tRaw < 0.5 ? 4 * tRaw * tRaw * tRaw : 1 - Math.pow(-2 * tRaw + 2, 3) / 2;
      const ll = slerpLatLon(
        { lat: this.flyFromLat, lon: this.flyFromLon },
        { lat: this.flyToLat, lon: this.flyToLon },
        t,
      );
      this.camLat = ll.lat;
      this.camLon = ll.lon;
      this.altitudeM = lerpAltitudeLog(this.flyFromAlt, this.flyToAlt, t);
      this.targetAltitudeM = this.altitudeM;
      this.pitch = lerp(this.flyFromPitch, this.flyToPitch, t);
      this.targetPitch = this.pitch;
      this.yaw = lerp(this.flyFromYaw, this.flyToYaw, t);
      this.targetYaw = this.yaw;
      if (tRaw >= 1) {
        this.flyActive = false;
        this.cb.onCameraChange?.(this.getState());
      }
    } else {
      if (this.pointers.size === 0 && (Math.abs(this.velXM) > 0.1 || Math.abs(this.velZM) > 0.1)) {
        this.applyPanMeters(this.velXM * dt, this.velZM * dt);
        const damp = Math.exp(-5.0 * dt);
        this.velXM *= damp;
        this.velZM *= damp;
        if (Math.hypot(this.velXM, this.velZM) < Math.max(2, this.altitudeM * 0.004)) {
          this.velXM = 0;
          this.velZM = 0;
          this.cb.onCameraChange?.(this.getState());
        }
      }

      // Smooth logarithmic altitude damping keeps wheel/pinch zoom silky at ALL scales
      const zoomK = 1 - Math.exp(-10.5 * dt);
      this.altitudeM = lerpAltitudeLog(this.altitudeM, this.targetAltitudeM, zoomK);
      if (Math.abs(Math.log(this.altitudeM / this.targetAltitudeM)) < 0.0005) {
        this.altitudeM = this.targetAltitudeM;
      }

      // Smoothly ease tilt back toward nadir when zooming out to full-planet space
      const maxTilt = Math.max(MIN_PITCH_RAD, computeMaxTiltForAltitude(this.altitudeM));
      this.targetPitch = clamp(this.targetPitch, MIN_PITCH_RAD, maxTilt);
      const rotK = 1 - Math.exp(-11 * dt);
      this.pitch = lerp(this.pitch, this.targetPitch, rotK);
      this.yaw = lerp(this.yaw, this.targetYaw, rotK);
    }

    // Keep anchor elevation glued smoothly to real ground height so camera never clips peaks
    if (now - this.lastAnchorElevCheckMs > 120) {
      this.lastAnchorElevCheckMs = now;
      const gH = this.sampleElevationAtLatLon(this.camLat, this.camLon);
      this.targetAnchorElevM = gH !== null ? gH : 0;
      const sH = this.sampleElevationAtLatLon(this.selLat, this.selLon);
      if (sH !== null && Math.abs(sH - this.selElevM) > 1.5) {
        this.selElevM = sH;
        this.cb.onElevationUpdate?.(this.selElevM);
      }
    }
    this.anchorElevM = lerp(this.anchorElevM, this.targetAnchorElevM, 1 - Math.exp(-8 * dt));

    const worldScale = 1 / Math.max(150, this.altitudeM);
    const anchorBasis = computeTangentBasisEcef(this.camLat, this.camLon);

    // Atmosphere & space backdrop blend continuously across altitude
    const atmoT = computeAtmosphereFactor(this.altitudeM);
    _tmpBg.copy(_spaceBg).lerp(_atmoBg, atmoT * 0.72);
    this.scene.background = _tmpBg;
    this.fog.color.copy(_tmpBg);
    this.fog.near = lerp(180, 6.5, atmoT);
    this.fog.far = lerp(260, 26, atmoT);

    // Stars fade naturally as atmosphere brightens; rim halo fades when diving inside atmosphere
    this.starPoints.visible = atmoT < 0.85;
    this.starMat.opacity = 0.78 * (1 - atmoT);
    this.atmoMesh.visible = atmoT < 0.92;
    this.atmoMat.uniforms.uOpacity.value = 0.72 * (1 - atmoT);
    const earthCenterY = -(EARTH_RADIUS_M + this.anchorElevM) * worldScale;
    this.atmoMesh.position.set(0, earthCenterY, 0);
    this.atmoMesh.scale.setScalar(EARTH_RADIUS_M * worldScale);

    // Update camera orbit around local tangent origin (0, 0, 0)
    const horiz = Math.sin(this.pitch) * this.altitudeM * worldScale;
    const vert = Math.cos(this.pitch) * this.altitudeM * worldScale;
    this.camera.position.set(Math.sin(this.yaw) * horiz, vert, Math.cos(this.yaw) * horiz);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(0, 0, 0);

    // Update continuous quadtree tiles + polar caps + selection beacon & footprint
    this.updateQuadtreeAndRenderTiles(worldScale, anchorBasis);
    this.updateOverlays(worldScale, anchorBasis);

    // Project subtle North indicator when zoomed into terrain
    if (this.cb.onNorthMarker) {
      const showNorth = this.altitudeM < 500_000;
      if (!showNorth) {
        this.cb.onNorthMarker(0, 0, false);
      } else {
        const northDist = this.altitudeM * 0.65 * worldScale;
        _tmpProj.set(0, 0.04, -northDist).project(this.camera);
        const vis =
          _tmpProj.z >= -1 &&
          _tmpProj.z <= 1 &&
          Math.abs(_tmpProj.x) <= 1.02 &&
          Math.abs(_tmpProj.y) <= 1.02;
        this.cb.onNorthMarker(
          (_tmpProj.x * 0.5 + 0.5) * this.viewportW,
          (-_tmpProj.y * 0.5 + 0.5) * this.viewportH,
          vis,
        );
      }
    }

    const sig = `${this.activePendingCount}:${this.maxVisibleZoom}:${Math.round(this.altitudeM / (this.altitudeM > 10_000 ? 1000 : 20))}`;
    if (sig !== this.lastStatusSig) {
      this.lastStatusSig = sig;
      this.cb.onStatusChange?.({
        pending: this.activePendingCount,
        maxZoom: this.maxVisibleZoom,
        altitudeM: this.altitudeM,
      });
    }

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
    this.domElement.removeEventListener('lostpointercapture', this._onPointerUp);
    this.domElement.removeEventListener('wheel', this._onWheel);
    this.domElement.removeEventListener('contextmenu', this._onContextMenu);

    for (const node of this.tileNodes.values()) {
      this.earthGroup.remove(node.mesh);
      node.geo.dispose();
      node.tex.dispose();
      node.mat.dispose();
    }
    this.tileNodes.clear();
    this.visibleMeshes.length = 0;

    for (const g of this.polarGeos) g.dispose();
    for (const m of this.polarMats) m.dispose();
    this.atmoGeo.dispose();
    this.atmoMat.dispose();
    this.starGeo.dispose();
    this.starMat.dispose();
    this.borderLineGeo.dispose();
    this.borderLineMat.dispose();
    this.ribbonGeo.dispose();
    this.ribbonMat.dispose();
    for (const g of this.beaconGeos) g.dispose();
    for (const m of this.beaconMats) m.dispose();
  }
}
