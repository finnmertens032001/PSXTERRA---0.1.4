/**
 * Pure 9-slot Minecraft-style hotbar state (slots 1–9) with stack count support (up to 100 per slot).
 * Supports torches and 6 grouped PS1 wood types (migrating legacy 'wood' saves to 'wood_oak').
 * ZERO Three.js or DOM imports so it is directly unit-testable.
 */

import {
  FLOOR_ITEM_LABELS,
  isFloorItemId,
  isPlankItemId,
  isWoodItemId,
  PLANK_ITEM_LABELS,
  WOOD_ITEM_LABELS,
  type FloorItemId,
  type PlankItemId,
  type WoodItemId,
} from './woodTypes';

export type StoneToolItemId = 'stone_sword' | 'stone_axe' | 'stone_pickaxe';

export const STONE_TOOL_ITEM_IDS: ReadonlyArray<StoneToolItemId> = [
  'stone_sword',
  'stone_axe',
  'stone_pickaxe',
];

export function isStoneToolItemId(raw: unknown): raw is StoneToolItemId {
  return raw === 'stone_sword' || raw === 'stone_axe' || raw === 'stone_pickaxe';
}

export type HotbarItemId = 'torch' | 'campfire' | WoodItemId | PlankItemId | FloorItemId | 'stick' | 'stone' | StoneToolItemId;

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
  item: HotbarItemId | 'wood' | null;
  count: number;
}

export interface SlotLocation {
  section: 'hotbar' | 'bag';
  index: number;
}

export const HOTBAR_SLOT_COUNT = 9;
export const BAG_SLOT_COUNT = 27;
export const MAX_ITEM_STACK = 100;
export const MAX_TORCH_STACK = MAX_ITEM_STACK;
export const MAX_WOOD_STACK = MAX_ITEM_STACK;
export const DEFAULT_INITIAL_TORCHES = 16;

const ITEM_LABELS: Readonly<Record<HotbarItemId, string>> = {
  torch: 'Torch',
  campfire: 'Campfire Kit',
  ...WOOD_ITEM_LABELS,
  ...PLANK_ITEM_LABELS,
  ...FLOOR_ITEM_LABELS,
  stick: 'Stick',
  stone: 'Stone',
  stone_sword: 'Stone Sword',
  stone_axe: 'Stone Axe',
  stone_pickaxe: 'Stone Pickaxe',
};

export function normalizeItemId(raw: unknown): HotbarItemId | null {
  if (raw === 'torch') return 'torch';
  if (raw === 'campfire') return 'campfire';
  if (raw === 'stone') return 'stone';
  if (raw === 'stick') return 'stick';
  // Legacy save migrations into the 3 kept wood families (Oak, Spruce/Pine, Birch)
  if (raw === 'wood' || raw === 'wood_palm' || raw === 'wood_savanna' || raw === 'wood_dead') return 'wood_oak';
  if (raw === 'wood_grey') return 'wood_birch';
  if (raw === 'plank_palm' || raw === 'plank_savanna' || raw === 'plank_dead') return 'plank_oak';
  if (raw === 'plank_grey') return 'plank_birch';
  if (raw === 'floor_palm' || raw === 'floor_savanna' || raw === 'floor_dead') return 'floor_oak';
  if (raw === 'floor_grey') return 'floor_birch';
  if (isStoneToolItemId(raw)) return raw;
  if (isWoodItemId(raw)) return raw;
  if (isPlankItemId(raw)) return raw;
  if (isFloorItemId(raw)) return raw;
  return null;
}

export function getItemLabel(item: HotbarItemId | null): string {
  return item ? ITEM_LABELS[item] : '';
}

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

export function createEmptyBagSlots(): HotbarSlot[] {
  const slots: HotbarSlot[] = [];
  for (let i = 0; i < BAG_SLOT_COUNT; i++) {
    slots.push({ index: i, item: null, label: '', count: 0, maxCount: MAX_ITEM_STACK });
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
  readonly bagSlots: HotbarSlot[];
  private selectedIdx: number;

  constructor(initialIndex = 1, initialTorchCount = DEFAULT_INITIAL_TORCHES) {
    this.slots = createDefaultHotbarSlots(initialTorchCount);
    this.bagSlots = createEmptyBagSlots();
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

  getSlotAt(loc: SlotLocation): HotbarSlot | null {
    const arr = loc.section === 'hotbar' ? this.slots : this.bagSlots;
    const idx = Math.floor(loc.index);
    if (!Number.isFinite(idx) || idx < 0 || idx >= arr.length) return null;
    return arr[idx];
  }

  /** Moves, stacks (up to 100 for identical items), or swaps two inventory slots. */
  moveOrSwapSlot(from: SlotLocation, to: SlotLocation): boolean {
    if (from.section === to.section && from.index === to.index) return false;
    const src = this.getSlotAt(from);
    const dst = this.getSlotAt(to);
    if (!src || !dst || src.item === null) return false;
    const srcCnt = src.count ?? 0;
    if (srcCnt <= 0 && src.item !== 'torch') return false;

    const dstCnt = dst.count ?? 0;
    const maxStack = dst.maxCount ?? MAX_ITEM_STACK;

    // Empty destination: move entire stack
    if (dst.item === null) {
      dst.item = src.item;
      dst.label = src.label;
      dst.count = srcCnt;
      dst.maxCount = src.maxCount ?? MAX_ITEM_STACK;
      src.item = null;
      src.label = '';
      src.count = 0;
      src.maxCount = MAX_ITEM_STACK;
      return true;
    }

    // Identical item with room: merge up to maxStack (100)
    if (dst.item === src.item && dstCnt < maxStack) {
      const move = Math.min(maxStack - dstCnt, srcCnt);
      dst.count = dstCnt + move;
      const rem = srcCnt - move;
      if (rem <= 0 && src.item !== 'torch') {
        src.item = null;
        src.label = '';
        src.count = 0;
      } else if (rem <= 0 && src.item === 'torch') {
        src.item = null;
        src.label = '';
        src.count = 0;
      } else {
        src.count = rem;
      }
      return move > 0;
    }

    // Different items (or destination already full): swap stacks cleanly
    const tmpItem = dst.item;
    const tmpLabel = dst.label;
    const tmpCount = dstCnt;
    const tmpMax = dst.maxCount ?? MAX_ITEM_STACK;
    dst.item = src.item;
    dst.label = src.label;
    dst.count = srcCnt;
    dst.maxCount = src.maxCount ?? MAX_ITEM_STACK;
    src.item = tmpItem;
    src.label = tmpLabel;
    src.count = tmpCount;
    src.maxCount = tmpMax;
    return true;
  }

  getTorchCount(): number {
    return this.getInventoryItemCount('torch');
  }

  setTorchCount(count: number): void {
    const clamped = clampTorchCount(count);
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
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      const s = this.bagSlots[i];
      if (s.item === 'torch' && (s.count ?? 0) > 0) {
        s.count = (s.count ?? 0) - 1;
        if (s.count <= 0) {
          s.item = null;
          s.label = '';
          s.count = 0;
        }
        return true;
      }
    }
    return false;
  }

  /** Adds torches back to existing torch slot (capped at 100) or free slots. Returns count actually added. */
  addTorch(amount = 1): number {
    return this.addItem('torch', amount, MAX_TORCH_STACK, true).added;
  }

  getItemCount(item: HotbarItemId): number {
    let total = 0;
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const s = this.slots[i];
      if (s.item === item) total += s.count ?? 0;
    }
    return total;
  }

  /** Total count of an item across both hotbar (1–9) and backpack bag (27 slots). */
  getInventoryItemCount(item: HotbarItemId): number {
    let total = this.getItemCount(item);
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      const s = this.bagSlots[i];
      if (s.item === item) total += s.count ?? 0;
    }
    return total;
  }

  /** Total count across all wood types combined (hotbar only). */
  getTotalWoodCount(): number {
    let total = 0;
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const s = this.slots[i];
      if (isWoodItemId(s.item)) total += s.count ?? 0;
    }
    return total;
  }

  /** Total count across all wood types combined (hotbar + backpack bag). */
  getInventoryTotalWoodCount(): number {
    let total = this.getTotalWoodCount();
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      const s = this.bagSlots[i];
      if (isWoodItemId(s.item)) total += s.count ?? 0;
    }
    return total;
  }

  /** Consumes `amount` of an exact item across bag first, then hotbar. Returns per-slot deltas for rollback. */
  consumeInventoryItem(
    item: HotbarItemId,
    amount: number,
  ): { ok: boolean; touchedHotbar: number[]; touchedBag: number[] } {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: true, touchedHotbar: [], touchedBag: [] };
    }
    const need = Math.floor(amount);
    if (this.getInventoryItemCount(item) < need) {
      return { ok: false, touchedHotbar: [], touchedBag: [] };
    }
    let remaining = need;
    const touchedBag: number[] = [];
    const touchedHotbar: number[] = [];

    for (let i = BAG_SLOT_COUNT - 1; i >= 0 && remaining > 0; i--) {
      const s = this.bagSlots[i];
      if (s.item !== item || (s.count ?? 0) <= 0) continue;
      const take = Math.min(s.count ?? 0, remaining);
      s.count = (s.count ?? 0) - take;
      if (s.count <= 0) {
        s.item = null;
        s.label = '';
        s.count = 0;
      }
      remaining -= take;
      touchedBag.push(i);
    }

    for (let i = HOTBAR_SLOT_COUNT - 1; i >= 0 && remaining > 0; i--) {
      const s = this.slots[i];
      if (s.item !== item || (s.count ?? 0) <= 0) continue;
      const take = Math.min(s.count ?? 0, remaining);
      s.count = (s.count ?? 0) - take;
      if (s.count <= 0 && item !== 'torch') {
        s.item = null;
        s.label = '';
        s.count = 0;
      }
      remaining -= take;
      touchedHotbar.push(i);
    }

    return { ok: true, touchedHotbar, touchedBag };
  }

  /** Consumes `amount` of any wood type across bag first, then hotbar. */
  consumeInventoryAnyWood(
    amount: number,
  ): { ok: boolean; touchedHotbar: number[]; touchedBag: number[]; consumed: Array<{ loc: SlotLocation; item: HotbarItemId; count: number }> } {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: true, touchedHotbar: [], touchedBag: [], consumed: [] };
    }
    const need = Math.floor(amount);
    if (this.getInventoryTotalWoodCount() < need) {
      return { ok: false, touchedHotbar: [], touchedBag: [], consumed: [] };
    }
    let remaining = need;
    const touchedBag: number[] = [];
    const touchedHotbar: number[] = [];
    const consumed: Array<{ loc: SlotLocation; item: HotbarItemId; count: number }> = [];

    for (let i = BAG_SLOT_COUNT - 1; i >= 0 && remaining > 0; i--) {
      const s = this.bagSlots[i];
      if (!isWoodItemId(s.item) || (s.count ?? 0) <= 0) continue;
      const take = Math.min(s.count ?? 0, remaining);
      consumed.push({ loc: { section: 'bag', index: i }, item: s.item, count: take });
      s.count = (s.count ?? 0) - take;
      if (s.count <= 0) {
        s.item = null;
        s.label = '';
        s.count = 0;
      }
      remaining -= take;
      touchedBag.push(i);
    }

    for (let i = HOTBAR_SLOT_COUNT - 1; i >= 0 && remaining > 0; i--) {
      const s = this.slots[i];
      if (!isWoodItemId(s.item) || (s.count ?? 0) <= 0) continue;
      const take = Math.min(s.count ?? 0, remaining);
      consumed.push({ loc: { section: 'hotbar', index: i }, item: s.item, count: take });
      s.count = (s.count ?? 0) - take;
      if (s.count <= 0) {
        s.item = null;
        s.label = '';
        s.count = 0;
      }
      remaining -= take;
      touchedHotbar.push(i);
    }

    return { ok: true, touchedHotbar, touchedBag, consumed };
  }

  /** Total count across all plank types combined (hotbar + backpack bag). */
  getInventoryTotalPlankCount(): number {
    let total = 0;
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const s = this.slots[i];
      if (isPlankItemId(s.item)) total += s.count ?? 0;
    }
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      const s = this.bagSlots[i];
      if (isPlankItemId(s.item)) total += s.count ?? 0;
    }
    return total;
  }

  /** Total count across all wooden floor types combined (hotbar + backpack bag). */
  getInventoryTotalFloorCount(): number {
    let total = 0;
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const s = this.slots[i];
      if (isFloorItemId(s.item)) total += s.count ?? 0;
    }
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      const s = this.bagSlots[i];
      if (isFloorItemId(s.item)) total += s.count ?? 0;
    }
    return total;
  }

  /** Consumes `amount` of any plank type across bag first, then hotbar. */
  consumeInventoryAnyPlank(
    amount: number,
  ): { ok: boolean; touchedHotbar: number[]; touchedBag: number[] } {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { ok: true, touchedHotbar: [], touchedBag: [] };
    }
    const need = Math.floor(amount);
    if (this.getInventoryTotalPlankCount() < need) {
      return { ok: false, touchedHotbar: [], touchedBag: [] };
    }
    let remaining = need;
    const touchedBag: number[] = [];
    const touchedHotbar: number[] = [];

    for (let i = BAG_SLOT_COUNT - 1; i >= 0 && remaining > 0; i--) {
      const s = this.bagSlots[i];
      if (!isPlankItemId(s.item) || (s.count ?? 0) <= 0) continue;
      const take = Math.min(s.count ?? 0, remaining);
      s.count = (s.count ?? 0) - take;
      if (s.count <= 0) {
        s.item = null;
        s.label = '';
        s.count = 0;
      }
      remaining -= take;
      touchedBag.push(i);
    }

    for (let i = HOTBAR_SLOT_COUNT - 1; i >= 0 && remaining > 0; i--) {
      const s = this.slots[i];
      if (!isPlankItemId(s.item) || (s.count ?? 0) <= 0) continue;
      const take = Math.min(s.count ?? 0, remaining);
      s.count = (s.count ?? 0) - take;
      if (s.count <= 0) {
        s.item = null;
        s.label = '';
        s.count = 0;
      }
      remaining -= take;
      touchedHotbar.push(i);
    }

    return { ok: true, touchedHotbar, touchedBag };
  }

  /** Checks how many units of `item` can currently fit into hotbar (and optionally bag). */
  getAvailableRoom(item: HotbarItemId, maxStack = MAX_ITEM_STACK, includeBag = true): number {
    let room = 0;
    for (let i = 0; i < HOTBAR_SLOT_COUNT; i++) {
      const s = this.slots[i];
      if (s.item === item) room += Math.max(0, maxStack - (s.count ?? 0));
      else if (s.item === null) room += maxStack;
    }
    if (includeBag) {
      for (let i = 0; i < BAG_SLOT_COUNT; i++) {
        const s = this.bagSlots[i];
        if (s.item === item) room += Math.max(0, maxStack - (s.count ?? 0));
        else if (s.item === null) room += maxStack;
      }
    }
    return room;
  }

  /**
   * Adds stackable items into existing matching slots first, then free slots (1–9),
   * and optionally spills into the 27-slot backpack bag when `includeBag` is true.
   */
  addItem(
    item: HotbarItemId,
    amount = 1,
    maxStack = MAX_ITEM_STACK,
    includeBag = false,
  ): { added: number; touchedSlots: number[]; touchedBagSlots: number[] } {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { added: 0, touchedSlots: [], touchedBagSlots: [] };
    }
    let remaining = Math.floor(amount);
    let added = 0;
    const touchedSlots: number[] = [];
    const touchedBagSlots: number[] = [];

    // Pass 1: fill existing matching hotbar slots (< maxStack)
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

    // Pass 2: occupy first free hotbar slots in 1–9 order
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

    if (includeBag && remaining > 0) {
      // Pass 3: fill existing matching backpack slots (< maxStack)
      for (let i = 0; i < BAG_SLOT_COUNT && remaining > 0; i++) {
        const s = this.bagSlots[i];
        if (s.item !== item) continue;
        const cur = s.count ?? 0;
        const room = Math.max(0, maxStack - cur);
        if (room <= 0) continue;
        const take = Math.min(room, remaining);
        s.count = cur + take;
        s.maxCount = maxStack;
        remaining -= take;
        added += take;
        touchedBagSlots.push(i);
      }

      // Pass 4: occupy first free backpack slots
      for (let i = 0; i < BAG_SLOT_COUNT && remaining > 0; i++) {
        const s = this.bagSlots[i];
        if (s.item !== null) continue;
        const take = Math.min(maxStack, remaining);
        s.item = item;
        s.label = ITEM_LABELS[item];
        s.count = take;
        s.maxCount = maxStack;
        remaining -= take;
        added += take;
        touchedBagSlots.push(i);
      }
    }

    return { added, touchedSlots, touchedBagSlots };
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
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      this.bagSlots[i].item = null;
      this.bagSlots[i].label = '';
      this.bagSlots[i].count = 0;
      this.bagSlots[i].maxCount = MAX_ITEM_STACK;
    }
  }

  getSlotsSnapshot(): SavedHotbarSlot[] {
    return this.slots.map((s) => ({
      index: s.index,
      item: s.item,
      count: s.count ?? 0,
    }));
  }

  getBagSnapshot(): SavedHotbarSlot[] {
    const out: SavedHotbarSlot[] = [];
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      const s = this.bagSlots[i];
      if (s.item === null) continue;
      out.push({
        index: s.index,
        item: s.item,
        count: s.count ?? 0,
      });
    }
    return out;
  }

  loadBagSnapshot(saved: ReadonlyArray<SavedHotbarSlot> | undefined): void {
    for (let i = 0; i < BAG_SLOT_COUNT; i++) {
      this.bagSlots[i].item = null;
      this.bagSlots[i].label = '';
      this.bagSlots[i].count = 0;
      this.bagSlots[i].maxCount = MAX_ITEM_STACK;
    }
    if (!saved || saved.length === 0) return;
    for (const rec of saved) {
      if (!rec || typeof rec.index !== 'number') continue;
      const idx = Math.floor(rec.index);
      if (idx < 0 || idx >= BAG_SLOT_COUNT) continue;
      const item = normalizeItemId(rec.item);
      if (!item) continue;
      const cnt = clampStackCount(rec.count, MAX_ITEM_STACK);
      if (cnt <= 0) continue;
      this.bagSlots[idx].item = item;
      this.bagSlots[idx].label = ITEM_LABELS[item];
      this.bagSlots[idx].count = cnt;
      this.bagSlots[idx].maxCount = MAX_ITEM_STACK;
    }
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
      const item = normalizeItemId(rec.item);
      if (!item) continue;
      const cnt = clampStackCount(rec.count, MAX_ITEM_STACK);
      if (cnt <= 0 && item !== 'torch') continue;
      this.slots[idx].item = item;
      this.slots[idx].label = ITEM_LABELS[item];
      this.slots[idx].count = cnt;
      this.slots[idx].maxCount = MAX_ITEM_STACK;
    }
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

  /** True when a Campfire Kit slot is selected AND count > 0. */
  isCampfireHeld(): boolean {
    return this.activeItem === 'campfire' && (this.activeSlot.count ?? 0) > 0;
  }

  /** Returns the active wood item ID if selected and count > 0, else null. */
  getHeldWoodItem(): WoodItemId | null {
    const slot = this.activeSlot;
    return isWoodItemId(slot.item) && (slot.count ?? 0) > 0 ? slot.item : null;
  }

  /** Returns the active non-torch hand item (campfire, wood, plank, floor, stick, stone, or stone tool) if selected and count > 0. */
  getHeldHandItem(): 'campfire' | WoodItemId | PlankItemId | FloorItemId | 'stick' | 'stone' | StoneToolItemId | null {
    const slot = this.activeSlot;
    if ((slot.count ?? 0) <= 0 || slot.item === null || slot.item === 'torch') return null;
    return slot.item;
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
