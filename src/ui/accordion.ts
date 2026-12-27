/**
 * Reusable single-open glass Accordion with live summary readout, optional header
 * master-control slot (stops toggle propagation), localStorage persistence, and
 * persistent DOM bodies (show/hide rather than destroy/recreate).
 */

import { createAqIcon } from './icons';

export interface AqAccordionSectionDef {
  id: string;
  title: string;
  summary?: string;
  headerRight?: HTMLElement;
  body: HTMLElement;
}

export interface AqAccordionOptions {
  defaultOpenId: string;
  storageKey?: string;
  extraClass?: string;
}

export interface AqAccordionHandle {
  readonly element: HTMLElement;
  setOpen: (id: string) => void;
  getOpenId: () => string;
  setSummary: (id: string, text: string) => void;
  addSection: (def: AqAccordionSectionDef) => void;
}

function readStoredId(key: string | undefined): string | null {
  if (!key) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredId(key: string | undefined, id: string): void {
  if (!key) return;
  try {
    window.localStorage.setItem(key, id);
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function createAqAccordion(opts: AqAccordionOptions): AqAccordionHandle {
  const root = document.createElement('div');
  root.className = ['flex flex-col gap-1.5', opts.extraClass ?? ''].filter(Boolean).join(' ');

  const sections = new Map<
    string,
    {
      item: HTMLElement;
      trigger: HTMLButtonElement;
      summaryEl: HTMLSpanElement;
      bodyWrap: HTMLElement;
      chevron: SVGSVGElement;
    }
  >();

  let openId = readStoredId(opts.storageKey) || opts.defaultOpenId;

  const paintAll = () => {
    for (const [id, entry] of sections) {
      const isOpen = id === openId;
      entry.item.classList.toggle('aq-acc-open', isOpen);
      entry.trigger.setAttribute('aria-expanded', String(isOpen));
      entry.bodyWrap.classList.toggle('hidden', !isOpen);
      entry.chevron.classList.toggle('rotate-180', isOpen);
    }
  };

  const setOpen = (id: string): void => {
    if (!sections.has(id)) return;
    openId = id;
    writeStoredId(opts.storageKey, id);
    paintAll();
  };

  const setSummary = (id: string, text: string): void => {
    const entry = sections.get(id);
    if (!entry) return;
    entry.summaryEl.textContent = text;
    entry.summaryEl.title = text;
  };

  const addSection = (def: AqAccordionSectionDef): void => {
    const item = document.createElement('section');
    item.className = 'aq-acc-item';

    const header = document.createElement('div');
    header.className = 'aq-acc-header';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aq-acc-trigger';
    const bodyId = `aq-acc-body-${def.id}`;
    trigger.setAttribute('aria-controls', bodyId);

    const chevron = createAqIcon('chevronDown', 12, 'aq-acc-chevron aq-ink-muted transition-transform duration-150');
    const titleWrap = document.createElement('span');
    titleWrap.className = 'flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left';

    const titleEl = document.createElement('span');
    titleEl.className = 'aq-section-label truncate leading-none';
    titleEl.textContent = def.title;

    const summaryEl = document.createElement('span');
    summaryEl.className = 'aq-acc-summary aq-readout truncate text-[9px] leading-tight';
    summaryEl.textContent = def.summary ?? '';

    titleWrap.append(titleEl, summaryEl);
    trigger.append(chevron, titleWrap);
    trigger.addEventListener('click', () => setOpen(def.id));
    header.appendChild(trigger);

    if (def.headerRight) {
      const rightSlot = document.createElement('div');
      rightSlot.className = 'aq-acc-right shrink-0';
      rightSlot.addEventListener('click', (e) => e.stopPropagation());
      rightSlot.appendChild(def.headerRight);
      header.appendChild(rightSlot);
    }

    const bodyWrap = document.createElement('div');
    bodyWrap.id = bodyId;
    bodyWrap.className = 'aq-acc-body';
    bodyWrap.appendChild(def.body);

    item.append(header, bodyWrap);
    root.appendChild(item);

    sections.set(def.id, { item, trigger, summaryEl, bodyWrap, chevron });
    paintAll();
  };

  return {
    element: root,
    setOpen,
    getOpenId: () => {
      if (sections.has(openId)) return openId;
      return opts.defaultOpenId;
    },
    setSummary,
    addSection,
  };
}
