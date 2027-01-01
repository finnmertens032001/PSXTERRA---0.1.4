/**
 * Aqua Retro-Futurism Load Map overlay panel backed by IndexedDB (mapStore.ts).
 * Lists saved maps with name & date; supports load, delete, export (.psxmap), and import.
 * Old saved maps (version < MAP_DATA_VERSION) automatically regenerate from coordinates,
 * sliders, and water edits before launching.
 */

import { downloadSquareArea } from '../data/areaLoader';
import {
  deleteMapFromDb,
  importMapFile,
  listSavedMaps,
  loadMapFromDb,
  saveMapToDb,
  triggerMapDownload,
} from '../storage/mapStore';
import {
  DEFAULT_MAP_SLIDERS,
  MAP_DATA_VERSION,
  type GeneratedMapData,
  type MapGenerationParams,
  type SavedMapMeta,
  type UserWaterEdit,
} from '../terrain/mapTypes';
import type { MapWorkerRequest, MapWorkerResponse } from '../terrain/mapWorker';
import { createAqBadge, createAqButton, createAqTitleBar } from './aquaKit';
import { createAqDropdown, type AqDropdownHandle } from './dropdown';
import { createAqIcon } from './icons';

export const QUICK_LOAD_PRESET_MAP = {
  id: 'preset_46_653510_25_029311_7km',
  name: 'Quick Load (46.6535, 25.0293)',
  lat: 46.65351,
  lon: 25.029311,
  mapSizeKm: 7,
} as const;

export interface LoadMapPanelCallbacks {
  onLoadMap: (data: GeneratedMapData, meta: SavedMapMeta) => void;
  onBack: () => void;
}

const DEFAULT_REGEN_ZOOM = 13;
const DEFAULT_REGEN_DEM_ZOOM = 14;

export class LoadMapPanel {
  private readonly el: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly fileInput: HTMLInputElement;
  private readonly cb: LoadMapPanelCallbacks;
  private readonly zoom: number;
  private readonly demZoom: number;
  private confirmDeleteId: string | null = null;
  private readonly rowMenus: AqDropdownHandle[] = [];
  private busy = false;
  private open = false;

  constructor(
    parent: HTMLElement,
    cb: LoadMapPanelCallbacks,
    zoom = DEFAULT_REGEN_ZOOM,
    demZoom = DEFAULT_REGEN_DEM_ZOOM,
  ) {
    this.cb = cb;
    this.zoom = zoom;
    this.demZoom = demZoom;

    this.el = document.createElement('div');
    this.el.className =
      'hidden aq-dialog-scrim pointer-events-auto fixed inset-0 z-40 flex items-center justify-center p-2 text-[12px] sm:p-4';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Load Map');
    this.el.addEventListener('keydown', (e) => {
      if (!this.open) return;
      if (e.code === 'Escape' && !this.busy) {
        e.preventDefault();
        e.stopPropagation();
        this.cb.onBack();
      }
    });

    const card = document.createElement('div');
    card.className = 'aq-window aq-enter flex max-h-[calc(100dvh-16px)] w-full max-w-2xl flex-col sm:max-h-[88vh]';

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = '.psxmap,.json';
    this.fileInput.className = 'hidden';
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      if (!f) return;
      void this.handleImport(f);
      this.fileInput.value = '';
    });

    const importBtn = createAqButton('Import File', {
      variant: 'silver',
      size: 'sm',
      icon: 'import',
      onClick: () => this.fileInput.click(),
    });

    const headerActions = document.createElement('div');
    headerActions.className = 'flex items-center gap-2';
    headerActions.append(this.fileInput, importBtn);

    card.appendChild(
      createAqTitleBar({
        title: 'Load Map',
        icon: 'folder',
        rightSlot: headerActions,
        onClose: () => {
          if (!this.busy) cb.onBack();
        },
        closeLabel: 'Close Load Map',
      }),
    );

    // Recessed scrollable list well
    const listWrap = document.createElement('div');
    listWrap.className = 'flex min-h-0 flex-1 flex-col p-2.5 sm:p-4';
    this.listEl = document.createElement('div');
    this.listEl.className =
      'aq-well aq-scroll flex min-h-[120px] flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto p-2.5 sm:p-3';
    listWrap.appendChild(this.listEl);
    card.appendChild(listWrap);

    // Footer bar
    const footer = document.createElement('div');
    footer.className =
      'aq-pane-tint flex shrink-0 flex-wrap items-center justify-between gap-2 border-t aq-divider px-3 py-2 sm:px-4 sm:py-3';
    this.statusEl = document.createElement('span');
    this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
    this.statusEl.textContent = '';

    const backBtn = createAqButton('Back', {
      variant: 'aqua',
      size: 'sm',
      icon: 'arrowLeft',
      onClick: () => {
        if (!this.busy) cb.onBack();
      },
    });

    footer.append(this.statusEl, backBtn);
    card.appendChild(footer);

    this.el.appendChild(card);
    parent.appendChild(this.el);
  }

  private async generateMapFromParams(
    p: MapGenerationParams,
    onStatus: (msg: string) => void,
    waterEdits: UserWaterEdit[] = [],
    riverOverrides: GeneratedMapData['riverOverrides'] = {},
    lakeOverrides: GeneratedMapData['lakeOverrides'] = {},
  ): Promise<GeneratedMapData> {
    const downloaded = await downloadSquareArea(
      p.lat,
      p.lon,
      p.mapSizeKm,
      this.zoom,
      (_frac, stage) => onStatus(stage),
      undefined,
      { demZoom: this.demZoom },
    );
    if (downloaded.demTiles.length === 0 || downloaded.diagnostics.missing === downloaded.diagnostics.requested) {
      throw new Error('Could not download elevation data for this map.');
    }

    const worker = new Worker(new URL('../terrain/mapWorker.ts', import.meta.url), { type: 'module' });
    let reqId = 1;

    const callWorker = <T extends MapWorkerResponse>(
      msg: MapWorkerRequest,
      transfers: Transferable[],
      matchType: T['type'],
    ): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const onMsg = (ev: MessageEvent<MapWorkerResponse>) => {
          const m = ev.data;
          if (m.id !== msg.id) return;
          if (m.type === 'progress') {
            onStatus(m.stage);
          } else if (m.type === 'error') {
            worker.removeEventListener('message', onMsg);
            reject(new Error(m.error));
          } else if (m.type === matchType) {
            worker.removeEventListener('message', onMsg);
            resolve(m as T);
          }
        };
        worker.addEventListener('message', onMsg);
        worker.postMessage(msg, transfers);
      });

    try {
      const initTransfers: Transferable[] = [];
      for (const e of downloaded.demTiles) initTransfers.push(e.tile.heights.buffer);
      for (const e of downloaded.coarseDemTiles) initTransfers.push(e.tile.heights.buffer);
      for (const e of downloaded.imageryTiles) initTransfers.push(e.image.data.buffer);

      await callWorker<Extract<MapWorkerResponse, { type: 'preview' }>>(
        {
          id: reqId++,
          type: 'initArea',
          zoom: downloaded.zoom,
          demZoom: downloaded.demZoom,
          coarseZoom: downloaded.coarseZoom,
          coarseSpanM: downloaded.coarseSpanM,
          params: p,
          demTiles: downloaded.demTiles,
          coarseDemTiles: downloaded.coarseDemTiles,
          imageryTiles: downloaded.imageryTiles,
        },
        initTransfers,
        'preview',
      );

      const fullResp = await callWorker<Extract<MapWorkerResponse, { type: 'full' }>>(
        {
          id: reqId++,
          type: 'materializeFull',
          sliders: p,
          waterEdits,
          riverOverrides,
          lakeOverrides,
        },
        [],
        'full',
      );

      return fullResp.data;
    } finally {
      worker.terminate();
    }
  }

  private async regenerateOutdatedMap(
    oldData: GeneratedMapData,
    onStatus: (msg: string) => void,
  ): Promise<GeneratedMapData> {
    const p: MapGenerationParams = {
      ...oldData.params,
      autoRivers: (oldData.version ?? 0) >= 9 ? Boolean(oldData.params.autoRivers) : false,
      autoLakes:
        (oldData.version ?? 0) >= 9
          ? Boolean(oldData.params.autoLakes ?? oldData.params.autoRivers)
          : false,
      lakeDensity: oldData.params.lakeDensity ?? oldData.params.riverDensity ?? 1.0,
      lakeMinSize: oldData.params.lakeMinSize ?? 1.0,
      lakeDepth: oldData.params.lakeDepth ?? 1.0,
      autoLakeDepthM: oldData.params.autoLakeDepthM ?? 0,
      wetlandPools: oldData.params.wetlandPools ?? true,
    };
    return this.generateMapFromParams(
      p,
      onStatus,
      oldData.waterEdits ?? [],
      oldData.riverOverrides ?? {},
      oldData.lakeOverrides ?? {},
    );
  }

  private async handleImport(file: File): Promise<void> {
    this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
    this.statusEl.textContent = `Importing ${file.name}...`;
    try {
      const meta = await importMapFile(file);
      const outdated = (meta.version ?? 3) < MAP_DATA_VERSION;
      this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
      this.statusEl.textContent = outdated
        ? `Imported "${meta.name}" (old format — will regenerate on load).`
        : `Imported "${meta.name}".`;
      await this.refresh();
    } catch (err) {
      this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
      this.statusEl.textContent = err instanceof Error ? err.message : 'Failed to import map file.';
    }
  }

  private clearRowMenus(): void {
    for (const m of this.rowMenus) m.dispose();
    this.rowMenus.length = 0;
  }

  private async refresh(): Promise<void> {
    this.clearRowMenus();
    this.listEl.innerHTML = '';
    const loading = document.createElement('div');
    loading.className = 'aq-ink-muted py-8 text-center text-[11px] font-medium';
    loading.textContent = 'Loading saved maps...';
    this.listEl.appendChild(loading);

    const allMaps = await listSavedMaps();
    this.clearRowMenus();
    this.listEl.innerHTML = '';

    const cachedPreset = allMaps.find((m) => m.id === QUICK_LOAD_PRESET_MAP.id) ?? null;
    const maps = allMaps.filter((m) => m.id !== QUICK_LOAD_PRESET_MAP.id);

    // Pinned quick-load preset card (46.653510, 25.029311 · 7×7 km) — always ready to load
    this.listEl.appendChild(this.createPresetRow(cachedPreset));

    for (const meta of maps) {
      const row = document.createElement('div');
      row.className = 'aq-card flex items-center justify-between gap-3 px-3.5 py-2.5';

      const info = document.createElement('div');
      info.className = 'flex min-w-0 flex-1 flex-col gap-0.5';
      const nameEl = document.createElement('div');
      nameEl.className = 'aq-ink-strong truncate text-[12px] font-bold leading-tight';
      const outdated = (meta.version ?? 3) < MAP_DATA_VERSION;
      nameEl.textContent = outdated ? `${meta.name} (v${meta.version ?? 3} → regenerate)` : meta.name;

      const dateStr = new Date(meta.createdAt).toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      const subEl = document.createElement('div');
      subEl.className = 'aq-readout aq-ink-muted truncate text-[10px]';
      subEl.textContent = `${meta.params.mapSizeKm}×${meta.params.mapSizeKm} km · ${dateStr} · ${meta.params.lat.toFixed(4)}, ${meta.params.lon.toFixed(4)}`;
      info.append(nameEl, subEl);

      const actions = document.createElement('div');
      actions.className = 'flex shrink-0 items-center gap-1.5';

      const loadBtn = createAqButton(outdated ? 'Regenerate & Load' : 'Load', {
        variant: 'aqua',
        size: 'sm',
        icon: 'play',
        onClick: () => {
          if (this.busy) return;
          void (async () => {
            this.busy = true;
            try {
              this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
              this.statusEl.textContent = `Opening "${meta.name}"...`;
              const loaded = await loadMapFromDb(meta.id);
              if (!loaded) {
                this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
                this.statusEl.textContent = 'Failed to load map data from IndexedDB.';
                return;
              }
              if (loaded.needsRegenerate) {
                this.statusEl.textContent = `Upgrading "${meta.name}" to v${MAP_DATA_VERSION}...`;
                const regen = await this.regenerateOutdatedMap(loaded.data, (msg) => {
                  this.statusEl.textContent = `Upgrading "${meta.name}": ${msg}`;
                });
                const updatedMeta = await saveMapToDb(loaded.meta.name, regen, loaded.meta.id, MAP_DATA_VERSION);
                this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
                this.statusEl.textContent = `Upgraded "${meta.name}" to v${MAP_DATA_VERSION}.`;
                this.cb.onLoadMap(regen, updatedMeta);
                return;
              }
              this.cb.onLoadMap(loaded.data, loaded.meta);
            } catch (err) {
              this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
              this.statusEl.textContent =
                err instanceof Error ? `Regeneration failed: ${err.message}` : 'Failed to regenerate old saved map.';
            } finally {
              this.busy = false;
            }
          })();
        },
      });

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'aq-btn aq-btn-silver aq-btn-sm px-2';
      moreBtn.setAttribute('aria-label', `More actions for ${meta.name}`);
      moreBtn.title = 'Export or delete map';
      moreBtn.appendChild(createAqIcon('more', 14));

      const menu = createAqDropdown({
        trigger: moreBtn,
        placement: 'bottom-end',
        minWidth: 140,
        ariaLabel: `Actions for ${meta.name}`,
        onOpenChange: (isOpen) => {
          if (!isOpen && this.confirmDeleteId === meta.id) {
            this.confirmDeleteId = null;
          }
        },
        items: () => {
          const isConfirming = this.confirmDeleteId === meta.id;
          return [
            {
              id: 'export',
              label: 'Export',
              icon: 'export',
              onSelect: () => {
                if (this.busy) return;
                void (async () => {
                  this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
                  this.statusEl.textContent = `Exporting "${meta.name}"...`;
                  const loaded = await loadMapFromDb(meta.id);
                  if (!loaded) {
                    this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
                    this.statusEl.textContent = 'Map data not found.';
                    return;
                  }
                  triggerMapDownload(loaded.meta, loaded.data);
                  this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
                  this.statusEl.textContent = `Exported "${meta.name}.psxmap".`;
                })();
              },
            },
            {
              id: 'delete',
              label: isConfirming ? 'Confirm?' : 'Delete',
              icon: isConfirming ? 'check' : 'trash',
              variant: isConfirming ? 'dangerSolid' : 'danger',
              closeOnSelect: false,
              onSelect: ({ update, close }) => {
                if (this.busy) return;
                if (this.confirmDeleteId !== meta.id) {
                  this.confirmDeleteId = meta.id;
                  update({
                    label: 'Confirm?',
                    icon: 'check',
                    variant: 'dangerSolid',
                  });
                  return;
                }
                this.confirmDeleteId = null;
                close();
                void (async () => {
                  await deleteMapFromDb(meta.id);
                  this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
                  this.statusEl.textContent = `Deleted "${meta.name}".`;
                  await this.refresh();
                })();
              },
            },
          ];
        },
      });
      this.rowMenus.push(menu);

      actions.append(loadBtn, moreBtn);
      row.append(info, actions);
      this.listEl.appendChild(row);
    }
  }

  private createPresetRow(cachedMeta: SavedMapMeta | null): HTMLElement {
    const presetOutdated = cachedMeta ? (cachedMeta.version ?? 3) < MAP_DATA_VERSION : false;
    const row = document.createElement('div');
    row.className = 'aq-card flex items-center justify-between gap-3 px-3.5 py-2.5';

    const info = document.createElement('div');
    info.className = 'flex min-w-0 flex-1 flex-col gap-0.5';

    const titleRow = document.createElement('div');
    titleRow.className = 'flex min-w-0 items-center gap-1.5';
    const nameEl = document.createElement('div');
    nameEl.className = 'aq-ink-strong truncate text-[12px] font-bold leading-tight';
    nameEl.textContent = QUICK_LOAD_PRESET_MAP.name;
    const badge = createAqBadge(
      cachedMeta ? (presetOutdated ? 'Update' : 'Saved') : 'Preset',
      cachedMeta && !presetOutdated ? 'ok' : 'info',
    );
    titleRow.append(nameEl, badge);

    const subEl = document.createElement('div');
    subEl.className = 'aq-readout aq-ink-muted truncate text-[10px]';
    const coordStr = `${QUICK_LOAD_PRESET_MAP.lat.toFixed(6)}, ${QUICK_LOAD_PRESET_MAP.lon.toFixed(6)}`;
    if (cachedMeta) {
      const dateStr = new Date(cachedMeta.createdAt).toLocaleString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      subEl.textContent = `${QUICK_LOAD_PRESET_MAP.mapSizeKm}×${QUICK_LOAD_PRESET_MAP.mapSizeKm} km · ${dateStr} · ${coordStr}`;
    } else {
      subEl.textContent = `${QUICK_LOAD_PRESET_MAP.mapSizeKm}×${QUICK_LOAD_PRESET_MAP.mapSizeKm} km · ${coordStr} · Builds & caches on first load`;
    }
    info.append(titleRow, subEl);

    const actions = document.createElement('div');
    actions.className = 'flex shrink-0 items-center gap-1.5';

    const loadBtn = createAqButton(presetOutdated ? 'Rebuild & Load' : 'Load', {
      variant: 'aqua',
      size: 'sm',
      icon: 'play',
      onClick: () => {
        if (this.busy) return;
        void (async () => {
          this.busy = true;
          try {
            this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
            const existing = await loadMapFromDb(QUICK_LOAD_PRESET_MAP.id);
            if (existing && !existing.needsRegenerate) {
              this.statusEl.textContent = `Opening "${QUICK_LOAD_PRESET_MAP.name}"...`;
              this.cb.onLoadMap(existing.data, existing.meta);
              return;
            }
            const params: MapGenerationParams = {
              ...DEFAULT_MAP_SLIDERS,
              lat: QUICK_LOAD_PRESET_MAP.lat,
              lon: QUICK_LOAD_PRESET_MAP.lon,
              mapSizeKm: QUICK_LOAD_PRESET_MAP.mapSizeKm,
            };
            this.statusEl.textContent = `Building "${QUICK_LOAD_PRESET_MAP.name}"...`;
            const built = await this.generateMapFromParams(params, (msg) => {
              this.statusEl.textContent = `Building "${QUICK_LOAD_PRESET_MAP.name}": ${msg}`;
            });
            const savedMeta = await saveMapToDb(
              QUICK_LOAD_PRESET_MAP.name,
              built,
              QUICK_LOAD_PRESET_MAP.id,
              MAP_DATA_VERSION,
            );
            this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
            this.statusEl.textContent = `Loaded "${QUICK_LOAD_PRESET_MAP.name}".`;
            this.cb.onLoadMap(built, savedMeta);
          } catch (err) {
            this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
            this.statusEl.textContent =
              err instanceof Error ? `Failed to load preset map: ${err.message}` : 'Failed to load preset map.';
          } finally {
            this.busy = false;
          }
        })();
      },
    });

    actions.appendChild(loadBtn);

    if (cachedMeta) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'aq-btn aq-btn-silver aq-btn-sm px-2';
      moreBtn.setAttribute('aria-label', `More actions for ${QUICK_LOAD_PRESET_MAP.name}`);
      moreBtn.title = 'Export or reset cached preset';
      moreBtn.appendChild(createAqIcon('more', 14));

      const menu = createAqDropdown({
        trigger: moreBtn,
        placement: 'bottom-end',
        minWidth: 140,
        ariaLabel: `Actions for ${QUICK_LOAD_PRESET_MAP.name}`,
        onOpenChange: (isOpen) => {
          if (!isOpen && this.confirmDeleteId === QUICK_LOAD_PRESET_MAP.id) {
            this.confirmDeleteId = null;
          }
        },
        items: () => {
          const isConfirming = this.confirmDeleteId === QUICK_LOAD_PRESET_MAP.id;
          return [
            {
              id: 'export',
              label: 'Export',
              icon: 'export',
              onSelect: () => {
                if (this.busy) return;
                void (async () => {
                  const loaded = await loadMapFromDb(QUICK_LOAD_PRESET_MAP.id);
                  if (!loaded) {
                    this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
                    this.statusEl.textContent = 'Map data not found.';
                    return;
                  }
                  triggerMapDownload(loaded.meta, loaded.data);
                  this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
                  this.statusEl.textContent = `Exported "${QUICK_LOAD_PRESET_MAP.name}.psxmap".`;
                })();
              },
            },
            {
              id: 'reset',
              label: isConfirming ? 'Confirm?' : 'Reset',
              icon: isConfirming ? 'check' : 'trash',
              variant: isConfirming ? 'dangerSolid' : 'danger',
              closeOnSelect: false,
              onSelect: ({ update, close }) => {
                if (this.busy) return;
                if (this.confirmDeleteId !== QUICK_LOAD_PRESET_MAP.id) {
                  this.confirmDeleteId = QUICK_LOAD_PRESET_MAP.id;
                  update({ label: 'Confirm?', icon: 'check', variant: 'dangerSolid' });
                  return;
                }
                this.confirmDeleteId = null;
                close();
                void (async () => {
                  await deleteMapFromDb(QUICK_LOAD_PRESET_MAP.id);
                  this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
                  this.statusEl.textContent = 'Reset cached preset map.';
                  await this.refresh();
                })();
              },
            },
          ];
        },
      });
      this.rowMenus.push(menu);
      actions.appendChild(moreBtn);
    }

    row.append(info, actions);
    return row;
  }

  isOpen(): boolean {
    return this.open;
  }

  show(): void {
    this.open = true;
    this.confirmDeleteId = null;
    this.statusEl.textContent = '';
    this.el.classList.remove('hidden');
    void this.refresh();
  }

  hide(): void {
    this.clearRowMenus();
    this.open = false;
    this.confirmDeleteId = null;
    this.el.classList.add('hidden');
  }

  dispose(): void {
    this.clearRowMenus();
    this.el.remove();
  }
}
