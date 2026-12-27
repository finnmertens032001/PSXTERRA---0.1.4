/**
 * Pure 9-slot Minecraft-style hotbar state (slots 1–9) with stack count support (up to 100 per slot).
 * ZERO Three.js or DOM imports so it is directly unit-testable.
 */

export type HotbarItemId = 'torch' | 'wood';

export interface HotbarSlot {
  /** 0-based index (0..8), displayed as keys 1..9. */
  index: number;
  item: HotbarItemId | null;
  label: string;
  count?: number;
  maxCount?: number;
}

export interface SavedHotbarSlot {
  index: number;
  item: HotbarItemId | null;
  count: number;
}

export const HOTBAR_SLOT_COUNT = 9;
export const MAX_ITEM_STACK = 100;
export const MAX_TORCH_STACK = MAX_ITEM_STACK;
export const MAX_WOOD_STACK = MAX_ITEM_STACK;
export const DEFAULT_INITIAL_TORCHES = 16;

const ITEM_LABELS: Readonly<Record<HotbarItemId, string>> = {
  torch: 'Torch',
  wood: 'Wood',
};

export function createDefaultHotbarSlots(torchCount = DEFAULT_INITIAL_TORCHES): HotbarSlot[] {
  const clamped = clampTorchCount(torchCount);
  const slots: HotbarSlot[] = [];
  for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
    if (i === 0) {
      slots.push({
        index: i,
        item: 'torch',
        label: ITEM_LABELS.torch,
        count: clamped,
        maxCount: MAX_TORCH_STACK,
      });
    } else {
      slots.push({ index: i, item: null, label: '', count: 0, maxCount: MAX_ITEM_STACK });
    }
  }
  return slots;
}

export function clampStackCount(count: number, maxStack = MAX_ITEM_STACK): number {
  if (!Number.isFinite(count)) return 0;
  return Math.max(0, Math.min(maxStack, Math.floor(count)));
}

export function clampTorchCount(count: number): number {
  if (!Number.isFinite(count)) return DEFAULT_INITIAL_TORCHES;
  return clampStackCount(count, MAX_TORCH_STACK);
}

export class HotbarState {
  readonly slots: HotbarSlot[];
  private selectedIdx: number;

  constructor(initialIndex = 1, initialTorchCount = DEFAULT_INITIAL_TORCHES) {
    this.slots = createDefaultHotbarSlots(initialTorchCount);
    this.selectedIdx = normalizeSlotIndex(initialIndex);
  }

  get selectedIndex(): number {
    return this.selectedIdx;
  }

  get activeSlot(): HotbarSlot {
    return this.slots[this.selectedIdx];
  }

  get activeItem(): HotbarItemId | null {
    return this.slots[this.selectedIdx].item;
  }

  getTorchCount(): number {
    return this.getItemCount('torch');
  }

  setTorchCount(count: number): void {
    const clamped = clampTorchCount(count);
    // Keep torches anchored in slot 0 when setting legacy torchCount, clearing extra torch slots
    this.slots[0].item = 'torch';
    this.slots[0].label = ITEM_LABELS.torch;
    this.slots[0].count = clamped;
    this.slots[0].maxCount = MAX_TORCH_STACK;
    for (let i = 1; i < HOTBAR_SLOT_COUNT; i++) {
      if (this.slots[i].item === 'torch') {
        this.slots[i].item = null;
        this.slots[i].label = '';
        this.slots[i].count = 0;
      }
    }
  }

  consumeTorch(): boolean {
    // Prefer active slot if holding torches, else first slot with torches
    const active = this.slots[this.selectedIdx];
    if (active.item === 'torch' && (active.count ?? 0) > 0) {
      active.count = (active.count ?? 0) - 1;
      return true;
    }
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const s = this.slots[i];
      if (s.item === 'torch' && (s.count ?? 0) > 0) {
        s.count = (s.count ?? 0) - 1;
        return true;
      }
    }
    return false;
  }

  /** Adds torches back to existing torch slot (capped at 100) or free slots. Returns count actually added. */
  addTorch(amount = 1): number {
    return this.addItem('torch', amount).added;
  }

  getItemCount(item: HotbarItemId): number {
    let total = 0;
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const s = this.slots[i];
      if (s.item === item) total += s.count ?? 0;
    }
    return total;
  }

  /**
   * Adds stackable items into existing matching slots first, then free slots (1–9),
   * stacking strictly up to maxStack (100). Returns total added and slot indices touched.
   */
  addItem(
    item: HotbarItemId,
    amount = 1,
    maxStack = MAX_ITEM_STACK,
  ): { added: number; touchedSlots: number[] } {
    if (!Number.isFinite(amount) || amount <= 0) return { added: 0, touchedSlots: [] };
    let remaining = Math.floor(amount);
    let added = 0;
    const touchedSlots: number[] = [];

    // Pass 1: fill existing matching slots that still have room (< maxStack)
    for (let i = 0; i < HOTBAR_SLOT_COUNT && remaining > 0; i++) {
      const s = this.slots[i];
      if (s.item !== item) continue;
      const cur = s.count ?? 0;
      const room = Math.max(0, maxStack - cur);
      if (room <= 0) continue;
      const take = Math.min(room, remaining);
      s.count = cur + take;
      s.maxCount = maxStack;
      remaining -= take;
      added += take;
      touchedSlots.push(i);
    }

    // Pass 2: occupy first free slots in 1–9 order
    for (let i = 0; i < HOTBAR_SLOT_COUNT && remaining > 0; i++) {
      const s = this.slots[i];
      if (s.item !== null) continue;
      const take = Math.min(maxStack, remaining);
      s.item = item;
      s.label = ITEM_LABELS[item];
      s.count = take;
      s.maxCount = maxStack;
      remaining -= take;
      added += take;
      touchedSlots.push(i);
    }

    return { added, touchedSlots };
  }

  clearWoodAndExtraItems(): void {
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      if (this.slots[i].item !== 'torch') {
        this.slots[i].item = null;
        this.slots[i].label = '';
        this.slots[i].count = 0;
        this.slots[i].maxCount = MAX_ITEM_STACK;
      }
    }
  }

  getSlotsSnapshot(): SavedHotbarSlot[] {
    return this.slots.map((s) => ({
      index: s.index,
      item: s.item,
      count: s.count ?? 0,
    }));
  }

  loadSlotsSnapshot(saved: ReadonlyArray<SavedHotbarSlot> | undefined, fallbackTorchCount = DEFAULT_INITIAL_TORCHES): void {
    const defaults = createDefaultHotbarSlots(fallbackTorchCount);
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      this.slots[i].item = defaults[i].item;
      this.slots[i].label = defaults[i].label;
      this.slots[i].count = defaults[i].count;
      this.slots[i].maxCount = defaults[i].maxCount;
    }
    if (!saved || saved.length === 0) return;

    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      this.slots[i].item = null;
      this.slots[i].label = '';
      this.slots[i].count = 0;
      this.slots[i].maxCount = MAX_ITEM_STACK;
    }
    for (const rec of saved) {
      if (!rec || typeof rec.index !== 'number') continue;
      const idx = Math.floor(rec.index);
      if (idx < 0 || idx >= HOTBAR_SLOT_COUNT) continue;
      if (rec.item === 'torch' || rec.item === 'wood') {
        const cnt = clampStackCount(rec.count, MAX_ITEM_STACK);
        if (cnt <= 0 && rec.item !== 'torch') continue;
        this.slots[idx].item = rec.item;
        this.slots[idx].label = ITEM_LABELS[rec.item];
        this.slots[idx].count = cnt;
        this.slots[idx].maxCount = MAX_ITEM_STACK;
      }
    }
    // Always preserve slot 1 as torch slot even if count is 0 when none existed
    if (!this.slots.some((s) => s.item === 'torch')) {
      const target = this.slots[0].item === null ? this.slots[0] : null;
      if (target) {
        target.item = 'torch';
        target.label = ITEM_LABELS.torch;
        target.count = clampTorchCount(fallbackTorchCount);
        target.maxCount = MAX_TORCH_STACK;
      }
    }
  }

  /** True when the torch slot is selected (even if empty, for slot selection checks). */
  isTorchEquipped(): boolean {
    return this.activeItem === 'torch';
  }

  /** True when the torch slot is selected AND the player actually holds at least 1 torch. */
  isTorchHeld(): boolean {
    return this.activeItem === 'torch' && (this.activeSlot.count ?? 0) > 0;
  }

  selectSlot(index: number): boolean {
    const next = normalizeSlotIndex(index);
    if (next === this.selectedIdx) return false;
    this.selectedIdx = next;
    return true;
  }

  cycle(delta: number): boolean {
    if (!Number.isFinite(delta) || delta === 0) return false;
    const step = delta > 0 ? 1 : -1;
    const next = ((this.selectedIdx + step) % HOTBAR_SLOT_COUNT + HOTBAR_SLOT_COUNT) % HOTBAR_SLOT_COUNT;
    return this.selectSlot(next);
  }
}

export function normalizeSlotIndex(idx: number): number {
  if (!Number.isFinite(idx)) return 0;
  return Math.max(0, Math.min(HOTBAR_SLOT_COUNT - 1, Math.floor(idx)));
}
