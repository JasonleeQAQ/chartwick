import { copyText } from '../../chart/commands';
import { argOf, chartOf, charts } from '../../chart/host';
import { MAIN } from '../../chart/panes';
import { commands, type Command } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { alertsLogCsv } from '../../net/api';
import type { AlertDrawing, AlertItem, AlertLogEntry } from '../../net/types';
import { confirmDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { panels } from '../registry';
import type { AlertDraft } from './editor';
import { findDrawing, selectedDrawing } from './drawings';
import { firedTitle, isPast } from './format';
import { registerAlertMenus } from './menus';
import './messages';
import { alertPrefs, type AlertView, type ListColumn, type LogColumn, type SortKey } from './prefs';
import { alerts } from './service';

/** What `alert.create` takes. All of it is optional; without a price it is the one under the crosshair, or the last. */
export interface CreateArg extends Omit<AlertDraft, 'drawing'> {
  indicatorKey?: string;
  plot?: number;
  /** Id of a drawing on the chart, or its geometry */
  drawingId?: string;
  drawing?: AlertDrawing;
}

export const about = (raw: unknown): AlertItem[] =>
  (argOf(raw).ids ?? []).map(alerts.get).filter((a): a is AlertItem => a !== undefined);
export const inactive = (): AlertItem[] => alerts.list.filter((a) => !a.enabled);
/** One whose time is over needs another time first. */
export const canStart = (a: AlertItem): boolean => !a.enabled && !isPast(a);

/** A command about the alerts named in `ids`. */
const onAlerts = (id: string, title: string, icon: string, run: (list: AlertItem[], raw: unknown) => unknown, when = (_a: AlertItem): boolean => true): Command => ({
  id,
  title,
  icon,
  category: 'alert',
  hidden: true,
  when: (raw) => about(raw).some(when),
  run: async (raw) => {
    const list = about(raw);
    if (list.length > 0) await run(list, raw);
  },
});

const editor = async (...args: Parameters<(typeof import('./editor'))['openAlertEditor']>): Promise<void> =>
  (await import('./editor')).openAlertEditor(...args);

/** Deletes alerts so that it can be undone. */
async function remove(list: readonly AlertItem[]): Promise<void> {
  let gone = list;
  let there = true;
  let last = Promise.resolve();
  // One after the other, however fast undo and redo are pressed.
  const make = (want: boolean): Promise<void> => {
    last = last
      .then(async () => {
        if (want === there) return;
        if (want) gone = await alerts.restore(gone);
        else await alerts.bulk('delete', gone);
        there = want;
      })
      .catch((err: Error) => void toast({ title: t('common.failed', { error: err.message }), kind: 'error' }));
    return last;
  };
  const label = list.length === 1 ? t('alert.deleted') : t('alert.deleted.many', { n: list.length });
  const deleted = make(false);
  // Before the server has answered: an undo pressed meanwhile must not hit the step before this one.
  charts.host?.undo.push({ label, undo: () => void make(true), redo: () => void make(false) });
  await deleted;
  if (!there) toast({ title: label, body: t('alert.deleted.undo'), onClick: () => void make(true) });
}

const list: Command[] = [
  {
    id: 'alert.create',
    title: 'alert.new',
    category: 'alert',
    icon: 'alarm',
    keys: ['Alt+A'],
    run: async (raw) => {
      const a = argOf<CreateArg>(raw) as Partial<CreateArg>;
      const c = chartOf(raw);
      const cross = c?.crosshair;
      const here = cross?.own && cross.pane === MAIN && (!a.symbol || a.symbol === c?.symbol) ? (cross.price ?? undefined) : undefined;
      // Said nothing about what to watch: the drawing that is selected.
      const open = !a.symbol && !a.indicator && !a.indicatorKey && !a.watchlist && a.price === undefined && a.time === undefined;
      const drawing = a.drawing ?? (a.drawingId ? findDrawing(c, a.drawingId) : open ? selectedDrawing(c) : null);
      if (a.drawingId && !drawing) return;
      await editor(c, {
        symbol: a.symbol,
        price: a.price ?? here,
        indicator: a.indicator ?? (a.indicatorKey ? { key: a.indicatorKey, plot: a.plot } : undefined),
        drawing: drawing ?? undefined,
        time: a.time,
        watchlist: a.watchlist,
      });
    },
  },
  onAlerts('alert.edit', 'alert.edit', 'pencil', ([a], raw) => editor(chartOf(raw), {}, a)),
  onAlerts('alert.toggle', 'alert.pause', 'pause', (l) => alerts.bulk(l[0].enabled ? 'pause' : 'resume', l), (a) => a.enabled || canStart(a)),
  onAlerts('alert.pause', 'alert.pause', 'pause', (l) => alerts.bulk('pause', l)),
  onAlerts('alert.resume', 'alert.resume', 'play', (l) => alerts.bulk('resume', l), canStart),
  {
    ...onAlerts('alert.push', 'alert.push', 'send', (l) => alerts.bulk(l.every((a) => a.notify.push) ? 'no_push' : 'push', l)),
    checked: (raw) => about(raw).every((a) => a.notify.push),
  },
  onAlerts('alert.clone', 'alert.clone', 'copy', async (l, raw) => {
    const made: AlertItem[] = [];
    for (const a of l) made.push(await alerts.clone(a.id));
    if (made.length === 1) await editor(chartOf(raw), {}, made[0]);
  }),
  onAlerts('alert.delete', 'alert.delete', 'trash', async (l, raw) => {
    // One can be brought back with a click; for many, or with Shift, the question is asked or skipped on purpose.
    const sure = l.length === 1 || argOf<{ force: boolean }>(raw).force === true;
    const ask = { title: t('alert.delete.many', { n: l.length }), message: t('alert.delete.ask', { n: l.length }), confirm: t('common.delete'), danger: true };
    if (sure || (await confirmDialog(ask))) await remove(l);
  }),
  onAlerts('alert.locate', 'alert.locate', 'alarm', ([a]) => {
    panels.open('alerts');
    // The panel's code may still be on its way.
    alerts.reveal = a.id;
    alerts.events.emit('reveal', a.id);
  }),
  {
    id: 'alert.open',
    title: 'alert.open',
    category: 'alert',
    icon: 'chart',
    hidden: true,
    when: (raw) => Boolean(argOf(raw).symbol),
    run: (raw) => {
      const { symbol, tf, time } = argOf<{ tf: string }>(raw);
      if (symbol) alerts.onJump(symbol, tf, time);
    },
  },
  {
    id: 'alert.pauseAll',
    title: 'alert.pauseAll',
    category: 'alert',
    icon: 'pause',
    when: () => alerts.list.some((a) => a.enabled),
    run: () => alerts.bulk('pause', alerts.list.filter((a) => a.enabled)),
  },
  {
    id: 'alert.resumeAll',
    title: 'alert.resumeAll',
    category: 'alert',
    icon: 'play',
    when: () => alerts.list.some(canStart),
    run: () => alerts.bulk('resume', alerts.list.filter(canStart)),
  },
  {
    id: 'alert.deleteInactive',
    title: 'alert.deleteInactive',
    category: 'alert',
    icon: 'trash',
    when: () => inactive().length > 0,
    run: async () => {
      const gone = inactive();
      const title = t('alert.deleteInactive').replace('…', '');
      if (await confirmDialog({ title, message: t('alert.deleteInactive.ask', { n: gone.length }), confirm: t('common.delete'), danger: true })) await remove(gone);
    },
  },
  {
    id: 'alert.settings',
    title: 'alert.settings',
    category: 'alert',
    icon: 'settings',
    run: async () => (await import('./settings')).openAlertSettings(),
  },
];

const viewArg = (raw: unknown): { key?: string; by?: SortKey; desc?: boolean; value?: string } => argOf(raw) as object;
const flip = <T>(l: readonly T[], x: T): T[] => (l.includes(x) ? l.filter((y) => y !== x) : [...l, x]);

/** A switch of what the panel shows. */
const view = (id: string, title: string, checked: (v: AlertView, raw: unknown) => boolean, next: (v: AlertView, raw: unknown) => Partial<AlertView>): Command => ({
  id,
  title,
  category: 'alert',
  hidden: true,
  checked: (raw) => checked(alertPrefs.view(), raw),
  run: (raw) => alertPrefs.setView(next(alertPrefs.view(), raw)),
});

const viewCommands: Command[] = [
  view('alert.sort', 'alert.sort', (v, r) => v.sort === viewArg(r).by && v.desc === (viewArg(r).desc ?? false), (_v, r) => ({ sort: viewArg(r).by, desc: viewArg(r).desc ?? false })),
  view('alert.list.column', 'alert.show', (v, r) => !v.hide.includes(viewArg(r).key as ListColumn), (v, r) => ({ hide: flip(v.hide, viewArg(r).key as ListColumn) })),
  view('alert.list.symbol', 'alert.only.symbol', (v) => v.onlySymbol, (v) => ({ onlySymbol: !v.onlySymbol })),
  view('alert.list.status', 'alert.filter.status', (v, r) => v.status === viewArg(r).value, (_v, r) => ({ status: viewArg(r).value ?? '' })),
  view('alert.list.type', 'alert.filter.type', (v, r) => v.type === viewArg(r).value, (_v, r) => ({ type: viewArg(r).value ?? '' })),
  view('alert.log.column', 'alert.show.log', (v, r) => !v.logHide.includes(viewArg(r).key as LogColumn), (v, r) => ({ logHide: flip(v.logHide, viewArg(r).key as LogColumn) })),
  view('alert.log.symbol', 'alert.only.symbol', (v) => v.logSymbol, (v) => ({ logSymbol: !v.logSymbol })),
  view('alert.log.tf', 'alert.only.tf', (v) => v.logTf, (v) => ({ logTf: !v.logTf })),
  view('alert.log.type', 'alert.filter.type', (v, r) => v.logType === viewArg(r).value, (_v, r) => ({ logType: viewArg(r).value ?? '' })),
];

const logCommands: Command[] = [
  {
    id: 'alert.log.clear',
    title: 'alert.log.clear',
    category: 'alert',
    icon: 'trash',
    when: () => alerts.logTotal > 0,
    run: async () => {
      const title = t('alert.log.clear').replace('…', '');
      if (await confirmDialog({ title, message: t('alert.log.clear.ask'), confirm: title, danger: true })) await alerts.clearLog();
    },
  },
  {
    id: 'alert.log.copy',
    title: 'alert.log.copy',
    category: 'alert',
    icon: 'copy',
    hidden: true,
    run: (raw) => {
      const e = argOf<{ entry: AlertLogEntry }>(raw).entry as AlertLogEntry | undefined;
      if (e) return copyText([e.name || shortSymbol(e.symbol), e.message].filter(Boolean).join(' — ') || firedTitle(e));
    },
  },
  {
    id: 'alert.log.remove',
    title: 'alert.log.remove',
    category: 'alert',
    icon: 'x',
    hidden: true,
    run: (raw) => alerts.removeLog(argOf(raw).ids ?? []),
  },
  {
    id: 'alert.log.export',
    title: 'alert.log.export',
    category: 'alert',
    icon: 'save',
    when: () => alerts.logTotal > 0,
    run: (raw) => {
      const { query = {} } = argOf<{ query: object }>(raw);
      const a = document.createElement('a');
      a.href = alertsLogCsv(query);
      a.download = `alerts-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
    },
  },
];

export function registerAlerts(): () => void {
  const off = [commands.register([...list, ...viewCommands, ...logCommands]), registerAlertMenus()];
  return () => off.forEach((f) => f());
}
