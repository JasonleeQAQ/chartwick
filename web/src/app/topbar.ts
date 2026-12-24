import type { ChartController } from '../chart/controller';
import { charts } from '../chart/host';
import { chartType, typeOf } from '../chart/types/registry';
import { commands } from '../core/commands';
import { Disposer } from '../core/events';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { onTheme } from '../core/theme';
import { intervalWords } from '../core/time';
import { workspace } from '../layout/workspace';
import { menuTarget } from '../ui/contextmenu';
import { h, setText, setTip } from '../ui/dom';
import { icon } from '../ui/icons';
import { barParts } from './bars';
import { complete, menu, onceComplete } from './complete';
import { pinned, pinnedTypes } from './pins';

/** Buttons whose commands come with app/later.ts look the same before it. */
const SOON: Record<string, [icon: string, title: string, keys?: string]> = {
  'edit.undo': ['undo', 'cmd.undo', 'Mod+Z'],
  'edit.redo': ['redo', 'cmd.redo', 'Mod+Y'],
  'compare.add': ['compare', 'app.compare'],
  'alert.create': ['alarm', 'app.alert'],
  'replay.toggle': ['replay', 'app.replay'],
  'markets.open': ['globe', 'app.markets'],
  'chart.screenshot.save': ['camera', 'cmd.shot.save', 'Mod+Alt+S'],
  'chart.settings': ['settings', 'cmd.settings'],
};

/** Button for a command: icon, tooltip with shortcut. */
const tool = (id: string, cls = '', part?: string): HTMLButtonElement => {
  const b = h('button', { type: 'button', class: `icon-btn ${cls}`, data: { command: id, ...(part ? { part } : {}) }, on: { click: () => commands.run(id) } });
  const draw = (): void => {
    const c = commands.get(id);
    const def = typeOf(id.replace('chart.type.', ''));
    const [i, title, keys] = c ? [c.icon ?? 'command', c.title, c.keys?.[0]] : (SOON[id] ?? [def?.icon ?? 'type-candles', def?.title ?? id]);
    b.replaceChildren(icon(i));
    setTip(b, t(title).replace('…', ''), keys);
  };
  draw();
  if (!commands.get(id)) void complete.then(draw);
  return b;
};

const popup = (cls: string, tip: string, name: string, open: (el: HTMLElement) => void, ...body: Array<Node | string>): HTMLButtonElement => {
  const b: HTMLButtonElement = h('button', { type: 'button', class: cls, tip: t(tip).replace('…', ''), 'aria-haspopup': 'true', data: { open: name }, on: { click: () => open(b) } }, body);
  return b;
};

/** Says which part of the bar an element is, for its menu and for taking it away. */
const part = <T extends HTMLElement>(id: string, el: T): T => {
  el.dataset.part = id;
  return el;
};

const sep = (cls = ''): HTMLElement => h('span', { class: `bar-sep ${cls}` });

export function createTopBar(): { el: HTMLElement; destroy(): void } {
  const off = new Disposer();
  const symbolText = h('span', { class: 'symbol-text' });
  const symbol = h(
    'button',
    { type: 'button', class: 'bar-btn symbol-btn', tip: t('app.symbol').replace('…', ''), data: { command: 'symbol.search', part: 'symbol' }, on: { click: () => commands.run('symbol.search') } },
    icon('search'),
    symbolText,
  );
  const quick = h('div', { class: 'intervals not-phone', role: 'group', data: { part: 'intervals' } });
  const tfText = h('span', { class: 'only-phone' });
  const intervals = part('intervals', popup('bar-btn interval-menu', 'app.interval', 'intervals', (el) => menu('openIntervals', el), tfText, icon('chevron-down')));
  const types = part('types', popup('icon-btn type-btn', 'menu.chartType', 'types', (el) => menu('openChartTypes', el)));
  const quickTypes = h('div', { class: 'quick-types only-wide', role: 'group', data: { part: 'types' } });
  const undo = tool('edit.undo', 'not-phone', 'undo');
  const redo = tool('edit.redo', 'not-phone', 'undo');
  // A phone has room for them only while there is something to undo.
  const undoSmall = tool('edit.undo', 'only-phone');
  const redoSmall = tool('edit.redo', 'only-phone');
  const layoutName = h('span', { class: 'layout-name' });
  const layouts = part('layouts', popup('bar-btn layout-btn not-phone', 'layout.menu', 'layouts', (el) => menu('openLayouts', el), layoutName, icon('chevron-down')));
  menuTarget(layouts, () => ({ target: 'layout.tab', ids: [workspace.id], title: workspace.name }));
  const theme = tool('app.theme', 'not-phone', 'theme');
  const indicators = h(
    'button',
    { type: 'button', class: 'bar-btn', tip: t('ind.add').replace('…', ''), tipKeys: '/', data: { command: 'indicator.add', part: 'indicators' }, on: { click: () => commands.run('indicator.add') } },
    icon('indicators'),
    h('span', { class: 'only-wide' }, t('cat.indicator')),
  );
  const favorites = part('favorites', popup('icon-btn only-wide', 'app.favorites', 'indicator-favorites', (el) => menu('openFavorites', el), icon('star')));
  const templates = part('templates', popup('icon-btn only-wide', 'ind.tpl', 'indicator-templates', (el) => menu('openIndicatorTemplates', el), icon('template')));

  const el = h(
    'header',
    { class: 'topbar' },
    symbol,
    tool('compare.add', 'not-phone', 'compare'),
    sep('not-phone'),
    quick,
    intervals,
    sep(),
    types,
    quickTypes,
    sep('not-phone'),
    indicators,
    favorites,
    templates,
    tool('alert.create', 'not-phone', 'alert'),
    tool('replay.toggle', 'not-phone', 'replay'),
    tool('markets.open', 'not-phone', 'markets'),
    sep('not-phone'),
    undo,
    redo,
    h('span', { class: 'spacer' }),
    undoSmall,
    redoSmall,
    popup('icon-btn only-phone', 'app.drawing', 'drawing', (el) => onceComplete(() => commands.run('drawing.palette', { anchor: el })), icon('pencil')),
    layouts,
    part('arrangement', popup('icon-btn not-phone', 'layout.arrangement', 'arrangements', (el) => menu('openArrangements', el), icon('layout'))),
    sep('not-phone'),
    tool('chart.screenshot.save', 'only-wide', 'camera'),
    tool('app.fullscreen', 'only-wide', 'fullscreen'),
    theme,
    tool('chart.settings', 'not-phone', 'settings'),
    part('notices', popup('icon-btn not-phone', 'notices.title', 'notices', () => commands.run('notices.open'), icon('bell'))),
    part('account', popup('icon-btn not-phone', 'account.title', 'account', (el) => menu('openAccount', el), icon('user'))),
  );

  const drawIntervals = (): void => {
    const now = charts.active()?.tf;
    const list = pinned();
    // The current one is always there to be seen.
    if (now && !list.includes(now)) list.push(now);
    quick.replaceChildren(
      ...list.map((tf) =>
        h('button', { type: 'button', class: `tf-btn${tf === now ? ' active' : ''}`, tip: intervalWords(tf), 'aria-pressed': String(tf === now), data: { tf }, on: { click: () => commands.run('chart.interval', { tf }) } }, tf),
      ),
    );
    // Where there are more than fit, the row scrolls.
    requestAnimationFrame(() => {
      const on = quick.querySelector<HTMLElement>('.active');
      if (on && quick.scrollWidth > quick.clientWidth) quick.scrollLeft = on.offsetLeft - quick.offsetLeft - quick.clientWidth + on.offsetWidth;
    });
  };
  const drawTypes = (): void => {
    const now = charts.active()?.type;
    quickTypes.replaceChildren(
      ...pinnedTypes().map((id) => {
        const b = tool(`chart.type.${id}`);
        b.classList.toggle('active', id === now);
        b.setAttribute('aria-pressed', String(id === now));
        return b;
      }),
    );
  };
  let shown = '';
  const draw = (c: ChartController | null): void => {
    const type = c?.type ?? 'candles';
    setText(symbolText, c ? shortSymbol(c.symbol) : '…');
    setText(tfText, c?.tf ?? '');
    const key = `${c?.tf}|${type}`;
    if (key === shown) return;
    shown = key;
    drawIntervals();
    drawTypes();
    types.replaceChildren(icon(chartType(type).icon));
  };
  const drawFavorites = (): void => void (favorites.hidden = prefs.get<string[]>('indicatorFavorites', []).length === 0);
  const drawUndo = (): void => {
    undo.disabled = !workspace.undo.canUndo;
    redo.disabled = !workspace.undo.canRedo;
    undoSmall.hidden = undo.disabled;
    redoSmall.hidden = redo.disabled;
  };
  const drawTheme = (): void => void theme.replaceChildren(icon(workspace.theme() === 'light' ? 'moon' : 'sun'));
  const drawName = (): void => {
    setText(layoutName, workspace.name);
    layouts.classList.toggle('unsaved', workspace.unsaved);
  };

  draw(null);
  drawFavorites();
  drawUndo();
  drawTheme();
  off.add(
    workspace.events.on('active', draw),
    workspace.events.on('layout', drawName),
    workspace.undo.events.on('changed', drawUndo),
    prefs.on('intervals', drawIntervals),
    prefs.on('chartTypes', drawTypes),
    prefs.on('indicatorFavorites', drawFavorites),
    onTheme(drawTheme),
    barParts('top', el),
  );
  // Buttons for types that this version does not have go.
  void complete.then(drawTypes);
  return { el, destroy: () => off.dispose() };
}
