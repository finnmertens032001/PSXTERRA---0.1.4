/**
 * Shared floating-layer stack so Escape closes the topmost open dropdown,
 * popover, or tooltip before any screen-level Escape handler runs.
 */

export interface OverlayEntry {
  close: () => void;
  contains: (node: Node) => boolean;
}

const openStack: OverlayEntry[] = [];
let listenersBound = false;

function handleCaptureKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' && e.code !== 'Escape') return;
  if (openStack.length === 0) return;
  const top = openStack[openStack.length - 1];
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
  top.close();
}

function handleCapturePointerDown(e: PointerEvent): void {
  if (openStack.length === 0) return;
  const target = e.target as Node | null;
  if (!target) return;
  for (let i = openStack.length - 1; i >= 0; i--) {
    const entry = openStack[i];
    if (entry.contains(target)) break;
    entry.close();
  }
}

function ensureListeners(): void {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('keydown', handleCaptureKeyDown, true);
  document.addEventListener('pointerdown', handleCapturePointerDown, true);
}

export function registerOverlay(entry: OverlayEntry): void {
  ensureListeners();
  const idx = openStack.indexOf(entry);
  if (idx >= 0) openStack.splice(idx, 1);
  openStack.push(entry);
}

export function unregisterOverlay(entry: OverlayEntry): void {
  const idx = openStack.indexOf(entry);
  if (idx >= 0) openStack.splice(idx, 1);
}

export function hasOpenOverlay(): boolean {
  return openStack.length > 0;
}
