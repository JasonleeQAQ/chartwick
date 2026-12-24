import pin from 'lucide-static/icons/pin.svg?raw';
import { type Command, commands } from '../../core/commands';
import type { ContextEntry, MenuProvider } from '../../core/contextmenu';
import type { Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { registerIcons } from '../../ui/icons';
import type { MenuAction } from '../../ui/menu';
import { toast } from '../../ui/toast';
import './find-messages';
import { market, mt } from './market';
import { presetIds, type PresetId } from './model';
import { movedTo, readPins } from './pin-order';
import { openedAs, screens } from './screens';
import { marketKey } from './state';

registerIcons({ pin });

/** Screens as buttons in the bar: `preset:gainers` or the id of a saved one, in the order the user gave them. Each market has its own. */
type Arg = { preset?: PresetId; id?: string; by?: number };
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
const MOST = 20;
export interface Pin {
  key: string;
  name: string;
  arg: { preset: PresetId } | { id: string };
}

export const pins = {
  keys: (): string[] => readPins(prefs.get<unknown>(marketKey('pins'), [])),
  set: (keys: string[]): void => prefs.set(marketKey('pins'), keys),
  /** Those that are still there */
  list: (): Pin[] =>
    pins.keys().flatMap((key): Pin[] => {
      const preset = presetIds(market.now).find((p) => key === `preset:${p}`);
      if (preset) return [{ key, name: mt(`mkt.preset.${preset}`), arg: { preset } }];
      const own = screens.list().find((d) => d.id === key);
      return own ? [{ key, name: own.data.name, arg: { id: key } }] : [];
    }),
  on: (fn: () => void): Unsub => prefs.on(marketKey('pins'), fn),
};

/** The screen that is named, else the open one; '' for none that has a name */
function meant(raw: unknown): string {
  const { preset, id } = read(raw);
  if (preset) return `preset:${preset}`;
  if (id) return id;
  const { preset: p, own } = openedAs();
  return p ? `preset:${p}` : (own?.id ?? '');
}
const shown = (raw: unknown): boolean => pins.keys().includes(meant(raw));

/** Moves it among those that are shown: ids of deleted screens may lie between them. */
function step(key: string, by: number): string[] | null {
  const there = pins.list().map((p) => p.key);
  const other = there[there.indexOf(key) + by];
  if (!there.includes(key) || !other) return null;
  const all = pins.keys();
  return movedTo(all, key, all.indexOf(other) + (by > 0 ? 1 : 0));
}

export const pinCommands = (): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  return [
    {
      ...hidden,
      id: 'markets.pin',
      title: 'mkt.pin',
      icon: 'pin',
      checked: shown,
      when: (raw) => meant(raw) !== '',
      run: (raw) => {
        const key = meant(raw);
        const now = pins.keys();
        if (now.includes(key)) return pins.set(now.filter((x) => x !== key));
        const live = pins.list().map((p) => p.key);
        if (live.length >= MOST) return void toast({ title: t('mkt.pin.full', { n: MOST }) });
        pins.set([...live, key]);
      },
    },
    { ...hidden, id: 'markets.pinMove', title: 'mkt.pin.left', icon: 'chevron-left', when: (raw) => step(meant(raw), read(raw).by ?? 0) !== null, run: (raw) => { const next = step(meant(raw), read(raw).by ?? 0); if (next) pins.set(next); } },
  ];
};

/** The small button beside a screen in the menu of all screens */
export const pinAction = (arg: Pin['arg']): MenuAction => ({ icon: 'pin', title: shown(arg) ? 'mkt.pin.off' : 'mkt.pin', run: () => commands.run('markets.pin', arg) });

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });
export const pinMenu: MenuProvider = (x) => {
  const { arg, key } = x.data as Pin;
  const own = 'id' in arg;
  const now = openedAs();
  const open = own ? now.own?.id === arg.id : now.preset === arg.preset;
  return [
    { id: 'open', order: 10, items: [cmd('markets.screen', arg, { label: 'mkt.pin.open', icon: 'folder', checked: false })] },
    { id: 'screen', order: 20, items: [own && open && now.changed && cmd('markets.save'), own && cmd('markets.renameScreen', arg), own && cmd('markets.copyScreen', arg)] },
    { id: 'alert', order: 30, items: [own && cmd('markets.alertScreen', arg)] },
    { id: 'place', order: 40, items: [step(key, -1) !== null && cmd('markets.pinMove', { ...arg, by: -1 }), step(key, 1) !== null && cmd('markets.pinMove', { ...arg, by: 1 }, { label: 'mkt.pin.right', icon: 'chevron-right' })] },
    { id: 'remove', order: 90, items: [cmd('markets.pin', arg, { label: 'mkt.pin.off', icon: 'x', checked: false }), own && cmd('markets.deleteScreen', arg, { danger: true })] },
  ];
};

const SLOP = 6;
/** The buttons. The mouse drags them; a finger scrolls the bar there and has the menu instead. */
export function createPins(): { el: HTMLElement; draw(): void; destroy(): void } {
  const mark = h('span', { class: 'mk-pin-drop', hidden: true });
  const el = h('span', { class: 'mk-pins', role: 'group', 'aria-label': t('mkt.screens') });
  let list: Pin[] = [];
  let start: { x: number; y: number; key: string; on: boolean } | null = null;
  let to = -1;

  const buttons = (): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('[data-pin]')];
  const swallow = (ev: Event): void => {
    ev.stopPropagation();
    ev.preventDefault();
  };
  const stop = (): void => {
    start = null;
    to = -1;
    mark.hidden = true;
    el.classList.remove('dragging');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', stop);
    window.removeEventListener('keydown', key, true);
  };
  const move = (ev: PointerEvent): void => {
    if (!start || (!start.on && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < SLOP)) return;
    start.on = true;
    el.classList.add('dragging');
    const all = buttons().map((b) => b.getBoundingClientRect());
    // The bar may have several lines.
    const i = all.findIndex((r) => ev.clientY < r.bottom + 3 && ev.clientX < r.left + r.width / 2);
    const line = all.findIndex((r, n) => ev.clientY < r.bottom + 3 && (all[n + 1]?.top ?? Infinity) > r.top + 3);
    to = i >= 0 && (line < 0 || i <= line) ? i : line < 0 ? all.length : line + 1;
    const box = el.getBoundingClientRect();
    const at = all[to] && (to === 0 || all[to].top <= all[to - 1].top + 3 || i === to) ? { x: all[to].left - 4, y: all[to].top } : { x: all[to - 1].right + 2, y: all[to - 1].top };
    mark.hidden = false;
    mark.style.left = `${at.x - box.left}px`;
    mark.style.top = `${at.y - box.top}px`;
  };
  const up = (): void => {
    const { on, key: moved } = start ?? { on: false, key: '' };
    const at = to;
    stop();
    if (!on || at < 0) return;
    // The click that ends the drag opens nothing.
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    const before = list.map((p) => p.key);
    const next = movedTo(before, moved, at);
    if (next.join() !== before.join()) pins.set(next);
  };
  const key = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || !start?.on) return;
    swallow(ev);
    stop();
  };
  el.addEventListener('pointerdown', (ev) => {
    const b = (ev.target as Element).closest<HTMLElement>('[data-pin]');
    if (!b?.dataset.pin || ev.button !== 0 || ev.pointerType !== 'mouse') return;
    start = { x: ev.clientX, y: ev.clientY, key: b.dataset.pin, on: false };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', key, true);
  });

  const draw = (): void => {
    list = pins.list();
    const now = openedAs();
    const open = now.preset ? `preset:${now.preset}` : now.own?.id;
    const had = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.mk-pins [data-pin]')?.dataset.pin;
    el.hidden = list.length === 0;
    el.replaceChildren(
      ...list.map((p) => {
        const on = p.key === open;
        const b = h('button', { type: 'button', class: `mk-pill mk-pin${on ? ' on' : ''}${on && now.changed ? ' changed' : ''}`, 'aria-pressed': String(on), data: { pin: p.key }, on: { click: () => commands.run('markets.screen', p.arg) } }, h('span', { class: 'mk-pill-text' }, p.name));
        menuTarget(b, () => ({ target: 'markets.pin', data: p, title: p.name }));
        return b;
      }),
      mark,
    );
    if (had) buttons().find((b) => b.dataset.pin === had)?.focus({ preventScroll: true });
  };
  return { el, draw, destroy: stop };
}
