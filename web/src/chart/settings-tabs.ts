import type { OptionSpec, SelectChoice } from '../ui/options';
import './messages';
import './nav/messages';
import { SETTING_CHOICES, SETTING_RANGES, type ChartSettings } from './settings';
import { zoneChoices } from './zones';

type Choice = keyof typeof SETTING_CHOICES;

/** The choices of a setting; `label` gives the key of the text for each. */
const pick = <K extends Choice>(key: K, label: (v: (typeof SETTING_CHOICES)[K][number]) => string): { kind: 'select'; key: K; choices: SelectChoice[] } => ({
  kind: 'select',
  key,
  choices: SETTING_CHOICES[key].map((value) => ({ value, label: label(value) })),
});
const show = (v: 'always' | 'hover' | 'hidden'): string => (v === 'hidden' ? 'nav.never' : `nav.${v}`);
const DATES = { iso: '2026-01-31', dmy: '31/01/2026', mdy: '01/31/2026', long: 'set.date.long' };

/** A number between the least and the most of a setting */
const ranged = <K extends keyof typeof SETTING_RANGES, T extends 'int' | 'range'>(kind: T, key: K) => ({ kind, key, ...SETTING_RANGES[key] });

/**
 * The settings dialog's tabs. Features add their own options to a tab with
 * `addChartOptions`; an option is listed only when something obeys it.
 */
const tabs: Array<{ id: string; title: string; specs: OptionSpec[] }> = [
  {
    id: 'symbol',
    title: 'set.tab.symbol',
    specs: [
      { kind: 'bool', key: 'symbol.prevClose', label: 'set.prevClose', group: 'set.candles' },
      { kind: 'bool', key: 'symbol.body', label: 'set.body' },
      { kind: 'color', key: 'symbol.up', label: 'set.up', inline: true },
      { kind: 'color', key: 'symbol.down', label: 'set.down', inline: true },
      { kind: 'bool', key: 'symbol.border', label: 'set.border' },
      { kind: 'color', key: 'symbol.borderUp', label: 'set.up', inline: true },
      { kind: 'color', key: 'symbol.borderDown', label: 'set.down', inline: true },
      { kind: 'bool', key: 'symbol.wick', label: 'set.wick' },
      { kind: 'color', key: 'symbol.wickUp', label: 'set.up', inline: true },
      { kind: 'color', key: 'symbol.wickDown', label: 'set.down', inline: true },
      { kind: 'bool', key: 'volume.visible', label: 'set.volume', group: 'set.volume' },
      { kind: 'color', key: 'volume.up', label: 'set.up', inline: true },
      { kind: 'color', key: 'volume.down', label: 'set.down', inline: true },
      { ...ranged('int', 'volume.height'), label: 'set.volumeHeight', unit: '%' },
      { ...pick('symbol.precision', (n) => (n === -1 ? 'set.auto' : n < 0 ? `1/${-n}` : n.toFixed(n))), label: 'set.precision', group: 'set.data' },
      { kind: 'select', key: 'symbol.timezone', label: 'set.zone', choices: zoneChoices },
    ],
  },
  {
    id: 'status',
    title: 'set.tab.status',
    specs: [
      { kind: 'bool', key: 'status.logo', label: 'set.logo', group: 'set.symbol' },
      { kind: 'bool', key: 'status.title', label: 'set.title' },
      { ...pick('status.titleMode', (k) => `set.title.${k}`), label: 'set.titleMode', inline: true },
      { kind: 'bool', key: 'status.source', label: 'set.source' },
      { kind: 'bool', key: 'status.market', label: 'set.market' },
      { kind: 'bool', key: 'status.ohlc', label: 'set.ohlc' },
      { kind: 'bool', key: 'status.change', label: 'set.change' },
      { kind: 'bool', key: 'status.changeColor', label: 'set.changeColor' },
      { kind: 'bool', key: 'status.dayChange', label: 'set.dayChange' },
      { kind: 'bool', key: 'status.volume', label: 'set.volume' },
      { kind: 'bool', key: 'status.indicators', label: 'set.indicatorTitles', group: 'set.indicators' },
      { kind: 'bool', key: 'status.indicatorInputs', label: 'set.indicatorInputs' },
      { kind: 'bool', key: 'status.indicatorValues', label: 'set.indicatorValues' },
      { kind: 'bool', key: 'status.wrap', label: 'set.wrap', group: 'set.look' },
      { kind: 'bool', key: 'status.background', label: 'set.background' },
      { ...ranged('range', 'status.opacity'), label: 'ui.opacity', inline: true },
      { kind: 'bool', key: 'status.tooltip', label: 'read.tooltip', group: 'set.more' },
    ],
  },
  {
    id: 'scales',
    title: 'set.tab.scales',
    specs: [
      { ...pick('scales.side', (k) => `set.${k}`), label: 'set.side' },
      { kind: 'bool', key: 'scales.scalePriceOnly', label: 'set.scalePriceOnly' },
      { kind: 'bool', key: 'scales.plus', label: 'set.plus' },
      { ...pick('scales.currency', show), label: 'set.currency' },
      { kind: 'bool', key: 'scales.lastPrice', label: 'set.lastPrice', group: 'menu.labels' },
      { kind: 'bool', key: 'scales.symbolName', label: 'set.symbolName' },
      { kind: 'bool', key: 'scales.countdown', label: 'set.countdown' },
      { kind: 'bool', key: 'scales.prevCloseLabel', label: 'set.prevCloseMark' },
      { kind: 'bool', key: 'scales.extLabel', label: 'set.ext' },
      { kind: 'bool', key: 'scales.bidAskLabel', label: 'set.bidAsk', tooltip: 'set.bidAsk.tip' },
      { kind: 'bool', key: 'scales.highLowLabel', label: 'set.highLow' },
      { kind: 'bool', key: 'scales.averageLabel', label: 'set.average' },
      { kind: 'bool', key: 'scales.indicatorValues', label: 'set.indicatorLabels' },
      { kind: 'bool', key: 'scales.indicatorNames', label: 'set.indicatorNames' },
      { kind: 'bool', key: 'scales.alignLabels', label: 'set.alignLabels' },
      { kind: 'bool', key: 'scales.priceLine', label: 'set.priceLine', group: 'menu.lines' },
      { kind: 'bool', key: 'scales.prevCloseLine', label: 'set.prevCloseMark' },
      { kind: 'bool', key: 'scales.extLine', label: 'set.ext' },
      { kind: 'bool', key: 'scales.bidAskLine', label: 'set.bidAsk', tooltip: 'set.bidAsk.tip' },
      { kind: 'bool', key: 'scales.highLowLine', label: 'set.highLow' },
      { kind: 'bool', key: 'scales.averageLine', label: 'set.average' },
      { ...pick('scales.date', (k) => DATES[k]), label: 'set.dateFormat', group: 'set.timeScale' },
      { kind: 'bool', key: 'scales.hour12', label: 'set.hour12' },
      { kind: 'bool', key: 'scales.weekday', label: 'set.weekday' },
      { kind: 'bool', key: 'scales.keepTime', label: 'nav.keepTime' },
      { ...ranged('int', 'scales.rightOffset'), label: 'set.rightOffset', unit: 'set.bars' },
    ],
  },
  {
    id: 'canvas',
    title: 'set.tab.canvas',
    specs: [
      { ...pick('canvas.background', (k) => `set.${k}`), label: 'set.background', group: 'set.look' },
      { kind: 'color', key: 'canvas.color', label: 'ui.color', inline: true, allowEmpty: true },
      {
        kind: 'color',
        key: 'canvas.color2',
        label: 'set.color2',
        inline: true,
        allowEmpty: true,
        when: (v) => (v.canvas as ChartSettings['canvas']).background === 'gradient',
      },
      { kind: 'bool', key: 'canvas.vertGrid', label: 'set.vertGrid' },
      { kind: 'color', key: 'canvas.vertColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'lineStyle', key: 'canvas.vertStyle', label: 'set.style', inline: true },
      { kind: 'bool', key: 'canvas.horzGrid', label: 'set.horzGrid' },
      { kind: 'color', key: 'canvas.horzColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'lineStyle', key: 'canvas.horzStyle', label: 'set.style', inline: true },
      { ...pick('canvas.crosshair', (k) => `set.crosshair.${k}`), label: 'set.crosshair' },
      { kind: 'color', key: 'canvas.crosshairColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'lineWidth', key: 'canvas.crosshairWidth', label: 'set.width', inline: true },
      { kind: 'lineStyle', key: 'canvas.crosshairStyle', label: 'set.style', inline: true },
      { ...pick('canvas.crosshairLines', (k) => `set.crosshairLines.${k}`), label: 'set.crosshairLines' },
      { ...pick('canvas.cursor', (k) => `nav.cursor.${k}`), label: 'nav.cursor' },
      { kind: 'fontSize', key: 'canvas.fontSize', label: 'set.text', group: 'set.scales' },
      { kind: 'color', key: 'canvas.textColor', label: 'ui.color', inline: true, allowEmpty: true },
      { kind: 'color', key: 'canvas.lineColor', label: 'set.scaleLines', allowEmpty: true },
      { kind: 'color', key: 'canvas.separator', label: 'set.separator', allowEmpty: true },
      { kind: 'bool', key: 'canvas.watermark', label: 'set.watermark', group: 'set.more' },
      { kind: 'color', key: 'canvas.watermarkColor', label: 'ui.color', inline: true, allowEmpty: true },
      { ...pick('canvas.watermarkText', (k) => `set.watermarkText.${k}`), label: 'set.watermarkText', inline: true },
      { ...pick('canvas.navButtons', show), label: 'nav.buttons' },
      { ...pick('canvas.paneButtons', show), label: 'nav.paneButtons' },
      { ...ranged('int', 'canvas.marginTop'), label: 'set.marginTop', unit: '%' },
      { ...ranged('int', 'canvas.marginBottom'), label: 'set.marginBottom', unit: '%' },
    ],
  },
  { id: 'trading', title: 'set.tab.trading', specs: [] },
  { id: 'alerts', title: 'set.tab.alerts', specs: [] },
  {
    id: 'events',
    title: 'set.tab.events',
    specs: [
      { kind: 'bool', key: 'events.sessionBreaks', label: 'set.sessionBreaks' },
      { kind: 'color', key: 'events.sessionColor', label: 'ui.color', inline: true },
      { kind: 'lineStyle', key: 'events.sessionStyle', label: 'set.style', inline: true },
      { kind: 'bool', key: 'events.sessionShade', label: 'set.sessionShade' },
      { kind: 'color', key: 'events.preColor', label: 'label.pre', opacity: true, inline: true },
      { kind: 'color', key: 'events.postColor', label: 'label.post', opacity: true, inline: true },
    ],
  },
];

export const chartSettingsTabs = (): ReadonlyArray<{ id: string; title: string; specs: OptionSpec[] }> =>
  tabs.filter((x) => x.specs.length > 0);

/** Options of the user, not of one chart, that stand among its settings as `shared.<name>`. Without `dflt` the button Defaults leaves one as it is. */
export const sharedOptions = new Map<string, { dflt?: unknown; get(): unknown; set(v: never): void }>();

/** Lists a feature's options in the chart settings dialog (`tab`: symbol, status, scales, canvas, trading, alerts, events). */
export function addChartOptions(tab: string, specs: OptionSpec[], title?: string): void {
  const known = tabs.find((x) => x.id === tab);
  const keys = new Set(specs.map((s) => s.key));
  if (known) known.specs = [...known.specs.filter((s) => !keys.has(s.key)), ...specs];
  else tabs.push({ id: tab, title: title ?? tab, specs });
}
