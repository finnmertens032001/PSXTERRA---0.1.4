/**
 * Combined Inventory & Crafting glass window toggled with [E].
 * Matches the existing Aqua / Technozen / Dark Glass (`aq-*`) UI theme and
 * reuses the exact dithered glass slot tiles & pixelated PS1 item icons.
 * Recipes: 1 Wood -> 5 Planks, 1 Any Plank -> 5 Sticks, 3 Planks -> 1 Wooden Floor (every tree color).
 */

import {
  CRAFTING_RECIPES,
  craftRecipe,
  getIngredientHaveCount,
  getMaxCraftTimes,
  type CraftingIngredient,
  type CraftingRecipe,
  type RecipeCategory,
} from '../world/craftingState';
import {
  BAG_SLOT_COUNT,
  HOTBAR_SLOT_COUNT,
  type HotbarItemId,
  type HotbarState,
  type SlotLocation,
} from '../world/hotbarState';
import { createAqBadge, createAqButton, createAqTitleBar, setAqButtonVariant } from './aquaKit';
import { makeSlotBgDataUrl } from './hotbar';
import { getCurrentUiTheme } from './theme';

export interface InventoryPanelCallbacks {
  getItemIconUrl: (item: HotbarItemId | null) => string | null;
  onOpenChange?: (open: boolean) => void;
  onInventoryMutated?: (touchedHotbar: number[]) => void;
  onCraftSuccess?: (recipe: CraftingRecipe, craftedCount: number) => void;
}

type RecipeFilter = 'all' | RecipeCategory;

interface SlotDomRef {
  loc: SlotLocation;
  btn: HTMLButtonElement;
  icon: HTMLImageElement;
  count: HTMLSpanElement;
  numBadge?: HTMLSpanElement;
}

interface RecipeDomRef {
  recipe: CraftingRecipe;
  card: HTMLElement;
  ingRefs: Array<{
    ing: CraftingIngredient;
    haveEl: HTMLSpanElement;
  }>;
  craftBtn: HTMLButtonElement;
  maxBtn: HTMLButtonElement;
}

export class InventoryPanel {
  private readonly state: HotbarState;
  private readonly cb: InventoryPanelCallbacks;
  private readonly scrim: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly bagSlotRefs: SlotDomRef[] = [];
  private readonly hotbarSlotRefs: SlotDomRef[] = [];
  private readonly recipeRefs: RecipeDomRef[] = [];
  private readonly filterBtns = new Map<RecipeFilter, HTMLButtonElement>();
  private readonly woodTotalEl: HTMLSpanElement;
  private readonly plankTotalEl: HTMLSpanElement;
  private readonly stickTotalEl: HTMLSpanElement;
  private readonly stoneTotalEl: HTMLSpanElement;
  private readonly floorTotalEl: HTMLSpanElement;
  private readonly inspectLabelEl: HTMLSpanElement;
  private readonly inspectHintEl: HTMLSpanElement;
  private readonly statusEl: HTMLElement;
  private readonly onWindowKeyDown: (e: KeyboardEvent) => void;
  private readonly onThemeChange: () => void;

  private normalBgUrl: string;
  private selectedBgUrl: string;
  private open = false;
  private activeFilter: RecipeFilter = 'all';
  private pickedLoc: SlotLocation | null = null;
  private hoveredLoc: SlotLocation | null = null;

  constructor(parent: HTMLElement, state: HotbarState, cb: InventoryPanelCallbacks) {
    this.state = state;
    this.cb = cb;

    const theme = getCurrentUiTheme();
    this.normalBgUrl = makeSlotBgDataUrl(false, theme);
    this.selectedBgUrl = makeSlotBgDataUrl(true, theme);

    this.scrim = document.createElement('div');
    this.scrim.id = 'inventory-crafting-overlay';
    this.scrim.className =
      'aq-dialog-scrim fixed inset-0 z-40 hidden items-center justify-center p-3 select-none';
    this.scrim.addEventListener('mousedown', (e) => {
      if (e.target === this.scrim) {
        this.setOpen(false);
      }
      e.stopPropagation();
    });
    this.scrim.addEventListener('click', (e) => e.stopPropagation());
    this.scrim.addEventListener('pointerdown', (e) => e.stopPropagation());

    this.panel = document.createElement('div');
    this.panel.id = 'inventory-crafting-panel';
    this.panel.className =
      'aq-window aq-enter flex max-h-[calc(100dvh-28px)] w-[min(820px,calc(100vw-24px))] flex-col text-[11px]';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.panel.setAttribute('aria-label', 'Inventory and Crafting');

    const stop = (e: Event) => e.stopPropagation();
    this.panel.addEventListener('click', stop);
    this.panel.addEventListener('mousedown', stop);
    this.panel.addEventListener('pointerdown', stop);
    this.panel.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' || e.code === 'KeyE') {
        e.preventDefault();
        this.setOpen(false);
      }
      e.stopPropagation();
    });
    this.panel.addEventListener('keyup', stop);

    this.panel.appendChild(
      createAqTitleBar({
        title: 'Inventory & Crafting [E]',
        icon: 'layers',
        onClose: () => this.setOpen(false),
        closeLabel: 'Close inventory and crafting',
      }),
    );

    const body = document.createElement('div');
    body.className =
      'grid min-h-0 flex-1 grid-cols-1 gap-2.5 overflow-x-hidden overflow-y-auto p-3 md:grid-cols-[minmax(0,1fr)_316px] md:overflow-hidden';

    // ---------------- Left Column: Inventory ----------------
    const invCol = document.createElement('div');
    invCol.className = 'aq-well flex min-w-0 flex-col gap-2.5 p-2.5';

    const invHead = document.createElement('div');
    invHead.className = 'flex flex-wrap items-center justify-between gap-1.5 border-b aq-divider pb-1.5';
    const invTitle = document.createElement('span');
    invTitle.className = 'aq-section-label';
    invTitle.textContent = 'Backpack';
    const invSummary = document.createElement('div');
    invSummary.className = 'flex flex-wrap items-center gap-1';

    this.woodTotalEl = this.createResourcePill('wood_oak', '0', 'Wood');
    this.plankTotalEl = this.createResourcePill('plank_oak', '0', 'Planks');
    this.stickTotalEl = this.createResourcePill('stick', '0', 'Sticks');
    this.stoneTotalEl = this.createResourcePill('stone', '0', 'Stone');
    this.floorTotalEl = this.createResourcePill('floor_oak', '0', 'Floors');
    invSummary.append(this.woodTotalEl, this.plankTotalEl, this.stickTotalEl, this.stoneTotalEl, this.floorTotalEl);
    invHead.append(invTitle, invSummary);
    invCol.appendChild(invHead);

    const bagGrid = document.createElement('div');
    bagGrid.className = 'grid grid-cols-9 gap-[3px] sm:gap-1';
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      const ref = this.createSlotButton({ section: 'bag', index: i });
      this.bagSlotRefs.push(ref);
      bagGrid.appendChild(ref.btn);
    }
    invCol.appendChild(bagGrid);

    const hbWrap = document.createElement('div');
    hbWrap.className = 'flex flex-col gap-1.5 border-t aq-divider pt-2';

    const hbLabel = document.createElement('div');
    hbLabel.className = 'flex items-center justify-between';
    const hbTitle = document.createElement('span');
    hbTitle.className = 'aq-section-label';
    hbTitle.textContent = 'Hotbar (1–9)';
    const hbCap = document.createElement('span');
    hbCap.className = 'aq-ink-subtle font-mono text-[9.5px]';
    hbCap.textContent = 'Max 100 / slot';
    hbLabel.append(hbTitle, hbCap);
    hbWrap.appendChild(hbLabel);

    const hbGrid = document.createElement('div');
    hbGrid.className = 'grid grid-cols-9 gap-[3px] sm:gap-1';
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const ref = this.createSlotButton({ section: 'hotbar', index: i }, i + 1);
      this.hotbarSlotRefs.push(ref);
      hbGrid.appendChild(ref.btn);
    }
    hbWrap.appendChild(hbGrid);
    invCol.appendChild(hbWrap);

    const inspectBar = document.createElement('div');
    inspectBar.className =
      'aq-card mt-auto flex min-h-[28px] items-center justify-between gap-2 px-2.5 py-1 text-[10px]';
    this.inspectLabelEl = document.createElement('span');
    this.inspectLabelEl.className = 'aq-ink-strong truncate font-semibold';
    this.inspectLabelEl.textContent = 'Select an item';
    this.inspectHintEl = document.createElement('span');
    this.inspectHintEl.className = 'aq-ink-muted shrink-0 text-[9.5px]';
    this.inspectHintEl.textContent = 'Click slot to move / swap';
    inspectBar.append(this.inspectLabelEl, this.inspectHintEl);
    invCol.appendChild(inspectBar);

    // ---------------- Right Column: Crafting ----------------
    const craftCol = document.createElement('div');
    craftCol.className = 'aq-well flex min-h-0 min-w-0 flex-col gap-2 p-2.5 md:max-h-[420px]';

    const craftHead = document.createElement('div');
    craftHead.className = 'flex items-center justify-between border-b aq-divider pb-1.5';
    const craftTitle = document.createElement('span');
    craftTitle.className = 'aq-section-label';
    craftTitle.textContent = 'Crafting';
    craftHead.append(craftTitle, createAqBadge(`${CRAFTING_RECIPES.length}`, 'info'));
    craftCol.appendChild(craftHead);

    // Compact category filter row (hidden when only one recipe is available)
    if (CRAFTING_RECIPES.length > 1) {
      const filterRow = document.createElement('div');
      filterRow.className = 'grid grid-cols-6 gap-1';
      const filters: ReadonlyArray<{ id: RecipeFilter; label: string }> = [
        { id: 'all', label: 'All' },
        { id: 'plank', label: 'Planks' },
        { id: 'stick', label: 'Sticks' },
        { id: 'floor', label: 'Floors' },
        { id: 'tool', label: 'Tools' },
        { id: 'camp', label: 'Camp' },
      ];
      for (const f of filters) {
        const btn = createAqButton(f.label, {
          variant: f.id === 'all' ? 'active' : 'silver',
          size: 'xs',
          extraClass: 'justify-center px-1',
          onClick: () => this.setFilter(f.id),
        });
        this.filterBtns.set(f.id, btn);
        filterRow.appendChild(btn);
      }
      craftCol.appendChild(filterRow);
    }

    const recipeList = document.createElement('div');
    recipeList.className = 'aq-scroll flex min-h-0 flex-1 flex-col gap-1.5 overflow-x-hidden overflow-y-auto pr-0.5';

    for (const recipe of CRAFTING_RECIPES) {
      const ref = this.createRecipeCard(recipe);
      this.recipeRefs.push(ref);
      recipeList.appendChild(ref.card);
    }
    craftCol.appendChild(recipeList);

    body.append(invCol, craftCol);
    this.panel.appendChild(body);

    this.statusEl = document.createElement('div');
    this.statusEl.className =
      'aq-pane-tint aq-ink-muted flex items-center justify-between border-t aq-divider px-3 py-1.5 text-[10px]';
    this.statusEl.textContent = 'Press E or Esc to return to walking.';
    this.panel.appendChild(this.statusEl);

    this.scrim.appendChild(this.panel);
    parent.appendChild(this.scrim);

    this.onWindowKeyDown = (e) => {
      if (this.open && (e.code === 'Escape' || e.code === 'KeyE')) {
        e.preventDefault();
        e.stopPropagation();
        this.setOpen(false);
      }
    };
    window.addEventListener('keydown', this.onWindowKeyDown);

    this.onThemeChange = () => {
      const t = getCurrentUiTheme();
      this.normalBgUrl = makeSlotBgDataUrl(false, t);
      this.selectedBgUrl = makeSlotBgDataUrl(true, t);
      this.syncVisuals();
    };
    window.addEventListener('aq-theme-change', this.onThemeChange);

    this.syncVisuals();
  }

  private setFilter(filter: RecipeFilter): void {
    this.activeFilter = filter;
    for (const [id, btn] of this.filterBtns.entries()) {
      setAqButtonVariant(btn, id === filter ? 'active' : 'silver');
    }
    for (const r of this.recipeRefs) {
      const show = filter === 'all' || r.recipe.category === filter;
      r.card.classList.toggle('hidden', !show);
      r.card.classList.toggle('flex', show);
    }
  }

  private createResourcePill(iconItem: HotbarItemId, initial: string, title: string): HTMLSpanElement {
    const pill = document.createElement('span');
    pill.title = title;
    pill.className = 'aq-readout inline-flex items-center gap-1 px-1.5 py-0.5 text-[9.5px] font-bold tabular-nums';
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = this.cb.getItemIconUrl(iconItem) ?? '';
    img.className = 'h-3.5 w-3.5 shrink-0';
    img.style.imageRendering = 'pixelated';
    const num = document.createElement('span');
    num.dataset.count = '1';
    num.textContent = initial;
    pill.append(img, num);
    return pill;
  }

  private createSlotButton(loc: SlotLocation, displayNum?: number): SlotDomRef {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'aq-focus relative flex aspect-square w-full cursor-pointer items-center justify-center rounded-[4px] border-0 bg-transparent p-0 transition-transform duration-100';
    btn.style.backgroundSize = '100% 100%';
    btn.style.backgroundRepeat = 'no-repeat';
    btn.style.imageRendering = 'pixelated';

    let numBadge: HTMLSpanElement | undefined;
    if (displayNum !== undefined) {
      numBadge = document.createElement('span');
      numBadge.textContent = String(displayNum);
      numBadge.className =
        'pointer-events-none absolute left-[3px] top-[2px] font-mono text-[8.5px] font-bold leading-none text-[#e8f8ff]';
      numBadge.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.9)';
      btn.appendChild(numBadge);
    }

    const icon = document.createElement('img');
    icon.alt = '';
    icon.draggable = false;
    icon.className = 'pointer-events-none hidden h-[74%] w-[74%] object-contain';
    icon.style.imageRendering = 'pixelated';
    btn.appendChild(icon);

    const count = document.createElement('span');
    count.className =
      'pointer-events-none hidden absolute bottom-[2px] right-[3px] font-mono text-[9.5px] font-bold leading-none tabular-nums text-[#fff3cf]';
    count.style.textShadow = '1px 1px 0 #071828, -1px 0 0 #071828, 0 -1px 0 #071828';
    btn.appendChild(count);

    btn.addEventListener('click', () => this.handleSlotClick(loc));
    btn.addEventListener('mouseenter', () => {
      this.hoveredLoc = loc;
      this.updateInspectBar();
    });
    btn.addEventListener('mouseleave', () => {
      if (this.hoveredLoc && this.sameLoc(this.hoveredLoc, loc)) {
        this.hoveredLoc = null;
        this.updateInspectBar();
      }
    });

    return { loc, btn, icon, count, numBadge };
  }

  private createRecipeCard(recipe: CraftingRecipe): RecipeDomRef {
    const card = document.createElement('div');
    card.className = 'aq-card flex items-center gap-2 px-2 py-1.5';

    const outBox = document.createElement('div');
    outBox.className =
      'aq-viewport-frame flex h-8 w-8 shrink-0 items-center justify-center rounded-[5px] p-0.5';
    const outImg = document.createElement('img');
    outImg.alt = recipe.title;
    outImg.draggable = false;
    outImg.src = this.cb.getItemIconUrl(recipe.outputItem) ?? '';
    outImg.className = 'h-7 w-7';
    outImg.style.imageRendering = 'pixelated';
    outBox.appendChild(outImg);

    const info = document.createElement('div');
    info.className = 'flex min-w-0 flex-1 flex-col gap-0.5';
    const titleRow = document.createElement('div');
    titleRow.className = 'flex items-center gap-1';
    const titleEl = document.createElement('span');
    titleEl.className = 'aq-ink-strong truncate text-[10.5px] font-bold';
    titleEl.textContent = recipe.title;
    const qtyBadge = createAqBadge(`×${recipe.outputCount}`, 'ok');
    titleRow.append(titleEl, qtyBadge);

    const ingWrap = document.createElement('div');
    ingWrap.className = 'flex flex-wrap items-center gap-x-2 gap-y-0.5';
    const ingRefs: Array<{ ing: CraftingIngredient; haveEl: HTMLSpanElement }> = [];

    for (const ing of recipe.ingredients) {
      const row = document.createElement('div');
      row.className = 'flex min-w-0 items-center gap-1 text-[9.5px]';
      const iconItem: HotbarItemId =
        ing.kind === 'any_wood' ? 'wood_oak' : ing.kind === 'any_plank' ? 'plank_oak' : ing.kind;
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      img.src = this.cb.getItemIconUrl(iconItem) ?? '';
      img.className = 'h-3.5 w-3.5 shrink-0';
      img.style.imageRendering = 'pixelated';
      const nameEl = document.createElement('span');
      nameEl.className = 'aq-ink-muted truncate';
      nameEl.textContent = ing.label;
      const haveEl = document.createElement('span');
      haveEl.className = 'aq-readout shrink-0 font-mono text-[9px] font-bold tabular-nums';
      haveEl.textContent = `0/${ing.count}`;
      row.append(img, haveEl, nameEl);
      ingWrap.appendChild(row);
      ingRefs.push({ ing, haveEl });
    }
    info.append(titleRow, ingWrap);

    const actions = document.createElement('div');
    actions.className = 'flex shrink-0 items-center gap-1';
    const craftBtn = createAqButton('Craft', {
      variant: 'aqua',
      size: 'xs',
      extraClass: 'px-2',
      onClick: () => this.tryCraft(recipe, 1),
    });
    const maxBtn = createAqButton('Max', {
      variant: 'silver',
      size: 'xs',
      extraClass: 'hidden px-1.5',
      onClick: () => {
        const times = getMaxCraftTimes(this.state, recipe);
        if (times > 0) this.tryCraft(recipe, times);
      },
    });
    actions.append(craftBtn, maxBtn);

    card.append(outBox, info, actions);
    return { recipe, card, ingRefs, craftBtn, maxBtn };
  }

  private sameLoc(a: SlotLocation, b: SlotLocation): boolean {
    return a.section === b.section && a.index === b.index;
  }

  private handleSlotClick(loc: SlotLocation): void {
    const clicked = this.state.getSlotAt(loc);
    if (!clicked) return;

    if (!this.pickedLoc) {
      if (clicked.item === null) return;
      this.pickedLoc = { section: loc.section, index: loc.index };
      this.setStatus(`Selected ${clicked.label}. Click another slot to move, stack, or swap.`);
      this.syncVisuals();
      return;
    }

    if (this.sameLoc(this.pickedLoc, loc)) {
      this.pickedLoc = null;
      this.setStatus('Press E or Esc to return to walking.');
      this.syncVisuals();
      return;
    }

    const from = this.pickedLoc;
    const moved = this.state.moveOrSwapSlot(from, loc);
    this.pickedLoc = null;
    if (moved) {
      const touchedHotbar: number[] = [];
      if (from.section === 'hotbar') touchedHotbar.push(from.index);
      if (loc.section === 'hotbar') touchedHotbar.push(loc.index);
      this.cb.onInventoryMutated?.(touchedHotbar);
      this.setStatus('Item moved.');
    }
    this.syncVisuals();
  }

  private tryCraft(recipe: CraftingRecipe, times: number): void {
    const res = craftRecipe(this.state, recipe, times);
    if (!res.ok) {
      this.setStatus(res.reason ?? 'Cannot craft item.', true);
      this.syncVisuals();
      return;
    }
    this.pickedLoc = null;
    this.cb.onInventoryMutated?.(res.touchedHotbar);
    this.cb.onCraftSuccess?.(recipe, res.craftedCount);
    this.setStatus(`Crafted ${res.craftedCount} ${recipe.title}${res.craftedCount === 1 ? '' : 's'}.`);
    this.syncVisuals();
  }

  private setStatus(msg: string, isError = false): void {
    this.statusEl.textContent = msg;
    this.statusEl.className = isError
      ? 'aq-pane-tint aq-ink-err flex items-center justify-between border-t aq-divider px-3 py-1.5 text-[10px] font-semibold'
      : 'aq-pane-tint aq-ink-muted flex items-center justify-between border-t aq-divider px-3 py-1.5 text-[10px]';
  }

  private updateInspectBar(): void {
    const loc = this.hoveredLoc ?? this.pickedLoc;
    if (!loc) {
      this.inspectLabelEl.textContent = 'Select an item';
      this.inspectHintEl.textContent = 'Click slot to move / swap';
      return;
    }
    const slot = this.state.getSlotAt(loc);
    if (!slot || slot.item === null) {
      this.inspectLabelEl.textContent = loc.section === 'hotbar' ? `Hotbar Slot ${loc.index + 1}: Empty` : 'Empty Slot';
      this.inspectHintEl.textContent = this.pickedLoc ? 'Click to place item here' : 'Empty';
      return;
    }
    const cnt = slot.count ?? 0;
    const where = loc.section === 'hotbar' ? `Hotbar ${loc.index + 1}` : 'Backpack';
    this.inspectLabelEl.textContent = `${slot.label} ×${cnt} · ${where}`;
    this.inspectHintEl.textContent =
      this.pickedLoc && this.sameLoc(this.pickedLoc, loc)
        ? 'Picked · click target slot'
        : this.pickedLoc
          ? 'Click to stack / swap'
          : 'Click to pick up';
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.pickedLoc = null;
    this.hoveredLoc = null;
    this.scrim.classList.toggle('hidden', !open);
    this.scrim.classList.toggle('flex', open);
    if (open) {
      this.setStatus('Press E or Esc to return to walking.');
      this.syncVisuals();
    }
    this.cb.onOpenChange?.(open);
  }

  toggle(): boolean {
    this.setOpen(!this.open);
    return this.open;
  }

  syncVisuals(): void {
    const renderSlot = (ref: SlotDomRef) => {
      const slot = this.state.getSlotAt(ref.loc);
      const isPicked = this.pickedLoc !== null && this.sameLoc(this.pickedLoc, ref.loc);
      const isEquipped = ref.loc.section === 'hotbar' && ref.loc.index === this.state.selectedIndex;
      const highlight = isPicked || isEquipped;

      ref.btn.style.backgroundImage = `url(${highlight ? this.selectedBgUrl : this.normalBgUrl})`;
      ref.btn.style.transform = isPicked ? 'scale(1.07)' : 'none';
      ref.btn.style.filter = isPicked ? 'brightness(1.24)' : 'none';

      if (!slot || slot.item === null) {
        ref.icon.classList.add('hidden');
        ref.count.classList.add('hidden');
        ref.btn.setAttribute(
          'aria-label',
          ref.loc.section === 'hotbar' ? `Hotbar slot ${ref.loc.index + 1}: Empty` : `Backpack slot ${ref.loc.index + 1}: Empty`,
        );
        return;
      }

      const iconUrl = this.cb.getItemIconUrl(slot.item);
      if (iconUrl) {
        ref.icon.src = iconUrl;
        ref.icon.alt = slot.label;
        ref.icon.classList.remove('hidden');
      } else {
        ref.icon.classList.add('hidden');
      }

      const cnt = slot.count ?? 0;
      const empty = cnt <= 0;
      ref.icon.style.opacity = empty ? '0.32' : '1';
      ref.icon.style.filter = empty ? 'grayscale(0.85)' : 'none';
      ref.count.textContent = String(cnt);
      ref.count.style.color = empty ? '#95b3c9' : '#fff3cf';
      ref.count.classList.remove('hidden');
      ref.btn.setAttribute('aria-label', `${slot.label} (${cnt})`);
    };

    for (const ref of this.bagSlotRefs) renderSlot(ref);
    for (const ref of this.hotbarSlotRefs) renderSlot(ref);

    const setPillCount = (pill: HTMLSpanElement, val: number) => {
      const numEl = pill.querySelector<HTMLSpanElement>('[data-count]');
      if (numEl) numEl.textContent = String(val);
    };
    setPillCount(this.woodTotalEl, this.state.getInventoryTotalWoodCount());
    setPillCount(this.plankTotalEl, this.state.getInventoryTotalPlankCount());
    setPillCount(this.stickTotalEl, this.state.getInventoryItemCount('stick'));
    setPillCount(this.stoneTotalEl, this.state.getInventoryItemCount('stone'));
    setPillCount(this.floorTotalEl, this.state.getInventoryTotalFloorCount());

    for (const r of this.recipeRefs) {
      const show = this.activeFilter === 'all' || r.recipe.category === this.activeFilter;
      r.card.classList.toggle('hidden', !show);
      r.card.classList.toggle('flex', show);

      let allMet = true;
      for (const ir of r.ingRefs) {
        const have = getIngredientHaveCount(this.state, ir.ing);
        const ok = have >= ir.ing.count;
        if (!ok) allMet = false;
        ir.haveEl.textContent = `${have}/${ir.ing.count}`;
        ir.haveEl.className = ok
          ? 'aq-readout aq-ink-ok shrink-0 font-mono text-[9px] font-bold tabular-nums'
          : 'aq-readout aq-ink-err shrink-0 font-mono text-[9px] font-bold tabular-nums';
      }

      const maxTimes = getMaxCraftTimes(this.state, r.recipe);
      const canCraftOne = allMet && maxTimes >= 1;
      r.craftBtn.disabled = !canCraftOne;
      r.craftBtn.style.opacity = canCraftOne ? '1' : '0.45';
      r.craftBtn.style.cursor = canCraftOne ? 'pointer' : 'not-allowed';
      setAqButtonVariant(r.craftBtn, canCraftOne ? 'aqua' : 'silver');

      const showMax = maxTimes >= 2;
      r.maxBtn.classList.toggle('hidden', !showMax);
      r.maxBtn.disabled = !showMax;
      const maxSpan = r.maxBtn.querySelector('span');
      if (maxSpan && showMax) {
        maxSpan.textContent = `×${maxTimes * r.recipe.outputCount}`;
      }
    }

    this.updateInspectBar();
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onWindowKeyDown);
    window.removeEventListener('aq-theme-change', this.onThemeChange);
    this.scrim.remove();
  }
}
