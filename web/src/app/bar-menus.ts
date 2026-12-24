import { chartTypes } from '../chart/types/menu';
import { charts } from '../chart/host';
import { sessionLabel } from '../chart/futures';
import { zoneChoices } from '../chart/zones';
import { commands, type Command } from '../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../core/contextmenu';
import type { Unsub } from '../core/events';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { currentTheme } from '../core/theme';
import { INTERVAL_GROUPS } from '../core/time-input';
import { templateEntries } from '../indicators/templates';
import { SYNC_KEYS } from '../layout/model';
import { addToMenu } from '../panels/watchlist/menus';
import { isPhone } from '../ui/dom';
import { toast } from '../ui/toast';
import './bar-messages';
import { hiddenParts, type BarId, type BarPlace } from './bars';
import './later-messages';
import './messages';
import { pinned, pinnedTypes } from './pins';
import { togglePin, togglePinType } from './pin-edits';

/** What can be taken out of a bar, in its order. The symbol, the state of the connection and the tabs of the panels stay. */
const PARTS: Record<BarId, ReadonlyArray<readonly [part: string, title: string]>> = {
  top: [
    ['compare', 'app.compare'],
    ['intervals', 'bar.intervals'],
    ['types', 'menu.chartType'],
    ['indicators', 'cat.indicator'],
    ['favorites', 'app.favorites'],
    ['templates', 'ind.tpl'],
    ['alert', 'app.alert'],
    ['replay', 'app.replay'],
    ['markets', 'app.markets'],
    ['undo', 'bar.part.undo'],
    ['layouts', 'layout.menu'],
    ['arrangement', 'layout.arrangement'],
    ['camera', 'menu.image'],
    ['fullscreen', 'app.fullscreen'],
    ['theme', 'bar.part.theme'],
    ['settings', 'bar.part.settings'],
    ['notices', 'notices.title'],
    ['account', 'account.title'],
  ],
  status: [
    ['ranges', 'bar.part.ranges'],
    ['clock', 'bar.part.clock'],
    ['session', 'bar.part.session'],
    ['adj', 'bar.part.adj'],
    ['back', 'cmd.backAdjust'],
    ['scale', 'bar.part.scale'],
  ],
};
const titleOf = (bar: BarId, part: string): string => t(PARTS[bar].find(([id]) => id === part)?.[1] ?? part).replace('…', '');
const placeOf = (raw: unknown): BarPlace => raw as BarPlace;
const canHide = (raw: unknown): boolean => {
  const { bar, part } = placeOf(raw);
  // A phone's bar has only what is needed, and nowhere else to go for it.
  return !isPhone() && bar in PARTS && PARTS[bar].some(([id]) => id === part);
};
const toggle = (bar: BarId, part: string): void => {
  const now = hiddenParts.get(bar);
  hiddenParts.set(bar, now.includes(part) ? now.filter((x) => x !== part) : [...now, part]);
};

const list: Command[] = [
  {
    id: 'bar.hide',
    title: 'bar.hide',
    category: 'view',
    icon: 'eye-off',
    hidden: true,
    when: canHide,
    run: (raw) => {
      const { bar, part = '' } = placeOf(raw);
      if (!hiddenParts.get(bar).includes(part)) toggle(bar, part);
      toast({ title: t('bar.hidden', { name: titleOf(bar, part) }), body: t('bar.hidden.back'), action: { label: t('bar.back'), run: () => hiddenParts.get(bar).includes(part) && toggle(bar, part) }, timeout: 6000 });
    },
  },
  {
    id: 'bar.part',
    title: 'bar.top',
    category: 'view',
    hidden: true,
    when: canHide,
    checked: (raw) => !hiddenParts.get(placeOf(raw).bar).includes(placeOf(raw).part ?? ''),
    run: (raw) => toggle(placeOf(raw).bar, placeOf(raw).part ?? ''),
  },
  {
    id: 'bar.all',
    title: 'bar.all',
    category: 'view',
    icon: 'eye',
    hidden: true,
    when: (raw) => !isPhone() && hiddenParts.get(placeOf(raw).bar).length > 0,
    run: (raw) => hiddenParts.set(placeOf(raw).bar, []),
  },
  { id: 'bar.interval', title: 'app.interval.pin', category: 'view', icon: 'star', hidden: true, checked: (raw) => pinned().includes(placeOf(raw).tf ?? ''), run: (raw) => togglePin(placeOf(raw).tf ?? '') },
  { id: 'bar.type', title: 'app.type.pin', category: 'view', icon: 'star', hidden: true, checked: (raw) => pinnedTypes().includes(placeOf(raw).type ?? ''), run: (raw) => togglePinType(placeOf(raw).type ?? '') },
  { id: 'bar.intervals.reset', title: 'bar.intervals.reset', category: 'view', icon: 'refresh', hidden: true, when: () => prefs.get('intervals', null) !== null, run: () => prefs.set('intervals', undefined) },
];

const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });
/** Only while it can be used: a menu of a button is no place for what is greyed out. */
const now = (command: string, arg?: unknown, look: object = {}): ContextEntry | false => commands.enabled(command, arg) && cmd(command, arg, look);

/** All parts of a bar with a tick each; the menu stays open meanwhile. */
const partItems = (bar: BarId): Array<ContextEntry | 'separator'> => [
  ...PARTS[bar].map(([part, title]) => cmd('bar.part', { bar, part }, { label: t(title).replace('…', ''), keepOpen: true })),
  'separator',
  cmd('bar.all', { bar }),
];

/** What a click does, in words: a tick beside "Button for 1m" left that open. */
const pinLook = (on: boolean, name: string): object =>
  isPhone() ? { label: 'bar.first', vars: { name } } : { label: on ? 'bar.unpin' : 'bar.pin', vars: { name }, icon: on ? 'x' : 'star', checked: undefined };

const intervalItems = (x: MenuContext, tf: string | undefined): MenuSection[] => [
  {
    id: 'interval',
    order: 10,
    items: [
      tf !== undefined && cmd('bar.interval', { tf }, pinLook(pinned().includes(tf), tf)),
      cmd('chart.interval', { chart: x.chart }, { label: 'app.interval.other', icon: 'plus' }),
      now('layout.sync.interval'),
    ],
  },
  {
    id: 'buttons',
    order: 20,
    items: [
      { label: isPhone() ? 'bar.firsts' : 'bar.intervals', icon: 'star', submenu: INTERVAL_GROUPS.flatMap((g): Array<ContextEntry | 'separator'> => [{ header: g.title }, ...g.items.map((i) => cmd('bar.interval', { tf: i }, { label: i, icon: '', keepOpen: true }))]) },
      now('bar.intervals.reset'),
    ],
  },
];

const typeItems = (x: MenuContext, type: string | undefined): MenuSection[] => {
  const own = chartTypes().find((d) => d.id === (type ?? x.chart?.type));
  return [
    {
      id: 'type',
      order: 10,
      items: [
        own && cmd('bar.type', { type: own.id }, pinLook(pinnedTypes().includes(own.id), t(own.title))),
        now('chart.typeOptions', { chart: x.chart }),
        cmd('chart.settings', { chart: x.chart, tab: 'symbol' }, { label: 'menu.settings' }),
      ],
    },
    { id: 'buttons', order: 20, items: [{ label: isPhone() ? 'bar.firsts' : 'bar.types', icon: 'star', submenu: chartTypes().map((d) => cmd('bar.type', { type: d.id }, { label: d.title, icon: d.icon, keepOpen: true })) }] },
  ];
};

const one = (...items: MenuSection['items']): MenuSection[] => [{ id: 'main', order: 10, items }];
const PAGES = ['start', 'world', 'screener', 'heatmap', 'movers', 'pine', 'list'];

/** What belongs to a part: more of what its button does. */
function ofPart(x: MenuContext, p: BarPlace): MenuSection[] {
  const chart = x.chart;
  const a = { chart };
  switch (p.part) {
    case 'symbol': {
      const recent = prefs.get<string[]>('recentSymbols', []).filter((s) => s !== chart?.symbol).slice(0, 12);
      return [
        {
          id: 'main',
          order: 10,
          items: [
            cmd('symbol.search', a, { icon: 'search' }),
            { label: 'bar.recent', icon: 'clock', submenu: recent.map((symbol) => cmd('watchlist.open', { symbol }, { label: shortSymbol(symbol), icon: '' })) },
          ],
        },
        { id: 'use', order: 20, items: chart ? [cmd('symbol.copy', a), cmd('symbol.info', a), addToMenu([chart.symbol]), now('alert.create', a), cmd('symbol.openTab', { symbol: chart.symbol })] : [] },
      ];
    }
    case 'compare':
      return one(cmd('compare.add', a), now('compare.paste', a), now('compare.removeAll', a, { danger: true }));
    case 'intervals':
      return intervalItems(x, p.tf);
    case 'types':
      return typeItems(x, p.type);
    case 'indicators':
    case 'favorites':
      return one(cmd('indicator.add', a), now('indicator.paste', a), { label: 'ind.tpl', icon: 'template', submenu: templateEntries(chart) }, now('indicator.hideAll', a), now('indicator.allToLayout', a), now('indicator.removeAll', a, { danger: true }));
    case 'templates':
      return one(...templateEntries(chart).map((i) => (i === 'separator' ? null : i)));
    case 'alert':
      return one(now('alert.create', a), cmd('panel.alerts'), now('alert.pauseAll'), now('alert.resumeAll'), cmd('chart.line.alerts', a), cmd('alert.settings'));
    case 'replay':
      return contextMenus.sections({ ...x, target: 'replay.bar' });
    case 'markets':
      return one(...PAGES.map((id) => cmd(`markets.${id}`)), now('markets.close'));
    case 'undo':
      return one(now('edit.undo'), now('edit.redo'));
    case 'arrangement':
      return [
        { id: 'main', order: 10, items: [now('layout.openInNewCell', { symbol: chart?.symbol }, { label: 'bar.newChart' }), now('layout.even'), now('layout.maximise', a), now('layout.closeCell', a), now('layout.single', a)] },
        { id: 'sync', order: 20, items: SYNC_KEYS.map((k) => now(`layout.sync.${k}`, undefined, { toggle: true })) },
      ];
    case 'camera':
      return one(...['save', 'copy', 'link', 'open'].map((k) => cmd(`chart.screenshot.${k}`, a)), cmd('chart.print', a), cmd('chart.csv', a));
    case 'fullscreen':
      return one(now('app.fullscreen'), now('layout.maximise', a));
    case 'theme':
      return one(cmd('app.theme', undefined, { icon: currentTheme() === 'light' ? 'moon' : 'sun' }), cmd('app.theme.system'), { label: 'app.lang', icon: 'languages', submenu: ['en', 'zh'].map((l) => cmd(`app.lang.${l}`, undefined, { icon: '' })) });
    case 'settings':
      return one(cmd('chart.settings', a), cmd('chart.template.save', a), cmd('chart.template.defaults', a), now('chart.template.toAll', a), cmd('app.keys'));
    case 'notices':
      return one(cmd('notices.open'), now('notices.clear', undefined, { danger: true }), cmd('panel.alerts'), cmd('alert.settings'));
    case 'account':
      return one(now('app.install'), cmd('backup.open'), cmd('account.sessions'), cmd('account.password'), cmd('account.twostep'), cmd('account.logout'));
    case 'connection':
      return one(cmd('layout.reload', a), cmd('notices.open'));
    case 'ranges':
      return one(cmd('chart.goTo', a), now('chart.first', a), now('chart.latest', a), now('chart.reset', a));
    case 'clock':
      return one(...zoneChoices().map((z) => cmd('chart.zone', { chart, zone: z.value }, { label: z.label })));
    case 'session':
      return one(...(chart?.info?.sessions ?? []).map((session) => cmd('chart.session', { chart, session }, { label: sessionLabel(chart?.info, session) })));
    case 'adj':
      return one(cmd('chart.adj', a), cmd('chart.settings', { chart, tab: 'symbol' }, { label: 'menu.settings' }));
    case 'back':
      return one(cmd('chart.backAdjust', a), cmd('chart.settings', { chart, tab: 'symbol' }, { label: 'menu.settings' }));
    case 'scale':
      return [
        { id: 'main', order: 10, items: ['normal', 'percent', 'indexed', 'log'].map((k) => cmd(`chart.scale.${k}`, a)) },
        { id: 'more', order: 20, items: [...['auto', 'invert', 'lockRatio'].map((k) => cmd(`chart.scale.${k}`, a)), cmd('chart.settings', { chart, tab: 'scales' }, { label: 'menu.settings' })] },
      ];
    default:
      return [];
  }
}

/** The last section of every menu of a bar: its own button away, others back. */
const barSection = (p: BarPlace): MenuSection => ({
  id: 'bar',
  order: 95,
  items: [p.part !== undefined && now('bar.hide', p, p.part === 'intervals' ? { label: 'bar.hide.intervals' } : {}), !isPhone() && { label: `bar.${p.bar}`, icon: 'eye', submenu: partItems(p.bar) }],
});

/** Right click and long press on the bar at the top and on the one at the bottom. */
export function registerBarMenus(): Unsub {
  const off = [
    commands.register(list),
    contextMenus.register('bar.part', (x) => {
      const p = x.data as BarPlace;
      return [...ofPart({ ...x, chart: x.chart ?? charts.active() ?? undefined }, p), barSection(p)];
    }),
    contextMenus.register('bar', (x) => {
      const p = x.data as BarPlace;
      // Here it is what the click was for, so the list is open at once.
      return [
        { id: 'parts', order: 10, items: isPhone() ? [] : [{ header: `bar.${p.bar}` }, ...partItems(p.bar).map((i) => (i === 'separator' ? null : i))] },
        { id: 'view', order: 20, items: isPhone() ? [cmd('app.palette'), cmd('app.theme'), now('app.fullscreen')] : [] },
      ];
    }),
    // The name of the layout has the menu of the layout.
    contextMenus.register('layout.tab', () => [barSection({ bar: 'top', part: 'layouts' })]),
  ];
  return () => off.reverse().forEach((f) => f());
}
