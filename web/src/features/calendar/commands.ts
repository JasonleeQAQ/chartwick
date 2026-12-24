import { eventSources, type ChartEvent, type EventSource } from '../../chart/events/source';
import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import type { EconomicEvent } from './api';
import './messages';
import { remindCommand, remindMenu } from './remind';
import { goal, type Goal } from './state';

/** Figures and headlines as marks on the chart; how they look is loaded when a switch is on. */
function marksOf(kind: 'economic' | 'news'): EventSource {
  let code: typeof import('./marks') | null = null;
  return {
    id: kind,
    wanted: (events) => events[kind],
    load: async (symbol, signal) => {
      code ??= await import('./marks');
      return code[kind](symbol, signal);
    },
    join: (events) => code?.join(kind, events) ?? events[0],
  };
}

/** What of the calendars is there before the page is: commands, marks and reminders. */
export function registerCalendar(): () => void {
  const open = (raw?: unknown): void => {
    goal.set((raw ?? {}) as Goal);
    commands.run('markets.view', { tab: 'calendar' });
  };
  const off = [
    eventSources.add(marksOf('economic')),
    eventSources.add(marksOf('news')),
    commands.register([
      remindCommand,
      { id: 'calendar.open', title: 'cal.open', category: 'view', icon: 'calendar', hidden: true, run: open },
      { id: 'markets.calendar', title: 'mkt.calendar', category: 'view', icon: 'calendar', run: () => open({ part: 'economic' }) },
      { id: 'calendar.earnings', title: 'cal.earnings', category: 'view', icon: 'calendar', run: () => open({ part: 'earnings' }) },
      { id: 'calendar.dividends', title: 'cal.dividends', category: 'view', icon: 'calendar', run: () => open({ part: 'dividends' }) },
      { id: 'calendar.splits', title: 'cal.splits', category: 'view', icon: 'calendar', run: () => open({ part: 'splits' }) },
      { id: 'calendar.listings', title: 'cal.listings', category: 'view', icon: 'calendar', run: () => open({ part: 'listings' }) },
      { id: 'calendar.forecasts', title: 'cal.forecasts', category: 'view', icon: 'calendar', run: () => open({ part: 'forecasts' }) },
    ]),
    contextMenus.register('chart.event', (x) => {
      const e = x.data as ChartEvent | undefined;
      if (e?.kind !== 'economic' || e.at === undefined) return [];
      const next = (e.data as EconomicEvent[]).find((f) => f.at > Date.now() / 1000);
      return [
        { id: 'view', order: 10, items: [{ command: 'calendar.open', arg: { part: 'economic', at: e.at } }] },
        { id: 'alert', order: 30, items: [next && remindMenu({ at: next.at, name: e.title })] },
      ];
    }),
  ];
  return () => off.reverse().forEach((f) => f());
}
