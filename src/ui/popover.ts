/**
 * Reusable viewport-clamped glass popover anchored to a trigger element.
 * Supports keyboard (Escape-first), outside-click dismissal, touch, and resize repositioning.
 */

import { registerOverlay, unregisterOverlay, type OverlayEntry } from './overlayLayer';

export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';

export interface AqPopoverOptions {
  anchor: HTMLElement;
  content: HTMLElement | (() => HTMLElement);
  placement?: PopoverPlacement;
  minWidth?: number;
  maxWidth?: number;
  extraClass?: string;
  role?: 'dialog' | 'menu' | 'tooltip';
  ariaLabel?: string;
  onOpenChange?: (open: boolean) => void;
}

export interface AqPopoverHandle {
  readonly panel: HTMLElement;
  open: () => void;
  close: () => void;
  toggle: () => void;
  isOpen: () => boolean;
  reposition: () => void;
  dispose: () => void;
}

const VIEWPORT_PAD = 8;
const GAP = 5;

export function positionFloatingPanel(
  panel: HTMLElement,
  anchor: HTMLElement,
  placement: PopoverPlacement = 'bottom-start',
): void {
  const ar = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Measure natural dimensions
  panel.style.left = '0px';
  panel.style.top = '0px';
  panel.style.maxHeight = `${Math.max(120, vh - VIEWPORT_PAD * 2)}px`;
  const pr = panel.getBoundingClientRect();
  const pw = Math.min(pr.width, vw - VIEWPORT_PAD * 2);
  const ph = Math.min(pr.height, vh - VIEWPORT_PAD * 2);

  const preferTop = placement.startsWith('top');
  const preferEnd = placement.endsWith('end');

  let top = preferTop ? ar.top - ph - GAP : ar.bottom + GAP;
  if (!preferTop && top + ph > vh - VIEWPORT_PAD && ar.top - ph - GAP >= VIEWPORT_PAD) {
    top = ar.top - ph - GAP;
  } else if (preferTop && top < VIEWPORT_PAD && ar.bottom + ph + GAP <= vh - VIEWPORT_PAD) {
    top = ar.bottom + GAP;
  }
  top = Math.max(VIEWPORT_PAD, Math.min(top, vh - ph - VIEWPORT_PAD));

  let left = preferEnd ? ar.right - pw : ar.left;
  left = Math.max(VIEWPORT_PAD, Math.min(left, vw - pw - VIEWPORT_PAD));

  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

export function createAqPopover(opts: AqPopoverOptions): AqPopoverHandle {
  const placement = opts.placement ?? 'bottom-start';
  const panel = document.createElement('div');
  panel.className = [
    'hidden aq-popover aq-window-compact aq-scroll fixed z-[70] overflow-x-hidden overflow-y-auto p-2 text-[11px]',
    opts.extraClass ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  if (opts.minWidth) panel.style.minWidth = `${opts.minWidth}px`;
  if (opts.maxWidth) panel.style.maxWidth = `min(${opts.maxWidth}px, calc(100vw - 16px))`;
  else panel.style.maxWidth = 'calc(100vw - 16px)';
  panel.setAttribute('role', opts.role ?? 'dialog');
  if (opts.ariaLabel) panel.setAttribute('aria-label', opts.ariaLabel);

  let isOpen = false;
  let mounted = false;

  const overlayEntry: OverlayEntry = {
    close: () => close(),
    contains: (node: Node) => opts.anchor.contains(node) || panel.contains(node),
  };

  const onWindowChange = () => {
    if (isOpen) reposition();
  };

  const reposition = (): void => {
    if (!isOpen) return;
    positionFloatingPanel(panel, opts.anchor, placement);
  };

  const open = (): void => {
    if (isOpen) return;
    isOpen = true;
    if (typeof opts.content === 'function') {
      panel.innerHTML = '';
      panel.appendChild(opts.content());
    } else if (!panel.hasChildNodes()) {
      panel.appendChild(opts.content);
    }
    if (!mounted) {
      document.body.appendChild(panel);
      mounted = true;
    }
    panel.classList.remove('hidden');
    opts.anchor.setAttribute('aria-expanded', 'true');
    registerOverlay(overlayEntry);
    reposition();
    window.addEventListener('resize', onWindowChange);
    window.addEventListener('scroll', onWindowChange, true);
    opts.onOpenChange?.(true);
  };

  const close = (): void => {
    if (!isOpen) return;
    isOpen = false;
    panel.classList.add('hidden');
    opts.anchor.setAttribute('aria-expanded', 'false');
    unregisterOverlay(overlayEntry);
    window.removeEventListener('resize', onWindowChange);
    window.removeEventListener('scroll', onWindowChange, true);
    opts.onOpenChange?.(false);
  };

  const toggle = (): void => {
    if (isOpen) close();
    else open();
  };

  const dispose = (): void => {
    close();
    panel.remove();
    mounted = false;
  };

  opts.anchor.setAttribute('aria-expanded', 'false');

  return {
    panel,
    open,
    close,
    toggle,
    isOpen: () => isOpen,
    reposition,
    dispose,
  };
}
