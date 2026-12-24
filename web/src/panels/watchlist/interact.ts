import { charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { Disposer, type Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { display } from './display';
import { dragging } from './drag';
import { hovering } from './hover';
import './later.css';
import './later-messages';
import type { RowItem } from './model';
import { namesIn } from './paste';
import { panels } from '../registry';
import { picked } from './picked';
import { swiping } from './swipe';
import type { WatchView } from './view';

/** Holding an arrow key down goes through the list; the chart follows when it rests. */
const FOLLOW_MS = 160;

const rowsOf = (v: WatchView): RowItem[] => v.rows.items.filter((it) => it.kind === 'row');

/** Choosing rows, keys and dragging for the list on screen. */
export function interactive(v: WatchView): Unsub {
  const off = new Disposer();
  const follow = debounce((symbol: string) => {
    ahead = undefined;
    commands.run('watchlist.open', { symbol });
  }, FOLLOW_MS);

  /** All rows from where the range began to this one. */
  const extend = (symbol: string): void => {
    const all = rowsOf(v).map((r) => r.symbol);
    const from = all.indexOf(picked.anchor ?? cursor() ?? symbol);
    const to = all.indexOf(symbol);
    if (from < 0) picked.anchor = symbol;
    else picked.anchor ??= all[from];
    const [a, b] = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
    picked.replace(all.slice(a, b + 1));
  };
  /** The row with the keyboard, else that of the chart. */
  const cursor = (): string | undefined => {
    const el = document.activeElement?.closest<HTMLElement>('.wl-row');
    return (v.rows.el.contains(el ?? null) ? el?.dataset.symbol : undefined) ?? last ?? charts.active()?.symbol;
  };
  /** Row that had the keyboard when it was scrolled out of the page */
  let last: string | undefined;
  /** Where the space bar on a chart has come to, before the chart follows */
  let ahead: string | undefined;

  v.onClick = (row, ev) => {
    const before = last;
    last = row.symbol;
    if (ev.shiftKey) {
      // The press has given the keyboard to this row already: the range begins at the one lit up.
      const all = rowsOf(v).map((r) => r.symbol);
      picked.anchor ??= [charts.active()?.symbol, before].find((s) => s !== undefined && all.includes(s)) ?? null;
      extend(row.symbol);
      return true;
    }
    // While rows are being chosen by touch, a tap chooses.
    if (ev.ctrlKey || ev.metaKey || touchMode) {
      picked.toggle(row.symbol);
      return true;
    }
    picked.clear();
    return false;
  };

  const step = (d: 1 | -1, grow: boolean): void => {
    const all = rowsOf(v).map((r) => r.symbol);
    if (all.length === 0) return;
    const at = all.indexOf(cursor() ?? '');
    const next = all[at < 0 ? (d > 0 ? 0 : all.length - 1) : Math.max(0, Math.min(all.length - 1, at + d))];
    if (grow) {
      picked.anchor ??= all[at] ?? next;
      extend(next);
    } else picked.clear();
    last = next;
    v.focus(next);
    if (!grow) follow(next);
  };

  /** From the symbol of the chart, which keeps the keyboard. */
  walk = (d) => {
    const all = rowsOf(v).map((r) => r.symbol);
    const at = [ahead, charts.active()?.symbol, last].map((s) => all.indexOf(s ?? '')).find((i) => i >= 0) ?? -1;
    const next = all[at < 0 ? (d > 0 ? 0 : all.length - 1) : Math.max(0, Math.min(all.length - 1, at + d))];
    if (next === undefined) return;
    picked.clear();
    ahead = last = next;
    v.rows.reveal(v.rows.items.findIndex((it) => it.key === next));
    follow(next);
  };
  off.add(() => (walk = null));

  off.listen(v.rows.el, 'keydown', (ev) => {
    const mod = ev.ctrlKey || ev.metaKey;
    // A button in the list has its own space bar and Enter.
    const onButton = (ev.target as Element).closest('button') !== null;
    const chosen = picked.size > 0 ? picked.list() : [cursor()].filter((s) => s !== undefined);
    if (mod && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'a') commands.run('watchlist.selectAll');
    else if (ev.altKey && !mod && !ev.shiftKey && ev.key === 'Enter') commands.run('watchlist.flag', { symbols: chosen });
    else if (mod && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'c' && chosen.length > 0) commands.run('watchlist.copySymbols', { symbols: chosen });
    else if (mod || ev.altKey) return;
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') step(ev.key === 'ArrowDown' ? 1 : -1, ev.shiftKey);
    else if (ev.key === ' ' && !onButton) step(ev.shiftKey ? -1 : 1, false);
    else if (ev.key === 'Home' || ev.key === 'End') {
      const all = rowsOf(v);
      const it = ev.key === 'Home' ? all[0] : all[all.length - 1];
      if (it) v.focus((last = it.symbol));
    } else if (ev.key === 'Enter' && !onButton) {
      const symbol = cursor();
      if (symbol) commands.run('watchlist.open', { symbol });
    } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
      const all = rowsOf(v).map((r) => r.symbol);
      const mine = chosen.filter((s) => all.includes(s));
      if (mine.length === 0) return;
      // The next row that stays gets the keyboard.
      const at = all.indexOf(mine[mine.length - 1]);
      const gone = new Set(mine);
      const next = all.slice(at).find((s) => !gone.has(s)) ?? all.slice(0, at).filter((s) => !gone.has(s)).pop();
      commands.run('watchlist.remove', { symbols: mine });
      if (next) v.focus((last = next));
    } else if (ev.key === 'Escape' && picked.size > 0) picked.clear();
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  });

  // Names of symbols, out of this list, a file or a table. Anything else, as a drawing, is for others.
  off.listen(v.rows.el, 'paste', (ev) => {
    const text = ev.clipboardData?.getData('text/plain') ?? '';
    if (namesIn(text).length === 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const row = rowsOf(v).find((r) => r.symbol === cursor());
    commands.run('watchlist.paste', { text, after: row?.symbol, section: row?.section });
  });

  // --- What is chosen, above the list
  const text = h('span', { class: 'wl-picked-n', role: 'status' });
  const more: HTMLElement = h(
    'button',
    {
      type: 'button',
      class: 'btn sm',
      data: { command: 'watchlist.picked' },
      on: {
        click: () => {
          const r = more.getBoundingClientRect();
          contextMenus.open({ target: 'watchlist.rows', ids: picked.list(), title: t('watch.picked', { n: picked.size }), x: r.left, y: r.bottom, origin: 'mouse' });
        },
      },
    },
    t('watch.picked.do'),
    icon('chevron-down'),
  );
  const strip = h(
    'div',
    { class: 'wl-picked' },
    text,
    h('span', { class: 'spacer' }),
    more,
    h('button', { type: 'button', class: 'icon-btn sm', tip: t('watch.picked.clear'), data: { command: 'watchlist.selectNone' }, on: { click: () => picked.clear() } }, icon('x')),
  );
  const mark = (): void => {
    if (picked.size === 0) touchMode = false;
    // One row alone is what the pointer or the keyboard is on.
    strip.hidden = picked.size === 0;
    setText(text, t('watch.picked', { n: picked.size }));
  };
  v.bar.append(strip);
  mark();
  off.add(picked.events.on('changed', mark), display(v), dragging(v), hovering(v), swiping(v), () => follow.cancel(), () => strip.remove(), () => (v.onClick = null));
  return () => off.dispose();
}

let walk: ((d: 1 | -1) => void) | null = null;

/** The space bar goes through the list also from a chart, or when nothing has the keyboard; the arrows belong to the chart there. */
const fromChart = (): boolean => {
  const el = document.activeElement;
  return el === null || el === document.body || el.matches('.chart-root');
};
export const walkCommands: Command[] = ([['next', 1, 'Space'], ['prev', -1, 'Shift+Space']] as const).map(([id, d, key]) => ({
  id: `watchlist.${id}`,
  title: `watch.${id}`,
  category: 'panel',
  icon: d > 0 ? 'chevron-down' : 'chevron-up',
  keys: [key],
  keysWhen: fromChart,
  when: () => walk !== null && panels.isOpen('watchlist'),
  run: () => walk?.(d),
}));

let touchMode = false;

/** Begins choosing by touch: from now on a tap adds a row or takes it away. */
export function choose(symbol: string): void {
  touchMode = true;
  if (!picked.has(symbol)) picked.toggle(symbol);
}
