import { commands } from '../core/commands';
import { formatChord } from '../core/chord-text';
import { t } from '../core/i18n';
import { menuTarget, type MenuTargetFn } from './contextmenu';
import { h, isPhone } from './dom';
import { icon } from './icons';
import { changed } from './overlay';
import { pushOverlay } from './overlay-open';
import { openPopover, type Anchor, type PopoverHandle } from './popover';
import './form-messages';
import './ui.css';

export interface MenuAction {
  icon: string;
  title: string;
  danger?: boolean;
  run(): void;
}

export interface MenuEntry {
  /** Text or i18n key */
  label: string;
  /** Stable name for tests and styling (a command id) */
  id?: string;
  icon?: string;
  /** Shortcut as registered, e.g. 'Alt+R' */
  keys?: string;
  /** Muted text at the right */
  hint?: string;
  /** Colour of the icon */
  color?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** The menu stays open; `now` then tells whether the entry is checked. */
  keepOpen?: boolean;
  now?(): boolean | undefined;
  /** Drawn as a switch at the right */
  toggle?: boolean;
  submenu?: MenuItem[] | (() => MenuItem[]);
  /** Small buttons at the end of the row (rename, delete …) */
  actions?: MenuAction[];
  /** What a right click or a long press on the row is about */
  about?: MenuTargetFn;
  /** A promise when it takes its time */
  run?(): unknown;
}

/** Entries side by side, for a sheet: with an icon above the name, or short names alone. */
export interface MenuTiles {
  tiles: MenuEntry[];
}

export type MenuItem = MenuEntry | 'separator' | { header: string } | { swatches: MenuEntry[] } | MenuTiles;

export interface MenuOptions {
  align?: 'start' | 'end';
  side?: 'bottom' | 'right' | 'left';
  className?: string;
  /** Show it as a sheet at the bottom of the screen on phones. */
  sheet?: boolean;
  /** Heading of the sheet */
  title?: string;
  /** Opened with the keyboard: the first entry is selected at once. */
  selectFirst?: boolean;
  onClose?: () => void;
}

export interface MenuHandle {
  el: HTMLElement;
  close(): void;
}

const isEntry = (i: MenuItem): i is MenuEntry => typeof i === 'object' && 'label' in i;

/** Menu entry that shows and runs a registered command; null when it does not exist. */
export function commandItem(
  id: string,
  over: Partial<MenuEntry> & { arg?: unknown } = {},
): MenuEntry | null {
  const c = commands.get(id);
  if (!c) return null;
  const { arg, ...rest } = over;
  return {
    id,
    label: c.title,
    icon: c.icon,
    keys: c.keys?.[0],
    checked: c.checked?.(arg),
    disabled: !commands.enabled(id, arg),
    run: () => commands.run(id, arg),
    ...rest,
  };
}

export const compactItems = (items: Array<MenuItem | null | false>): MenuItem[] => {
  const out: MenuItem[] = [];
  for (const it of items) {
    if (!it) continue;
    if (it === 'separator' && (out.length === 0 || out.at(-1) === 'separator')) continue;
    out.push(it);
  }
  if (out.at(-1) === 'separator') out.pop();
  return out;
};

/** Those on the screen: more than one when a row of a menu has a menu of its own. */
const openMenus = new Set<MenuHandle>();

/**
 * Opens a menu at an element or a point. It closes on Escape, a press outside,
 * scrolling, resizing and when the window loses focus.
 */
export function openMenu(
  anchor: Anchor,
  items: MenuItem[],
  opts: MenuOptions = {},
): MenuHandle | null {
  const list = h('div', { class: 'menu', role: 'menu', tabIndex: -1 });
  const previous = document.activeElement as HTMLElement | null;
  let root: MenuList | null = null;
  /** Back and Escape go from a submenu, which has the place of its menu, to that first. */
  const steps: SheetSteps = { of: () => null };
  const onClose = (): void => {
    if (host) openMenus.delete(host);
    root?.dispose();
    if (previous?.isConnected) previous.focus({ preventScroll: true });
    opts.onClose?.();
  };
  const host: PopoverHandle | null =
    opts.sheet && isPhone()
      ? openSheet(list, opts.title, onClose, steps)
      : openPopover(anchor, list, {
          ...opts,
          transient: true,
          className: `menu-pop ${opts.className ?? ''}`,
          onClose,
        });
  if (!host) return null;
  openMenus.add(host);
  // What was chosen may have changed the menu below.
  steps.of = () => root;
  root = new MenuList(list, host, () => [...openMenus].reverse().forEach((m) => m.close()));
  root.show(items);
  host.reposition();
  list.focus({ preventScroll: true });
  if (opts.selectFirst) list.querySelector<HTMLElement>('.menu-item:not(:disabled)')?.focus();
  return host;
}

interface SheetSteps {
  of(): MenuList | null;
}

function openSheet(list: HTMLElement, title: string | undefined, onClose: () => void, steps: SheetSteps): PopoverHandle {
  const panel = h(
    'div',
    { class: 'menu-sheet' },
    h('div', { class: title ? 'menu-sheet-title' : 'menu-sheet-grip' }, title),
    list,
  );
  const el = h('div', { class: 'backdrop sheet' }, panel);
  document.body.append(el);
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    pop();
    window.removeEventListener('resize', close);
    el.remove();
    onClose();
  };
  const pop = pushOverlay({ el, dismiss: close, modal: true, levels: () => steps.of()?.levels ?? 0, up: () => steps.of()?.goUp() });
  window.addEventListener('resize', close);
  el.addEventListener('click', (ev) => {
    if (ev.target === el) close();
  });
  return { el, close, reposition: () => undefined, side: () => 'bottom' };
}

interface OpenChild {
  row: HTMLElement;
  pop: PopoverHandle;
}

/** Where the pointer moved to last. A menu that opens or scrolls under a resting pointer gets "enter" events too; the keyboard's choice must stay then. */
let pointerAt = { x: NaN, y: NaN };
let pointerMoved = false;
const isResting = (ev: PointerEvent): boolean => ev.clientX === pointerAt.x && ev.clientY === pointerAt.y;
document.addEventListener(
  'pointermove',
  (ev) => {
    pointerMoved = !isResting(ev);
    pointerAt = { x: ev.clientX, y: ev.clientY };
  },
  { capture: true, passive: true },
);

/** The rows of one menu level; submenus are further lists beside it (or, on phones, in its place). */
class MenuList {
  private child: OpenChild | null = null;
  private timer = 0;
  private rows: Array<{ el: HTMLButtonElement; text: string; open?: () => void; now?: () => boolean | undefined }> = [];
  private typed = '';
  private typedAt = 0;
  private trail: Array<{ x: number; y: number }> = [];
  private gone = false;

  constructor(
    private readonly list: HTMLElement,
    private readonly host: PopoverHandle,
    private readonly closeAll: () => void,
  ) {
    list.addEventListener('keydown', (ev) => this.onKey(ev));
    list.addEventListener('pointermove', (ev) => {
      this.trail.push({ x: ev.clientX, y: ev.clientY });
      if (this.trail.length > 4) this.trail.shift();
    });
  }

  /** Its popover is closed: submenus go with it, and none opens later from a waiting timer. */
  dispose(): void {
    this.gone = true;
    this.closeChild();
  }

  /** How deep in submenus that have taken the place of their menu, in a sheet */
  levels = 0;
  private up: (() => void) | undefined;
  private title: string | undefined;
  goUp(): void {
    this.up?.();
  }

  show(items: MenuItem[], back?: () => void, title?: string): void {
    this.up = back;
    this.title = title;
    this.closeChild();
    this.rows = [];
    this.list.replaceChildren();
    const gutter = items.some((i) => isEntry(i) && (i.icon || i.checked !== undefined));
    if (back) {
      const el = h(
        'button',
        { type: 'button', class: 'menu-item menu-back', 'aria-label': t('ui.menu.back'), on: { click: back } },
        h('span', { class: 'menu-gutter' }, icon('chevron-left')),
        h('span', { class: 'menu-label' }, title ?? t('ui.menu.back')),
      );
      this.list.append(el);
      this.rows.push({ el, text: '' });
    }
    for (const item of items) this.list.append(this.render(item, items, gutter, back));
  }

  private render(item: MenuItem, items: MenuItem[], gutter: boolean, back?: () => void): HTMLElement {
    if (item === 'separator') return h('div', { class: 'menu-sep', role: 'separator' });
    if (!isEntry(item)) return 'header' in item ? h('div', { class: 'menu-header' }, t(item.header)) : 'tiles' in item ? this.renderTiles(item.tiles) : this.renderSwatches(item.swatches);
    const checkable = item.checked !== undefined;
    const label = t(item.label);
    const el = h(
      'button',
      {
        type: 'button',
        class: `menu-item${item.danger ? ' danger' : ''}${item.checked ? ' checked' : ''}`,
        role: checkable ? 'menuitemcheckbox' : 'menuitem',
        'aria-checked': checkable ? String(item.checked) : undefined,
        'aria-haspopup': item.submenu ? 'menu' : undefined,
        disabled: item.disabled ?? false,
        tabIndex: -1,
        data: { ...(item.id ? { item: item.id } : {}), ...(item.keepOpen ? { stays: '' } : {}) },
      },
      gutter &&
        h('span', { class: 'menu-gutter', style: item.color ? { color: item.color } : undefined }, item.icon ? icon(item.icon) : checkable && !item.toggle ? icon('check', 'menu-check') : null),
      h('span', { class: 'menu-label' }, label),
      item.icon && checkable && !item.toggle ? icon('check', 'menu-tick') : null,
      item.hint ? h('span', { class: 'menu-hint' }, item.hint) : null,
      item.keys ? h('kbd', { class: 'menu-keys' }, formatChord(item.keys)) : null,
      item.toggle ? h('span', { class: 'menu-switch' }) : null,
      item.submenu ? icon('chevron-right', 'menu-arrow') : null,
    );
    this.rows.push({
      el,
      now: item.keepOpen ? item.now : undefined,
      text: label.toLowerCase(),
      open: item.submenu ? () => this.openSub(el, item, items, back, true) : undefined,
    });
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (item.submenu) this.openSub(el, item, items, back, false);
      else this.choose(item);
    });
    if (item.about) menuTarget(el, item.about);
    let waiting = false;
    const over = (ev: PointerEvent): void => {
      // In a sheet a submenu takes the place of the list: only a click may do that.
      if (ev.pointerType === 'touch' || isPhone()) return;
      waiting = ev.type === 'pointerenter' ? isResting(ev) : !pointerMoved;
      if (waiting) return;
      window.clearTimeout(this.timer);
      const act = (): void => {
        el.focus({ preventScroll: true });
        if (item.submenu && !item.disabled) this.openSub(el, item, items, back, false);
        else this.closeChild();
      };
      if (this.child && this.child.row !== el && this.headingForChild(ev)) {
        this.timer = window.setTimeout(act, 320);
        return;
      }
      if (this.child?.row !== el) el.focus({ preventScroll: true });
      this.timer = window.setTimeout(act, 100);
    };
    el.addEventListener('pointerenter', over);
    el.addEventListener('pointermove', (ev) => waiting && over(ev));
    if (!item.actions?.length) return el;
    return h(
      'div',
      { class: 'menu-row' },
      el,
      item.actions.map((a) =>
        h(
          'button',
          {
            type: 'button',
            class: `icon-btn sm${a.danger ? ' danger' : ''}`,
            tip: t(a.title),
            on: {
              click: (ev) => {
                ev.stopPropagation();
                this.closeAll();
                a.run();
              },
            },
          },
          icon(a.icon),
        ),
      ),
    );
  }

  private choose(item: MenuEntry): void {
    if (!item.keepOpen) this.closeAll();
    const done = item.run?.();
    if (!item.keepOpen) return;
    const mark = (): void => this.rows.forEach((r) => r.now && setChecked(r.el, r.now() ?? false));
    mark();
    if (done instanceof Promise) void done.catch(() => undefined).then(mark);
  }

  private renderTiles(items: MenuEntry[]): HTMLElement {
    const icons = items.some((i) => i.icon);
    return h(
      'div',
      { class: `menu-tiles${icons ? ' with-icons' : ''}`, role: 'group' },
      items.map((item) => {
        const label = t(item.label).replace('…', '');
        const checkable = item.checked !== undefined;
        const el = h(
          'button',
          {
            type: 'button',
            class: `menu-item menu-tile${item.checked ? ' checked' : ''}`,
            role: checkable ? 'menuitemcheckbox' : 'menuitem',
            'aria-checked': checkable ? String(item.checked) : undefined,
            'aria-label': item.hint ?? undefined,
            disabled: item.disabled ?? false,
            tabIndex: -1,
            data: item.id ? { item: item.id } : {},
            on: { click: (ev) => (ev.stopPropagation(), this.choose(item)) },
          },
          item.icon ? icon(item.icon) : null,
          h('span', { class: 'menu-label' }, label),
        );
        if (item.about) menuTarget(el, item.about);
        this.rows.push({ el, text: label.toLowerCase() });
        return el;
      }),
    );
  }

  private renderSwatches(items: MenuEntry[]): HTMLElement {
    return h(
      'div',
      { class: 'menu-swatches', role: 'group' },
      items.map((item) => {
        const el = h('button', {
          type: 'button',
          class: 'menu-item menu-swatch',
          role: 'menuitemcheckbox',
          tip: t(item.label),
          'aria-label': t(item.label),
          disabled: item.disabled ?? false,
          tabIndex: -1,
          style: { background: item.color ?? 'none' },
          data: { ...(item.id ? { item: item.id } : {}), ...(item.keepOpen ? { stays: '' } : {}) },
          on: { click: (ev) => (ev.stopPropagation(), this.choose(item)) },
        });
        setChecked(el, item.checked ?? false);
        this.rows.push({ el, text: t(item.label).toLowerCase(), now: item.keepOpen ? item.now : undefined });
        return el;
      }),
    );
  }

  /**
   * Is the pointer moving towards the open submenu? Then rows it crosses on the way do
   * not take over: the target must lie in the wedge from where it came to the submenu's near edge.
   */
  private headingForChild(ev: PointerEvent): boolean {
    const from = this.trail[0];
    if (!this.child || !from) return false;
    const r = this.child.pop.el.getBoundingClientRect();
    const edge = this.child.pop.side() === 'left' ? r.right : r.left;
    const run = edge - from.x;
    const dx = ev.clientX - from.x;
    if (Math.sign(run) !== Math.sign(dx) || dx === 0) return false;
    const y = from.y + ((ev.clientY - from.y) / dx) * run;
    return y >= r.top - 20 && y <= r.bottom + 20;
  }

  private closeChild(): void {
    window.clearTimeout(this.timer);
    this.child?.pop.close();
    this.child = null;
  }

  private openSub(
    row: HTMLButtonElement,
    item: MenuEntry,
    siblings: MenuItem[],
    back: (() => void) | undefined,
    focus: boolean,
  ): void {
    window.clearTimeout(this.timer);
    if (this.gone) return;
    if (this.child?.row === row) {
      if (focus) firstRow(this.child.pop.el)?.focus();
      return;
    }
    const sub = typeof item.submenu === 'function' ? item.submenu() : (item.submenu ?? []);
    if (isPhone()) {
      const at = this.list.scrollTop;
      const { title } = this;
      this.show(sub, () => {
        this.levels--;
        this.show(siblings, back, title);
        this.list.scrollTop = at;
        this.host.reposition();
        changed();
      }, t(item.label));
      this.levels++;
      changed();
      this.list.scrollTop = 0;
      this.host.reposition();
      return;
    }
    this.closeChild();
    const el = h('div', { class: 'menu', role: 'menu', tabIndex: -1 });
    let list: MenuList | null = null;
    const pop = openPopover(row, el, {
      side: this.host.side() === 'left' ? 'left' : 'right',
      gap: -3,
      className: 'menu-pop',
      transient: true,
      keepOnAnchor: true,
      onEscape: () => {
        this.closeChild();
        row.focus();
      },
      onClose: () => {
        list?.dispose();
        if (this.child?.pop === pop) this.child = null;
      },
    });
    if (!pop) return;
    list = new MenuList(el, pop, this.closeAll);
    list.show(sub);
    pop.reposition();
    this.child = { row, pop };
    el.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowLeft' || ev.defaultPrevented) return;
      ev.preventDefault();
      this.closeChild();
      row.focus();
    });
    if (focus) firstRow(el)?.focus();
  }

  private onKey(ev: KeyboardEvent): void {
    const enabled = this.rows.filter((r) => !r.el.disabled);
    if (enabled.length === 0) return;
    const at = enabled.findIndex((r) => r.el === document.activeElement);
    let next = -1;
    if (ev.key === 'ArrowDown') next = (at + 1) % enabled.length;
    else if (ev.key === 'ArrowUp') next = at <= 0 ? enabled.length - 1 : at - 1;
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = enabled.length - 1;
    else if ((ev.key === 'ArrowRight' && isSwatch(enabled[at]) && isSwatch(enabled[at + 1])) || (ev.key === 'ArrowLeft' && isSwatch(enabled[at]) && isSwatch(enabled[at - 1]))) next = at + (ev.key === 'ArrowRight' ? 1 : -1);
    else if (ev.key === 'ArrowRight') {
      if (!enabled[at]?.open) return;
      ev.preventDefault();
      enabled[at].open?.();
      return;
    } else if (ev.key.length === 1 && (ev.key !== ' ' || this.isTyping()) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      next = this.typeAhead(ev.key.toLowerCase(), enabled, at);
    } else return;
    ev.preventDefault();
    ev.stopPropagation();
    if (next >= 0) enabled[next].el.focus();
  }

  /** A space within a name being typed belongs to it, otherwise it runs the entry. */
  private isTyping(): boolean {
    return this.typed !== '' && performance.now() - this.typedAt < 700;
  }

  /** Typing letters selects the next entry that starts with them. */
  private typeAhead(key: string, rows: Array<{ text: string }>, at: number): number {
    const now = performance.now();
    this.typed = this.isTyping() ? this.typed + key : key;
    this.typedAt = now;
    const same = Array.from(this.typed).every((c) => c === key);
    const want = same ? key : this.typed;
    const start = same ? at + 1 : Math.max(at, 0);
    for (let i = 0; i < rows.length; i++) {
      const k = (start + i) % rows.length;
      if (rows[k].text.startsWith(want)) return k;
    }
    return -1;
  }
}

const isSwatch = (r: { el: HTMLElement } | undefined): boolean => r?.el.classList.contains('menu-swatch') ?? false;

function setChecked(el: HTMLElement, on: boolean): void {
  el.classList.toggle('checked', on);
  el.setAttribute('aria-checked', String(on));
}

const firstRow = (el: HTMLElement): HTMLElement | null =>
  el.querySelector<HTMLElement>('.menu-item:not(:disabled)');
