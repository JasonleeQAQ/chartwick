import { charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuProvider } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { shortSymbol } from '../../core/format';
import { addToMenu, flagMenu } from '../../panels/watchlist/menus';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { toCsv, toTabs } from '../paper/csv';
import { indicatorOf, placeOfEvent } from '../economy/calendar';
import '../economy/messages';
import { aboutText, countryName, figureName, reminderOf, valueText } from './figures';
import type { EconomicEvent, Topic } from './api';
import { nowSec, type Sheet } from './parts';
import { remindDays, remindMenu } from './remind';
import { EMPTY, isFiltered, view } from './state';
import { dateText } from './week';

/** What a row about a company is about */
export interface CompanyData {
  symbol: string;
  /** Its line as text */
  text: string;
  price?: number;
  /** The row stands beside the charts, not on the page that covers them */
  beside?: boolean;
  /** A date to come, and what happens then */
  next?: { date: string; what: 'ex' | 'report' | 'split' };
  /** The price analysts expect */
  target?: number;
  /** Where it was announced */
  link?: string;
}

interface Arg {
  id?: string;
  at?: number;
  text?: string;
  level?: number;
  country?: string;
  topic?: Topic;
  link?: string;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;
const cmd = (command: string, arg?: unknown, look: object = {}): ContextEntry => ({ command, arg, ...look });
const hidden = { category: 'view', hidden: true } as const;

async function copy(text: string): Promise<void> {
  await writeText(text);
  toast({ title: t('cal.copied'), timeout: 2000 });
}

/** Commands that make sense only while the calendars are there. */
const pageCommands = (sheet: () => Sheet | null): Command[] => [
  { ...hidden, id: 'calendar.details', title: 'cal.details', icon: 'info', when: () => sheet()?.toggle !== undefined, run: (raw) => sheet()?.toggle?.(read(raw).id ?? '') },
  {
    ...hidden,
    id: 'calendar.onChart',
    title: 'cal.onChart',
    icon: 'crosshair',
    when: (raw) => (read(raw).at ?? Infinity) <= nowSec() && charts.active() !== null,
    run: (raw) => {
      const { at } = read(raw);
      const c = charts.active();
      if (at === undefined || !c) return;
      commands.run('markets.close');
      return c.goTo(at);
    },
  },
  { ...hidden, id: 'calendar.level', title: 'cal.level', checked: (raw) => view.get().level === read(raw).level, run: (raw) => view.set({ level: read(raw).level }) },
  {
    ...hidden,
    id: 'calendar.only',
    title: 'cal.only',
    icon: 'filter',
    checked: (raw) => {
      const { country, topic } = read(raw);
      const v = view.get();
      return country !== undefined ? v.countries.length === 1 && v.countries[0] === country : v.topics.length === 1 && v.topics[0] === topic;
    },
    run: (raw) => {
      const { country, topic } = read(raw);
      const v = view.get();
      if (country !== undefined) view.set({ countries: v.countries.length === 1 && v.countries[0] === country ? [] : [country] });
      else if (topic) view.set({ topics: v.topics.length === 1 && v.topics[0] === topic ? [] : [topic] });
    },
  },
  { ...hidden, id: 'calendar.reset', title: 'cal.reset', icon: 'x', when: () => isFiltered(view.get()) || view.get().cap > 0 || view.get().mine || view.get().shells, run: () => view.set({ ...EMPTY, zone: view.get().zone, list: view.get().list }) },
  {
    ...hidden,
    id: 'calendar.source',
    title: 'cal.source',
    icon: 'external',
    when: (raw) => /^https:\/\//.test(read(raw).link ?? ''),
    run: (raw) => void window.open(read(raw).link, '_blank', 'noopener,noreferrer'),
  },
  { ...hidden, id: 'calendar.copy', title: 'cal.copy', icon: 'copy', run: (raw) => copy(read(raw).text ?? '') },
  {
    ...hidden,
    id: 'calendar.copyAll',
    title: 'cal.copyAll',
    icon: 'copy',
    when: () => (sheet()?.table().rows.length ?? 0) > 0,
    run: () => {
      const x = sheet()?.table();
      if (x) return copy([x.head, ...x.rows].map(toTabs).join('\n'));
    },
  },
  {
    ...hidden,
    id: 'calendar.export',
    title: 'cal.export',
    icon: 'download',
    when: () => (sheet()?.table().rows.length ?? 0) > 0,
    run: () => {
      const x = sheet()?.table();
      if (x) saveFile(`${x.name}.csv`, new Blob([toCsv(x.head, x.rows)], { type: 'text/csv;charset=utf-8' }));
    },
  },
];

const eventText = (e: EconomicEvent): string =>
  [
    `${countryName(e.country)} · ${figureName(e)}`,
    aboutText(e),
    ...(['actual', 'forecast', 'previous'] as const).map((k) => e[k] && `${t(`cal.col.${k}`)} ${valueText(e[k], e.unit)}`),
  ]
    .filter(Boolean)
    .join(' · ');

const eventMenu: MenuProvider = (x) => {
  const e = x.data as EconomicEvent;
  const place = placeOfEvent(e.country);
  const indicator = indicatorOf(e);
  return [
    { id: 'open', order: 10, items: [cmd('calendar.details', { id: e.id }), cmd('calendar.onChart', { at: e.at })] },
    { id: 'alert', order: 30, items: [remindMenu(reminderOf(e))] },
    {
      id: 'place',
      order: 40,
      items: [
        place !== '' && cmd('economy.country', place, { label: 'ec.country', vars: { name: countryName(e.country) } }),
        place !== '' && indicator !== undefined && cmd('economy.open', { view: 'table', id: indicator, add: place }, { label: 'ec.nearest', vars: { name: t(`ec.short.${indicator}`) } }),
      ],
    },
    { id: 'edit', order: 50, items: [cmd('calendar.copy', { text: eventText(e) })] },
    {
      id: 'look',
      order: 60,
      items: [
        e.country !== '' && cmd('calendar.only', { country: e.country }, { vars: { name: countryName(e.country) }, label: 'cal.only' }),
        cmd('calendar.only', { topic: e.topic }, { vars: { name: t(`cal.topic.${e.topic}`) }, label: 'cal.only' }),
        { label: 'cal.level', icon: 'layers', submenu: [1, 2, 3].map((level) => cmd('calendar.level', { level }, { label: `cal.level.${level}`, icon: '' })) },
        cmd('chart.events.economic', undefined, { label: 'cal.marks', toggle: true, icon: 'chart' }),
      ],
    },
  ];
};

const companyMenu: MenuProvider = (x) => {
  const { symbol, text, price, next, target, link, beside } = x.data as CompanyData;
  const a = { symbol };
  const code = shortSymbol(symbol);
  return [
    { id: 'flag', order: 5, items: [cmd('watchlist.flag', a), flagMenu([symbol])] },
    { id: 'open', order: 10, items: [...(beside ? [cmd('watchlist.open', a), cmd('layout.openInNewCell', a)] : [cmd('markets.chart', a), cmd('markets.newCell', a)]), cmd('symbol.openTab', a), cmd('symbol.info', a), link !== undefined && cmd('calendar.source', { link })] },
    { id: 'alert', order: 30, items: [next ? remindDays({ symbol, date: next.date, name: t(`cal.remind.${next.what}`, { symbol: code, date: dateText(next.date) }) }) : null, cmd('alert.create', { symbol, price }), target !== undefined && cmd('alert.create', { symbol, price: target }, { label: 'cal.target.alert' }), beside && cmd('watchlist.compare', a)] },
    { id: 'place', order: 40, items: [addToMenu([symbol])] },
    { id: 'edit', order: 50, items: [cmd('symbol.copy', a), cmd('calendar.copy', { text })] },
  ];
};

/** The list as a whole: a heading, or the empty place below it */
const listMenu: MenuProvider = () => [
  { id: 'edit', order: 50, items: [cmd('calendar.copyAll')] },
  // In the bar at the right, loading again would be about the screener beside it.
  { id: 'look', order: 60, items: [cmd('calendar.reset'), sheets[0]?.()?.el.closest('.dock') === null && cmd('markets.refresh')] },
  { id: 'file', order: 80, items: [cmd('calendar.export')] },
];

/** The calendars that are there: a page, and the list in the bar at the right. The first is the one touched last. */
let sheets: Array<() => Sheet | null> = [];
let off: Array<() => void> = [];

/** The menus are about the list they are opened on. */
const touched = (ev: Event): void => {
  const at = ev.target as Node;
  const own = sheets.find((s) => s()?.el.contains(at));
  if (own) sheets = [own, ...sheets.filter((s) => s !== own)];
};
const TOUCHES = ['pointerdown', 'keydown', 'contextmenu'] as const;

export function registerCalendarMenus(sheet: () => Sheet | null): () => void {
  if (sheets.length === 0) {
    off = [
      commands.register(pageCommands(() => sheets[0]?.() ?? null)),
      contextMenus.register('calendar.event', eventMenu),
      contextMenus.register('calendar.company', companyMenu),
      contextMenus.register('calendar.list', listMenu),
      ...TOUCHES.map((name) => {
        document.addEventListener(name, touched, true);
        return () => document.removeEventListener(name, touched, true);
      }),
    ];
  }
  sheets = [sheet, ...sheets];
  return () => {
    sheets = sheets.filter((s) => s !== sheet);
    if (sheets.length === 0) off.splice(0).forEach((f) => f());
  };
}
