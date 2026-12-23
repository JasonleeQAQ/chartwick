import { charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import type { ContextEntry } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import type { AlertItem } from '../../net/types';
import { momentOf, timeText } from '../../panels/alerts/format';
import { alertPrefs } from '../../panels/alerts/prefs';
import { alerts } from '../../panels/alerts/service';
import { commandItem, compactItems, type MenuItem } from '../../ui/menu';
import { toast } from '../../ui/toast';
import { addDays, startOf } from './week';

/** What an alert at a time is made from */
export interface Reminder {
  /** Unix seconds */
  at: number;
  name: string;
  /** Said when it fires, below the name */
  text?: string;
  /** The one of the active chart when missing */
  symbol?: string;
}

/** Minutes before an announcement */
export const BEFORE = [0, 5, 15, 60, 1440] as const;

/** Companies are reminded of before the exchange opens: whoever wants the dividend has to act then. */
const MORNING = 9 * 3600;
const morningOf = (date: string): number => startOf(date, 'America/New_York') + MORNING;

const now = (): number => Date.now() / 1000;

/** The alert that was made from the same reminder and still waits */
const madeOf = (r: Reminder): AlertItem | undefined => alerts.list.find((a) => a.enabled && a.name === r.name && momentOf(a) === r.at);

async function make(r: Reminder): Promise<void> {
  const symbol = r.symbol ?? charts.active()?.symbol;
  if (!symbol) return;
  const saved = await alerts.save({
    symbol,
    name: r.name,
    message: r.text,
    conditions: [{ left: { type: 'time' }, op: 'reaches', right: { type: 'time', at: r.at } }],
    trigger: 'once',
    notify: alertPrefs.next().notify,
  });
  toast({ title: t('cal.remind.made', { name: r.name }), body: timeText(r.at), onClick: () => void commands.run('alert.locate', { ids: [saved.id] }) });
}

export const remindCommand: Command = {
  id: 'calendar.remind',
  title: 'cal.remind',
  category: 'alert',
  icon: 'alarm',
  hidden: true,
  when: (raw) => (raw as Reminder | undefined) !== undefined && (raw as Reminder).at > now(),
  checked: (raw) => raw !== undefined && madeOf(raw as Reminder) !== undefined,
  // Ticked again, it is taken back.
  run: async (raw) => {
    const r = raw as Reminder;
    const there = madeOf(r);
    if (there) return void (await commands.run('alert.delete', { ids: [there.id] }));
    await make(r);
  },
};

const entry = (r: Reminder, label: string, vars?: Record<string, string | number>): ContextEntry => ({ command: 'calendar.remind', arg: r, label, vars, icon: '', hint: timeText(r.at) });

/** "Remind me": at the time, or a while before; null when it is over. */
export function remindMenu(what: { at: number; name: string; text?: string }): ContextEntry | null {
  const left = BEFORE.filter((m) => what.at - m * 60 > now());
  if (left.length === 0) return null;
  return {
    label: 'cal.remind',
    icon: 'alarm',
    submenu: left.map((m) => entry({ ...what, at: what.at - m * 60 }, m === 0 ? 'cal.remind.at' : m === 1440 ? 'cal.remind.day' : 'cal.remind.before', { n: m })),
  };
}

/** For what is known by its date only */
export function remindDays(what: { date: string; name: string; text?: string; symbol: string }): ContextEntry | null {
  const { date, ...rest } = what;
  const days = ([[0, 'cal.remind.thatDay'], [1, 'cal.remind.dayBefore'], [7, 'cal.remind.weekBefore']] as const).filter(([n]) => morningOf(addDays(date, -n)) > now());
  if (days.length === 0) return null;
  return { label: 'cal.remind', icon: 'alarm', submenu: days.map(([n, label]) => entry({ ...rest, at: morningOf(addDays(date, -n)) }, label)) };
}

/** The same choices for a menu that a button opens */
export const remindItems = (menu: ContextEntry | null): MenuItem[] =>
  menu && 'submenu' in menu ? compactItems(menu.submenu.map((x) => (typeof x === 'object' && 'command' in x ? commandItem(x.command, { arg: x.arg, label: t(x.label ?? '', x.vars), hint: x.hint, icon: undefined }) : null))) : [];
