/**
 * Reusable glass dropdown menu with keyboard navigation (Up/Down/Home/End/Esc),
 * outside-click dismissal, viewport clamping, and optional persistent items
 * (for two-step destructive confirmations like Delete -> Confirm?).
 */

import { createAqIcon, type AqIconName } from './icons';
import { createAqPopover, type PopoverPlacement } from './popover';

export interface AqDropdownItem {
  id: string;
  label: string;
  icon?: AqIconName;
  variant?: 'default' | 'danger' | 'dangerSolid';
  active?: boolean;
  disabled?: boolean;
  closeOnSelect?: boolean;
  onSelect: (ctx: {
    item: AqDropdownItem;
    button: HTMLButtonElement;
    close: () => void;
    update: (patch: Partial<Pick<AqDropdownItem, 'label' | 'icon' | 'variant' | 'active' | 'disabled'>>) => void;
  }) => void;
}

export interface AqDropdownOptions {
  trigger: HTMLButtonElement;
  items: AqDropdownItem[] | (() => AqDropdownItem[]);
  placement?: PopoverPlacement;
  minWidth?: number;
  ariaLabel?: string;
  onOpenChange?: (open: boolean) => void;
}

export interface AqDropdownHandle {
  open: () => void;
  close: () => void;
  toggle: () => void;
  isOpen: () => boolean;
  dispose: () => void;
}

function paintItemButton(btn: HTMLButtonElement, item: AqDropdownItem): void {
  btn.innerHTML = '';
  btn.disabled = Boolean(item.disabled);
  const variantCls =
    item.variant === 'dangerSolid'
      ? 'aq-menu-item-danger-solid'
      : item.variant === 'danger'
        ? 'aq-menu-item-danger'
        : item.active
          ? 'aq-menu-item-active'
          : '';
  btn.className = ['aq-menu-item', variantCls].filter(Boolean).join(' ');
  if (item.icon) {
    btn.appendChild(createAqIcon(item.icon, 13));
  }
  const span = document.createElement('span');
  span.className = 'flex-1 text-left';
  span.textContent = item.label;
  btn.appendChild(span);
  if (item.active) {
    btn.appendChild(createAqIcon('check', 11));
  }
}

export function createAqDropdown(opts: AqDropdownOptions): AqDropdownHandle {
  const getItems = (): AqDropdownItem[] =>
    typeof opts.items === 'function' ? opts.items() : opts.items;

  let itemButtons: HTMLButtonElement[] = [];

  const popover = createAqPopover({
    anchor: opts.trigger,
    placement: opts.placement ?? 'bottom-start',
    minWidth: opts.minWidth ?? 148,
    maxWidth: 260,
    role: 'menu',
    ariaLabel: opts.ariaLabel,
    extraClass: 'p-1',
    onOpenChange: opts.onOpenChange,
    content: () => {
      const list = document.createElement('div');
      list.className = 'flex flex-col gap-0.5';
      itemButtons = [];

      const items = getItems();
      for (const raw of items) {
        const item: AqDropdownItem = { ...raw };
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', 'menuitem');
        paintItemButton(btn, item);

        const update = (
          patch: Partial<Pick<AqDropdownItem, 'label' | 'icon' | 'variant' | 'active' | 'disabled'>>,
        ) => {
          Object.assign(item, patch);
          paintItemButton(btn, item);
          popover.reposition();
        };

        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (item.disabled) return;
          raw.onSelect({
            item,
            button: btn,
            close: () => popover.close(),
            update,
          });
          if (raw.closeOnSelect !== false) {
            popover.close();
          }
        });

        btn.addEventListener('keydown', (e) => {
          const enabled = itemButtons.filter((b) => !b.disabled);
          const idx = enabled.indexOf(btn);
          if (e.code === 'ArrowDown') {
            e.preventDefault();
            enabled[(idx + 1) % enabled.length]?.focus();
          } else if (e.code === 'ArrowUp') {
            e.preventDefault();
            enabled[(idx - 1 + enabled.length) % enabled.length]?.focus();
          } else if (e.code === 'Home') {
            e.preventDefault();
            enabled[0]?.focus();
          } else if (e.code === 'End') {
            e.preventDefault();
            enabled[enabled.length - 1]?.focus();
          }
        });

        itemButtons.push(btn);
        list.appendChild(btn);
      }

      return list;
    },
  });

  opts.trigger.setAttribute('aria-haspopup', 'menu');
  opts.trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    popover.toggle();
    if (popover.isOpen()) {
      const firstActive = itemButtons.find((b) => b.classList.contains('aq-menu-item-active') && !b.disabled);
      const firstEnabled = itemButtons.find((b) => !b.disabled);
      (firstActive ?? firstEnabled)?.focus();
    }
  });
  opts.trigger.addEventListener('keydown', (e) => {
    if (e.code === 'ArrowDown' || e.code === 'ArrowUp') {
      e.preventDefault();
      if (!popover.isOpen()) {
        popover.open();
        const firstEnabled = itemButtons.find((b) => !b.disabled);
        firstEnabled?.focus();
      }
    }
  });

  return {
    open: () => popover.open(),
    close: () => popover.close(),
    toggle: () => popover.toggle(),
    isOpen: () => popover.isOpen(),
    dispose: () => popover.dispose(),
  };
}
