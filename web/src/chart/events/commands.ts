import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import type { Values } from '../../ui/options';
import { toast } from '../../ui/toast';
import { onChart } from '../commands';
import type { ChartController } from '../controller';
import { editSettings } from '../edit';
import { addChartOptions } from '../settings-tabs';
import { corporateEvents } from './corporate';
import { registerBunches } from './bunch';
import { eventMarksOf } from './marks';
import './messages';
import { eventSources } from './source';

type Key = 'marks' | 'earnings' | 'dividends' | 'splits' | 'rolls' | 'earningsLine' | 'economic' | 'economicLine' | 'economicNext' | 'news';

const toggle = (id: string, key: Key, title: string): Command =>
  onChart(
    id,
    title,
    (c) => {
      const on = !c.settings.get().events[key];
      editSettings(c, { events: { [key]: on } }, t(title));
      if (on && eventMarksOf(c)?.status === 'unavailable') toast({ title: t('ev.noneFor', { symbol: shortSymbol(c.symbol) }), timeout: 3000 });
    },
    { on: (c) => c.settings.get().events[key], need: (c) => key === 'marks' || (c.settings.get().events.marks && (!/^economic./.test(key) || c.settings.get().events.economic)) },
  );

/** What there can be of a company, and of a future. */
const itemsOf = (c: ChartController): readonly Key[] => [...(c.info?.kind === 'future' ? (['marks', 'rolls'] as const) : (['marks', 'earnings', 'dividends', 'splits', 'earningsLine'] as const)), 'economic', 'economicLine', 'economicNext', 'news'];

export const marksMenu = (x: MenuContext): ContextEntry | null =>
  x.chart
    ? {
        label: 'ev.marks',
        icon: 'calendar',
        hint: noData(x.chart) ? t('ev.none') : undefined,
        submenu: itemsOf(x.chart).map((k) => ({ command: `chart.events.${k}`, arg: { chart: x.chart }, hint: lacking(x.chart as ChartController, k) })),
      }
    : null;

/** Beside a switch: what the source in use has nothing of. */
function lacking(c: ChartController, key: Key): string | undefined {
  const lacks = c.settings.get().events.marks ? (eventMarksOf(c)?.lacks() ?? []) : [];
  if (key === 'earnings' && lacks.includes('estimates')) return t('ev.lack.estimates');
  return lacks.includes(key) ? t('ev.lack.earnings') : undefined;
}

const noData = (c: ChartController): boolean => c.settings.get().events.marks && (eventMarksOf(c)?.status === 'unavailable' || (c.info?.kind === 'future' && !c.info.months));

const noEconomic = (v: Values): boolean => !(v.events as { economic: boolean }).economic;

export function registerEvents(): () => void {
  addChartOptions('events', [
    { kind: 'bool', key: 'events.marks', label: 'ev.marks', group: 'ev.marks' },
    { kind: 'bool', key: 'events.earnings', label: 'ev.show.earnings' },
    { kind: 'bool', key: 'events.earningsLine', label: 'ev.earningsLine' },
    { kind: 'color', key: 'events.earningsLineColor', label: 'ui.color', inline: true, allowEmpty: true, opacity: true },
    { kind: 'lineStyle', key: 'events.earningsLineStyle', label: 'set.style', inline: true },
    { kind: 'bool', key: 'events.dividends', label: 'ev.show.dividend' },
    { kind: 'bool', key: 'events.splits', label: 'ev.show.split' },
    { kind: 'bool', key: 'events.rolls', label: 'ev.show.roll' },
    { kind: 'bool', key: 'events.economic', label: 'ev.show.economic', tooltip: 'ev.about.economic' },
    { kind: 'bool', key: 'events.economicNext', label: 'ev.economicNext', disabled: noEconomic },
    { kind: 'bool', key: 'events.economicLine', label: 'ev.economicLine', disabled: noEconomic },
    { kind: 'color', key: 'events.economicLineColor', label: 'ui.color', inline: true, allowEmpty: true, opacity: true },
    { kind: 'lineStyle', key: 'events.economicLineStyle', label: 'set.style', inline: true },
    { kind: 'bool', key: 'events.news', label: 'ev.show.news', tooltip: 'ev.about.news' },
  ]);
  const off = [
    eventSources.add(corporateEvents),
    registerBunches(),
    commands.register([
      toggle('chart.events.marks', 'marks', 'ev.marks'),
      toggle('chart.events.earnings', 'earnings', 'ev.show.earnings'),
      toggle('chart.events.dividends', 'dividends', 'ev.show.dividend'),
      toggle('chart.events.splits', 'splits', 'ev.show.split'),
      toggle('chart.events.rolls', 'rolls', 'ev.show.roll'),
      toggle('chart.events.economic', 'economic', 'ev.show.economic'),
      toggle('chart.events.economicNext', 'economicNext', 'ev.economicNext'),
      toggle('chart.events.economicLine', 'economicLine', 'ev.economicLine'),
      toggle('chart.events.news', 'news', 'ev.show.news'),
      toggle('chart.events.earningsLine', 'earningsLine', 'ev.earningsLine'),
      onChart(
        'chart.event.details',
        'ev.details',
        (c, arg) => {
          const { ids, x = 0, y = 0 } = arg as { ids?: string[]; x?: number; y?: number };
          if (ids?.[0]) eventMarksOf(c)?.open(ids[0], x, y);
        },
        { icon: 'info', hidden: true, need: (c, { ids }) => Boolean(ids?.[0] && eventMarksOf(c)?.get(ids[0])) },
      ),
      onChart(
        'chart.event.goTo',
        'ev.goTo',
        (c, { ids }) => {
          const at = ids?.[0] ? eventMarksOf(c)?.timeOf(ids[0]) : null;
          if (at) return c.goTo(at);
        },
        { icon: 'crosshair', hidden: true, need: (c, { ids }) => Boolean(ids?.[0] && eventMarksOf(c)?.get(ids[0])) },
      ),
    ]),
    contextMenus.register('chart.timeAxis', (x) => [{ id: 'look', order: 60, items: [marksMenu(x)] }]),
    contextMenus.register('chart.event', (x) => {
      const arg = { chart: x.chart, ids: x.ids, x: x.x, y: x.y };
      return [
        { id: 'view', order: 10, items: [{ command: 'chart.event.details', arg }, { command: 'chart.event.goTo', arg }] },
        { id: 'look', order: 60, items: [marksMenu(x)] },
        { id: 'settings', order: 100, items: [{ command: 'chart.settings', arg: { chart: x.chart, tab: 'events' }, label: 'menu.settings' }] },
      ];
    }),
  ];
  return () => off.reverse().forEach((f) => f());
}
