/**
 * Reusable tap- and keyboard-accessible "i" info tooltip and "?" help button
 * backed by the shared glass popover (Escape-first, outside-click close, never clips).
 */

import { createAqIcon } from './icons';
import { createAqPopover, type PopoverPlacement } from './popover';

export interface AqInfoTooltipOptions {
  text?: string;
  title?: string;
  lines?: ReadonlyArray<string | [string, string]>;
  kind?: 'info' | 'help';
  placement?: PopoverPlacement;
  ariaLabel?: string;
  overlayChip?: boolean;
  extraClass?: string;
}

export interface AqInfoTooltipHandle {
  readonly button: HTMLButtonElement;
  close: () => void;
  dispose: () => void;
}

function buildContent(opts: AqInfoTooltipOptions): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'flex max-w-[260px] flex-col gap-1.5 px-1 py-0.5 leading-snug';

  if (opts.title) {
    const heading = document.createElement('div');
    heading.className = 'aq-section-label border-b aq-divider pb-1';
    heading.textContent = opts.title;
    wrap.appendChild(heading);
  }

  if (opts.text) {
    const p = document.createElement('p');
    p.className = 'aq-ink text-[11px] leading-snug';
    p.textContent = opts.text;
    wrap.appendChild(p);
  }

  if (opts.lines && opts.lines.length > 0) {
    const list = document.createElement('div');
    list.className = 'flex flex-col gap-1';
    for (const entry of opts.lines) {
      if (typeof entry === 'string') {
        const line = document.createElement('div');
        line.className = 'aq-ink-muted text-[10px] leading-snug';
        line.textContent = entry;
        list.appendChild(line);
      } else {
        const row = document.createElement('div');
        row.className = 'flex items-center justify-between gap-3 text-[10px]';
        const k = document.createElement('kbd');
        k.className = 'aq-kbd shrink-0 px-1.5 py-0.5 text-[9px] font-bold';
        k.textContent = entry[0];
        const v = document.createElement('span');
        v.className = 'aq-ink text-right';
        v.textContent = entry[1];
        row.append(k, v);
        list.appendChild(row);
      }
    }
    wrap.appendChild(list);
  }

  return wrap;
}

export function createAqInfoTooltip(opts: AqInfoTooltipOptions): AqInfoTooltipHandle {
  const kind = opts.kind ?? 'info';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = [
    opts.overlayChip ? 'aq-help-chip' : 'aq-info-btn',
    opts.extraClass ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  btn.setAttribute('aria-label', opts.ariaLabel ?? (kind === 'help' ? 'Show controls' : 'More information'));
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.appendChild(createAqIcon(kind === 'help' ? 'help' : 'info', kind === 'help' ? 13 : 12));

  const popover = createAqPopover({
    anchor: btn,
    content: () => buildContent(opts),
    placement: opts.placement ?? (kind === 'help' ? 'top-end' : 'bottom-end'),
    maxWidth: 280,
    role: 'dialog',
    ariaLabel: opts.title ?? (kind === 'help' ? 'Controls help' : 'Information'),
  });

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    popover.toggle();
  });

  return {
    button: btn,
    close: () => popover.close(),
    dispose: () => popover.dispose(),
  };
}
