import { commands } from '../core/commands';
import { shortSymbol } from '../core/format';
import type { Adj, Session } from '../net/types';
import { t } from '../core/i18n';
import { isIntraday } from '../core/time';
import { settingsDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import type { OptionSpec, Values } from '../ui/options';
import type { ChartController } from './controller';
import { editValue } from './edit';
import './later-messages';
import { DEFAULT_SETTINGS, type ChartSettings } from './settings';
import { chartSettingsTabs, sharedOptions } from './settings-tabs';
import { MAIN } from './panes';
import type { ScaleMode, ScaleState } from './state';
import './profile/type-options';
import { chartType, type ChartTypeDef } from './types/registry';
import './menu-messages';

/** What belongs to a page and is no setting of the chart. */
function linkOf(tab: string, c: ChartController): HTMLElement | undefined {
  const data = (open: string) => ({ style: { marginTop: '10px' }, data: { open } });
  if (tab === 'alerts' && commands.enabled('alert.settings')) return h('button', { type: 'button', class: 'btn', ...data('alert.settings'), on: { click: () => void commands.run('alert.settings') } }, t('menu.alertSettings'));
  const arg = { symbol: c.symbol };
  if (tab !== 'events' || !commands.enabled('news.notify', arg)) return undefined;
  // It is an alert, made or deleted at once: Cancel does not take it back.
  const box = h('input', { type: 'checkbox', class: 'check', checked: commands.get('news.notify')?.checked?.(arg) === true, on: { change: () => void commands.run('news.notify', arg) } });
  return h('label', { class: 'check-row', ...data('news.notify') }, box, t('news.notify.of', { name: shortSymbol(c.symbol) }));
}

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

/** The hours that are shown, and how the older bars are adjusted, for dividends or for changes of the contract month: of the chart too, and only where there is a choice. */
const SERIES = 'series';
const seriesSpecs = (c: ChartController): OptionSpec[] => [
  ...((c.info?.sessions?.length ?? 0) > 1 && isIntraday(c.tf)
    ? [{ kind: 'select' as const, key: `${SERIES}.session`, label: 'cmd.session', choices: (c.info?.sessions ?? []).map((s) => ({ value: s, label: `cmd.session.${s}${c.info?.kind === 'future' ? '.future' : ''}` })) }]
    : []),
  ...(c.info?.dividends ? [{ kind: 'bool' as const, key: `${SERIES}.dividends`, label: 'cmd.adj' }] : c.info?.rolls ? [{ kind: 'bool' as const, key: `${SERIES}.back`, label: 'cmd.backAdjust', tooltip: 'legend.back.tip' }] : []),
];
const seriesOf = (c: ChartController): Values => ({ session: c.session ?? c.info?.defaultSession, dividends: c.adj !== 'splits', back: c.adj === 'back' });
/** Unset for the symbol's own. */
function sessionOf(c: ChartController, { session }: Values): Session | undefined {
  const own = c.info?.defaultSession;
  if (session === undefined || session === (c.session ?? own)) return c.session;
  return session === own ? undefined : (session as Session);
}
const adjOf = (c: ChartController, v: Values): Adj | undefined => (c.info?.dividends ? (v.dividends ? undefined : 'splits') : c.info?.rolls ? (v.back ? 'back' : undefined) : c.adj);

const SHARED = 'shared';
type Shared = Record<string, unknown>;
const sharedNow = (of: 'get' | 'dflt'): Shared => Object.fromEntries(Array.from(sharedOptions, ([k, o]) => [k, of === 'get' ? o.get() : (o.dflt ?? o.get())]));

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
    void c.switchTo({ adj: adjOf(c, series as Values), session: sessionOf(c, series as Values) });
    const were = shown[SHARED] as Shared;
    for (const [k, to] of Object.entries(shared as Shared)) if (to !== were[k]) sharedOptions.get(k)?.set(to as never);
    shown = v;
    c.settings.replace(settings as unknown as ChartSettings);
  };
  const before = read();
  let shown = before;
  const label = t('cmd.settings').replace('…', '');
  settingsDialog({
    title: label,
    tabs: chartSettingsTabs().map((x) => ({ ...x, after: linkOf(x.id, c), specs: x.id === 'symbol' ? [...ownSpecs(def), ...x.specs.filter(applies(def)), ...seriesSpecs(c)] : x.id === 'scales' ? [...axisSpecs, ...x.specs] : x.specs })),
    tab,
    reveal,
    values: before,
    defaults: { ...withOwn(DEFAULT_SETTINGS, def.defaults), [AXIS]: axisFrom({}), [SERIES]: { session: c.info?.defaultSession, dividends: true, back: false }, [SHARED]: sharedNow('dflt') },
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
