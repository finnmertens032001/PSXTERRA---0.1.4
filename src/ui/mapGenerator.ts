/**
 * Map Generator screen (New Map, ZERO OSM, no embedded 2D map).
 * Left top: Coordinate box, Enter-only Nominatim place search, Load Area button.
 * Left main: Large 3D preview (orbit, zoom, flat biomes + banks + exact rivers, north marker).
 * Right side: Map Size, Sea Level, Terrain Height Scale, Mountain Height,
 *             River Density, Width, Depth, Erosion Strength, Meandering, Beach Width.
 * Live Web Worker preview updates (<300 ms) with request coalescing.
 */

import { CONFIG } from '../config';
import { parseCoordinates } from '../core/geo';
import { downloadSquareArea } from '../data/areaLoader';
import type { DemDiagnostics } from '../data/types';
import { searchPlaceNominatim, type PlaceSearchResult } from '../data/nominatim';
import { fetchOrchardsForArea, rasterizeOrchardsToMask } from '../data/orchardFetcher';
import { fetchSiteNeedleleavedShare } from '../data/siteForest';
import { saveMapToDb } from '../storage/mapStore';
import {
  COLOR_TEMPLATE_SIZE,
  DEFAULT_MAP_SLIDERS,
  MAX_MAP_SIZE_KM,
  MIN_MAP_SIZE_KM,
  type CoarseReliefData,
  type GeneratedMapData,
  type LakeOverride,
  type MapGenerationParams,
  type MapPreviewData,
  type MapSliderParams,
  type RiverClass,
  type RiverClassOverride,
  type SuggestedSeaLevel,
  type UserEditMeta,
  type UserWaterEdit,
} from '../terrain/mapTypes';
import type { MapWorkerRequest, MapWorkerResponse } from '../terrain/mapWorker';
import { computeBiomeSeed, estimateTreeLineM } from '../world/biomeEcology';
import {
  dominantClimateKind,
  estimateClimateWeights,
  lookupClimateWeights,
  NEEDLELEAVED_TEMPERATE_THRESHOLD,
  setActiveNeedleleavedShare,
} from '../world/climate';
import {
  AtmosphereSimulation,
  formatCompassBearing,
  type AtmosphereState,
} from '../world/atmosphere';
import { resolveMapSnowConfig, type SnowMode } from '../world/snowZones';
import backdropUrl from '../assets/images/aqua_menu_backdrop_1798288813444.jpg';
import { createAqAccordion, type AqAccordionHandle } from './accordion';
import { createAqBadge, createAqButton, createAqTitleBar, setAqButtonVariant } from './aquaKit';
import { createAqDropdown, type AqDropdownHandle } from './dropdown';
import { createAqIcon, type AqIconName } from './icons';
import { createAqInfoTooltip, type AqInfoTooltipHandle } from './infoTooltip';
import type { RegionSelection } from '../globe/globeGeo';
import { MapEditor2D, type MapEditorTool, type MapViewMode } from './mapEditor2d';
import { Preview3D } from './preview3d';

export interface MapGeneratorCallbacks {
  onStartGame: (data: GeneratedMapData) => void;
  onBack: () => void;
}

interface SliderControl {
  input: HTMLInputElement;
  valEl: HTMLElement;
}

export class MapGeneratorScreen {
  private readonly el: HTMLElement;
  private readonly coordInput: HTMLInputElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchResultsEl: HTMLElement;
  private readonly loadAreaBtn: HTMLButtonElement;
  private readonly previewHost: HTMLElement;
  private readonly editor2dHost: HTMLElement;
  private readonly toolBarEl: HTMLElement;
  private readonly toolButtons = new Map<MapEditorTool, HTMLButtonElement>();
  private readonly lakeDropdownBtn: HTMLButtonElement;
  private readonly lakeDropdown: AqDropdownHandle;
  private readonly finishBtn: HTMLButtonElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly deleteBtn: HTMLButtonElement;
  private readonly resetViewBtn: HTMLButtonElement;
  private readonly biomeViewBtn: HTMLButtonElement;
  private readonly inspectorEl: HTMLElement;
  private readonly emptyHint: HTMLElement;
  private readonly accordion: AqAccordionHandle;
  private readonly disposablePopups: Array<AqInfoTooltipHandle | AqDropdownHandle> = [];
  private lastLakeTool: 'fillLake' | 'pondCircle' | 'pondPoly' = 'fillLake';
  private readonly onDocPointerDownBound: (e: PointerEvent) => void;
  private readonly progressWrap: HTMLElement;
  private readonly progressBar: HTMLElement;
  private readonly progressText: HTMLElement;
  private readonly previewTimingEl: HTMLElement;
  private readonly errorEl: HTMLElement;

  private readonly sizeCtrl: SliderControl;
  private readonly autoOceanToggle: HTMLInputElement;
  private readonly autoOceanValEl: HTMLElement;
  private readonly seaToggle: HTMLInputElement;
  private readonly seaCtrl: SliderControl;
  private readonly autoRiversToggle: HTMLInputElement;
  private readonly matchWidthChk: HTMLInputElement;
  private readonly riverCtrls: SliderControl[] = [];
  private readonly autoLakesToggle: HTMLInputElement;
  private readonly wetlandPoolsChk: HTMLInputElement;
  private readonly lakeCtrls: SliderControl[] = [];
  private readonly snowModeButtons = new Map<SnowMode, HTMLButtonElement>();
  private readonly snowCtrl: SliderControl;
  private readonly cloudPreviewBtn: HTMLButtonElement;
  private readonly cloudPreviewChk: HTMLInputElement;
  private readonly recalcWeatherOverlayBtn: HTMLButtonElement;
  private readonly recalcWeatherPanelBtn: HTMLButtonElement;
  private readonly demDiagBtn: HTMLButtonElement;
  private readonly weatherSummaryEl: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly saveBtn: HTMLButtonElement;

  private readonly saveModal: HTMLElement;
  private readonly saveNameInput: HTMLInputElement;
  private readonly saveMsgEl: HTMLElement;

  private readonly zoom: number;
  private readonly demZoom: number;
  private readonly cb: MapGeneratorCallbacks;
  private preview: Preview3D | null = null;
  private editor2d: MapEditor2D | null = null;
  private areaReady = false;
  private currentLat = 0;
  private currentLon = 0;
  private mapSizeKm = Math.min(7, MAX_MAP_SIZE_KM);
  private sliders: MapSliderParams = { ...DEFAULT_MAP_SLIDERS };
  private coarseRelief: CoarseReliefData | null = null;
  private lastPreview: MapPreviewData | null = null;
  private lastBakedPreview: {
    bakedTrees: GeneratedMapData['bakedTrees'];
    heights: Float32Array;
    gridSize: number;
    sizeM: number;
    removedTreeIds?: number[];
  } | null = null;
  private waterEdits: UserWaterEdit[] = [];
  private undoStack: Array<{
    waterEdits: UserWaterEdit[];
    riverOverrides: Record<number, RiverClassOverride>;
    lakeOverrides: Record<string, LakeOverride>;
  }> = [];
  private selectedEditIds = new Set<string>();
  private selectedAutoRiverIds = new Set<number>();
  private selectedAutoLakeIds = new Set<string>();
  private riverOverrides: Record<number, RiverClassOverride> = {};
  private lakeOverrides: Record<string, LakeOverride> = {};
  private editMetas: UserEditMeta[] = [];
  private activeTool: MapEditorTool = 'select';
  private viewMode: MapViewMode = 'relief';
  private cloudPreviewEnabled = false;
  private demDiagEnabled = false;
  private lastDemDiagnostics: DemDiagnostics | null = null;
  private lastDemZoomUsed = 14;
  private atmosphereSeed = (Date.now() ^ 0x5f3759df) >>> 0;
  private previewAtmosphere: AtmosphereState | null = null;
  private draftCount = 0;
  private busy = false;
  private abortCtrl: AbortController | null = null;
  private searchAbort: AbortController | null = null;
  private worker: Worker | null = null;
  private workerReqId = 0;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  // Coalescing for silky <300ms live worker preview updates while dragging sliders or handles
  private previewInFlight = false;
  private previewQueued = false;
  private lastPreviewStartMs = 0;

  constructor(
    parent: HTMLElement,
    defaultLat: number,
    defaultLon: number,
    zoom: number,
    cb: MapGeneratorCallbacks,
    demZoom = zoom,
  ) {
    this.zoom = zoom;
    this.demZoom = demZoom;
    this.cb = cb;
    this.currentLat = defaultLat;
    this.currentLon = defaultLon;

    this.el = document.createElement('div');
    this.el.className =
      'hidden aq-app-backdrop pointer-events-auto fixed inset-0 z-30 flex h-[100dvh] w-full flex-col overflow-hidden text-[12px] landscape:flex-row portrait:flex-col';
    this.el.setAttribute('aria-label', 'Map Generator');

    const bgImg = document.createElement('div');
    bgImg.className = 'aq-backdrop-img';
    bgImg.style.backgroundImage = `url(${backdropUrl})`;
    this.el.appendChild(bgImg);

    const scrim = document.createElement('div');
    scrim.className = 'aq-app-scrim pointer-events-none fixed inset-0';
    this.el.appendChild(scrim);

    // ================= LEFT COLUMN =================
    const left = document.createElement('div');
    left.className = 'relative z-10 flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 p-2 portrait:shrink-0 portrait:flex-none lg:gap-2 lg:p-2.5';

    const topBar = document.createElement('div');
    topBar.className = 'aq-bar relative flex shrink-0 flex-col gap-1 px-2 py-1.5';

    const inputRow = document.createElement('div');
    inputRow.className = 'flex flex-wrap items-center gap-1.5';

    const coordWrap = document.createElement('label');
    coordWrap.className = 'flex min-w-[165px] flex-1 items-center gap-1.5';
    const coordLbl = document.createElement('span');
    coordLbl.className = 'aq-ink-label shrink-0 text-[10px] font-bold uppercase tracking-[0.05em]';
    coordLbl.textContent = 'Coords';
    this.coordInput = document.createElement('input');
    this.coordInput.type = 'text';
    this.coordInput.value = `${defaultLat.toFixed(6)}, ${defaultLon.toFixed(6)}`;
    this.coordInput.placeholder = '46.5422, 7.9821 or Google Maps URL';
    this.coordInput.title = 'Coordinates (lat, lon) or Google Maps URL';
    this.coordInput.setAttribute('aria-label', 'Coordinates (lat, lon)');
    this.coordInput.className = 'aq-input aq-readout min-w-0 flex-1 px-2 py-1 text-[11px]';
    this.coordInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.handleLoadArea();
      e.stopPropagation();
    });
    coordWrap.append(coordLbl, this.coordInput);

    const searchWrap = document.createElement('label');
    searchWrap.className = 'flex min-w-[160px] flex-1 items-center gap-1.5';
    const searchLbl = document.createElement('span');
    searchLbl.className = 'aq-ink-label shrink-0 text-[10px] font-bold uppercase tracking-[0.05em]';
    searchLbl.textContent = 'Place';
    this.searchInput = document.createElement('input');
    this.searchInput.type = 'text';
    this.searchInput.placeholder = 'Search place… (Enter)';
    this.searchInput.title = 'Place Search (press Enter)';
    this.searchInput.setAttribute('aria-label', 'Place Search (press Enter)');
    this.searchInput.autocomplete = 'off';
    this.searchInput.className = 'aq-input min-w-0 flex-1 px-2 py-1 text-[11px]';
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.handlePlaceSearch();
      } else if (e.key === 'Escape') {
        this.searchResultsEl.classList.add('hidden');
      }
      e.stopPropagation();
    });
    searchWrap.append(searchLbl, this.searchInput);

    this.loadAreaBtn = createAqButton('Load Area', {
      variant: 'aqua',
      size: 'sm',
      icon: 'search',
      extraClass: 'h-[26px] shrink-0 px-2.5',
      onClick: () => void this.handleLoadArea(),
    });

    inputRow.append(coordWrap, searchWrap, this.loadAreaBtn);
    topBar.appendChild(inputRow);

    this.searchResultsEl = document.createElement('div');
    this.searchResultsEl.className =
      'hidden aq-scroll max-h-32 flex-col gap-1 overflow-x-hidden overflow-y-auto border-t aq-divider pt-1.5';
    topBar.appendChild(this.searchResultsEl);

    this.errorEl = document.createElement('div');
    this.errorEl.className =
      'hidden aq-badge-warn rounded-[5px] border px-2 py-1 text-[11px] font-medium';
    this.errorEl.setAttribute('role', 'alert');
    topBar.appendChild(this.errorEl);
    left.appendChild(topBar);

    // Single-row water editing toolbar: Select | Ocean, River | Lake dropdown ... Finish, Undo, Delete
    this.toolBarEl = document.createElement('div');
    this.toolBarEl.className = 'aq-bar aq-scroll flex shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden px-2 py-1';

    const leftTools = document.createElement('div');
    leftTools.className = 'flex shrink-0 items-center gap-1';

    const makeToolBtn = (id: MapEditorTool, label: string, title: string, icon: AqIconName) => {
      const btn = createAqButton(label, {
        variant: 'silver',
        size: 'xs',
        icon,
        title,
        onClick: () => this.setTool(id),
      });
      this.toolButtons.set(id, btn);
      return btn;
    };

    leftTools.appendChild(
      makeToolBtn('select', 'Select', 'Select or drag rivers, lakes, ponds & ocean seeds', 'select'),
    );

    const sep1 = document.createElement('span');
    sep1.className = 'mx-0.5 h-4 w-px shrink-0 bg-[var(--aq-divider-shadow)]';
    leftTools.appendChild(sep1);

    leftTools.append(
      makeToolBtn('ocean', 'Ocean', 'Click sea/coastline to flood-fill ocean water', 'wave'),
      makeToolBtn('river', 'River', 'Click start, optional waypoints & end (outside border allowed)', 'river'),
    );

    const sep2 = document.createElement('span');
    sep2.className = 'mx-0.5 h-4 w-px shrink-0 bg-[var(--aq-divider-shadow)]';
    leftTools.appendChild(sep2);

    this.lakeDropdownBtn = createAqButton('Fill Lake', {
      variant: 'silver',
      size: 'xs',
      icon: 'lake',
      title: 'Choose a lake or pond drawing tool',
    });
    this.lakeDropdownBtn.appendChild(createAqIcon('chevronDown', 11, 'opacity-80'));

    const lakeTools: ReadonlyArray<{
      id: 'fillLake' | 'pondCircle' | 'pondPoly';
      label: string;
      icon: AqIconName;
    }> = [
      { id: 'fillLake', label: 'Fill Lake', icon: 'lake' },
      { id: 'pondCircle', label: 'Pond', icon: 'pond' },
      { id: 'pondPoly', label: 'Outline', icon: 'outline' },
    ];
    this.lakeDropdown = createAqDropdown({
      trigger: this.lakeDropdownBtn,
      placement: 'bottom-start',
      minWidth: 136,
      ariaLabel: 'Lake drawing tools',
      items: () =>
        lakeTools.map((t) => ({
          id: t.id,
          label: t.label,
          icon: t.icon,
          active: this.activeTool === t.id,
          onSelect: () => this.setTool(t.id),
        })),
    });
    this.disposablePopups.push(this.lakeDropdown);
    leftTools.appendChild(this.lakeDropdownBtn);

    const spacer = document.createElement('div');
    spacer.className = 'min-w-[6px] flex-1';

    const rightTools = document.createElement('div');
    rightTools.className = 'flex shrink-0 items-center gap-1';

    this.finishBtn = createAqButton('Finish', {
      variant: 'seafoam',
      size: 'xs',
      icon: 'check',
      extraClass: 'hidden',
      onClick: () => this.editor2d?.finishDraft(),
    });

    this.undoBtn = createAqButton('Undo', {
      variant: 'silver',
      size: 'xs',
      icon: 'undo',
      title: 'Undo (Ctrl+Z)',
      onClick: () => this.handleUndo(),
    });
    this.undoBtn.disabled = true;

    this.deleteBtn = createAqButton('Delete', {
      variant: 'danger',
      size: 'xs',
      icon: 'trash',
      title: 'Delete selected (Delete / Backspace)',
      onClick: () => this.handleDeleteSelected(),
    });
    this.deleteBtn.disabled = true;

    rightTools.append(this.finishBtn, this.undoBtn, this.deleteBtn);
    this.toolBarEl.append(leftTools, spacer, rightTools);
    left.appendChild(this.toolBarEl);

    // Side-by-side 2D relief editor + 3D preview
    const previewWrap = document.createElement('div');
    previewWrap.className =
      'relative grid min-h-0 min-w-0 flex-1 grid-cols-2 gap-1.5 portrait:h-[clamp(180px,36dvh,420px)] portrait:flex-none max-[420px]:portrait:h-[clamp(210px,38dvh,320px)] max-[420px]:portrait:grid-cols-1 lg:gap-2';

    const editorFrame = document.createElement('div');
    editorFrame.className = 'aq-viewport-frame relative min-h-0 min-w-0';
    this.editor2dHost = document.createElement('div');
    this.editor2dHost.className = 'h-full w-full';
    editorFrame.appendChild(this.editor2dHost);

    // Overlay map controls top-left (leaves top-right N▲ and bottom-left biome legend clear)
    const map2dOverlay = document.createElement('div');
    map2dOverlay.className = 'pointer-events-auto absolute left-1.5 top-1.5 z-10 flex items-center gap-1';

    this.biomeViewBtn = createAqButton('Biome View', {
      variant: 'silver',
      size: 'xs',
      icon: 'layers',
      title: 'Toggle Biome & Forest Density view on both 2D and 3D',
      onClick: () => {
        this.viewMode = this.viewMode === 'relief' ? 'biome' : 'relief';
        const active = this.viewMode === 'biome';
        setAqButtonVariant(this.biomeViewBtn, active ? 'seafoam' : 'silver');
        this.editor2d?.setViewMode(this.viewMode);
        const treeLineM = estimateTreeLineM(this.currentLat);
        const snowCfg = this.getSnowPreviewConfig();
        this.preview?.setViewMode(this.viewMode, this.currentLat, treeLineM, this.currentLon);
        if (this.lastPreview) {
          this.editor2d?.setBiomePreview(this.lastPreview, this.currentLat, treeLineM, snowCfg, this.currentLon);
        }
      },
    });

    this.resetViewBtn = createAqButton('Fit 2D', {
      variant: 'silver',
      size: 'xs',
      icon: 'fit',
      title: 'Fit 2D relief map into view',
      onClick: () => this.editor2d?.resetView(),
    });
    map2dOverlay.append(this.biomeViewBtn, this.resetViewBtn);
    editorFrame.appendChild(map2dOverlay);

    const help2d = createAqInfoTooltip({
      kind: 'help',
      overlayChip: true,
      placement: 'top-end',
      title: '2D Relief Controls (35×35 km)',
      ariaLabel: '2D map editor controls',
      extraClass: 'absolute bottom-1.5 right-1.5 z-10',
      lines: [
        ['Click', 'Select / place water'],
        ['Ctrl+Click / Drag', 'Multi-select'],
        ['Ctrl+A', 'Select all'],
        ['Shift / Right-drag', 'Pan view'],
        ['Scroll', 'Zoom view'],
        ['Enter', 'Finish river / outline'],
        ['Esc', 'Cancel / clear / Select'],
      ],
    });
    this.disposablePopups.push(help2d);
    editorFrame.appendChild(help2d.button);

    const view3dFrame = document.createElement('div');
    view3dFrame.className = 'aq-viewport-frame relative min-h-0 min-w-0';
    this.previewHost = document.createElement('div');
    this.previewHost.className = 'h-full w-full';
    view3dFrame.appendChild(this.previewHost);

    const help3d = createAqInfoTooltip({
      kind: 'help',
      overlayChip: true,
      placement: 'top-start',
      title: '3D Preview Controls',
      ariaLabel: '3D preview controls',
      extraClass: 'absolute bottom-1.5 left-1.5 z-10',
      lines: [
        ['Drag', 'Orbit camera'],
        ['Scroll', 'Zoom in / out'],
      ],
    });
    this.disposablePopups.push(help3d);
    view3dFrame.appendChild(help3d.button);

    this.previewTimingEl = document.createElement('div');
    this.previewTimingEl.className =
      'hidden aq-hud-chip pointer-events-none absolute bottom-1.5 right-1.5 z-10 max-w-[calc(100%-40px)] truncate px-1.5 py-0.5 text-[9px]';
    view3dFrame.appendChild(this.previewTimingEl);

    const map3dOverlay = document.createElement('div');
    map3dOverlay.className = 'pointer-events-auto absolute left-1.5 top-1.5 z-10 flex items-center gap-1';

    this.cloudPreviewBtn = createAqButton('Cloud Preview', {
      variant: 'silver',
      size: 'xs',
      icon: 'cloud',
      title: 'Toggle live simulated 3D clouds & weather preview over terrain',
      onClick: () => this.toggleCloudPreview(),
    });
    this.recalcWeatherOverlayBtn = createAqButton('Recalculate', {
      variant: 'silver',
      size: 'xs',
      icon: 'undo',
      title: 'Roll a new random weather & cloud simulation calculation',
      onClick: () => this.recalculateAtmosphere(true, true),
    });
    this.demDiagBtn = createAqButton('DEM', {
      variant: 'silver',
      size: 'xs',
      title: 'Toggle DEM tile source overlay (green=DEM, amber=parent, orange=neighbor, red=fallback/missing)',
      onClick: () => {
        this.demDiagEnabled = !this.demDiagEnabled;
        this.demDiagBtn.dataset.active = this.demDiagEnabled ? 'true' : 'false';
        this.preview?.setDemDiagnosticsOverlay(
          this.demDiagEnabled,
          this.lastDemDiagnostics,
          this.lastDemZoomUsed,
          this.currentLat,
          this.currentLon,
        );
      },
    });
    this.demDiagBtn.classList.add('hidden');
    this.cloudPreviewBtn.disabled = true;
    this.recalcWeatherOverlayBtn.disabled = true;
    map3dOverlay.append(this.cloudPreviewBtn, this.recalcWeatherOverlayBtn, this.demDiagBtn);
    view3dFrame.appendChild(map3dOverlay);

    previewWrap.append(editorFrame, view3dFrame);

    // Floating glass selection inspector over the bottom of the map area
    this.inspectorEl = document.createElement('div');
    this.inspectorEl.className =
      'hidden aq-window-compact aq-inspector-float aq-scroll pointer-events-auto absolute bottom-9 left-1/2 z-20 max-h-[42%] w-auto max-w-[min(680px,calc(100%-16px))] -translate-x-1/2 flex-wrap items-center gap-x-2.5 gap-y-1.5 overflow-x-hidden overflow-y-auto px-2.5 py-1.5 text-[10px]';
    previewWrap.appendChild(this.inspectorEl);

    this.emptyHint = document.createElement('div');
    this.emptyHint.className =
      'aq-empty-scrim pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center rounded-[8px] p-6 text-center';
    const emptyCard = document.createElement('div');
    emptyCard.className = 'aq-window-compact flex max-w-sm flex-col items-center gap-1.5 px-6 py-4';
    const emptyIcon = createAqIcon('compass', 22, 'aq-ink-accent');
    const emptyTitle = document.createElement('div');
    emptyTitle.className = 'aq-ink-strong text-[12px] font-bold tracking-[0.03em]';
    emptyTitle.textContent = '2D Water Editor & 3D Terrain Preview';
    const emptySub = document.createElement('div');
    emptySub.className = 'aq-ink-muted text-[11px] leading-snug';
    emptySub.innerHTML = 'Paste coordinates or search a place and press Enter, then click <strong class="aq-ink-accent">Load Area</strong>.';
    emptyCard.append(emptyIcon, emptyTitle, emptySub);
    this.emptyHint.appendChild(emptyCard);
    previewWrap.appendChild(this.emptyHint);

    this.progressWrap = document.createElement('div');
    this.progressWrap.className =
      'hidden aq-dialog-scrim pointer-events-auto absolute inset-0 z-30 flex flex-col items-center justify-center rounded-[8px] p-6';
    const progBox = document.createElement('div');
    progBox.className = 'aq-window flex w-full max-w-md flex-col';
    progBox.appendChild(createAqTitleBar({ title: 'Processing Terrain', icon: 'globe' }));
    const progBody = document.createElement('div');
    progBody.className = 'flex flex-col gap-2.5 p-4';
    this.progressText = document.createElement('div');
    this.progressText.className = 'aq-readout text-[11px] font-semibold';
    this.progressText.textContent = 'Working...';
    const track = document.createElement('div');
    track.className = 'aq-progress-track';
    this.progressBar = document.createElement('div');
    this.progressBar.className = 'aq-progress-bar';
    this.progressBar.style.width = '0%';
    track.appendChild(this.progressBar);
    progBody.append(this.progressText, track);
    progBox.appendChild(progBody);
    this.progressWrap.appendChild(progBox);
    previewWrap.appendChild(this.progressWrap);

    left.appendChild(previewWrap);

    // ================= RIGHT COLUMN =================
    const rightOuter = document.createElement('div');
    rightOuter.className =
      'relative z-10 flex min-h-0 w-full flex-1 p-2 pt-0 landscape:h-full landscape:w-[258px] landscape:flex-none landscape:shrink-0 landscape:p-2 landscape:pl-0 lg:landscape:w-[286px] lg:landscape:p-2.5 lg:landscape:pl-0 xl:landscape:w-[300px]';

    const right = document.createElement('aside');
    right.className = 'aq-window flex h-full min-h-0 w-full flex-col';

    right.appendChild(
      createAqTitleBar({
        title: 'Map Generator',
        icon: 'globe',
      }),
    );

    // Pinned Map Size at top of right panel
    const pinnedSizeWrap = document.createElement('div');
    pinnedSizeWrap.className = 'aq-pane-tint shrink-0 border-b aq-divider px-2.5 py-2';
    this.sizeCtrl = this.makeSlider(
      pinnedSizeWrap,
      'Map Size',
      MIN_MAP_SIZE_KM,
      MAX_MAP_SIZE_KM,
      1,
      this.mapSizeKm,
      (v) => {
        this.mapSizeKm = v;
        return `${v}×${v} km`;
      },
      'Applied on Load Area',
    );
    right.appendChild(pinnedSizeWrap);

    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'aq-scroll flex min-h-0 flex-1 flex-col gap-1.5 overflow-x-hidden overflow-y-auto px-2.5 py-2';

    this.accordion = createAqAccordion({
      defaultOpenId: 'terrain',
      storageKey: 'psxterra.mapGenAccordion',
    });

    // 1. Terrain (open by default)
    const terrainBody = document.createElement('div');
    terrainBody.className = 'flex flex-col gap-1.5';
    this.makeSlider(terrainBody, 'Terrain Height Scale', 0.2, 3.0, 0.05, this.sliders.heightScale, (v) => {
      this.sliders.heightScale = v;
      this.updateAccordionSummaries();
      this.requestLivePreview();
      return `${v.toFixed(2)}×`;
    });
    this.makeSlider(terrainBody, 'Mountain Height', 0.5, 3.0, 0.05, this.sliders.mountainHeight, (v) => {
      this.sliders.mountainHeight = v;
      this.updateAccordionSummaries();
      this.requestLivePreview();
      return `${v.toFixed(2)}×`;
    });
    this.accordion.addSection({
      id: 'terrain',
      title: 'Terrain',
      body: terrainBody,
    });

    // 2. Sea & Coast (Beach Width stays independent of river & lake switches)
    const seaBody = document.createElement('div');
    seaBody.className = 'flex flex-col gap-1.5';

    const autoOceanRow = document.createElement('div');
    autoOceanRow.className = 'aq-well flex items-center justify-between gap-2 px-2 py-1.5';
    const autoOceanLeft = document.createElement('label');
    autoOceanLeft.className = 'aq-ink-label flex cursor-pointer items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em]';
    this.autoOceanToggle = document.createElement('input');
    this.autoOceanToggle.type = 'checkbox';
    this.autoOceanToggle.checked = this.sliders.autoOcean === true;
    this.autoOceanToggle.className = 'aq-checkbox';
    const autoOceanTitle = document.createElement('span');
    autoOceanTitle.textContent = 'Auto Ocean & Sea';
    autoOceanLeft.append(this.autoOceanToggle, autoOceanTitle);
    this.autoOceanValEl = document.createElement('span');
    this.autoOceanValEl.className = this.autoOceanToggle.checked
      ? 'aq-readout aq-ink-accent text-[10px] font-bold'
      : 'aq-readout aq-ink-subtle text-[10px]';
    this.autoOceanValEl.textContent = this.autoOceanToggle.checked ? 'AUTO' : 'OFF';
    autoOceanRow.append(autoOceanLeft, this.autoOceanValEl);
    this.autoOceanToggle.addEventListener('change', () => {
      this.sliders.autoOcean = this.autoOceanToggle.checked;
      this.syncOceanStatus();
      this.updateAccordionSummaries();
      this.requestLivePreview();
    });
    seaBody.appendChild(autoOceanRow);

    const seaGroup = document.createElement('div');
    seaGroup.className = 'aq-well flex flex-col gap-0.5 px-2 py-1.5';
    const seaHead = document.createElement('div');
    seaHead.className = 'aq-ink-label flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.05em]';
    const seaLeft = document.createElement('label');
    seaLeft.className = 'flex cursor-pointer items-center gap-1.5';
    this.seaToggle = document.createElement('input');
    this.seaToggle.type = 'checkbox';
    this.seaToggle.checked = this.sliders.seaLevelEnabled;
    this.seaToggle.className = 'aq-checkbox';
    const seaTitle = document.createElement('span');
    seaTitle.textContent = 'Sea Level';
    seaLeft.append(this.seaToggle, seaTitle);
    const seaVal = document.createElement('span');
    seaVal.className = 'aq-readout text-[10px] font-bold';
    seaVal.textContent = 'OFF';
    seaHead.append(seaLeft, seaVal);
    const seaInput = document.createElement('input');
    seaInput.type = 'range';
    seaInput.min = '0';
    seaInput.max = '400';
    seaInput.step = '0.5';
    seaInput.value = String(this.sliders.seaLevelOffsetM);
    seaInput.disabled = !this.sliders.seaLevelEnabled;
    seaInput.className = 'aq-slider';
    this.seaCtrl = { input: seaInput, valEl: seaVal };
    const formatSeaVal = (v: number): string => `+${Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1)} m`;
    this.seaToggle.addEventListener('change', () => {
      this.sliders.seaLevelEnabled = this.seaToggle.checked;
      seaInput.disabled = !this.sliders.seaLevelEnabled;
      seaVal.textContent = this.sliders.seaLevelEnabled ? formatSeaVal(this.sliders.seaLevelOffsetM) : 'OFF';
      this.updateAccordionSummaries();
      this.requestLivePreview();
    });
    seaInput.addEventListener('input', () => {
      this.sliders.seaLevelOffsetM = Number(seaInput.value);
      seaVal.textContent = this.sliders.seaLevelEnabled ? formatSeaVal(this.sliders.seaLevelOffsetM) : 'OFF';
      this.updateAccordionSummaries();
      this.requestLivePreview();
    });
    seaGroup.append(seaHead, seaInput);
    seaBody.appendChild(seaGroup);

    this.makeSlider(seaBody, 'Beach Width', 0, 3.0, 0.05, this.sliders.beachWidth, (v) => {
      this.sliders.beachWidth = v;
      this.updateAccordionSummaries();
      this.requestLivePreview();
      return v <= 0.02 ? 'OFF' : `${v.toFixed(2)}×`;
    });

    this.accordion.addSection({
      id: 'sea',
      title: 'Sea & Coast',
      body: seaBody,
    });

    // 3. Rivers [Auto rivers]
    const autoWrap = document.createElement('label');
    autoWrap.className = 'aq-ink-label flex cursor-pointer items-center gap-1 text-[10px] font-semibold';
    this.autoRiversToggle = document.createElement('input');
    this.autoRiversToggle.type = 'checkbox';
    this.autoRiversToggle.checked = this.sliders.autoRivers;
    this.autoRiversToggle.className = 'aq-checkbox';
    const autoTxt = document.createElement('span');
    autoTxt.textContent = 'Auto rivers';
    autoWrap.append(this.autoRiversToggle, autoTxt);

    const riversBody = document.createElement('div');
    riversBody.className = 'flex flex-col gap-1.5';

    const matchRow = document.createElement('label');
    matchRow.className = 'aq-well aq-ink-label flex cursor-pointer items-center justify-between px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[0.05em]';
    const matchLbl = document.createElement('span');
    matchLbl.textContent = 'Match Real Width';
    const matchChk = document.createElement('input');
    matchChk.type = 'checkbox';
    matchChk.checked = this.sliders.matchRealWidth;
    matchChk.className = 'aq-checkbox';
    this.matchWidthChk = matchChk;
    matchChk.addEventListener('change', () => {
      this.sliders.matchRealWidth = matchChk.checked;
      this.updateAccordionSummaries();
      this.requestLivePreview();
    });
    matchRow.append(matchLbl, matchChk);
    riversBody.appendChild(matchRow);

    const syncAutoRiverState = () => {
      const on = this.sliders.autoRivers;
      this.matchWidthChk.disabled = !on;
      matchRow.classList.toggle('opacity-40', !on);
      matchRow.classList.toggle('cursor-not-allowed', !on);
      for (const ctrl of this.riverCtrls) {
        ctrl.input.disabled = !on;
        const wrap = ctrl.input.closest('.aq-well');
        if (wrap) wrap.classList.toggle('opacity-40', !on);
      }
      this.updateAccordionSummaries();
    };

    this.autoRiversToggle.addEventListener('change', () => {
      this.sliders.autoRivers = this.autoRiversToggle.checked;
      syncAutoRiverState();
      this.requestLivePreview();
    });

    this.riverCtrls.push(
      this.makeSlider(riversBody, 'River Density', 0, 2.0, 0.05, this.sliders.riverDensity, (v) => {
        this.sliders.riverDensity = v;
        this.updateAccordionSummaries();
        this.requestLivePreview();
        return v <= 0.02 ? 'OFF' : `${v.toFixed(2)}×`;
      }),
      this.makeSlider(
        riversBody,
        'Main River Width',
        40,
        2000,
        10,
        this.sliders.mainRiverWidthM,
        (v) => {
          this.sliders.mainRiverWidthM = v;
          this.updateAccordionSummaries();
          this.requestLivePreview();
          return `${Math.round(v)} m`;
        },
        undefined,
        'For main rivers (200–600 m default, up to 2000 m).',
      ),
    );

    const advDetails = document.createElement('details');
    advDetails.className = 'aq-sub-disclosure';
    const advSummary = document.createElement('summary');
    const advTitle = document.createElement('span');
    advTitle.className = 'aq-ink-label text-[10px] font-bold uppercase tracking-[0.06em]';
    advTitle.textContent = 'Advanced';
    advSummary.append(advTitle, createAqIcon('chevronDown', 11, 'aq-sub-chevron aq-ink-muted transition-transform duration-150'));
    const advBody = document.createElement('div');
    advBody.className = 'flex flex-col gap-1.5 p-1.5';
    this.riverCtrls.push(
      this.makeSlider(advBody, 'River Width Scale', 0.2, 3.0, 0.05, this.sliders.riverWidth, (v) => {
        this.sliders.riverWidth = v;
        this.requestLivePreview();
        return `${v.toFixed(2)}×`;
      }),
      this.makeSlider(advBody, 'River Depth', 0.2, 3.0, 0.05, this.sliders.riverDepth, (v) => {
        this.sliders.riverDepth = v;
        this.requestLivePreview();
        return `${v.toFixed(2)}×`;
      }),
      this.makeSlider(advBody, 'Erosion Strength', 0, 2.5, 0.05, this.sliders.erosionStrength, (v) => {
        this.sliders.erosionStrength = v;
        this.requestLivePreview();
        return `${v.toFixed(2)}×`;
      }),
      this.makeSlider(advBody, 'Meandering', 0, 2.0, 0.05, this.sliders.meandering, (v) => {
        this.sliders.meandering = v;
        this.requestLivePreview();
        return `${v.toFixed(2)}×`;
      }),
    );
    advDetails.append(advSummary, advBody);
    riversBody.appendChild(advDetails);
    syncAutoRiverState();

    this.accordion.addSection({
      id: 'rivers',
      title: 'Rivers',
      headerRight: autoWrap,
      body: riversBody,
    });

    // 4. Lakes & Ponds [Auto lakes]
    const autoLakeWrap = document.createElement('label');
    autoLakeWrap.className = 'aq-ink-label flex cursor-pointer items-center gap-1 text-[10px] font-semibold';
    this.autoLakesToggle = document.createElement('input');
    this.autoLakesToggle.type = 'checkbox';
    this.autoLakesToggle.checked = this.sliders.autoLakes;
    this.autoLakesToggle.className = 'aq-checkbox';
    const autoLakeTxt = document.createElement('span');
    autoLakeTxt.textContent = 'Auto lakes';
    autoLakeWrap.append(this.autoLakesToggle, autoLakeTxt);

    const lakesBody = document.createElement('div');
    lakesBody.className = 'flex flex-col gap-1.5';

    const wetlandRow = document.createElement('label');
    wetlandRow.className = 'aq-well aq-ink-label flex cursor-pointer items-center justify-between px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[0.05em]';
    const wetlandLbl = document.createElement('span');
    wetlandLbl.textContent = 'Wetland Pools';
    const wetlandChk = document.createElement('input');
    wetlandChk.type = 'checkbox';
    wetlandChk.checked = this.sliders.wetlandPools;
    wetlandChk.className = 'aq-checkbox';
    this.wetlandPoolsChk = wetlandChk;
    wetlandChk.addEventListener('change', () => {
      this.sliders.wetlandPools = wetlandChk.checked;
      this.updateAccordionSummaries();
      this.requestLivePreview();
    });
    wetlandRow.append(wetlandLbl, wetlandChk);
    lakesBody.appendChild(wetlandRow);

    const syncAutoLakeState = () => {
      const on = this.sliders.autoLakes;
      this.wetlandPoolsChk.disabled = !on;
      wetlandRow.classList.toggle('opacity-40', !on);
      wetlandRow.classList.toggle('cursor-not-allowed', !on);
      for (const ctrl of this.lakeCtrls) {
        ctrl.input.disabled = !on;
        const wrap = ctrl.input.closest('.aq-well');
        if (wrap) wrap.classList.toggle('opacity-40', !on);
      }
      this.updateAccordionSummaries();
    };

    this.autoLakesToggle.addEventListener('change', () => {
      this.sliders.autoLakes = this.autoLakesToggle.checked;
      syncAutoLakeState();
      this.requestLivePreview();
    });

    this.lakeCtrls.push(
      this.makeSlider(
        lakesBody,
        'Lake Density',
        0,
        2.0,
        0.05,
        this.sliders.lakeDensity,
        (v) => {
          this.sliders.lakeDensity = v;
          this.updateAccordionSummaries();
          this.requestLivePreview();
          return v <= 0.02 ? 'OFF' : `${v.toFixed(2)}×`;
        },
        undefined,
        'Controls max auto lakes & depression sensitivity.',
      ),
      this.makeSlider(
        lakesBody,
        'Min Basin Size',
        0.25,
        3.0,
        0.05,
        this.sliders.lakeMinSize,
        (v) => {
          this.sliders.lakeMinSize = v;
          this.updateAccordionSummaries();
          this.requestLivePreview();
          return `${v.toFixed(2)}×`;
        },
        undefined,
        'Increase to filter out tiny ponds and keep only major lakes.',
      ),
      this.makeSlider(
        lakesBody,
        'Lake Depth',
        0.25,
        2.5,
        0.05,
        this.sliders.lakeDepth,
        (v) => {
          this.sliders.lakeDepth = v;
          this.requestLivePreview();
          return `${v.toFixed(2)}×`;
        },
        undefined,
        'Depth scale for auto-discovered lakes & ponds.',
      ),
      this.makeSlider(
        lakesBody,
        'Auto Depth (m)',
        0,
        20.0,
        0.5,
        this.sliders.autoLakeDepthM ?? 0,
        (v) => {
          this.sliders.autoLakeDepthM = v;
          this.updateAccordionSummaries();
          this.requestLivePreview();
          return v <= 0.01 ? 'Auto' : `${v.toFixed(1)} m`;
        },
        undefined,
        'Manual max depth in metres for auto ponds & lakes (0 = Auto).',
      ),
    );
    syncAutoLakeState();

    this.accordion.addSection({
      id: 'lakes',
      title: 'Lakes & Ponds',
      headerRight: autoLakeWrap,
      body: lakesBody,
    });

    // 5. Snow
    const snowBody = document.createElement('div');
    snowBody.className = 'flex flex-col gap-1.5';

    const snowModeRow = document.createElement('div');
    snowModeRow.className = 'flex items-center justify-between gap-2';
    const snowModeLbl = document.createElement('span');
    snowModeLbl.className = 'aq-ink-label text-[10px] font-semibold uppercase tracking-[0.05em]';
    snowModeLbl.textContent = 'Mode';
    const snowSeg = document.createElement('div');
    snowSeg.className = 'aq-seg';
    for (const mode of ['auto', 'off', 'custom'] as SnowMode[]) {
      const b = createAqButton(mode === 'auto' ? 'Auto' : mode === 'off' ? 'Off' : 'Custom', {
        variant: 'silver',
        size: 'xs',
        onClick: () => {
          this.sliders.snowMode = mode;
          this.syncSnowControls();
          this.refreshSnowPreview();
        },
      });
      this.snowModeButtons.set(mode, b);
      snowSeg.appendChild(b);
    }
    snowModeRow.append(snowModeLbl, snowSeg);
    snowBody.appendChild(snowModeRow);

    const snowGroup = document.createElement('label');
    snowGroup.className = 'aq-well flex flex-col gap-0.5 px-2 py-1.5';
    const snowSliderHead = document.createElement('div');
    snowSliderHead.className = 'aq-ink-label flex items-center justify-between text-[10px] font-semibold uppercase tracking-[0.05em]';
    const snowLbl = document.createElement('span');
    snowLbl.textContent = 'Snow Line';
    const snowVal = document.createElement('span');
    snowVal.className = 'aq-readout text-[10px] font-bold';
    snowSliderHead.append(snowLbl, snowVal);
    const snowInput = document.createElement('input');
    snowInput.type = 'range';
    snowInput.min = '0';
    snowInput.max = '4500';
    snowInput.step = '25';
    snowInput.value = String(this.sliders.snowLineM);
    snowInput.className = 'aq-slider';
    snowInput.addEventListener('input', () => {
      this.sliders.snowLineM = Number(snowInput.value);
      this.syncSnowControls();
      this.refreshSnowPreview();
    });
    snowGroup.append(snowSliderHead, snowInput);
    snowBody.appendChild(snowGroup);
    this.snowCtrl = { input: snowInput, valEl: snowVal };

    this.accordion.addSection({
      id: 'snow',
      title: 'Snow',
      body: snowBody,
    });

    // ── Section: Weather & Clouds ──
    const weatherBody = document.createElement('div');
    weatherBody.className = 'flex flex-col gap-1.5';

    const cloudToggleRow = document.createElement('label');
    cloudToggleRow.className = 'aq-well flex cursor-pointer items-center justify-between gap-2 px-2 py-1.5';
    const cloudToggleLbl = document.createElement('span');
    cloudToggleLbl.className = 'aq-ink-label text-[10px] font-semibold uppercase tracking-[0.05em]';
    cloudToggleLbl.textContent = '3D Cloud Preview';
    this.cloudPreviewChk = document.createElement('input');
    this.cloudPreviewChk.type = 'checkbox';
    this.cloudPreviewChk.className = 'aq-checkbox';
    this.cloudPreviewChk.checked = false;
    this.cloudPreviewChk.disabled = true;
    this.cloudPreviewChk.addEventListener('change', () => {
      this.setCloudPreviewEnabled(this.cloudPreviewChk.checked);
    });
    cloudToggleRow.append(cloudToggleLbl, this.cloudPreviewChk);
    weatherBody.appendChild(cloudToggleRow);

    this.recalcWeatherPanelBtn = createAqButton('Recalculate Weather', {
      variant: 'silver',
      size: 'sm',
      icon: 'undo',
      extraClass: 'w-full justify-center',
      title: 'Run a fresh random atmospheric & cloud simulation for this map',
      onClick: () => this.recalculateAtmosphere(true, true),
    });
    this.recalcWeatherPanelBtn.disabled = true;
    weatherBody.appendChild(this.recalcWeatherPanelBtn);

    this.weatherSummaryEl = document.createElement('div');
    this.weatherSummaryEl.className = 'aq-well flex flex-col gap-0.5 px-2 py-1.5 text-[10px] leading-snug aq-ink-muted';
    this.weatherSummaryEl.textContent = 'Load an area to calculate initial weather and clouds.';
    weatherBody.appendChild(this.weatherSummaryEl);

    this.accordion.addSection({
      id: 'weather',
      title: 'Weather & Clouds',
      body: weatherBody,
    });

    scrollWrap.appendChild(this.accordion.element);
    right.appendChild(scrollWrap);
    this.syncSnowControls();
    this.updateAccordionSummaries();

    // Bottom buttons
    const btnGroup = document.createElement('div');
    btnGroup.className = 'aq-pane-tint flex shrink-0 flex-col gap-1.5 border-t aq-divider p-2';
    this.startBtn = createAqButton('Generate & Start', {
      variant: 'aqua',
      size: 'md',
      icon: 'play',
      extraClass: 'w-full justify-center py-1.5',
      onClick: () => void this.handleGenerateAndStart(),
    });
    this.startBtn.disabled = true;

    const secondaryRow = document.createElement('div');
    secondaryRow.className = 'grid grid-cols-2 gap-1.5';
    this.saveBtn = createAqButton('Save', {
      variant: 'silver',
      size: 'sm',
      icon: 'save',
      extraClass: 'justify-center',
      onClick: () => this.openSaveModal(),
    });
    this.saveBtn.disabled = true;
    const backBtn = createAqButton('Back', {
      variant: 'silver',
      size: 'sm',
      icon: 'arrowLeft',
      extraClass: 'justify-center',
      onClick: () => {
        this.cancelActiveWork();
        this.cb.onBack();
      },
    });
    secondaryRow.append(this.saveBtn, backBtn);
    btnGroup.append(this.startBtn, secondaryRow);
    right.appendChild(btnGroup);
    rightOuter.appendChild(right);

    this.el.append(left, rightOuter);

    // Inline save dialog (no window.prompt)
    this.saveModal = document.createElement('div');
    this.saveModal.className = 'hidden aq-dialog-scrim fixed inset-0 z-50 flex items-center justify-center p-4';
    const saveCard = document.createElement('div');
    saveCard.className = 'aq-window aq-enter flex w-full max-w-sm flex-col';
    saveCard.appendChild(
      createAqTitleBar({
        title: 'Save Map',
        icon: 'save',
        onClose: () => this.saveModal.classList.add('hidden'),
        closeLabel: 'Cancel save',
      }),
    );
    const saveBody = document.createElement('div');
    saveBody.className = 'flex flex-col gap-3 p-4';
    this.saveNameInput = document.createElement('input');
    this.saveNameInput.type = 'text';
    this.saveNameInput.placeholder = 'Enter map name...';
    this.saveNameInput.className = 'aq-input w-full px-3 py-2 text-[12px]';
    this.saveNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void this.confirmSave();
      e.stopPropagation();
    });
    this.saveMsgEl = document.createElement('div');
    this.saveMsgEl.className = 'hidden text-[11px] font-medium';
    const saveActions = document.createElement('div');
    saveActions.className = 'flex justify-end gap-2';
    const cancelSaveBtn = createAqButton('Cancel', {
      variant: 'silver',
      size: 'sm',
      onClick: () => this.saveModal.classList.add('hidden'),
    });
    const confirmSaveBtn = createAqButton('Save Map', {
      variant: 'aqua',
      size: 'sm',
      icon: 'save',
      onClick: () => void this.confirmSave(),
    });
    saveActions.append(cancelSaveBtn, confirmSaveBtn);
    saveBody.append(this.saveNameInput, this.saveMsgEl, saveActions);
    saveCard.appendChild(saveBody);
    this.saveModal.appendChild(saveCard);
    this.el.appendChild(this.saveModal);

    parent.appendChild(this.el);

    this.onKeyDownBound = (e) => {
      if (this.el.classList.contains('hidden')) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        this.handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (!this.areaReady) return;
        e.preventDefault();
        this.handleSelectAll();
      } else if (e.key === 'Escape') {
        if (!this.saveModal.classList.contains('hidden')) {
          this.saveModal.classList.add('hidden');
        } else if (!this.searchResultsEl.classList.contains('hidden')) {
          this.searchResultsEl.classList.add('hidden');
        } else if (this.draftCount > 0) {
          this.editor2d?.cancelDraft();
        } else if (this.getSelectionCount() > 0) {
          this.handleSelectionChange(new Set(), new Set(), new Set());
        } else {
          this.setTool('select');
        }
      } else if (e.key === 'Enter' && this.draftCount > 0) {
        this.editor2d?.finishDraft();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.getSelectionCount() > 0) {
        e.preventDefault();
        this.handleDeleteSelected();
      }
    };
    window.addEventListener('keydown', this.onKeyDownBound);

    this.onDocPointerDownBound = (e) => {
      if (this.el.classList.contains('hidden')) return;
      if (this.searchResultsEl.classList.contains('hidden')) return;
      const target = e.target as Node | null;
      if (target && (this.searchResultsEl.contains(target) || this.searchInput.contains(target))) return;
      this.searchResultsEl.classList.add('hidden');
    };
    document.addEventListener('pointerdown', this.onDocPointerDownBound);

    this.updateToolButtons();
  }

  private makeSlider(
    parent: HTMLElement,
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    onChange: (val: number) => string,
    note?: string,
    infoText?: string,
  ): SliderControl {
    const grp = document.createElement('div');
    grp.className = 'aq-well flex flex-col gap-0.5 px-2 py-1.5';
    const head = document.createElement('div');
    head.className = 'aq-ink-label flex items-center justify-between gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em]';
    const leftHead = document.createElement('div');
    leftHead.className = 'flex min-w-0 items-center gap-1';
    const title = document.createElement('span');
    title.className = 'truncate';
    title.textContent = label;
    leftHead.appendChild(title);
    if (infoText) {
      const tip = createAqInfoTooltip({
        kind: 'info',
        title: label,
        text: infoText,
        placement: 'bottom-end',
        ariaLabel: `Info about ${label}`,
      });
      this.disposablePopups.push(tip);
      leftHead.appendChild(tip.button);
    }
    const valEl = document.createElement('span');
    valEl.className = 'aq-readout shrink-0 text-[10px] font-bold';
    head.append(leftHead, valEl);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    input.className = 'aq-slider';
    input.setAttribute('aria-label', label);
    valEl.textContent = onChange(initial);
    input.addEventListener('input', () => {
      valEl.textContent = onChange(Number(input.value));
    });
    grp.append(head, input);
    if (note) {
      const n = document.createElement('div');
      n.className = 'aq-ink-muted text-[9px]';
      n.textContent = note;
      grp.appendChild(n);
    }
    parent.appendChild(grp);
    return { input, valEl };
  }

  private setTool(tool: MapEditorTool): void {
    this.activeTool = tool;
    if (tool === 'fillLake' || tool === 'pondCircle' || tool === 'pondPoly') {
      this.lastLakeTool = tool;
    }
    this.editor2d?.setTool(tool);
    this.updateToolButtons();
  }

  private updateToolButtons(): void {
    for (const [id, btn] of this.toolButtons) {
      const active = id === this.activeTool;
      setAqButtonVariant(btn, active ? 'active' : 'silver');
    }

    const isLakeActive =
      this.activeTool === 'fillLake' ||
      this.activeTool === 'pondCircle' ||
      this.activeTool === 'pondPoly';
    const lakeMeta: Record<'fillLake' | 'pondCircle' | 'pondPoly', { label: string; icon: AqIconName }> = {
      fillLake: { label: 'Fill Lake', icon: 'lake' },
      pondCircle: { label: 'Pond', icon: 'pond' },
      pondPoly: { label: 'Outline', icon: 'outline' },
    };
    const meta = lakeMeta[this.lastLakeTool];
    setAqButtonVariant(this.lakeDropdownBtn, isLakeActive ? 'active' : 'silver');
    this.lakeDropdownBtn.innerHTML = '';
    this.lakeDropdownBtn.appendChild(createAqIcon(meta.icon, 11));
    const lakeSpan = document.createElement('span');
    lakeSpan.textContent = meta.label;
    this.lakeDropdownBtn.appendChild(lakeSpan);
    this.lakeDropdownBtn.appendChild(createAqIcon('chevronDown', 10, 'opacity-85'));

    const canFinish =
      (this.activeTool === 'river' && this.draftCount >= 2) ||
      (this.activeTool === 'pondPoly' && this.draftCount >= 3);
    this.finishBtn.classList.toggle('hidden', !canFinish);
    const selCount = this.getSelectionCount();
    this.undoBtn.disabled = this.undoStack.length === 0 || !this.areaReady;
    this.deleteBtn.disabled = selCount === 0 || !this.areaReady;
    const delSpan = this.deleteBtn.querySelector('span');
    if (delSpan) delSpan.textContent = selCount > 1 ? `Delete (${selCount})` : 'Delete';
  }

  private updateAccordionSummaries(): void {
    if (!this.accordion) return;
    this.accordion.setSummary(
      'terrain',
      `Height ${this.sliders.heightScale.toFixed(2)}× · Mtn ${this.sliders.mountainHeight.toFixed(2)}×`,
    );

    const seaPart = this.sliders.seaLevelEnabled
      ? `Sea +${Number.isInteger(this.sliders.seaLevelOffsetM) ? this.sliders.seaLevelOffsetM.toFixed(0) : this.sliders.seaLevelOffsetM.toFixed(1)}m`
      : this.sliders.autoOcean
        ? 'Auto sea'
        : 'No sea';
    const beachPart = this.sliders.beachWidth <= 0.02 ? 'Beach off' : `Beach ${this.sliders.beachWidth.toFixed(1)}×`;
    this.accordion.setSummary('sea', `${seaPart} · ${beachPart}`);

    this.accordion.setSummary(
      'rivers',
      this.sliders.autoRivers
        ? `On · ${this.sliders.riverDensity.toFixed(2)}× · ${Math.round(this.sliders.mainRiverWidthM)}m`
        : 'Off',
    );

    const autoDepthM = this.sliders.autoLakeDepthM ?? 0;
    this.accordion.setSummary(
      'lakes',
      this.sliders.autoLakes
        ? `On · ${this.sliders.lakeDensity.toFixed(2)}× · ${autoDepthM > 0 ? `${autoDepthM.toFixed(1)}m` : `Min ${this.sliders.lakeMinSize.toFixed(2)}×`}`
        : 'Off',
    );

    const snowCfg = this.getSnowPreviewConfig();
    this.accordion.setSummary(
      'snow',
      this.sliders.snowMode === 'off'
        ? 'Off'
        : this.sliders.snowMode === 'auto'
          ? `Auto ${Math.round(snowCfg.baseSnowLineM)}m`
          : `Custom ${Math.round(this.sliders.snowLineM)}m`,
    );

    if (this.previewAtmosphere) {
      const a = this.previewAtmosphere;
      this.accordion.setSummary(
        'weather',
        `${a.regimeLabel} · ${Math.round(a.cloudCoverage * 100)}%`,
      );
    } else {
      this.accordion.setSummary('weather', this.cloudPreviewEnabled ? 'On' : 'Pending');
    }
  }

  private getSelectionCount(): number {
    return this.selectedEditIds.size + this.selectedAutoRiverIds.size + this.selectedAutoLakeIds.size;
  }

  private cloneEdits(list: ReadonlyArray<UserWaterEdit>): UserWaterEdit[] {
    return list.map((e) => {
      if (e.type === 'river') return { ...e, waypoints: e.waypoints.map((p) => ({ ...p })) };
      if (e.type === 'fillLake' || e.type === 'ocean') return { ...e, seed: { ...e.seed } };
      return { ...e, center: { ...e.center }, outline: e.outline.map((p) => ({ ...p })) };
    });
  }

  private cloneOverrides(ov: Record<number, RiverClassOverride>): Record<number, RiverClassOverride> {
    const out: Record<number, RiverClassOverride> = {};
    for (const [k, v] of Object.entries(ov)) {
      out[Number(k)] = { ...v };
    }
    return out;
  }

  private cloneLakeOverrides(ov: Record<string, LakeOverride>): Record<string, LakeOverride> {
    const out: Record<string, LakeOverride> = {};
    for (const [k, v] of Object.entries(ov)) {
      out[k] = { ...v };
    }
    return out;
  }

  private pushUndoSnapshot(): void {
    this.undoStack.push({
      waterEdits: this.cloneEdits(this.waterEdits),
      riverOverrides: this.cloneOverrides(this.riverOverrides),
      lakeOverrides: this.cloneLakeOverrides(this.lakeOverrides),
    });
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.updateToolButtons();
  }

  private syncSelection(): void {
    this.editor2d?.setState(this.waterEdits, this.selectedEditIds, this.selectedAutoRiverIds, this.selectedAutoLakeIds);
    this.preview?.setSelectedWater(this.selectedEditIds, this.selectedAutoRiverIds, this.selectedAutoLakeIds);
    this.updateToolButtons();
    this.renderInspector();
  }

  private handleAddEdit(edit: UserWaterEdit): void {
    this.pushUndoSnapshot();
    this.waterEdits = [...this.waterEdits, edit];
    this.selectedEditIds = new Set([edit.id]);
    this.selectedAutoRiverIds = new Set();
    this.selectedAutoLakeIds = new Set();
    this.setTool('select');
    this.syncSelection();
    this.requestLivePreview();
  }

  private handleUpdateEdit(edit: UserWaterEdit, pushUndo: boolean): void {
    if (pushUndo) this.pushUndoSnapshot();
    this.waterEdits = this.waterEdits.map((e) => (e.id === edit.id ? edit : e));
    this.editor2d?.setState(this.waterEdits, this.selectedEditIds, this.selectedAutoRiverIds, this.selectedAutoLakeIds);
    this.requestLivePreview();
  }

  private handleSelectionChange(
    editIds: Set<string>,
    autoRiverIds: Set<number>,
    autoLakeIds: Set<string> = new Set(),
  ): void {
    this.selectedEditIds = editIds;
    this.selectedAutoRiverIds = autoRiverIds;
    this.selectedAutoLakeIds = autoLakeIds;
    this.syncSelection();
  }

  private handleSelectAll(): void {
    const editIds = new Set(this.waterEdits.map((e) => e.id));
    const autoRiverIds = new Set<number>();
    const autoLakeIds = new Set<string>();
    if (this.lastPreview) {
      for (const r of this.lastPreview.rivers) {
        if (!r.isUser) autoRiverIds.add(r.id);
      }
      for (const l of this.lastPreview.lakes) {
        if (l.isAuto) autoLakeIds.add(l.editId);
      }
    }
    this.handleSelectionChange(editIds, autoRiverIds, autoLakeIds);
  }

  private handleUndo(): void {
    if (this.undoStack.length === 0) return;
    const snap = this.undoStack.pop()!;
    this.waterEdits = snap.waterEdits;
    this.riverOverrides = snap.riverOverrides;
    this.lakeOverrides = snap.lakeOverrides;
    const validEdits = new Set(this.waterEdits.map((e) => e.id));
    for (const id of [...this.selectedEditIds]) {
      if (!validEdits.has(id)) this.selectedEditIds.delete(id);
    }
    for (const lid of [...this.selectedAutoLakeIds]) {
      if (this.lakeOverrides[lid]?.deleted) this.selectedAutoLakeIds.delete(lid);
    }
    this.syncSelection();
    this.requestLivePreview();
  }

  private handleDeleteSelected(): void {
    if (this.getSelectionCount() === 0) return;
    this.pushUndoSnapshot();
    if (this.selectedEditIds.size > 0) {
      this.waterEdits = this.waterEdits.filter((e) => !this.selectedEditIds.has(e.id));
    }
    if (this.selectedAutoRiverIds.size > 0) {
      const nextOv = this.cloneOverrides(this.riverOverrides);
      for (const rid of this.selectedAutoRiverIds) {
        nextOv[rid] = { ...nextOv[rid], deleted: true };
      }
      this.riverOverrides = nextOv;
    }
    if (this.selectedAutoLakeIds.size > 0) {
      const nextLakeOv = this.cloneLakeOverrides(this.lakeOverrides);
      for (const lid of this.selectedAutoLakeIds) {
        nextLakeOv[lid] = { ...nextLakeOv[lid], deleted: true };
      }
      this.lakeOverrides = nextLakeOv;
    }
    this.selectedEditIds = new Set();
    this.selectedAutoRiverIds = new Set();
    this.selectedAutoLakeIds = new Set();
    this.syncSelection();
    this.requestLivePreview();
  }

  private applyBulkClass(cls: RiverClass): void {
    const defaultW = cls === 'stream' ? 6 : cls === 'river' ? 40 : Math.min(2000, this.sliders.mainRiverWidthM);
    this.pushUndoSnapshot();
    if (this.selectedAutoRiverIds.size > 0) {
      const nextOv = this.cloneOverrides(this.riverOverrides);
      for (const rid of this.selectedAutoRiverIds) {
        nextOv[rid] = { ...nextOv[rid], riverClass: cls, widthM: defaultW };
      }
      this.riverOverrides = nextOv;
    }
    if (this.selectedEditIds.size > 0) {
      this.waterEdits = this.waterEdits.map((e) =>
        this.selectedEditIds.has(e.id) && e.type === 'river' ? { ...e, riverClass: cls, widthM: defaultW } : e,
      );
    }
    this.requestLivePreview();
  }

  private applyBulkWidth(widthM: number, pushUndo: boolean): void {
    if (pushUndo) this.pushUndoSnapshot();
    if (this.selectedAutoRiverIds.size > 0) {
      const nextOv = this.cloneOverrides(this.riverOverrides);
      for (const rid of this.selectedAutoRiverIds) {
        nextOv[rid] = { ...nextOv[rid], widthM };
      }
      this.riverOverrides = nextOv;
    }
    if (this.selectedEditIds.size > 0) {
      this.waterEdits = this.waterEdits.map((e) =>
        this.selectedEditIds.has(e.id) && e.type === 'river' ? { ...e, widthM } : e,
      );
    }
    this.requestLivePreview();
  }

  private applyBulkDepth(depthM: number, pushUndo: boolean): void {
    if (pushUndo) this.pushUndoSnapshot();
    if (this.selectedAutoRiverIds.size > 0) {
      const nextOv = this.cloneOverrides(this.riverOverrides);
      for (const rid of this.selectedAutoRiverIds) {
        nextOv[rid] = { ...nextOv[rid], depthM };
      }
      this.riverOverrides = nextOv;
    }
    if (this.selectedEditIds.size > 0) {
      this.waterEdits = this.waterEdits.map((e) =>
        this.selectedEditIds.has(e.id) && (e.type === 'river' || e.type === 'pond') ? { ...e, depthM } : e,
      );
    }
    this.requestLivePreview();
  }

  private applyAutoLakeOverride(patch: Partial<LakeOverride>, pushUndo: boolean): void {
    if (this.selectedAutoLakeIds.size === 0) return;
    if (pushUndo) this.pushUndoSnapshot();
    const nextOv = this.cloneLakeOverrides(this.lakeOverrides);
    for (const lid of this.selectedAutoLakeIds) {
      nextOv[lid] = { ...nextOv[lid], ...patch };
    }
    this.lakeOverrides = nextOv;
    this.requestLivePreview();
  }

  private renderInspector(): void {
    const selCount = this.getSelectionCount();
    const sel =
      selCount === 1 && this.selectedEditIds.size === 1
        ? this.waterEdits.find((e) => e.id === this.selectedEditIds.values().next().value) ?? null
        : null;
    const autoRiver =
      selCount === 1 && this.selectedAutoRiverIds.size === 1 && this.lastPreview
        ? this.lastPreview.rivers.find((r) => !r.isUser && r.id === this.selectedAutoRiverIds.values().next().value) ?? null
        : null;
    const autoLake =
      selCount === 1 && this.selectedAutoLakeIds.size === 1 && this.lastPreview
        ? this.lastPreview.lakes.find((l) => !!l.isAuto && l.editId === this.selectedAutoLakeIds.values().next().value) ?? null
        : null;

    if (selCount === 0) {
      this.inspectorEl.innerHTML = '';
      this.inspectorEl.classList.add('hidden');
      this.inspectorEl.classList.remove('flex');
      return;
    }
    this.inspectorEl.classList.remove('hidden');
    this.inspectorEl.classList.add('flex');
    this.inspectorEl.innerHTML = '';

    const title = document.createElement('span');
    title.className = 'aq-section-label';

    const addInlineSlider = (
      label: string,
      min: number,
      max: number,
      step: number,
      val: number,
      fmt: (v: number) => string,
      onInput: (v: number, firstMove: boolean) => void,
    ) => {
      const wrap = document.createElement('label');
      wrap.className = 'aq-ink-label flex items-center gap-1.5 font-semibold';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = String(step);
      inp.value = String(val);
      inp.className = 'aq-slider w-24';
      const read = document.createElement('span');
      read.className = 'aq-readout min-w-[44px] font-bold';
      read.textContent = fmt(val);
      let pushed = false;
      inp.addEventListener('pointerdown', () => { pushed = false; });
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        read.textContent = fmt(v);
        onInput(v, !pushed);
        pushed = true;
      });
      wrap.append(lbl, inp, read);
      this.inspectorEl.appendChild(wrap);
    };

    const addBadge = (text: string, tone: 'info' | 'warn') => {
      this.inspectorEl.appendChild(createAqBadge(text, tone));
    };

    const addClassButtons = (curr: RiverClass, onPick: (c: RiverClass) => void) => {
      const grp = document.createElement('div');
      grp.className = 'aq-seg';
      (['stream', 'river', 'main'] as RiverClass[]).forEach((cls) => {
        const b = createAqButton(cls === 'main' ? 'Main' : cls === 'river' ? 'River' : 'Stream', {
          variant: curr === cls ? 'active' : 'silver',
          size: 'xs',
          onClick: () => onPick(cls),
        });
        grp.appendChild(b);
      });
      this.inspectorEl.appendChild(grp);
    };

    // Multi-selection bulk inspector (applies Delete / Class / Width / Depth as one undo step)
    if (selCount > 1) {
      const selectedEdits = this.waterEdits.filter((e) => this.selectedEditIds.has(e.id));
      const riverEditCount = selectedEdits.filter((e) => e.type === 'river').length;
      const lakeEditCount = selectedEdits.filter((e) => e.type === 'pond' || e.type === 'fillLake').length;
      const pondCount = selectedEdits.filter((e) => e.type === 'pond').length;
      const totalRivers = this.selectedAutoRiverIds.size + riverEditCount;
      const totalLakes = this.selectedAutoLakeIds.size + lakeEditCount;

      const parts: string[] = [];
      if (totalRivers > 0) parts.push(`${totalRivers} river${totalRivers === 1 ? '' : 's'}`);
      if (totalLakes > 0) parts.push(`${totalLakes} lake${totalLakes === 1 ? '' : 's'}`);
      title.textContent = `${selCount} selected${parts.length ? ` (${parts.join(', ')})` : ''}`;
      this.inspectorEl.appendChild(title);

      if (totalRivers > 0) {
        addClassButtons('river', (cls) => this.applyBulkClass(cls));
        addInlineSlider('Width', 2, 2000, 2, 40, (v) => `${Math.round(v)}m`, (v, first) => {
          this.applyBulkWidth(v, first);
        });
      }
      if (totalRivers > 0 || pondCount > 0) {
        addInlineSlider('Depth', 0.3, 25, 0.2, 3.0, (v) => `${v.toFixed(1)}m`, (v, first) => {
          this.applyBulkDepth(v, first);
        });
      }
      if (this.selectedAutoLakeIds.size > 0 && totalRivers === 0 && pondCount === 0) {
        addInlineSlider('Depth', 0.25, 2.5, 0.05, 1.0, (v) => `${v.toFixed(2)}×`, (v, first) => {
          this.applyAutoLakeOverride({ depthScale: v }, first);
        });
      }
      const clrBtn = createAqButton('Clear', {
        variant: 'silver',
        size: 'xs',
        onClick: () => this.handleSelectionChange(new Set(), new Set(), new Set()),
      });
      this.inspectorEl.appendChild(clrBtn);
      return;
    }

    if (autoLake) {
      const ov = this.lakeOverrides[autoLake.editId] ?? {};
      const kindLabel =
        autoLake.waterKind === 'wetlandPool'
          ? 'Auto Wetland Pool'
          : autoLake.waterKind === 'pond'
            ? 'Auto Pond'
            : 'Auto Lake';
      title.textContent = `1 selected · ${kindLabel}`;
      this.inspectorEl.appendChild(title);
      addInlineSlider(
        'Level Adj',
        -8,
        8,
        0.5,
        ov.levelOffsetM ?? 0,
        (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}m`,
        (v, first) => {
          this.applyAutoLakeOverride({ levelOffsetM: v }, first);
        },
      );
      addInlineSlider(
        'Depth',
        0.25,
        2.5,
        0.05,
        ov.depthScale ?? 1.0,
        (v) => `${v.toFixed(2)}×`,
        (v, first) => {
          this.applyAutoLakeOverride({ depthScale: v }, first);
        },
      );
      addBadge(`${autoLake.levelM.toFixed(1)} m level`, 'info');
      if (this.lakeOverrides[autoLake.editId]) {
        const rst = createAqButton('Auto', {
          variant: 'silver',
          size: 'xs',
          onClick: () => {
            this.pushUndoSnapshot();
            const next = this.cloneLakeOverrides(this.lakeOverrides);
            delete next[autoLake.editId];
            this.lakeOverrides = next;
            this.requestLivePreview();
          },
        });
        this.inspectorEl.appendChild(rst);
      }
      return;
    }

    if (autoRiver) {
      const ov = this.riverOverrides[autoRiver.id] ?? {};
      const currCls: RiverClass = ov.riverClass ?? autoRiver.riverClass ?? 'river';
      const midPt = autoRiver.points[Math.floor(autoRiver.points.length * 0.5)] ?? autoRiver.points[0];
      const currW = ov.widthM ?? Math.round(midPt?.widthM ?? 20);
      const currD = ov.depthM ?? Math.round((midPt?.depthM ?? 2) * 10) / 10;

      title.textContent = '1 selected · River';
      this.inspectorEl.appendChild(title);
      addClassButtons(currCls, (cls) => this.applyBulkClass(cls));
      addInlineSlider('Width', 2, 2000, 2, currW, (v) => `${Math.round(v)}m`, (v, first) => {
        this.applyBulkWidth(v, first);
      });
      addInlineSlider('Depth', 0.3, 25, 0.2, currD, (v) => `${v.toFixed(1)}m`, (v, first) => {
        this.applyBulkDepth(v, first);
      });
      if (autoRiver.detectedWidthM) {
        addBadge(`Real width ~${autoRiver.detectedWidthM} m`, 'info');
      }
      if (this.riverOverrides[autoRiver.id]) {
        const rst = createAqButton('Auto', {
          variant: 'silver',
          size: 'xs',
          onClick: () => {
            this.pushUndoSnapshot();
            const next = this.cloneOverrides(this.riverOverrides);
            delete next[autoRiver.id];
            this.riverOverrides = next;
            this.requestLivePreview();
          },
        });
        this.inspectorEl.appendChild(rst);
      }
      return;
    }

    if (!sel) return;
    const meta = this.editMetas.find((m) => m.id === sel.id);

    if (sel.type === 'river') {
      title.textContent = 'User River';
      this.inspectorEl.appendChild(title);
      const rCls: RiverClass = sel.riverClass ?? (sel.widthM >= 130 ? 'main' : sel.widthM >= 14 ? 'river' : 'stream');
      addClassButtons(rCls, (cls) => {
        const defaultW = cls === 'stream' ? 6 : cls === 'river' ? 40 : Math.min(2000, this.sliders.mainRiverWidthM);
        this.handleUpdateEdit({ ...sel, riverClass: cls, widthM: defaultW }, true);
      });
      addInlineSlider('Width', 2, 2000, 2, sel.widthM, (v) => `${Math.round(v)}m`, (v, first) => {
        this.handleUpdateEdit({ ...sel, widthM: v }, first);
      });
      addInlineSlider('Depth', 0.3, 25, 0.2, sel.depthM, (v) => `${v.toFixed(1)}m`, (v, first) => {
        this.handleUpdateEdit({ ...sel, depthM: v }, first);
      });
      if (meta?.swappedEnds) addBadge('Ends swapped downhill', 'info');
      if (meta?.mergedWithAuto) addBadge('Merged with auto river', 'info');
      if (meta?.cutsRidge) addBadge(`⚠ Cuts through ridge (+${meta.ridgeCutM ?? 0} m)`, 'warn');
    } else if (sel.type === 'fillLake') {
      title.textContent = 'Fill Lake';
      this.inspectorEl.appendChild(title);
      const range = this.editor2d?.getReliefRange() ?? { min: 0, max: 1500 };
      const lo = Math.floor(range.min);
      const hi = Math.ceil(range.max);
      addInlineSlider('Water Level', lo, Math.max(lo + 50, hi), 1, sel.waterLevelM, (v) => `${Math.round(v)}m`, (v, first) => {
        this.handleUpdateEdit({ ...sel, waterLevelM: v }, first);
      });
      if (meta?.floodedCells !== undefined) {
        addBadge(`${meta.floodedCells} basin cells`, 'info');
      }
      if (meta?.overflowPoint) {
        addBadge('Overflow river active', 'info');
      }
    } else if (sel.type === 'ocean') {
      title.textContent = 'Ocean / Sea';
      this.inspectorEl.appendChild(title);
      const range = this.editor2d?.getReliefRange() ?? { min: -20, max: 500 };
      const lo = Math.min(-20, Math.floor(range.min - 5));
      const hi = Math.max(20, Math.ceil(Math.min(range.max, Math.max(40, sel.waterLevelM + 40))));
      addInlineSlider('Sea Level', lo, hi, 0.5, sel.waterLevelM, (v) => `${v.toFixed(1)}m`, (v, first) => {
        this.handleUpdateEdit({ ...sel, waterLevelM: v }, first);
      });
      const extLbl = document.createElement('label');
      extLbl.className = 'aq-ink-label flex cursor-pointer items-center gap-1.5 font-semibold';
      const extChk = document.createElement('input');
      extChk.type = 'checkbox';
      extChk.checked = sel.extendOuter !== false;
      extChk.className = 'aq-checkbox';
      extChk.addEventListener('change', () => {
        this.handleUpdateEdit({ ...sel, extendOuter: extChk.checked }, true);
      });
      const extTxt = document.createElement('span');
      extTxt.textContent = 'Extend to Horizon';
      extLbl.append(extChk, extTxt);
      this.inspectorEl.appendChild(extLbl);
      if (meta?.floodedCells !== undefined) {
        addBadge(`${meta.floodedCells.toLocaleString()} sea cells`, 'info');
      }
    } else if (sel.type === 'pond') {
      title.textContent = sel.mode === 'circle' ? 'Pond' : 'Lake Outline';
      this.inspectorEl.appendChild(title);
      if (sel.mode === 'circle') {
        addInlineSlider('Radius', 20, Math.round(this.mapSizeKm * 350), 5, sel.radiusM, (v) => `${Math.round(v)}m`, (v, first) => {
          this.handleUpdateEdit({ ...sel, radiusM: v }, first);
        });
      }
      addInlineSlider('Depth', 0.5, 20, 0.5, sel.depthM, (v) => `${v.toFixed(1)}m`, (v, first) => {
        this.handleUpdateEdit({ ...sel, depthM: v }, first);
      });
    }
  }

  private syncOceanStatus(): void {
    const enabled = this.sliders.autoOcean === true;
    const p = this.lastPreview;
    if (!p) {
      this.autoOceanValEl.textContent = enabled ? 'AUTO' : 'OFF';
      this.autoOceanValEl.className = enabled
        ? 'aq-readout aq-ink-accent text-[10px] font-bold'
        : 'aq-readout aq-ink-subtle text-[10px]';
      return;
    }
    const cov = p.detectedOceanCoverage ?? 0;
    const autoCov = p.autoDetectedOceanCoverage ?? 0;
    if (cov > 0.001) {
      const pct = Math.max(1, Math.round(cov * 100));
      const lv = p.detectedOceanLevelM;
      this.autoOceanValEl.textContent =
        lv !== null && lv !== undefined ? `${lv.toFixed(1)}m · ${pct}%` : `${pct}% SEA`;
      this.autoOceanValEl.className = 'aq-readout aq-ink-accent text-[10px] font-bold';
    } else if (!enabled && autoCov > 0.001) {
      this.autoOceanValEl.textContent = `OFF (${Math.round(autoCov * 100)}%)`;
      this.autoOceanValEl.className = 'aq-readout aq-ink-muted text-[10px]';
    } else {
      this.autoOceanValEl.textContent = enabled ? 'NONE' : 'OFF';
      this.autoOceanValEl.className = 'aq-readout aq-ink-subtle text-[10px]';
    }
    this.updateAccordionSummaries();
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('../terrain/mapWorker.ts', import.meta.url), { type: 'module' });
      this.worker.addEventListener('message', (ev: MessageEvent<MapWorkerResponse>) => {
        const msg = ev.data;
        if (msg.type === 'preview') {
          this.previewInFlight = false;
          this.lastPreview = msg.preview;
          this.editMetas = msg.preview.editMetas ?? [];
          const elapsedMs = Math.round(performance.now() - this.lastPreviewStartMs);
          const seaPct = Math.round((msg.preview.detectedOceanCoverage ?? 0) * 100);
          const seaTag = seaPct > 0 ? ` · sea ${seaPct}%` : '';
          this.previewTimingEl.textContent = `${msg.preview.rivers.length} rivers · ${msg.preview.lakes.length} lakes${seaTag} · ${elapsedMs}ms`;
          this.previewTimingEl.classList.remove('hidden');
          this.syncOceanStatus();
          const treeLineM = estimateTreeLineM(this.currentLat);
          const snowCfg = this.getSnowPreviewConfig();
          this.preview?.applyPreviewData(msg.preview, this.currentLat, treeLineM, snowCfg, this.currentLon);
          this.editor2d?.setBiomePreview(msg.preview, this.currentLat, treeLineM, snowCfg, this.currentLon);
          this.editor2d?.setComputedWater(msg.preview.rivers, msg.preview.lakes ?? [], this.editMetas);
          const active = document.activeElement as HTMLInputElement | null;
          const draggingInspectorSlider =
            active !== null && active.tagName === 'INPUT' && this.inspectorEl.contains(active);
          if (!draggingInspectorSlider) this.renderInspector();
          if (this.previewQueued) {
            this.previewQueued = false;
            this.sendPreviewRequest();
          }
        }
      });
    }
    return this.worker;
  }

  private requestLivePreview(): void {
    if (!this.areaReady || this.busy) return;
    if (this.previewInFlight) {
      this.previewQueued = true;
      return;
    }
    this.sendPreviewRequest();
  }

  private sendPreviewRequest(): void {
    if (!this.areaReady || !this.worker) return;
    this.lastBakedPreview = null;
    this.preview?.clearBakedTrees();
    this.previewInFlight = true;
    this.lastPreviewStartMs = performance.now();
    const req: MapWorkerRequest = {
      id: ++this.workerReqId,
      type: 'recomputePreview',
      sliders: { ...this.sliders },
      waterEdits: this.cloneEdits(this.waterEdits),
      riverOverrides: { ...this.riverOverrides },
      lakeOverrides: this.cloneLakeOverrides(this.lakeOverrides),
    };
    this.worker.postMessage(req);
  }

  private setError(msg: string | null): void {
    this.errorEl.textContent = msg ?? '';
    this.errorEl.classList.toggle('hidden', !msg);
  }

  private setProgress(active: boolean, frac = 0, text = ''): void {
    this.busy = active;
    this.loadAreaBtn.disabled = active;
    this.progressWrap.classList.toggle('hidden', !active);
    if (active) {
      this.progressBar.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
      this.progressText.textContent = text;
    }
    this.startBtn.disabled = active || !this.areaReady;
    this.saveBtn.disabled = active || !this.areaReady;
  }

  private async handlePlaceSearch(): Promise<void> {
    const query = this.searchInput.value.trim();
    if (!query) return;
    this.searchAbort?.abort();
    this.searchAbort = new AbortController();
    this.setError(null);
    this.searchResultsEl.classList.remove('hidden');
    this.searchResultsEl.innerHTML = '<div class="aq-ink-muted px-1 py-1 text-[10px] font-medium">Searching Nominatim...</div>';
    try {
      const results = await searchPlaceNominatim(query, this.searchAbort.signal);
      this.renderSearchResults(results);
    } catch (err) {
      if (this.searchAbort.signal.aborted) return;
      this.searchResultsEl.classList.add('hidden');
      this.setError(err instanceof Error ? err.message : 'Place search failed.');
    }
  }

  private renderSearchResults(results: PlaceSearchResult[]): void {
    this.searchResultsEl.innerHTML = '';
    if (results.length === 0) {
      this.searchResultsEl.innerHTML = '<div class="aq-ink-muted px-1 py-1 text-[10px] font-medium">No places found.</div>';
      return;
    }
    for (const r of results) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'aq-card aq-card-interactive w-full cursor-pointer px-2.5 py-1.5 text-left text-[11px]';
      btn.innerHTML = `<div class="aq-ink-strong truncate font-medium">${escapeHtml(r.displayName)}</div><div class="aq-readout aq-ink-muted text-[9px]">${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</div>`;
      btn.addEventListener('click', () => {
        this.coordInput.value = `${r.lat.toFixed(6)}, ${r.lon.toFixed(6)}`;
        this.searchResultsEl.classList.add('hidden');
        this.setError(null);
      });
      this.searchResultsEl.appendChild(btn);
    }
  }

  private async handleLoadArea(): Promise<void> {
    if (this.busy) return;
    const parsed = parseCoordinates(this.coordInput.value);
    if (!parsed) {
      this.setError('Invalid coordinates. Paste "lat, lon" from Google Maps.');
      return;
    }
    this.currentLat = parsed.lat;
    this.currentLon = parsed.lon;
    this.setError(null);
    this.searchResultsEl.classList.add('hidden');
    this.cancelActiveWork();
    this.areaReady = false;
    setActiveNeedleleavedShare(null);

    const ctrl = new AbortController();
    this.abortCtrl = ctrl;
    const params: MapGenerationParams = {
      lat: parsed.lat,
      lon: parsed.lon,
      mapSizeKm: this.mapSizeKm,
      ...this.sliders,
    };

    this.setProgress(true, 0.02, 'Downloading height maps (inner + 35×35km basin)...');
    try {
      const needOrchards = lookupClimateWeights(parsed.lat, parsed.lon).temperate < 0.99;
      const orchardsPromise = needOrchards
        ? fetchOrchardsForArea(parsed.lat, parsed.lon, this.mapSizeKm * 1000, ctrl.signal, 4500).catch(() => [])
        : Promise.resolve([]);
      const needlePromise = fetchSiteNeedleleavedShare(
        parsed.lat,
        parsed.lon,
        this.mapSizeKm * 1000,
        ctrl.signal,
        4500,
      ).catch(() => null);
      const [area, orchards, needleleavedShare] = await Promise.all([
        downloadSquareArea(
          parsed.lat,
          parsed.lon,
          this.mapSizeKm,
          this.zoom,
          (frac, stage) => this.setProgress(true, frac * 0.45, stage),
          ctrl.signal,
          { demZoom: this.demZoom },
        ),
        orchardsPromise,
        needlePromise,
      ]);
      if (ctrl.signal.aborted) return;
      if (needleleavedShare !== null) {
        params.needleleavedShare = needleleavedShare;
      }
      setActiveNeedleleavedShare(needleleavedShare);
      const needleOverride =
        needleleavedShare !== null && needleleavedShare >= NEEDLELEAVED_TEMPERATE_THRESHOLD;
      const orchardMask =
        !needleOverride && orchards.length > 0
          ? rasterizeOrchardsToMask(
              orchards,
              parsed.lat,
              parsed.lon,
              this.mapSizeKm * 1000,
              COLOR_TEMPLATE_SIZE,
            )
          : undefined;

      const w = this.ensureWorker();
      const id = ++this.workerReqId;
      this.lastPreviewStartMs = performance.now();
      const res = await new Promise<{
        preview: MapPreviewData;
        minElev: number;
        maxElev: number;
        coarseRelief?: CoarseReliefData;
        suggestedSeaLevel?: SuggestedSeaLevel | null;
      }>(
        (resolve, reject) => {
          const onMsg = (ev: MessageEvent<MapWorkerResponse>) => {
            const m = ev.data;
            if (m.id !== id) return;
            if (m.type === 'progress') {
              this.setProgress(true, 0.45 + m.frac * 0.55, m.stage);
            } else if (m.type === 'preview') {
              cleanup();
              resolve({
                preview: m.preview,
                minElev: m.minElev,
                maxElev: m.maxElev,
                coarseRelief: m.coarseRelief,
                suggestedSeaLevel: m.suggestedSeaLevel,
              });
            } else if (m.type === 'error') {
              cleanup();
              reject(new Error(m.error));
            }
          };
          const onErr = (ev: ErrorEvent) => {
            cleanup();
            reject(new Error(ev.message || 'Map worker error'));
          };
          const onAbort = () => {
            cleanup();
            reject(new DOMException('Aborted', 'AbortError'));
          };
          const cleanup = () => {
            w.removeEventListener('message', onMsg);
            w.removeEventListener('error', onErr);
            ctrl.signal.removeEventListener('abort', onAbort);
          };
          w.addEventListener('message', onMsg);
          w.addEventListener('error', onErr);
          ctrl.signal.addEventListener('abort', onAbort, { once: true });

          const req: MapWorkerRequest = {
            id,
            type: 'initArea',
            zoom: area.zoom,
            demZoom: area.demZoom,
            coarseZoom: area.coarseZoom,
            coarseSpanM: area.coarseSpanM,
            params,
            demTiles: area.demTiles,
            coarseDemTiles: area.coarseDemTiles,
            imageryTiles: area.imageryTiles,
            ...(orchardMask ? { orchardMask, orchardMaskSize: COLOR_TEMPLATE_SIZE } : {}),
          };
          w.postMessage(req);
        },
      );
      if (ctrl.signal.aborted) return;

      this.areaReady = true;
      this.waterEdits = [];
      this.undoStack = [];
      this.selectedEditIds = new Set();
      this.selectedAutoRiverIds = new Set();
      this.selectedAutoLakeIds = new Set();
      this.riverOverrides = {};
      this.lakeOverrides = {};
      this.editMetas = res.preview.editMetas ?? [];
      this.lastPreview = res.preview;
      this.lastBakedPreview = null;
      this.preview?.clearBakedTrees();
      if (res.coarseRelief) this.coarseRelief = res.coarseRelief;

      const elevSpan = Math.max(50, Math.round(res.maxElev - res.minElev));
      this.seaCtrl.input.max = String(Math.min(2000, Math.max(200, elevSpan)));
      // Apply minimal auto-detected sea/lake level when auto toggles are off, or reset to OFF on dry inland maps
      if (res.suggestedSeaLevel && this.sliders.autoOcean !== true) {
        const lv = res.suggestedSeaLevel.offsetM;
        const tag = res.suggestedSeaLevel.kind === 'ocean' ? 'SEA' : 'LAKE';
        this.sliders.seaLevelEnabled = true;
        this.sliders.seaLevelOffsetM = lv;
        this.seaToggle.checked = true;
        this.seaCtrl.input.disabled = false;
        this.seaCtrl.input.value = String(lv);
        this.seaCtrl.valEl.textContent = `+${Number.isInteger(lv) ? lv.toFixed(0) : lv.toFixed(1)} m · ${tag}`;
      } else if (!res.suggestedSeaLevel) {
        this.sliders.seaLevelEnabled = false;
        this.seaToggle.checked = false;
        this.seaCtrl.input.disabled = true;
        this.seaCtrl.valEl.textContent = 'OFF';
      }
      this.sizeCtrl.valEl.textContent = `${this.mapSizeKm}×${this.mapSizeKm} km`;
      this.emptyHint.classList.add('hidden');
      const treeLineM = estimateTreeLineM(this.currentLat);
      this.syncSnowControls();
      const snowCfg = this.getSnowPreviewConfig();
      this.preview?.applyPreviewData(res.preview, this.currentLat, treeLineM, snowCfg, this.currentLon);
      this.preview?.setSelectedWater(this.selectedEditIds, this.selectedAutoRiverIds, this.selectedAutoLakeIds);
      if (this.coarseRelief) this.editor2d?.setRelief(this.coarseRelief, this.mapSizeKm * 1000);
      this.editor2d?.setBiomePreview(res.preview, this.currentLat, treeLineM, snowCfg, this.currentLon);
      this.editor2d?.setState(this.waterEdits, this.selectedEditIds, this.selectedAutoRiverIds, this.selectedAutoLakeIds);
      this.editor2d?.setComputedWater(res.preview.rivers, res.preview.lakes ?? [], this.editMetas);
      this.syncOceanStatus();
      this.recalculateAtmosphere(false, false);
      this.updateAccordionSummaries();
      this.setTool('select');
      this.renderInspector();
      this.setProgress(false);

      const d = area.diagnostics;
      const cd = area.coarseDiagnostics;
      this.lastDemDiagnostics = d;
      this.lastDemZoomUsed = area.demZoom;
      this.demDiagEnabled = false;
      this.demDiagBtn.dataset.active = 'false';
      this.preview?.setDemDiagnosticsOverlay(false, d, area.demZoom, this.currentLat, this.currentLon);
      const showDemBtn =
        import.meta.env.DEV ||
        d.degraded ||
        cd.degraded ||
        d.parentFallback > 0 ||
        d.seamJumps.length > 0 ||
        cd.seamJumps.length > 0;
      this.demDiagBtn.classList.toggle('hidden', !showDemBtn);
      if (d.missing > 0 || cd.missing > 0) {
        this.setError(
          `Elevation data missing (${d.missing} fine, ${cd.missing} basin tiles unavailable); map is degraded.`,
        );
      } else if (d.generatedFallback > 0 || cd.generatedFallback > 0) {
        this.setError(
          `Elevation downloads failed (${d.generatedFallback} fine, ${cd.generatedFallback} basin fallback tiles used); terrain accuracy is degraded.`,
        );
      } else if (d.neighborReconstructed > 0 || cd.neighborReconstructed > 0) {
        this.setError(
          `Some elevation tiles failed (${d.neighborReconstructed} fine, ${cd.neighborReconstructed} basin tiles reconstructed from neighboring terrain).`,
        );
      } else if (d.seamJumps.length > 0 || cd.seamJumps.length > 0) {
        const worst = Math.max(
          ...d.seamJumps.map((s) => s.maxJumpM),
          ...cd.seamJumps.map((s) => s.maxJumpM),
        );
        this.setError(
          `Detected elevation seam discontinuity (up to ${worst.toFixed(0)} m) across neighboring tiles.`,
        );
      } else if (d.parentFallback > 0) {
        console.debug(
          `[MapGenerator] Used ${d.parentFallback} lower-zoom parent DEM tile(s) at z${d.tiles.find((t) => t.source === 'parent')?.sourceZoom ?? 'parent'}.`,
        );
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      this.setProgress(false);
      this.setError(err instanceof Error ? err.message : 'Failed to load area.');
    }
  }

  private async materializeFullInWorker(): Promise<GeneratedMapData> {
    if (!this.worker || !this.areaReady) throw new Error('Load an area first.');
    this.setProgress(true, 0.05, 'Building full 4m terrain & river channels...');
    const w = this.worker;
    const id = ++this.workerReqId;
    try {
      return await new Promise<GeneratedMapData>((resolve, reject) => {
        const onMsg = (ev: MessageEvent<MapWorkerResponse>) => {
          const m = ev.data;
          if (m.id !== id) return;
          if (m.type === 'progress') {
            this.setProgress(true, m.frac, m.stage);
          } else if (m.type === 'full') {
            cleanup();
            const fullData: GeneratedMapData = {
              ...m.data,
              ...(this.previewAtmosphere
                ? {
                    atmosphereSeed: this.atmosphereSeed,
                    initialAtmosphere: this.previewAtmosphere,
                  }
                : {}),
            };
            resolve(fullData);
          } else if (m.type === 'error') {
            cleanup();
            reject(new Error(m.error));
          }
        };
        const onErr = (ev: ErrorEvent) => {
          cleanup();
          reject(new Error(ev.message || 'Map worker error'));
        };
        const cleanup = () => {
          w.removeEventListener('message', onMsg);
          w.removeEventListener('error', onErr);
        };
        w.addEventListener('message', onMsg);
        w.addEventListener('error', onErr);
        const req: MapWorkerRequest = {
          id,
          type: 'materializeFull',
          sliders: { ...this.sliders },
          waterEdits: this.cloneEdits(this.waterEdits),
          riverOverrides: { ...this.riverOverrides },
          lakeOverrides: this.cloneLakeOverrides(this.lakeOverrides),
        };
        w.postMessage(req);
      });
    } finally {
      this.setProgress(false);
    }
  }

  private syncPreviewBakedTrees(data: GeneratedMapData): void {
    if (data.bakedTrees && data.bakedTrees.totalTrees > 0) {
      this.lastBakedPreview = {
        bakedTrees: data.bakedTrees,
        heights: data.heights,
        gridSize: data.gridSize,
        sizeM: data.sizeM,
        removedTreeIds: data.removedTreeIds,
      };
      this.preview?.setBakedTrees(
        data.bakedTrees,
        data.heights,
        data.gridSize,
        data.sizeM,
        data.removedTreeIds,
      );
    } else {
      this.lastBakedPreview = null;
      this.preview?.clearBakedTrees();
    }
  }

  private async handleGenerateAndStart(): Promise<void> {
    if (!this.areaReady || this.busy) return;
    try {
      const data = await this.materializeFullInWorker();
      this.syncPreviewBakedTrees(data);
      this.cb.onStartGame(data);
    } catch (err) {
      this.setError(err instanceof Error ? err.message : 'Failed to generate world.');
    }
  }

  private openSaveModal(): void {
    if (!this.areaReady || this.busy) return;
    this.saveNameInput.value = `Map ${this.currentLat.toFixed(3)}, ${this.currentLon.toFixed(3)}`;
    this.saveMsgEl.classList.add('hidden');
    this.saveModal.classList.remove('hidden');
    this.saveNameInput.focus();
    this.saveNameInput.select();
  }

  private async confirmSave(): Promise<void> {
    if (!this.areaReady || this.busy) return;
    const name = this.saveNameInput.value.trim() || `Map ${this.currentLat.toFixed(3)}, ${this.currentLon.toFixed(3)}`;
    this.saveMsgEl.className = 'aq-ink-muted text-[11px] font-medium';
    this.saveMsgEl.textContent = 'Generating & saving to IndexedDB...';
    this.saveMsgEl.classList.remove('hidden');
    try {
      const data = await this.materializeFullInWorker();
      this.syncPreviewBakedTrees(data);
      await saveMapToDb(name, data);
      this.saveMsgEl.className = 'aq-ink-ok text-[11px] font-semibold';
      this.saveMsgEl.textContent = `Saved "${name}".`;
      window.setTimeout(() => this.saveModal.classList.add('hidden'), 650);
    } catch (err) {
      this.saveMsgEl.className = 'aq-ink-err text-[11px] font-semibold';
      this.saveMsgEl.textContent = err instanceof Error ? err.message : 'Failed to save map.';
    }
  }

  private cancelActiveWork(): void {
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.searchAbort?.abort();
    this.searchAbort = null;
    this.previewQueued = false;
    this.setProgress(false);
  }

  private getSnowPreviewConfig(): { enabled: boolean; baseSnowLineM: number; seed: number } {
    const treeLineM = estimateTreeLineM(this.currentLat);
    const resolved = resolveMapSnowConfig(this.sliders, this.currentLat, treeLineM);
    const seed = computeBiomeSeed(this.currentLat, this.currentLon);
    return { enabled: resolved.enabled, baseSnowLineM: resolved.baseSnowLineM, seed };
  }

  private syncSnowControls(): void {
    const mode = this.sliders.snowMode;
    for (const [m, b] of this.snowModeButtons) {
      const active = m === mode;
      setAqButtonVariant(b, active ? 'active' : 'silver');
    }
    const cfg = this.getSnowPreviewConfig();
    this.snowCtrl.input.disabled = mode !== 'custom';
    if (mode === 'off') {
      this.snowCtrl.valEl.textContent = 'OFF';
    } else if (mode === 'auto') {
      this.snowCtrl.valEl.textContent = `AUTO ${Math.round(cfg.baseSnowLineM)} m`;
      this.snowCtrl.input.value = String(Math.round(Math.min(4500, Math.max(0, cfg.baseSnowLineM))));
    } else {
      this.snowCtrl.valEl.textContent = `${Math.round(this.sliders.snowLineM)} m`;
    }
    this.updateAccordionSummaries();
  }

  private refreshSnowPreview(): void {
    if (!this.areaReady) return;
    const cfg = this.getSnowPreviewConfig();
    this.preview?.setSnowConfig(cfg);
    this.editor2d?.setSnowConfig(cfg);
  }

  private getCurrentDayOfYear(): number {
    const now = new Date();
    const start = new Date(now.getFullYear(), 0, 0);
    return Math.max(1, Math.min(365, Math.floor((now.getTime() - start.getTime()) / 86_400_000)));
  }

  private toggleCloudPreview(): void {
    this.setCloudPreviewEnabled(!this.cloudPreviewEnabled);
  }

  private setCloudPreviewEnabled(enabled: boolean): void {
    this.cloudPreviewEnabled = enabled;
    if (this.cloudPreviewChk) this.cloudPreviewChk.checked = enabled;
    setAqButtonVariant(this.cloudPreviewBtn, enabled ? 'seafoam' : 'silver');
    if (enabled && this.areaReady && !this.previewAtmosphere) {
      this.recalculateAtmosphere(false, false);
      return;
    }
    this.preview?.setCloudPreview(enabled, this.previewAtmosphere);
    this.updateAccordionSummaries();
  }

  private recalculateAtmosphere(newSeed: boolean, autoEnablePreview: boolean): void {
    if (!this.areaReady || !this.lastPreview) return;
    if (newSeed) {
      this.atmosphereSeed = ((Math.random() * 0xffffffff) ^ Date.now()) >>> 0;
      if (this.atmosphereSeed === 0) this.atmosphereSeed = 4111;
    }
    const climate = dominantClimateKind(estimateClimateWeights(this.currentLat, this.currentLon, 0.25));
    const snowCfg = this.getSnowPreviewConfig();
    const meanElevM = (this.lastPreview.minElev + this.lastPreview.maxElev) * 0.5;
    const sim = new AtmosphereSimulation(this.atmosphereSeed);
    this.previewAtmosphere = sim.initializeAndPreSimulate({
      seed: this.atmosphereSeed,
      climate,
      latDeg: this.currentLat,
      lonDeg: this.currentLon,
      meanElevM,
      minElevM: this.lastPreview.minElev,
      maxElevM: this.lastPreview.maxElev,
      dayOfYear: this.getCurrentDayOfYear(),
      startHour: CONFIG.DEFAULT_START_HOUR,
      snowEnabled: snowCfg.enabled,
      baseSnowLineM: snowCfg.baseSnowLineM,
    });

    this.cloudPreviewBtn.disabled = false;
    this.cloudPreviewChk.disabled = false;
    this.recalcWeatherOverlayBtn.disabled = false;
    this.recalcWeatherPanelBtn.disabled = false;

    if (autoEnablePreview && !this.cloudPreviewEnabled) {
      this.cloudPreviewEnabled = true;
      this.cloudPreviewChk.checked = true;
      setAqButtonVariant(this.cloudPreviewBtn, 'seafoam');
    }
    this.renderWeatherSummary();
    this.preview?.setCloudPreview(this.cloudPreviewEnabled, this.previewAtmosphere);
    this.updateAccordionSummaries();
  }

  private renderWeatherSummary(): void {
    const a = this.previewAtmosphere;
    if (!a) {
      this.weatherSummaryEl.textContent = 'Load an area to calculate initial weather and clouds.';
      return;
    }
    const trendArrow = a.pressureTrend === 'rising' ? '↑' : a.pressureTrend === 'falling' ? '↓' : '→';
    const visKm = (a.visibilityM / 1000).toFixed(a.visibilityM < 3000 ? 1 : 0);
    const activeLayers: string[] = [];
    if (a.layers.stratus > 0.12) activeLayers.push(`St ${Math.round(a.layers.stratus * 100)}%`);
    if (a.layers.stratocumulus > 0.12) activeLayers.push(`Sc ${Math.round(a.layers.stratocumulus * 100)}%`);
    if (a.layers.cumulus > 0.12) activeLayers.push(`Cu ${Math.round(a.layers.cumulus * 100)}%`);
    if (a.layers.altocumulus > 0.12) activeLayers.push(`Ac ${Math.round(a.layers.altocumulus * 100)}%`);
    if (a.layers.cirrus > 0.12) activeLayers.push(`Ci ${Math.round(a.layers.cirrus * 100)}%`);
    if (a.layers.nimbostratus > 0.12) activeLayers.push(`Ns ${Math.round(a.layers.nimbostratus * 100)}%`);
    if (a.layers.cumulonimbus > 0.12) activeLayers.push(`Cb ${Math.round(a.layers.cumulonimbus * 100)}%`);

    this.weatherSummaryEl.innerHTML = '';
    const addRow = (k: string, v: string, highlight = false) => {
      const row = document.createElement('div');
      row.className = 'flex items-center justify-between gap-2';
      const kl = document.createElement('span');
      kl.className = 'aq-ink-muted';
      kl.textContent = k;
      const vl = document.createElement('span');
      vl.className = highlight ? 'aq-readout font-bold' : 'aq-ink-strong font-semibold text-right';
      vl.textContent = v;
      row.append(kl, vl);
      this.weatherSummaryEl.appendChild(row);
    };
    addRow('Conditions', a.regimeLabel, true);
    addRow('Front', a.frontLabel);
    addRow('Temp', `${a.temperatureC.toFixed(1)}°C (base ${a.cloudBaseTempC.toFixed(0)}°C)`);
    addRow('Humidity', `${Math.round(a.humidity * 100)}%`);
    addRow('Pressure', `${Math.round(a.pressureHpa)} hPa ${trendArrow}`);
    addRow('Wind', `${a.winds.surface.speedMps.toFixed(1)} m/s ${formatCompassBearing(a.winds.surface.bearingDeg)}`);
    addRow('Cover / Vis', `${Math.round(a.cloudCoverage * 100)}% · ${visKm} km`);
    if (a.mistFactor > 0.08) addRow('Mist', `${Math.round(a.mistFactor * 100)}%`);
    addRow('Layers', activeLayers.length > 0 ? activeLayers.join(' · ') : 'Clear');
  }

  /**
   * Populates the generator with a selection coming from the Earth Region Selector.
   * Preserves all existing generator sliders, settings, and manual 1–15 km control.
   */
  openWithSelection(selection: RegionSelection, autoLoad = true): void {
    const nextSize = Math.min(MAX_MAP_SIZE_KM, Math.max(MIN_MAP_SIZE_KM, Math.round(selection.mapSizeKm)));
    const sameCoords =
      Math.abs(this.currentLat - selection.lat) < 1e-6 &&
      Math.abs(this.currentLon - selection.lon) < 1e-6;
    const sameSize = this.mapSizeKm === nextSize;

    this.currentLat = selection.lat;
    this.currentLon = selection.lon;
    this.mapSizeKm = nextSize;
    this.coordInput.value = `${selection.lat.toFixed(6)}, ${selection.lon.toFixed(6)}`;
    this.sizeCtrl.input.value = String(nextSize);
    this.sizeCtrl.valEl.textContent = `${nextSize}×${nextSize} km`;
    this.searchResultsEl.classList.add('hidden');
    this.setError(null);
    this.syncSnowControls();

    if (autoLoad && (!this.areaReady || !sameCoords || !sameSize)) {
      this.busy = false;
      void this.handleLoadArea();
    }
  }

  show(): void {
    this.el.classList.remove('hidden');
    const treeLineM = estimateTreeLineM(this.currentLat);
    const snowCfg = this.getSnowPreviewConfig();
    this.syncSnowControls();
    if (!this.preview) {
      this.preview = new Preview3D(this.previewHost);
      if (this.lastPreview) this.preview.applyPreviewData(this.lastPreview, this.currentLat, treeLineM, snowCfg, this.currentLon);
      else if (this.areaReady) this.requestLivePreview();
      if (this.lastBakedPreview) {
        this.preview.setBakedTrees(
          this.lastBakedPreview.bakedTrees,
          this.lastBakedPreview.heights,
          this.lastBakedPreview.gridSize,
          this.lastBakedPreview.sizeM,
          this.lastBakedPreview.removedTreeIds,
        );
      }
      this.preview.setViewMode(this.viewMode, this.currentLat, treeLineM, this.currentLon);
      this.preview.setCloudPreview(this.cloudPreviewEnabled, this.previewAtmosphere);
    }
    if (!this.editor2d) {
      this.editor2d = new MapEditor2D(this.editor2dHost, {
        onAddEdit: (edit) => this.handleAddEdit(edit),
        onUpdateEdit: (edit, pushUndo) => this.handleUpdateEdit(edit, pushUndo),
        onSelectionChange: (editIds, autoRiverIds, autoLakeIds) => this.handleSelectionChange(editIds, autoRiverIds, autoLakeIds),
        onDraftChange: ({ count }) => {
          this.draftCount = count;
          this.updateToolButtons();
        },
      });
      this.editor2d.setTool(this.activeTool);
      this.editor2d.setViewMode(this.viewMode);
      if (this.coarseRelief) this.editor2d.setRelief(this.coarseRelief, this.mapSizeKm * 1000);
      this.editor2d.setState(this.waterEdits, this.selectedEditIds, this.selectedAutoRiverIds, this.selectedAutoLakeIds);
      this.preview?.setSelectedWater(this.selectedEditIds, this.selectedAutoRiverIds, this.selectedAutoLakeIds);
      if (this.lastPreview) {
        this.editor2d.setBiomePreview(this.lastPreview, this.currentLat, treeLineM, snowCfg, this.currentLon);
        this.editor2d.setComputedWater(this.lastPreview.rivers, this.lastPreview.lakes ?? [], this.editMetas);
      }
    }
  }

  hide(): void {
    this.cancelActiveWork();
    for (const p of this.disposablePopups) p.close();
    this.searchResultsEl.classList.add('hidden');
    this.saveModal.classList.add('hidden');
    this.el.classList.add('hidden');
    this.preview?.dispose();
    this.preview = null;
    this.editor2d?.dispose();
    this.editor2d = null;
  }

  /** Terminates the generator background worker to reclaim memory during gameplay or after quitting. */
  releaseWorker(): void {
    this.cancelActiveWork();
    this.worker?.terminate();
    this.worker = null;
    this.previewInFlight = false;
    this.previewQueued = false;
    this.areaReady = false;
    this.lastBakedPreview = null;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    document.removeEventListener('pointerdown', this.onDocPointerDownBound);
    for (const p of this.disposablePopups) p.dispose();
    this.hide();
    this.releaseWorker();
    this.el.remove();
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
