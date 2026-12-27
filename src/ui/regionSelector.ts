/**
 * Unified Aqua Retro-Futurism Earth Region Selector screen.
 * ONE continuous mode: smoothly zooms from full-planet orbit (18,500 km) straight down
 * to tiny lakes, ponds, and mountain ridges (220 m) with ZERO mode switching or transitions.
 *
 * WebGL lifecycle:
 * - Owns ONE shared THREE.WebGLRenderer.
 * - Created lazily on show(), cleanly disposed on hide() (zero idle WebGL context).
 * - Preserves selection, camera state, search results, and cached tiles across Back navigation.
 */

import * as THREE from 'three';
import { parseCoordinates } from '../core/geo';
import {
  searchPlaceNominatim,
  type PlaceSearchResult,
} from '../data/nominatim';
import {
  clampSelectionCenterForMapSize,
  RECOMMENDED_MAX_LAT,
  type MapSizeChoice,
  type RegionSelection,
} from '../globe/globeGeo';
import { GlobeTileProvider, WATER_ATTRIBUTION } from '../globe/tileProvider';
import { formatAltitude } from '../globe/unifiedEarthMath';
import { UnifiedGlobeRenderer, type UnifiedCameraState } from '../globe/unifiedGlobeRenderer';
import { createAqBadge, createAqButton, setAqButtonVariant } from './aquaKit';
import { createAqIcon } from './icons';
import { createAqInfoTooltip, type AqInfoTooltipHandle } from './infoTooltip';

export interface RegionSelectorCallbacks {
  onNext: (selection: RegionSelection) => void;
  onBack: () => void;
}

const DEFAULT_ALTITUDE_M = 15_500_000;

function formatLatLon(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}° ${ns}, ${Math.abs(lon).toFixed(4)}° ${ew}`;
}

function detectSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export class RegionSelectorScreen {
  private readonly el: HTMLElement;
  private readonly canvasHost: HTMLElement;
  private readonly cb: RegionSelectorCallbacks;
  private readonly tiles: GlobeTileProvider;
  private readonly isSoftwareGl: boolean;

  // Persistent selection & camera state (kept across hide()/show())
  private selLat: number;
  private selLon: number;
  private mapSizeKm: MapSizeChoice = 7;
  private displayName: string | undefined;
  private centerElevM: number | null = null;
  private camState: UnifiedCameraState;

  // Active GPU objects (created on show(), disposed on hide())
  private renderer: THREE.WebGLRenderer | null = null;
  private globe: UnifiedGlobeRenderer | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeRaf: number | null = null;
  private rafId = 0;
  private prevMs = 0;
  private visible = false;
  private lastW = 0;
  private lastH = 0;
  private lastDpr = 0;

  // Search state
  private searchAbort: AbortController | null = null;
  private searchDebounceTimer: number | null = null;
  private searchCache = new Map<string, PlaceSearchResult[]>();
  private readonly _onDocPointerDown: (e: PointerEvent) => void;

  // DOM references
  private readonly searchInput: HTMLInputElement;
  private readonly searchBtn: HTMLButtonElement;
  private readonly resultsWrap: HTMLElement;
  private readonly resultsList: HTMLElement;
  private readonly searchErrorEl: HTMLElement;
  private readonly statusChip: HTMLElement;
  private readonly altChip: HTMLElement;
  private readonly northLabel: HTMLElement;
  private readonly selNameEl: HTMLElement;
  private readonly selCoordEl: HTMLElement;
  private readonly selElevEl: HTMLElement;
  private readonly highLatBadge: HTMLSpanElement;
  private readonly size7Btn: HTMLButtonElement;
  private readonly size15Btn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly helpTip: AqInfoTooltipHandle;

  private readonly _onKeyDown: (e: KeyboardEvent) => void;

  constructor(
    parent: HTMLElement,
    defaultLat: number,
    defaultLon: number,
    cb: RegionSelectorCallbacks,
  ) {
    this.cb = cb;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.selLat = defaultLat;
    this.selLon = defaultLon;
    this.camState = {
      lat: defaultLat,
      lon: defaultLon,
      altitudeM: DEFAULT_ALTITUDE_M,
      pitch: 0.003,
      yaw: 0,
    };
    this.tiles = new GlobeTileProvider({ psxStyleStrength: 0.35, useIdb: true });

    this.el = document.createElement('div');
    this.el.className = 'hidden fixed inset-0 z-30 flex h-[100dvh] w-full flex-col overflow-hidden bg-[var(--aq-viewport-bg)] select-none';
    this.el.setAttribute('aria-label', 'Earth Region Selector');

    // Full-bleed 3D canvas host (single unified WebGL context)
    this.canvasHost = document.createElement('div');
    this.canvasHost.className = 'absolute inset-0 h-full w-full overflow-hidden';
    this.el.appendChild(this.canvasHost);

    // Subtle North indicator when zoomed toward terrain scale
    this.northLabel = document.createElement('div');
    this.northLabel.textContent = 'N ▲';
    this.northLabel.className = 'hidden aq-hud-chip pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-1/2 px-1.5 py-0.5 text-[10px] font-bold tracking-wider';
    this.el.appendChild(this.northLabel);

    // Top translucent Aqua glass instrumentation bar (one row: Menu, title, search)
    const topWrap = document.createElement('div');
    topWrap.className = 'pointer-events-none relative z-20 flex flex-col items-stretch gap-1.5 p-2 sm:p-2.5';

    const topBar = document.createElement('div');
    topBar.className = 'aq-bar pointer-events-auto flex flex-nowrap items-center justify-between gap-2 px-2 py-1.5 sm:px-2.5';

    // Left: Back + title
    const leftGroup = document.createElement('div');
    leftGroup.className = 'flex shrink-0 items-center gap-2';

    const backBtn = createAqButton('Menu', {
      variant: 'silver',
      size: 'sm',
      icon: 'arrowLeft',
      title: 'Return to Main Menu',
      onClick: () => this.cb.onBack(),
    });

    const titleWrap = document.createElement('div');
    titleWrap.className = 'hidden items-center gap-1.5 sm:flex';
    titleWrap.appendChild(createAqIcon('globe', 14, 'aq-ink-accent'));
    const titleEl = document.createElement('span');
    titleEl.className = 'aq-ink-strong whitespace-nowrap text-[12px] font-bold tracking-[0.02em]';
    titleEl.textContent = 'Region Selector';
    titleWrap.appendChild(titleEl);

    leftGroup.append(backBtn, titleWrap);

    // Right/fill: Explicit place / coordinate search
    const searchForm = document.createElement('form');
    searchForm.className = 'flex min-w-0 flex-1 items-center justify-end gap-1.5 sm:max-w-[460px]';
    searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleSearch();
    });

    this.searchInput = document.createElement('input');
    this.searchInput.type = 'text';
    this.searchInput.autocomplete = 'off';
    this.searchInput.placeholder = 'Search place (e.g. Lake Garda) or paste lat, lon…';
    this.searchInput.className = 'aq-input min-w-0 flex-1 px-2.5 py-1 text-[11px]';
    this.searchInput.setAttribute('aria-label', 'Search geographical location or coordinates');
    this.searchInput.addEventListener('input', () => this.handleSearchInput());
    this.searchInput.addEventListener('focus', () => {
      if (this.resultsList.childElementCount > 0 && this.searchInput.value.trim().length >= 2) {
        this.resultsWrap.classList.remove('hidden');
      }
    });

    this.searchBtn = createAqButton('Search', {
      variant: 'aqua',
      size: 'sm',
      icon: 'search',
      extraClass: 'shrink-0',
    });
    this.searchBtn.type = 'submit';
    searchForm.append(this.searchInput, this.searchBtn);

    topBar.append(leftGroup, searchForm);
    topWrap.appendChild(topBar);

    // Search results / inline error dropdown
    const dropdownAnchor = document.createElement('div');
    dropdownAnchor.className = 'flex justify-end';

    this.resultsWrap = document.createElement('div');
    this.resultsWrap.className = 'hidden aq-window-compact pointer-events-auto flex w-full max-w-[460px] flex-col overflow-hidden';

    const resHeader = document.createElement('div');
    resHeader.className = 'flex items-center justify-between border-b border-[var(--aq-divider)] px-2.5 py-1.5';
    const resTitle = document.createElement('span');
    resTitle.className = 'aq-ink-muted text-[10px] font-semibold uppercase tracking-wider';
    resTitle.textContent = 'Search Results';
    const closeResBtn = document.createElement('button');
    closeResBtn.type = 'button';
    closeResBtn.className = 'aq-win-close';
    closeResBtn.setAttribute('aria-label', 'Close search results');
    closeResBtn.appendChild(createAqIcon('close', 10));
    closeResBtn.addEventListener('click', () => this.hideResults());
    resHeader.append(resTitle, closeResBtn);

    this.resultsList = document.createElement('div');
    this.resultsList.className = 'aq-scroll flex max-h-[220px] flex-col gap-1 overflow-x-hidden overflow-y-auto p-1.5';

    this.searchErrorEl = document.createElement('div');
    this.searchErrorEl.className = 'hidden px-2.5 py-2 text-[11px] aq-ink-muted';

    this.resultsWrap.append(resHeader, this.resultsList, this.searchErrorEl);
    dropdownAnchor.appendChild(this.resultsWrap);
    topWrap.appendChild(dropdownAnchor);

    // Mid-viewport floating status, altitude, camera shortcuts, attribution & '?' help button
    const midLayer = document.createElement('div');
    midLayer.className = 'pointer-events-none relative z-10 flex min-h-0 flex-1 flex-col justify-between px-2 pb-1 sm:px-2.5';

    const midTop = document.createElement('div');
    midTop.className = 'flex items-start justify-between gap-2';

    this.statusChip = document.createElement('div');
    this.statusChip.className = 'aq-hud-chip hidden px-2.5 py-1 text-[10px] font-medium';

    const rightRail = document.createElement('div');
    rightRail.className = 'flex flex-col items-end gap-1.5';

    this.altChip = document.createElement('div');
    this.altChip.className = 'aq-hud-chip aq-readout px-2 py-0.5 text-[10px] font-medium';
    this.altChip.textContent = `Alt ${formatAltitude(this.camState.altitudeM)}`;

    // Floating camera angle button group at edge of globe
    const camGroup = document.createElement('div');
    camGroup.className = 'aq-bar pointer-events-auto flex flex-col gap-1 p-1';
    const overheadBtn = createAqButton('Overhead', {
      variant: 'silver',
      size: 'xs',
      icon: 'fit',
      extraClass: 'w-full justify-start',
      title: 'Frame selected area straight down (North up)',
      onClick: () => this.globe?.resetOverhead(),
    });
    const tiltBtn = createAqButton('3D Tilt', {
      variant: 'silver',
      size: 'xs',
      icon: 'compass',
      extraClass: 'w-full justify-start',
      title: 'Zoom & tilt onto the selected mountains and lakes',
      onClick: () => this.globe?.resetTilt3D(),
    });
    camGroup.append(overheadBtn, tiltBtn);

    rightRail.append(this.altChip, camGroup);
    midTop.append(this.statusChip, rightRail);

    const midBottom = document.createElement('div');
    midBottom.className = 'flex items-end justify-between gap-2';

    const attribEl = document.createElement('div');
    attribEl.className = 'aq-hud-chip max-w-[calc(100%-36px)] truncate px-2 py-0.5 text-[9px] leading-tight opacity-90';
    attribEl.textContent = `Elevation: AWS Terrarium DEM · ${WATER_ATTRIBUTION}`;

    this.helpTip = createAqInfoTooltip({
      kind: 'help',
      overlayChip: true,
      placement: 'top-end',
      title: 'Globe Controls',
      ariaLabel: 'Show globe controls',
      extraClass: 'pointer-events-auto shrink-0',
      lines: [
        ['Drag', 'Move globe'],
        ['Scroll', 'Zoom (planet to pond)'],
        ['Right / Shift-drag', 'Tilt & orbit'],
        ['Click', 'Place selection pin'],
      ],
    });

    midBottom.append(attribEl, this.helpTip.button);
    midLayer.append(midTop, midBottom);

    // Bottom translucent Aqua dock (selection summary left + 7×7 | 15×15 & Next right)
    const bottomWrap = document.createElement('div');
    bottomWrap.className = 'pointer-events-none relative z-20 p-2 pt-1 sm:p-2.5 sm:pt-1.5';

    const dock = document.createElement('div');
    dock.className = 'aq-bar pointer-events-auto flex flex-wrap items-center justify-between gap-2.5 px-3 py-2';

    // Selected location readout
    const selInfo = document.createElement('div');
    selInfo.className = 'flex min-w-[180px] flex-1 flex-col gap-0.5';

    const nameRow = document.createElement('div');
    nameRow.className = 'flex min-w-0 items-center gap-2';
    this.selNameEl = document.createElement('span');
    this.selNameEl.className = 'aq-ink-strong truncate text-[12px] font-bold';
    this.highLatBadge = createAqBadge('High latitude', 'warn');
    this.highLatBadge.classList.add('hidden');
    this.highLatBadge.title = 'Extreme latitudes show stronger Web Mercator distortion.';
    nameRow.append(this.selNameEl, this.highLatBadge);

    const coordRow = document.createElement('div');
    coordRow.className = 'flex flex-wrap items-center gap-x-2.5 gap-y-0.5';
    this.selCoordEl = document.createElement('span');
    this.selCoordEl.className = 'aq-readout aq-ink-accent text-[11px] font-medium';
    this.selElevEl = document.createElement('span');
    this.selElevEl.className = 'aq-readout aq-ink-muted text-[10px]';
    coordRow.append(this.selCoordEl, this.selElevEl);
    selInfo.append(nameRow, coordRow);

    // Right side: 7×7 / 15×15 switch + Next button
    const dockActions = document.createElement('div');
    dockActions.className = 'flex shrink-0 items-center gap-2.5';

    const seg = document.createElement('div');
    seg.className = 'aq-seg';
    seg.setAttribute('aria-label', 'Map Size');
    this.size7Btn = createAqButton('7×7 km', {
      variant: 'active',
      size: 'sm',
      title: '49 km² playable map area',
      onClick: () => this.setMapSize(7),
    });
    this.size15Btn = createAqButton('15×15 km', {
      variant: 'silver',
      size: 'sm',
      title: '225 km² playable map area',
      onClick: () => this.setMapSize(15),
    });
    seg.append(this.size7Btn, this.size15Btn);

    // Forward action button
    this.nextBtn = createAqButton('Next', {
      variant: 'aqua',
      size: 'md',
      icon: 'play',
      extraClass: 'shrink-0 px-4',
      title: 'Open World Generator with the selected location and map size',
      onClick: () => this.handleNext(),
    });

    dockActions.append(seg, this.nextBtn);
    dock.append(selInfo, dockActions);
    bottomWrap.appendChild(dock);

    this.el.append(topWrap, midLayer, bottomWrap);
    parent.appendChild(this.el);

    this._onKeyDown = (e) => {
      if (!this.visible) return;
      if (e.key === 'Escape' && !this.resultsWrap.classList.contains('hidden')) {
        this.hideResults();
      }
    };
    window.addEventListener('keydown', this._onKeyDown);

    this._onDocPointerDown = (e) => {
      if (!this.visible || this.resultsWrap.classList.contains('hidden')) return;
      const target = e.target as Node | null;
      if (target && (searchForm.contains(target) || this.resultsWrap.contains(target))) return;
      this.hideResults();
    };
    document.addEventListener('pointerdown', this._onDocPointerDown);

    this.updateSelectionUi();
    this.updateMapSizeUi();
  }

  private createRendererAndView(): void {
    if (this.renderer) return;
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = 'block h-full w-full cursor-grab active:cursor-grabbing touch-none';
    this.canvasHost.appendChild(this.renderer.domElement);

    this.globe = new UnifiedGlobeRenderer(this.renderer, this.tiles, {
      onSelect: (lat, lon, elevM) => {
        const clamped = clampSelectionCenterForMapSize(lat, lon, this.mapSizeKm);
        this.selLat = clamped.lat;
        this.selLon = clamped.lon;
        this.centerElevM = elevM;
        this.displayName = undefined;
        this.updateSelectionUi();
      },
      onElevationUpdate: (elevM) => {
        this.centerElevM = elevM;
        this.updateSelectionUi();
      },
      onCameraChange: (state) => {
        this.camState = state;
      },
      onStatusChange: ({ pending, maxZoom, altitudeM }) => {
        this.altChip.textContent = `Alt ${formatAltitude(altitudeM)} · z${maxZoom}`;
        if (pending > 0) {
          this.statusChip.textContent = `Refining Earth z${maxZoom} · ${pending} left`;
          this.statusChip.classList.remove('hidden');
        } else {
          this.statusChip.classList.add('hidden');
        }
      },
      onNorthMarker: (sx, sy, vis) => {
        if (!vis) {
          this.northLabel.classList.add('hidden');
          return;
        }
        this.northLabel.classList.remove('hidden');
        this.northLabel.style.left = `${sx}px`;
        this.northLabel.style.top = `${sy}px`;
      },
    });
    this.globe.setState(this.camState);
    this.globe.setSelection(this.selLat, this.selLon, this.mapSizeKm);

    this.resizeObserver = new ResizeObserver(() => this.scheduleResize());
    this.resizeObserver.observe(this.canvasHost);
    this.lastW = 0;
    this.lastH = 0;
    this.lastDpr = 0;
    this.resize();
    this.globe.setActive(true);
  }

  private setMapSize(size: MapSizeChoice): void {
    if (this.mapSizeKm === size) return;
    this.mapSizeKm = size;
    const clamped = clampSelectionCenterForMapSize(this.selLat, this.selLon, size);
    this.selLat = clamped.lat;
    this.selLon = clamped.lon;
    this.updateMapSizeUi();
    this.updateSelectionUi();
    this.globe?.setSelection(this.selLat, this.selLon, size);
  }

  private updateMapSizeUi(): void {
    setAqButtonVariant(this.size7Btn, this.mapSizeKm === 7 ? 'active' : 'silver');
    setAqButtonVariant(this.size15Btn, this.mapSizeKm === 15 ? 'active' : 'silver');
  }

  private updateSelectionUi(): void {
    const areaKm2 = this.mapSizeKm * this.mapSizeKm;
    this.selNameEl.textContent = this.displayName ?? `Selected Area (${areaKm2} km²)`;
    this.selCoordEl.textContent = formatLatLon(this.selLat, this.selLon);
    this.highLatBadge.classList.toggle('hidden', Math.abs(this.selLat) <= RECOMMENDED_MAX_LAT);
    if (this.centerElevM !== null) {
      this.selElevEl.textContent = `Elev ≈ ${Math.round(this.centerElevM)} m · ${this.mapSizeKm}×${this.mapSizeKm} km (${areaKm2} km²)`;
    } else {
      this.selElevEl.textContent = `${this.mapSizeKm}×${this.mapSizeKm} km (${areaKm2} km²)`;
    }
  }

  private clearSearchDebounce(): void {
    if (this.searchDebounceTimer !== null) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
  }

  private handleSearchInput(): void {
    this.clearSearchDebounce();
    const query = this.searchInput.value.trim();
    if (!query) {
      this.searchAbort?.abort();
      this.searchAbort = null;
      this.searchBtn.disabled = false;
      this.hideResults();
      return;
    }

    const parsed = parseCoordinates(query);
    if (parsed) {
      this.searchAbort?.abort();
      this.searchAbort = null;
      this.searchBtn.disabled = false;
      const label = `${parsed.lat.toFixed(4)}, ${parsed.lon.toFixed(4)}`;
      this.renderSearchResults([{ displayName: label, lat: parsed.lat, lon: parsed.lon }], null);
      return;
    }

    if (query.length < 2) {
      this.searchAbort?.abort();
      this.searchAbort = null;
      this.searchBtn.disabled = false;
      this.hideResults();
      return;
    }

    const cached = this.searchCache.get(query.toLowerCase());
    if (cached) {
      this.searchAbort?.abort();
      this.searchAbort = null;
      this.searchBtn.disabled = false;
      this.renderSearchResults(cached, cached.length === 0 ? 'No matching places found.' : null);
      return;
    }

    this.searchDebounceTimer = window.setTimeout(() => {
      this.searchDebounceTimer = null;
      void this.handleSearch(true);
    }, 350);
  }

  private async handleSearch(isLive = false): Promise<void> {
    this.clearSearchDebounce();
    const query = this.searchInput.value.trim();
    if (!query) return;

    const parsed = parseCoordinates(query);
    if (parsed) {
      this.hideResults();
      this.applySelectedPlace(parsed.lat, parsed.lon, `${parsed.lat.toFixed(4)}, ${parsed.lon.toFixed(4)}`);
      return;
    }

    const normKey = query.toLowerCase();
    const cached = this.searchCache.get(normKey);
    if (cached) {
      this.renderSearchResults(cached, cached.length === 0 ? 'No matching places found.' : null);
      return;
    }

    this.searchAbort?.abort();
    const ctrl = new AbortController();
    this.searchAbort = ctrl;
    if (!isLive) {
      this.searchBtn.disabled = true;
    }
    this.renderSearchResults(
      [],
      isLive ? 'Searching suggestions…' : 'Searching places…',
    );

    try {
      const results = await searchPlaceNominatim(query, ctrl.signal);
      if (ctrl.signal.aborted) return;
      this.searchCache.set(normKey, results);
      if (this.searchCache.size > 32) {
        const oldest = this.searchCache.keys().next().value;
        if (oldest !== undefined) this.searchCache.delete(oldest);
      }
      this.renderSearchResults(results, results.length === 0 ? 'No matching places found.' : null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.renderSearchResults([], 'Search failed. Check your connection or paste "lat, lon".');
    } finally {
      if (this.searchAbort === ctrl) {
        this.searchBtn.disabled = false;
      }
    }
  }

  private renderSearchResults(results: PlaceSearchResult[], message: string | null): void {
    this.resultsList.innerHTML = '';
    this.resultsWrap.classList.remove('hidden');

    if (message) {
      this.searchErrorEl.textContent = message;
      this.searchErrorEl.classList.remove('hidden');
    } else {
      this.searchErrorEl.classList.add('hidden');
    }

    for (const r of results) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'aq-card aq-card-interactive flex w-full flex-col gap-0.5 px-2.5 py-2 text-left';

      const name = document.createElement('div');
      name.className = 'aq-ink-strong truncate text-[11px] font-medium';
      name.textContent = r.displayName;

      const coords = document.createElement('div');
      coords.className = 'aq-readout aq-ink-muted text-[9px]';
      coords.textContent = formatLatLon(r.lat, r.lon);

      card.append(name, coords);
      card.addEventListener('click', () => {
        this.hideResults();
        this.applySelectedPlace(r.lat, r.lon, r.displayName);
      });
      this.resultsList.appendChild(card);
    }
  }

  private hideResults(): void {
    this.resultsWrap.classList.add('hidden');
  }

  private applySelectedPlace(lat: number, lon: number, label: string): void {
    const clamped = clampSelectionCenterForMapSize(lat, lon, this.mapSizeKm);
    this.selLat = clamped.lat;
    this.selLon = clamped.lon;
    this.displayName = label;
    this.centerElevM = null;
    this.updateSelectionUi();

    if (this.globe) {
      this.globe.setSelection(this.selLat, this.selLon, this.mapSizeKm);
      const curAlt = this.globe.getState().altitudeM;
      const targetAlt = Math.min(Math.max(curAlt, 14_000), 120_000);
      this.globe.flyTo(this.selLat, this.selLon, targetAlt);
    }
  }

  private handleNext(): void {
    const clamped = clampSelectionCenterForMapSize(this.selLat, this.selLon, this.mapSizeKm);
    this.cb.onNext({
      lat: clamped.lat,
      lon: clamped.lon,
      mapSizeKm: this.mapSizeKm,
      displayName: this.displayName,
    });
  }

  private scheduleResize(): void {
    if (!this.visible || this.resizeRaf !== null) return;
    this.resizeRaf = requestAnimationFrame(() => {
      this.resizeRaf = null;
      if (this.visible) this.resize();
    });
  }

  private resize(): void {
    if (!this.renderer) return;
    const cw = this.canvasHost.clientWidth;
    const ch = this.canvasHost.clientHeight;
    if (cw <= 0 || ch <= 0) return;
    const rawDpr = this.isSoftwareGl ? 1 : (window.devicePixelRatio || 1);
    const dpr = cw * ch > 1_400_000 ? Math.min(rawDpr, 1.5) : Math.min(rawDpr, 2);
    if (cw === this.lastW && ch === this.lastH && dpr === this.lastDpr) return;
    this.lastW = cw;
    this.lastH = ch;
    this.lastDpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(cw, ch, false);
    this.globe?.resize(cw, ch);
  }

  private startLoop(): void {
    if (this.rafId !== 0) return;
    this.prevMs = performance.now();
    const tick = (nowMs: number) => {
      if (!this.visible) {
        this.rafId = 0;
        return;
      }
      const dt = Math.min(0.033, Math.max(0.001, (nowMs - this.prevMs) / 1000));
      this.prevMs = nowMs;
      this.globe?.updateAndRender(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.resizeRaf !== null) {
      cancelAnimationFrame(this.resizeRaf);
      this.resizeRaf = null;
    }
  }

  show(): void {
    this.el.classList.remove('hidden');
    this.visible = true;
    this.updateMapSizeUi();
    this.updateSelectionUi();
    this.createRendererAndView();
    this.startLoop();
  }

  hide(): void {
    if (!this.visible && !this.renderer) {
      this.el.classList.add('hidden');
      return;
    }
    this.visible = false;
    this.stopLoop();
    this.clearSearchDebounce();
    this.searchAbort?.abort();
    this.searchAbort = null;
    this.tiles.cancelAllRequests();
    this.helpTip.close();
    this.hideResults();

    if (this.globe) {
      this.camState = this.globe.getState();
      this.globe.dispose();
      this.globe = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement.remove();
      this.renderer = null;
    }
    this.northLabel.classList.add('hidden');
    this.el.classList.add('hidden');
  }

  dispose(): void {
    window.removeEventListener('keydown', this._onKeyDown);
    document.removeEventListener('pointerdown', this._onDocPointerDown);
    this.helpTip.dispose();
    this.hide();
    this.tiles.dispose();
    this.el.remove();
  }
}
