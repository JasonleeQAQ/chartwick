import { commands } from '../core/commands';
import type { Adj } from '../net/types';
import { t } from '../core/i18n';
import { settingsDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import type { OptionSpec, Values } from '../ui/options';
import type { ChartController } from './controller';
import { editValue } from './host';
import './later-messages';
import { chartSettingsTabs, DEFAULT_SETTINGS, sharedOptions, type ChartSettings } from './settings';
import { MAIN } from './panes';
import type { ScaleMode, ScaleState } from './state';
import './profile/type-options';
import { chartType, type ChartTypeDef } from './types/registry';
import './menu-messages';

/** How alerts make themselves known belongs to the program, not to this chart: a dialog of its own. */
const alertLink = (): HTMLElement | undefined =>
  commands.get('alert.settings') && h('button', { type: 'button', class: 'btn', style: { marginTop: '10px' }, data: { open: 'alert.settings' }, on: { click: () => void commands.run('alert.settings') } }, t('menu.alertSettings'));

/** The options of the chart type among those of the chart, under a name of their own. */
const OWN = 'type';
const ownValues = (v: Values): Values => v[OWN] as Values;
const ownSpecs = (def: ChartTypeDef): OptionSpec[] =>
  def.options.map((s, i) => ({
    ...s,
    key: `${OWN}.${s.key}`,
    group: s.group ?? (i === 0 ? def.title : undefined),
    when: s.when && ((v) => s.when?.(ownValues(v)) ?? true),
    disabled: s.disabled && ((v) => s.disabled?.(ownValues(v)) ?? false),
  }));

/** The state of the price scale among the settings, as `axis.…`: it belongs to the chart and to no template. */
const AXIS = 'axis';
interface Axis {
  mode: ScaleMode;
  invert: boolean;
  lock: boolean;
  ratio: number;
  /** What the scale was when these were read */
  was: ScaleState;
}
const ratioIn = (s: ScaleState, else_ = 1): number => Number((s.ratio ?? else_).toPrecision(5));
const axisFrom = (was: ScaleState, ratio?: number): Axis => ({ mode: was.mode ?? 'normal', invert: was.invert ?? false, lock: was.ratio !== undefined, ratio: ratioIn(was, ratio), was });
const axisSpecs: OptionSpec[] = [
  { kind: 'select', key: `${AXIS}.mode`, label: 'set.scaleType', group: 'set.priceScale', choices: (['normal', 'percent', 'indexed', 'log'] as const).map((value) => ({ value, label: `cmd.scale.${value}` })) },
  { kind: 'bool', key: `${AXIS}.invert`, label: 'cmd.scale.invert' },
  { kind: 'bool', key: `${AXIS}.lock`, label: 'cmd.scale.lock' },
  { kind: 'number', key: `${AXIS}.ratio`, label: 'cmd.scale.ratioLabel', min: 0, inline: true, disabled: (v) => !(v[AXIS] as Axis).lock },
];
function putAxis(c: ChartController, a: Axis): void {
  const { was } = a;
  const same = axisFrom(was, a.ratio);
  if (a.mode === same.mode && a.invert === same.invert && a.lock === same.lock && a.ratio === same.ratio) {
    c.scales.set(MAIN, { mode: undefined, invert: undefined, auto: undefined, ratio: undefined, ...was });
    return;
  }
  const now = c.scales.get();
  if (a.mode !== (now.mode ?? 'normal')) c.scales.set(MAIN, { mode: a.mode, auto: true, ratio: undefined });
  if (a.invert !== (now.invert ?? false)) c.scales.set(MAIN, { invert: a.invert });
  const { ratio } = c.scales.get();
  if (!a.lock && ratio !== undefined) c.scales.set(MAIN, { ratio: undefined });
  // A percent scale has no fixed ratio.
  if (a.lock && a.ratio > 0 && a.ratio !== ratio && (a.mode === 'normal' || !same.lock)) c.scales.lockRatio(true, a.ratio);
}

/** How the older bars are adjusted, for dividends or for changes of the contract month: of the chart too, and only where there are any. */
const SERIES = 'series';
const seriesSpecs = (c: ChartController): OptionSpec[] =>
  c.info?.dividends
    ? [{ kind: 'bool', key: `${SERIES}.dividends`, label: 'cmd.adj' }]
    : c.info?.rolls
      ? [{ kind: 'bool', key: `${SERIES}.back`, label: 'cmd.backAdjust', tooltip: 'legend.back.tip' }]
      : [];
const seriesOf = (c: ChartController): Values => ({ dividends: c.adj !== 'splits', back: c.adj === 'back' });
const adjOf = (c: ChartController, v: Values): Adj | undefined => (c.info?.dividends ? (v.dividends ? undefined : 'splits') : c.info?.rolls ? (v.back ? 'back' : undefined) : c.adj);

const SHARED = 'shared';
type Shared = Record<string, boolean>;
const sharedNow = (of: 'get' | 'dflt'): Shared => Object.fromEntries(Array.from(sharedOptions, ([k, o]) => [k, of === 'get' ? o.get() : o.dflt]));

/** Body, border and wick only where the type draws them. */
const applies = (def: ChartTypeDef) => (s: OptionSpec): boolean =>
  def.candles === true || !/^symbol\.(body|border|wick)/.test(s.key) || (def.id === 'hollow' && s.key === 'symbol.wick');

export function openChartSettings(c: ChartController, tab?: string, reveal?: string): void {
  const def = chartType(c.type);
  const withOwn = (s: ChartSettings, own: Values): Values => ({ ...s, ...(def.options.length > 0 ? { [OWN]: own } : {}) });
  const read = (): Values => ({ ...withOwn(c.settings.get(), c.typeOptions()), [AXIS]: axisFrom(c.scales.get(), c.scales.ratio() ?? 1), [SERIES]: seriesOf(c), [SHARED]: sharedNow('get') });
  const put = (v: Values): void => {
    const { [OWN]: own, [AXIS]: axis, [SERIES]: series, [SHARED]: shared, ...settings } = v;
    if (own && own !== ownValues(shown)) c.setType(def.id, own as Values);
    if (axis !== shown[AXIS]) putAxis(c, axis as Axis);
    void c.switchTo({ adj: adjOf(c, series as Values) });
    const were = shown[SHARED] as Shared;
    for (const [k, on] of Object.entries(shared as Shared)) if (on !== were[k]) sharedOptions.get(k)?.set(on);
    shown = v;
    c.settings.replace(settings as unknown as ChartSettings);
  };
  const before = read();
  let shown = before;
  const label = t('cmd.settings').replace('…', '');
  settingsDialog({
    title: label,
    tabs: chartSettingsTabs().map((x) => ({ ...x, after: x.id === 'trading' ? alertLink() : undefined, specs: x.id === 'symbol' ? [...ownSpecs(def), ...x.specs.filter(applies(def)), ...seriesSpecs(c)] : x.id === 'scales' ? [...axisSpecs, ...x.specs] : x.specs })),
    tab,
    reveal,
    values: before,
    defaults: { ...withOwn(DEFAULT_SETTINGS, def.defaults), [AXIS]: axisFrom({}), [SERIES]: { dividends: true, back: false }, [SHARED]: sharedNow('dflt') },
    onChange: put,
    onOk: (v) => {
      put(before);
      editValue(c, label, read, put, () => put(v));
    },
  });
}

export function openTypeOptions(c: ChartController, reveal?: string): void {
  const def = chartType(c.type);
  const before = c.typeOptions();
  const put = (v: Values): void => c.setType(def.id, v);
  settingsDialog({
    title: t(def.title),
    tabs: [{ id: 'type', title: def.title, specs: def.options }],
    reveal,
    values: before,
    defaults: def.defaults,
    onChange: put,
    onOk: (v) => {
      put(before);
      editValue(c, t(def.title), () => c.typeOptions(), put, () => put(v));
    },
  });
}
