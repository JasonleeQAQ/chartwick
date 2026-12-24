import { argOf, chartOf, charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { formatDateTime, formatLocal, isIntraday } from '../../core/time';
import { parseDateTime } from '../../core/time-input';
import { toast } from '../../ui/toast';
import { grainsOf } from './feed';
import './icons';
import './messages';
import { firstBar, formatSpeed, lastReplay, randomBar, registerReplayService, replay, replayUi, startReplay } from './service';
import { SPEEDS } from './state';

const chart = (arg?: unknown): ReturnType<typeof chartOf> => chartOf(arg) ?? replay.leader();
const hasBars = (arg?: unknown): boolean => (chart(arg)?.data.length ?? 0) > 0;

async function askDate(): Promise<void> {
  const c = chart();
  if (!c) return;
  const zone = c.zone();
  const intraday = isIntraday(c.tf);
  const shown = c.visibleTimeRange()?.from ?? c.data.bars[0]?.time ?? Date.now() / 1000;
  const text = formatDateTime(shown, { zone }).replace(' ', 'T');
  const { askDate: ask } = await import('../../ui/date-field');
  const today = formatDateTime(Date.now() / 1000, { zone }).slice(0, 10);
  const got = await ask({ title: t('replay.date'), time: intraday, value: intraday ? text : text.slice(0, 10), today, confirm: t('replay.start') });
  const time = got === null ? null : parseDateTime(got, zone);
  if (time !== null) await startReplay(c, time);
}

const go = async (find: (c: NonNullable<ReturnType<typeof chart>>) => Promise<number | null>): Promise<void> => {
  const c = chart();
  if (!c) return;
  const at = await find(c);
  if (at === null) toast({ title: t('replay.noData') });
  else await startReplay(c, at);
};

const list: Command[] = [
  {
    id: 'replay.toggle',
    title: 'replay.toggle',
    category: 'replay',
    icon: 'replay',
    when: () => hasBars(),
    checked: () => replay.on || replayUi.picking,
    run: async () => {
      if (replayUi.picking) replayUi.cancel();
      else if (replay.on) await replay.exit();
      else replayUi.pick();
    },
  },
  { id: 'replay.pick', title: 'replay.pick', category: 'replay', icon: 'replay-pick', when: () => hasBars(), run: () => replayUi.pick() },
  { id: 'replay.date', title: 'replay.pickDate', category: 'replay', icon: 'calendar', when: () => hasBars(), run: askDate },
  { id: 'replay.first', title: 'replay.first', category: 'replay', icon: 'first', when: () => hasBars(), run: () => go(firstBar) },
  { id: 'replay.random', title: 'replay.random', category: 'replay', icon: 'dice', when: () => hasBars(), run: () => go(randomBar) },
  {
    id: 'replay.last',
    title: 'replay.last',
    category: 'replay',
    icon: 'clock',
    when: () => !replay.on && lastReplay() !== null && charts.active() !== null,
    run: async () => {
      const s = lastReplay();
      const c = charts.active();
      if (!s || !c) return;
      replayUi.cancel();
      if (s.symbol !== c.symbol || s.tf !== c.tf) await c.switchTo({ symbol: s.symbol, tf: s.tf });
      await replay.resume(c, s);
    },
  },
  {
    id: 'replay.fromHere',
    title: 'replay.fromHere',
    category: 'replay',
    icon: 'replay',
    hidden: true,
    when: (arg) => argOf(arg).time !== undefined && hasBars(arg),
    run: async (arg) => {
      const c = chart(arg);
      const { time } = argOf(arg);
      if (c && time !== undefined) await startReplay(c, time);
    },
  },
  { id: 'replay.play', title: 'replay.playPause', category: 'replay', icon: 'play', keys: ['Shift+Down'], when: () => replay.on, checked: () => replay.playing, run: () => (replay.playing ? replay.pause() : replay.play()) },
  {
    id: 'replay.step',
    title: 'replay.step',
    category: 'replay',
    icon: 'replay-step',
    keys: ['Shift+Right'],
    when: () => replay.on,
    run: async () => {
      replay.pause();
      await replay.step();
    },
  },
  { id: 'replay.back', title: 'replay.back', category: 'replay', icon: 'replay-back', keys: ['Shift+Left'], when: () => replay.on, run: async () => void (await replay.back()) },
  { id: 'replay.live', title: 'replay.live', category: 'replay', icon: 'replay-live', when: () => replay.on, run: async () => void (await replay.exit()) },
  { id: 'replay.exit', title: 'replay.exit', category: 'replay', icon: 'x', when: () => replay.on, run: async () => void (await replay.exit()) },
  {
    id: 'replay.all',
    title: 'replay.all',
    category: 'replay',
    icon: 'layout',
    when: () => charts.all().length > 1,
    checked: () => (replay.on ? replay.all : prefs.get<boolean>('replayAll', false)),
    run: async () => {
      const all = !(replay.on ? replay.all : prefs.get<boolean>('replayAll', false));
      prefs.set('replayAll', all);
      if (replay.on) await replay.setAll(all);
    },
  },
  {
    id: 'replay.speed',
    title: 'replay.speed',
    category: 'replay',
    hidden: true,
    checked: (arg) => (arg as { n?: number } | undefined)?.n === replay.speed,
    run: (arg) => {
      const { n } = argOf<{ n: number }>(arg);
      if (!n || !SPEEDS.some((x) => x === n)) return;
      prefs.set('replaySpeed', n);
      replay.setSpeed(n);
    },
  },
  {
    id: 'replay.interval',
    title: 'replay.interval',
    category: 'replay',
    hidden: true,
    when: () => replay.on,
    checked: (arg) => (arg as { grain?: string } | undefined)?.grain === replay.grain,
    run: (arg) => replay.setGrain(argOf<{ grain: string }>(arg).grain ?? ''),
  },
];

/** Playing, stepping, how fast, and out: the same wherever a replay is shown. */
function controls(): ContextEntry[] {
  const tf = replay.leader()?.tf ?? '';
  return [
    { command: 'replay.play', label: replay.playing ? 'replay.pause' : 'replay.play', icon: replay.playing ? 'pause' : 'play', checked: undefined },
    { command: 'replay.step' },
    { command: 'replay.back' },
    { label: 'replay.speed', submenu: SPEEDS.map((n) => ({ command: 'replay.speed', arg: { n }, label: 'replay.perSecond', vars: { n: formatSpeed(n) } })) },
    {
      label: 'replay.interval',
      icon: 'clock',
      submenu: [
        { command: 'replay.interval', arg: { grain: '' }, label: replay.auto === tf ? 'replay.interval.auto' : 'replay.interval.common', vars: { tf: replay.auto } },
        ...grainsOf(tf).map((grain) => ({ command: 'replay.interval', arg: { grain }, label: grain })),
      ],
    },
    { command: 'replay.live' },
    { command: 'replay.exit' },
  ];
}

const starts = (): ContextEntry[] => [{ command: 'replay.pick' }, { command: 'replay.date' }, { command: 'replay.first' }, { command: 'replay.random' }];

const here = (x: MenuContext): ContextEntry | null => {
  const c = x.chart;
  if (!c || x.time === undefined || c.data.length === 0) return null;
  // Between two bars the nearer one is meant.
  const at = Math.round(c.time.timeToLogical(x.time) ?? 0);
  const bar = c.data.bars[Math.max(0, Math.min(c.data.length - 1, at))];
  const on = replay.has(c);
  return { command: 'replay.fromHere', arg: { chart: c, time: bar.srcTo }, label: on ? 'replay.jumpHere' : 'replay.fromHere' };
};

export function registerReplay(): () => void {
  const off = [
    commands.register(list),
    // Alerts watch live prices: one made at a price of the past would be a mistake.
    commands.forbid((id, arg) => /^alert\.(create|add|new|here|at)/.test(id) && replay.has(chartOf(arg))),
    contextMenus.register(['chart.empty', 'chart.series', 'chart.timeAxis'], (x) => [
      {
        id: 'price',
        order: 20,
        items: [here(x), replay.on && replay.has(x.chart) && { label: 'replay.menu', icon: 'replay', submenu: controls() }],
      },
    ], { order: 60 }),
    contextMenus.register('replay.bar', () => {
      const s = lastReplay();
      return [
        { id: 'control', order: 10, items: replay.on ? controls() : [] },
        {
          id: 'start',
          order: 20,
          items: [
            ...starts(),
            s && { command: 'replay.last', hint: t('replay.lastHint', { symbol: shortSymbol(s.symbol), tf: s.tf, time: formatLocal(s.time) }) },
          ],
        },
        { id: 'charts', order: 30, items: [{ command: 'replay.all' }] },
      ];
    }),
    registerReplayService(),
  ];
  return () => off.reverse().forEach((f) => f());
}
