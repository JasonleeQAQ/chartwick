import { commands, type Command } from '../core/commands';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { promptDialog } from '../ui/dialog';
import { writeText } from '../ui/clipboard';
import { toast } from '../ui/toast';
import type { Adj, Session } from '../net/types';
import type { ChartController } from './controller';
import { argOf, chartOf, charts } from './host';
import { editSettings, editValue } from './edit';
import './menu-messages';
import { MAIN } from './panes';
import './readout/messages';
import type { ChartSettings, CrosshairLines, SettingsPatch } from './settings';
import type { ScaleMode, ScaleState } from './state';
import { chartType } from './types/registry';
import { chartTypes } from './types/menu';

export async function copyText(text: string): Promise<void> {
  await writeText(text);
  toast({ title: t('cmd.copied', { text }), timeout: 2000 });
}

type Need = (c: ChartController, arg: ReturnType<typeof argOf>) => boolean;

/** A command about a chart: the one in its argument, or the active one. */
export function onChart(
  id: string,
  title: string,
  run: (c: ChartController, arg: ReturnType<typeof argOf>) => void | Promise<void>,
  more: Partial<Omit<Command, 'when' | 'checked' | 'run'>> & { need?: Need; on?: Need } = {},
): Command {
  const { need, on, ...rest } = more;
  return {
    id,
    title,
    category: 'chart',
    ...rest,
    when: (arg) => {
      const c = chartOf(arg);
      return c !== null && (!need || need(c, argOf(arg)));
    },
    checked: on
      ? (arg) => {
          const c = chartOf(arg);
          return c !== null && on(c, argOf(arg));
        }
      : undefined,
    run: (arg) => {
      const c = chartOf(arg);
      if (c) return run(c, argOf(arg));
    },
  };
}

type BoolPath = { [G in keyof ChartSettings]: { [K in keyof ChartSettings[G]]: ChartSettings[G][K] extends boolean ? `${G}.${K & string}` : never }[keyof ChartSettings[G]] }[keyof ChartSettings];

/** Commands that switch one setting on and off. */
const TOGGLES: Array<[id: string, title: string, path: BoolPath]> = [
  ['chart.status.logo', 'set.logo', 'status.logo'],
  ['chart.status.title', 'set.title', 'status.title'],
  ['chart.status.indicators', 'cmd.status.indicators', 'status.indicators'],
  ['chart.label.lastPrice', 'set.lastPrice', 'scales.lastPrice'],
  ['chart.line.lastPrice', 'set.priceLine', 'scales.priceLine'],
  ['chart.label.symbolName', 'set.symbolName', 'scales.symbolName'],
  ['chart.label.countdown', 'set.countdown', 'scales.countdown'],
  ['chart.label.prevClose', 'set.prevCloseMark', 'scales.prevCloseLabel'],
  ['chart.line.prevClose', 'set.prevCloseMark', 'scales.prevCloseLine'],
  ['chart.label.ext', 'set.ext', 'scales.extLabel'],
  ['chart.line.ext', 'set.ext', 'scales.extLine'],
  ['chart.label.bidAsk', 'set.bidAsk', 'scales.bidAskLabel'],
  ['chart.line.bidAsk', 'set.bidAsk', 'scales.bidAskLine'],
  ['chart.label.highLow', 'set.highLow', 'scales.highLowLabel'],
  ['chart.line.highLow', 'set.highLow', 'scales.highLowLine'],
  ['chart.label.average', 'set.average', 'scales.averageLabel'],
  ['chart.line.average', 'set.average', 'scales.averageLine'],
  ['chart.plus', 'set.plus', 'scales.plus'],
  ['chart.sessionShade', 'set.sessionShade', 'events.sessionShade'],
  ['chart.label.indicatorValues', 'set.indicatorLabels', 'scales.indicatorValues'],
  ['chart.label.indicatorNames', 'set.indicatorNames', 'scales.indicatorNames'],
  ['chart.label.align', 'set.alignLabels', 'scales.alignLabels'],
  ['chart.line.alerts', 'cmd.alertLines', 'trading.alertLines'],
  ['chart.scale.priceOnly', 'set.scalePriceOnly', 'scales.scalePriceOnly'],
  ['chart.volume', 'set.volume', 'volume.visible'],
  ['chart.sessionBreaks', 'set.sessionBreaks', 'events.sessionBreaks'],
  ['chart.watermark', 'set.watermark', 'canvas.watermark'],
  ['chart.grid.vertical', 'set.vertGrid', 'canvas.vertGrid'],
  ['chart.grid.horizontal', 'set.horzGrid', 'canvas.horzGrid'],
  ['chart.status.ohlc', 'set.ohlc', 'status.ohlc'],
  ['chart.status.change', 'set.change', 'status.change'],
  ['chart.status.market', 'set.market', 'status.market'],
  ['chart.status.source', 'set.source', 'status.source'],
  ['chart.status.wrap', 'set.wrap', 'status.wrap'],
  ['chart.status.changeColor', 'set.changeColor', 'status.changeColor'],
  ['chart.status.dayChange', 'set.dayChange', 'status.dayChange'],
  ['chart.status.folded', 'legend.fold', 'status.folded'],
  ['chart.tooltip', 'read.tooltip', 'status.tooltip'],
  ['chart.status.volume', 'set.volume', 'status.volume'],
  ['chart.status.indicatorInputs', 'cmd.status.indicatorInputs', 'status.indicatorInputs'],
  ['chart.status.indicatorValues', 'cmd.status.indicatorValues', 'status.indicatorValues'],
];

function toggle([id, title, path]: (typeof TOGGLES)[number]): Command {
  const [group, key] = path.split('.') as [keyof ChartSettings, string];
  const read = (c: ChartController): boolean => (c.settings.get()[group] as Record<string, unknown>)[key] === true;
  return onChart(
    id,
    title,
    (c) => editSettings(c, { [group]: { [key]: !read(c) } } as SettingsPatch, t(title)),
    { on: read },
  );
}

export function editScale(c: ChartController, pane: string, patch: Partial<ScaleState>, label: string): void {
  editValue(
    c,
    t(label),
    () => c.scales.get(pane),
    (s) => c.scales.set(pane, { auto: undefined, mode: undefined, invert: undefined, ratio: undefined, ...s }),
    () => c.scales.set(pane, patch),
  );
}

const MODES: Array<[ScaleMode, string]> = [
  ['normal', 'cmd.scale.normal'],
  ['percent', 'cmd.scale.percent'],
  ['indexed', 'cmd.scale.indexed'],
  ['log', 'cmd.scale.log'],
];

/** The keys are for the scale of the bars. */
const mainPane = (raw: unknown): boolean => (argOf(raw).pane ?? MAIN) === MAIN;

const scaleCommands: Command[] = [
  onChart(
    'chart.scale.auto',
    'cmd.scale.auto',
    (c, { pane = MAIN }) => editScale(c, pane, { auto: c.scales.get(pane).auto === false, ratio: undefined }, 'cmd.scale.auto'),
    { on: (c, { pane = MAIN }) => c.scales.get(pane).auto !== false },
  ),
  onChart(
    'chart.scale.lockRatio',
    'cmd.scale.lock',
    (c) =>
      editValue(
        c,
        t('cmd.scale.lock'),
        () => c.scales.get(),
        (s) => c.scales.set(MAIN, { auto: undefined, ratio: undefined, ...s }),
        () => c.scales.lockRatio(c.scales.get().ratio === undefined),
      ),
    { on: (c) => c.scales.get().ratio !== undefined, need: (_c, { pane = MAIN }) => pane === MAIN },
  ),
  onChart(
    'chart.scale.ratio',
    'cmd.scale.ratio',
    async (c) => {
      const read = (v: string): number => Number(v.replace(',', '.'));
      const now = c.scales.ratio();
      const text = await promptDialog({
        title: t('cmd.scale.ratio').replace('…', ''),
        label: t('cmd.scale.ratioLabel'),
        value: now === null ? '' : String(Number(now.toPrecision(5))),
        validate: (v) => (read(v) > 0 && Number.isFinite(read(v)) ? null : t('cmd.scale.ratioBad')),
      });
      if (text === null) return;
      editValue(
        c,
        t('cmd.scale.ratio').replace('…', ''),
        () => c.scales.get(),
        (s) => c.scales.set(MAIN, { auto: undefined, ratio: undefined, ...s }),
        () => c.scales.lockRatio(true, read(text)),
      );
    },
    { need: (c, { pane = MAIN }) => pane === MAIN && c.scales.ratio() !== null },
  ),
  onChart(
    'chart.scale.invert',
    'cmd.scale.invert',
    (c, { pane = MAIN }) => editScale(c, pane, { invert: !c.scales.get(pane).invert }, 'cmd.scale.invert'),
    { keys: ['Alt+I'], keysFor: mainPane, on: (c, { pane = MAIN }) => c.scales.get(pane).invert === true },
  ),
  ...MODES.map(([mode, title]) =>
    onChart(
      `chart.scale.${mode}`,
      title,
      (c, { pane = MAIN }) => {
        // The shortcuts switch back to the regular scale when pressed again.
        const now = c.scales.get(pane).mode ?? 'normal';
        editScale(c, pane, { mode: now === mode ? 'normal' : mode, auto: true }, title);
      },
      {
        keys: mode === 'percent' ? ['Alt+P'] : mode === 'log' ? ['Alt+L'] : undefined,
        keysFor: mainPane,
        on: (c, { pane = MAIN }) => (c.scales.get(pane).mode ?? 'normal') === mode,
      },
    ),
  ),
  ...(['left', 'right'] as const).map((side) =>
    onChart(
      `chart.scale.${side}`,
      `cmd.scale.${side}`,
      (c) => editSettings(c, { scales: { side } }, t(`cmd.scale.${side}`)),
      { need: (c) => c.settings.get().scales.side !== side && !c.scales.hasSecond() },
    ),
  ),
];

export const editPanes = (c: ChartController, label: string, fn: () => void): void =>
  editValue(
    c,
    t(label),
    () => ({ order: c.panes.ids(), panes: c.panes.snapshot() }),
    (s) => {
      c.panes.restore(s.panes);
      c.panes.arrange(s.order);
      // Only another order is told of by itself.
      c.panes.events.emit('changed', undefined);
    },
    fn,
  );

const several: Need = (c) => c.panes.ids().length > 1;

const paneCommands: Command[] = [
  onChart('pane.up', 'cmd.pane.up', (c, { pane = MAIN }) => editPanes(c, 'cmd.pane.up', () => c.panes.move(pane, -1)), {
    icon: 'arrow-up',
    need: (c, { pane = MAIN }) => c.panes.canMove(pane, -1),
  }),
  onChart('pane.down', 'cmd.pane.down', (c, { pane = MAIN }) => editPanes(c, 'cmd.pane.down', () => c.panes.move(pane, 1)), {
    icon: 'arrow-down',
    need: (c, { pane = MAIN }) => c.panes.canMove(pane, 1),
  }),
  onChart(
    'pane.collapse',
    'cmd.pane.collapse',
    (c, { pane = MAIN }) => editPanes(c, 'cmd.pane.collapse', () => c.panes.collapse(pane, !c.panes.isCollapsed(pane))),
    {
      icon: 'collapse',
      need: (c, { pane = MAIN }) => several(c, {}) && pane !== MAIN && !c.panes.maximisedPane,
      on: (c, { pane = MAIN }) => c.panes.isCollapsed(pane),
    },
  ),
  onChart(
    'pane.maximise',
    'cmd.pane.maximise',
    (c, { pane = MAIN }) => c.panes.maximise(c.panes.maximisedPane ? null : pane),
    { icon: 'maximize', need: several, on: (c) => c.panes.maximisedPane !== null },
  ),
  onChart('pane.resetHeights', 'cmd.pane.reset', (c) => editPanes(c, 'cmd.pane.reset', () => c.panes.resetHeights()), {
    need: several,
  }),
];

/** Moves the view by a share of its width. */
function scroll(c: ChartController, bars: (visible: number) => number): void {
  const ts = c.lwc.timeScale();
  const r = ts.getVisibleLogicalRange();
  if (!r) return;
  const by = bars(r.to - r.from);
  ts.setVisibleLogicalRange({ from: r.from + by, to: r.to + by });
}

function zoom(c: ChartController, factor: number): void {
  const ts = c.lwc.timeScale();
  const r = ts.getVisibleLogicalRange();
  // The right edge stays, as with the mouse wheel at the latest bar.
  if (r) ts.setVisibleLogicalRange({ from: r.to - (r.to - r.from) * factor, to: r.to });
}

const viewCommands: Command[] = [
  onChart('chart.reset', 'cmd.reset', (c) => c.resetView(), { icon: 'refresh', keys: ['Alt+R'], need: (c) => c.moved }),
  onChart(
    'chart.resetTime',
    'cmd.resetTime',
    (c) => {
      c.lwc.timeScale().resetTimeScale();
      c.lwc.timeScale().scrollToRealTime();
    },
    { icon: 'refresh' },
  ),
  onChart('chart.resetPrice', 'cmd.resetPrice', (c) => c.resetScales(), { icon: 'refresh', need: (c) => c.scalesMoved }),
  onChart(
    'chart.crosshair.lock',
    'cmd.lockCrosshair.plain',
    (c, { time }) => c.lockCrosshair(c.lockedTime === null ? (time ?? c.crosshair?.time ?? null) : null),
    { icon: 'crosshair', on: (c) => c.lockedTime !== null, need: (c, { time }) => c.lockedTime !== null || (time ?? c.crosshair?.time) !== undefined },
  ),
  onChart('symbol.info', 'cmd.symbolInfo', async (c, { symbol }) => (await import('./symbol-info')).openSymbolInfo(symbol ?? c.symbol, symbol && symbol !== c.symbol ? '' : c.tf), { icon: 'info' }),
  onChart(
    'chart.session',
    'cmd.session',
    (c, arg) => {
      const { session } = arg as { session: Session };
      const was = c.session;
      void c.setSession(session);
      c.undo.push({ label: t('cmd.session'), undo: () => void c.setSession(was), redo: () => void c.setSession(session) });
    },
    { hidden: true, on: (c, arg) => (c.session ?? c.info?.defaultSession) === (arg as { session?: Session }).session },
  ),
  onChart(
    'chart.month',
    'cmd.month',
    (c, { symbol }) => {
      if (symbol) charts.host?.setSymbol(symbol, c);
    },
    { hidden: true, on: (c, { symbol }) => c.symbol === symbol },
  ),
  onChart(
    'chart.month.switch',
    'cmd.month.switch',
    (c) => {
      const list = c.info?.months ?? [];
      commands.run('chart.month', { chart: c, symbol: list[(list.indexOf(c.symbol) + 1) % list.length] });
    },
    { icon: 'calendar', need: (c) => (c.info?.months?.length ?? 0) > 1 },
  ),
  onChart(
    'chart.session.switch',
    'cmd.session.switch',
    (c) => {
      const list = c.info?.sessions ?? [];
      const now = list.findIndex((s) => s === (c.session ?? c.info?.defaultSession));
      commands.run('chart.session', { chart: c, session: list[(now + 1) % list.length] });
    },
    { keys: ['Alt+Shift+E'], need: (c) => (c.info?.sessions?.length ?? 0) > 1 },
  ),
  onChart(
    'chart.adj',
    'cmd.adj',
    (c) => {
      const set = (adj: Adj | undefined): void => void c.switchTo({ adj });
      const [was, now] = [c.adj, c.adj === 'splits' ? undefined : ('splits' as const)];
      set(now);
      c.undo.push({ label: t('cmd.adj'), undo: () => set(was), redo: () => set(now) });
    },
    { on: (c) => c.adj !== 'splits', need: (c) => c.info?.dividends === true },
  ),
  onChart(
    'chart.backAdjust',
    'cmd.backAdjust',
    (c) => {
      const set = (adj: Adj | undefined): void => void c.switchTo({ adj });
      const [was, now] = [c.adj, c.adj === 'back' ? undefined : ('back' as const)];
      set(now);
      c.undo.push({ label: t('cmd.backAdjust'), undo: () => set(was), redo: () => set(now) });
    },
    { on: (c) => c.adj === 'back', need: (c) => c.info?.rolls === true },
  ),
  onChart('chart.first', 'cmd.first', (c) => c.goToFirst(), { keys: ['Alt+Shift+Left'] }),
  onChart('chart.latest', 'cmd.latest', async (c) => {
    if (c.data.hasNewer) await c.reload();
    c.lwc.timeScale().scrollToRealTime();
  }, { icon: 'latest', keys: ['Alt+Shift+Right'] }),
  onChart('chart.zoomIn', 'cmd.zoomIn', (c) => zoom(c, 0.8), { icon: 'plus', keys: ['Mod+Up'] }),
  onChart('chart.zoomOut', 'cmd.zoomOut', (c) => zoom(c, 1.25), { icon: 'minus', keys: ['Mod+Down'] }),
  onChart('chart.scrollLeft', 'cmd.scrollLeft', (c) => scroll(c, () => -1), { keys: ['Left'], hidden: true }),
  onChart('chart.scrollRight', 'cmd.scrollRight', (c) => scroll(c, () => 1), { keys: ['Right'], hidden: true }),
  onChart('chart.pageLeft', 'cmd.pageLeft', (c) => scroll(c, (n) => -n / 2), { keys: ['Mod+Left', 'Alt+Left'], hidden: true }),
  onChart('chart.pageRight', 'cmd.pageRight', (c) => scroll(c, (n) => n / 2), { keys: ['Mod+Right', 'Alt+Right'], hidden: true }),
  onChart('chart.goTo', 'cmd.goTo', async (c) => (await import('./goto')).openGoTo(c), {
    icon: 'calendar',
    keys: ['Alt+G'],
  }),
  onChart('chart.settings', 'cmd.settings', async (c, arg) => {
    const { openChartSettings } = await import('./settings-dialog');
    const { tab, key } = arg as { tab?: string; key?: string };
    openChartSettings(c, tab, key);
  }, { icon: 'settings' }),
  onChart('chart.screenshot.save', 'cmd.shot.save', async (c) => (await import('./screenshot')).saveScreenshot(c), {
    icon: 'camera',
    keys: ['Mod+Alt+S'],
  }),
  onChart('chart.screenshot.copy', 'cmd.shot.copy', async (c) => (await import('./screenshot')).copyScreenshot(c), {
    icon: 'camera',
    keys: ['Mod+Shift+S'],
  }),
  onChart('chart.screenshot.open', 'cmd.shot.open', async (c) => (await import('./screenshot')).openScreenshot(c), { icon: 'external' }),
  onChart('chart.screenshot.link', 'cmd.shot.link', async (c) => (await import('./screenshot')).linkScreenshot(c), { icon: 'link', keys: ['Alt+S'] }),
  onChart('chart.print', 'cmd.print', async (c) => (await import('./screenshot')).printChart(c), { icon: 'printer', keys: ['Mod+P'] }),
  onChart('price.copy', 'cmd.copyPrice', (c, { price }) => copyText(c.formatPrice(price ?? c.lastClose ?? NaN).replace(/,/g, '')), {
    icon: 'copy',
    need: (c, { price }) => Number.isFinite(price ?? c.lastClose),
  }),
  onChart('chart.volume.copy', 'menu.volumeCopy', (_c, arg) => copyText(String((arg as { volume: number }).volume)), { icon: 'copy', hidden: true }),
  onChart('chart.volume.height', 'set.volumeHeight', (c, arg) => editSettings(c, { volume: { height: (arg as { height: number }).height } }, t('set.volumeHeight')), {
    hidden: true,
    on: (c, arg) => c.settings.get().volume.height === (arg as { height?: number }).height,
  }),
  onChart('symbol.copy', 'cmd.copySymbol', (c, { symbol }) => copyText(symbol ?? c.symbol), { icon: 'copy' }),
  onChart(
    'chart.crosshair',
    'set.crosshair',
    (c, arg) => editSettings(c, { canvas: { crosshair: (arg as { mode: 'normal' }).mode } }, t('set.crosshair')),
    { hidden: true, on: (c, arg) => c.settings.get().canvas.crosshair === (arg as { mode?: string }).mode },
  ),
  onChart(
    'chart.crosshair.lines',
    'set.crosshairLines',
    (c, arg) => {
      const { crosshair, cursor } = c.settings.get().canvas;
      // Who asks for a line wants to see it.
      const seen = { ...(crosshair === 'hidden' && { crosshair: 'normal' as const }), ...(cursor === 'arrow' && { cursor: 'cross' as const }) };
      editSettings(c, { canvas: { crosshairLines: (arg as { lines: CrosshairLines }).lines, ...seen } }, t('set.crosshairLines'));
    },
    {
      hidden: true,
      on: (c, arg) => {
        const { crosshair, cursor, crosshairLines } = c.settings.get().canvas;
        return crosshair !== 'hidden' && cursor !== 'arrow' && crosshairLines === (arg as { lines?: string }).lines;
      },
    },
  ),
  onChart(
    'chart.zone',
    'set.zone',
    (c, arg) => editSettings(c, { symbol: { timezone: (arg as { zone: string }).zone } }, t('set.zone')),
    { hidden: true, on: (c, arg) => c.settings.get().symbol.timezone === (arg as { zone?: string }).zone },
  ),
  onChart('chart.series.hide', 'cmd.hideSeries', (c) => {
    const s = c.mainSeries();
    s.applyOptions({ visible: !s.options().visible });
  }, { icon: 'eye-off', on: (c) => !c.mainSeries().options().visible }),
];

const typeCommands = (): Command[] => [
  ...chartTypes().map((d) =>
    onChart(
      `chart.type.${d.id}`,
      d.title,
      (c) =>
        editValue(
          c,
          t(d.title),
          () => c.type,
          (id) => c.setType(id),
          () => c.setType(d.id),
        ),
      { icon: d.icon, on: (c) => c.type === d.id },
    ),
  ),
  onChart('chart.typeOptions', 'cmd.typeOptions', async (c) => {
    const { openTypeOptions } = await import('./settings-dialog');
    openTypeOptions(c);
  }, { icon: 'settings', need: (c) => chartType(c.type).options.length > 0 }),
];

const historyCommands: Command[] = [
  {
    id: 'edit.undo',
    title: 'cmd.undo',
    category: 'chart',
    icon: 'undo',
    keys: ['Mod+Z'],
    when: () => charts.host?.undo.canUndo ?? false,
    run: () => charts.host?.undo.undo(),
  },
  {
    id: 'edit.redo',
    title: 'cmd.redo',
    category: 'chart',
    icon: 'redo',
    keys: ['Mod+Y', 'Mod+Shift+Z'],
    when: () => charts.host?.undo.canRedo ?? false,
    run: () => charts.host?.undo.redo(),
  },
];

export function registerChartCommands(): () => void {
  return commands.register([
    ...viewCommands,
    ...TOGGLES.map(toggle),
    ...scaleCommands,
    ...paneCommands,
    ...typeCommands(),
    ...historyCommands,
  ]);
}

export const chartTitle = (c: ChartController): string => `${shortSymbol(c.symbol)}, ${c.tf}`;
