import { commands } from '../core/commands';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { menuTarget } from '../ui/contextmenu';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { openPopover } from '../ui/popover';
import { ARRANGEMENTS, cellCount, layOut, type Tree } from './arrangements';
import { favorites } from './favorites';
import { SYNC_KEYS } from './model';
import { workspace } from './workspace';
import './menu-messages';

const NS = 'http://www.w3.org/2000/svg';

/** The arrangement drawn small, from the same data the grid uses. */
export function arrangementIcon(tree: Tree): SVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 22 18');
  svg.setAttribute('aria-hidden', 'true');
  for (const b of layOut(tree).cells) {
    const r = document.createElementNS(NS, 'rect');
    const set = (k: string, v: number): void => r.setAttribute(k, String(Math.round(v * 100) / 100));
    set('x', b.x * 21 + 0.5);
    set('y', b.y * 17 + 0.5);
    set('width', b.w * 21);
    set('height', b.h * 17);
    r.setAttribute('fill', 'none');
    r.setAttribute('stroke', 'currentColor');
    svg.append(r);
  }
  return svg;
}

/** "4 charts, 2 × 2" where they stand in rows and columns, else only how many. */
function describe(tree: Parameters<typeof layOut>[0], n: number): string {
  if (n === 1) return t('layout.cell');
  const { cells } = layOut(tree);
  const places = (k: 'x' | 'y'): number => new Set(cells.map((b) => Math.round(b[k] * 1000))).size;
  const [across, down] = [places('x'), places('y')];
  const text = t('layout.cells', { n });
  return across * down === n ? `${text}, ${across} × ${down}` : text;
}

/** Popover with all arrangements and the sync switches. */
export function openArrangements(anchor: HTMLElement): void {
  const byCount = new Map<number, typeof ARRANGEMENTS[number][]>();
  for (const a of ARRANGEMENTS) {
    const n = cellCount(a.tree);
    byCount.set(n, [...(byCount.get(n) ?? []), a]);
  }
  const grid = h('div', { class: 'arrangement-grid' });
  for (const [n, items] of byCount) {
    grid.append(
      h('span', { class: 'arrangement-count' }, n),
      h(
        'div',
        { class: 'arrangement-row' },
        items.map((a) =>
          h(
            'button',
            {
              type: 'button',
              class: `arrangement${a.id === workspace.arrangement ? ' active' : ''}`,
              'aria-label': describe(a.tree, n),
              data: { grid: a.id },
              on: {
                click: () => {
                  pop?.close();
                  commands.run('layout.grid', { id: a.id });
                },
              },
            },
            arrangementIcon(a.tree),
          ),
        ),
      ),
    );
  }
  const sync = h(
    'div',
    { class: 'sync-list' },
    h('div', { class: 'menu-header' }, t('layout.sync')),
    SYNC_KEYS.map((k) => {
      const id = `layout.sync.${k}`;
      if (!commands.get(id)) return null;
      const box = h('input', {
        type: 'checkbox',
        class: 'check',
        checked: workspace.sync[k],
        disabled: !commands.enabled(id),
        data: { sync: k },
        on: { change: () => commands.run(id) },
      });
      return h('label', { class: 'sync-row' }, box, t(id));
    }),
  );
  const pop = openPopover(anchor, h('div', { class: 'arrangements' }, grid, sync), { align: 'end' });
}

const SORT = 'layoutSort';
type Stored = ReturnType<typeof workspace.list>[number];

const ORDERS = ['name', 'date', 'used'] as const;
const sorted = (): (typeof ORDERS)[number] => ORDERS.find((x) => x === prefs.get<string>(SORT, 'name')) ?? 'name';

/** Those with a star first, then by name, the newest change, or the last use. */
function found(words: string): Stored[] {
  const want = words.toLowerCase().split(/\s+/).filter(Boolean);
  const stars = favorites.list();
  const list = workspace.list().filter((l) => want.every((w) => `${l.name} ${l.symbol}`.toLowerCase().includes(w)));
  if (sorted() === 'date') list.sort((a, b) => b.updatedAt - a.updatedAt);
  if (sorted() === 'used') {
    const last = workspace.recent();
    const at = (l: Stored): number => (last.includes(l.id) ? last.indexOf(l.id) : last.length);
    list.sort((a, b) => at(a) - at(b));
  }
  return list.sort((a, b) => Number(stars.includes(b.id)) - Number(stars.includes(a.id)));
}

/** Popover with the stored layouts; every row has its own context menu. */
export function openLayouts(anchor: HTMLElement): void {
  const acts = h('div');
  const rows = h('div');
  const input = h('input', { type: 'text', class: 'field text layout-search', placeholder: t('layout.search'), 'aria-label': t('layout.search'), autocomplete: 'off', spellcheck: false });
  const sort = h('button', { type: 'button', class: 'btn sm layout-sort' });
  const el = h('div', { class: 'layout-list menu' }, acts, h('div', { class: 'layout-find' }, input, sort), rows);
  const act = (id: string, title: string, name: string): HTMLElement =>
    h('button', { type: 'button', class: 'menu-item', data: { item: id }, on: { click: () => run(id) } }, h('span', { class: 'menu-gutter' }, icon(name)), h('span', { class: 'menu-label' }, t(title)));
  const run = (id: string, arg?: unknown): void => {
    pop?.close();
    commands.run(id, arg);
  };
  const auto = (): HTMLElement =>
    h(
      'button',
      { type: 'button', class: `menu-item${workspace.autosave ? ' checked' : ''}`, role: 'switch', 'aria-checked': String(workspace.autosave), data: { item: 'layout.autosave' }, on: { click: () => commands.run('layout.autosave') } },
      h('span', { class: 'menu-gutter' }, icon('refresh')),
      h('span', { class: 'menu-label' }, t('layout.autosave')),
      h('span', { class: 'menu-switch' }),
    );
  const star = (l: Stored): HTMLElement => {
    const on = favorites.has(l.id);
    return h(
      'button',
      {
        type: 'button',
        class: `icon-btn sm layout-star${on ? ' on' : ''}`,
        tip: t('layout.star'),
        'aria-pressed': String(on),
        on: { click: () => favorites.toggle(l.id) },
      },
      icon(on ? 'star-on' : 'star'),
    );
  };
  const row = (l: Stored): HTMLElement => {
    const line = h(
      'div',
      { class: `layout-row${l.id === workspace.id ? ' active' : ''}`, data: { layout: l.id } },
      star(l),
      h(
        'button',
        { type: 'button', class: 'menu-item', on: { click: () => run('layout.open', { id: l.id }) } },
        h('span', { class: 'menu-label' }, l.name),
        h('span', { class: 'menu-hint' }, `${shortSymbol(l.symbol)} ${l.tf}`),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'icon-btn sm danger',
          tip: t('layout.delete'),
          disabled: !commands.enabled('layout.delete'),
          on: { click: () => commands.run('layout.delete', { id: l.id }) },
        },
        icon('trash'),
      ),
    );
    menuTarget(line, () => ({ target: 'layout.item', ids: [l.id], title: l.name }));
    return line;
  };
  const draw = (): void => {
    acts.replaceChildren(
      h('div', { class: 'menu-header as-is' }, `${workspace.name} — ${t(workspace.loose ? 'layout.loose' : workspace.autosave ? 'layout.saved' : workspace.unsaved ? 'layout.unsaved' : 'layout.stands')}`),
      ...(workspace.loose ? [] : [auto(), act('layout.save', 'layout.save', 'save')]),
      act('layout.saveAs', 'layout.saveAs', 'save'),
      act('layout.rename', 'layout.rename', 'pencil'),
      act('layout.new', 'layout.new', 'plus'),
      ...(commands.get('layout.import') ? [act('layout.import', 'layout.import', 'upload')] : []),
      h('div', { class: 'menu-sep' }),
      h('div', { class: 'menu-header' }, t('layout.stored')),
    );
    sort.textContent = t(`layout.sort.${sorted()}`);
    const list = found(input.value);
    rows.replaceChildren(...(list.length > 0 ? list.map(row) : [h('div', { class: 'menu-header' }, t('layout.search.none'))]));
    pop?.reposition();
  };
  /** The row that Enter opens: the first one, until the arrows choose another. */
  let at = -1;
  const mark = (to: number): void => {
    const all = Array.from(rows.querySelectorAll<HTMLElement>('.layout-row'));
    at = Math.max(-1, Math.min(to, all.length - 1));
    all.forEach((el, i) => el.classList.toggle('selected', i === at));
    all[at]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => {
    at = -1;
    draw();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      mark(at + (ev.key === 'ArrowDown' ? 1 : -1));
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      const l = found(input.value)[Math.max(0, at)];
      if (l) run('layout.open', { id: l.id });
    }
  });
  sort.addEventListener('click', () => prefs.set(SORT, ORDERS[(ORDERS.indexOf(sorted()) + 1) % ORDERS.length]));
  const off = [workspace.events.on('layouts', draw), workspace.events.on('layout', draw), favorites.onChange(draw), prefs.on(SORT, draw)];
  let pop: ReturnType<typeof openPopover> = null;
  draw();
  pop = openPopover(anchor, el, { align: 'end', onClose: () => off.forEach((f) => f()) });
  // Not on a touch screen, where it would bring up the keyboard.
  if (window.matchMedia('(hover: hover)').matches) input.focus();
}
