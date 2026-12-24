import { comparesOf } from '../chart/compare/manager';
import type { ChartController } from '../chart/controller';
import type { IndicatorInstance } from '../chart/state';
import { commands } from '../core/commands';
import { deepEqual } from '../core/equal';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { intervalSeconds, readInterval, toInputDateTime } from '../core/time';
import { INTERVAL_GROUPS } from '../core/time-input';
import type { InputSpec } from '../net/types';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import type { FormControl, OptionSpec, SelectChoice, Values } from '../ui/options';
import type { IndicatorManager } from './manager';
import { isNative } from './native/registry';
import { plotName } from './plot-names';
import { makesLoop, PRICES, symbolKey, symbolOf } from './sources';
import './settings-messages';

const choice = (v: string | number): SelectChoice => ({ value: v, label: String(v) });

/** What an input needs from around the form. */
export interface InputHelp {
  /** Plots of other indicators, for source inputs: `@key:plot` */
  plots?: SelectChoice[];
  /** What a script makes of an empty timeframe where that is not the chart's */
  empty?: string;
  /** What to call an option, an input or its group, and its tip */
  name?(value: string): string;
  /** Is this input greyed out by the script now? */
  inactive?(id: string): boolean;
  /** Asks for a place on the chart, out of the way of the dialog */
  pick?(what: 'time' | 'price', label: string): Promise<number | null>;
}

const PLOT = /^@(.+):(\d+)$/;
export const plotValue = (s: { key: string; plot: number }): string => `@${s.key}:${s.plot}`;
export function readPlotValue(v: unknown): { key: string; plot: number } | null {
  const m = typeof v === 'string' ? PLOT.exec(v) : null;
  return m ? { key: m[1], plot: Number(m[2]) } : null;
}

/** Those of the menu, the owner's own with a star and `more`, by length */
const intervals = (...more: string[]): string[] => {
  const own = [...prefs.get<readonly string[]>('intervals', []), ...more].filter(readInterval);
  return [...new Set([...INTERVAL_GROUPS.flatMap((g) => g.items), ...own])].sort((a, b) => intervalSeconds(a) - intervalSeconds(b));
};
/** What an indicator on a chart of `tf` can be worked out on; `now` stays on offer when the chart has a longer one since. */
export const higherIntervals = (tf: string, now = ''): string[] => intervals(now).filter((x) => x === now || intervalSeconds(x) > intervalSeconds(tf));

const TF_CHOICES = (): SelectChoice[] => [{ value: '', label: 'ind.chartInterval' }, ...intervals().map(choice)];

/** A script input as a form option. Keys are positions: input ids may hold any character. */
export function inputOption(s: InputSpec, i: number, help: InputHelp = {}, before?: InputSpec): OptionSpec {
  const inline = Boolean(s.inline) && s.inline === before?.inline && (s.group ?? '') === (before?.group ?? '');
  const say = (text: string | undefined): string | undefined => text && (help.name?.(text) ?? text);
  const base = {
    key: `i${i}`,
    label: say(s.title) || s.id,
    group: say(s.group) ?? '',
    tooltip: say(s.tooltip),
    ...(inline ? { inline: true, named: Boolean(s.title) && !s.untitled } : {}),
    disabled: help.inactive && (() => help.inactive?.(s.id) ?? false),
  };
  if (s.kind === 'source') {
    const prices = (s.options ?? ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4']).map((v) => ({ ...choice(v), label: say(v) ?? v }));
    return { ...base, kind: 'select', choices: [...prices, ...(help.plots ?? [])] };
  }
  if (s.options?.length || s.numOptions?.length) {
    const choices = (s.options ?? s.numOptions ?? []).map((v) => (v === '' ? { value: '', label: help.empty ?? 'ind.chartInterval' } : { ...choice(v), ...(help.name && { label: help.name(String(v)) }) }));
    return { ...base, kind: 'select', choices };
  }
  switch (s.type) {
    case 'text_area':
      return { ...base, inline: false, kind: 'textarea', rows: 4 };
    case 'symbol':
      return { ...base, kind: 'custom', make: symbolField };
    case 'session':
      return { ...base, kind: 'custom', make: sessionField };
    case 'time':
      return { ...base, kind: 'custom', make: (v, emit) => timeField(v, emit, help.pick && (() => help.pick?.('time', base.label) ?? Promise.resolve(null))) };
    case 'price':
      return { ...base, kind: 'custom', make: (v, emit) => priceField(v, emit, help.pick && (() => help.pick?.('price', base.label) ?? Promise.resolve(null))) };
  }
  switch (s.kind) {
    case 'bool':
      return { ...base, kind: 'bool' };
    case 'int':
      return { ...base, kind: 'int', min: s.min, max: s.max, step: s.step };
    case 'float':
      return { ...base, kind: 'number', min: s.min, max: s.max, step: s.step };
    case 'color':
      return { ...base, kind: 'color', opacity: true };
    case 'timeframe':
      return { ...base, kind: 'select', choices: TF_CHOICES() };
    default:
      return { ...base, kind: 'text' };
  }
}

const iconButton = (name: string, tip: string, run: () => void): HTMLElement =>
  h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), on: { click: run } }, icon(name));

function symbolField(value: unknown, emit: (v: unknown) => void): FormControl {
  const el = h('input', { type: 'text', class: 'field text', spellcheck: false, value: String(value ?? ''), placeholder: t('ind.chartSymbol') });
  el.addEventListener('change', () => emit(el.value.trim()));
  const put = (symbol: string): void => {
    el.value = symbol;
    emit(symbol);
  };
  const find = iconButton('search', 'app.symbol', () => commands.run('symbol.search', { text: '', onPick: put }));
  return { el: h('span', { class: 'field-with' }, el, find), set: (v) => (el.value = String(v ?? '')) };
}

const DAYS = [2, 3, 4, 5, 6, 7, 1];

/** "0930-1600:23456": two times of day, and the days when it is not all of them */
export function readSession(text: string): { from: string; to: string; days: string } | null {
  const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})(?::([1-7]+))?$/.exec(text.trim());
  return m ? { from: `${m[1]}:${m[2]}`, to: `${m[3]}:${m[4]}`, days: m[5] ?? '' } : null;
}

export const writeSession = (s: { from: string; to: string; days: string }): string =>
  `${s.from.replace(':', '')}-${s.to === '00:00' && s.from !== '00:00' ? '2400' : s.to.replace(':', '')}${s.days && s.days.length < 7 ? `:${s.days}` : ''}`;

function sessionField(value: unknown, emit: (v: unknown) => void): FormControl {
  const el = h('span', { class: 'ind-session' });
  const show = (v: unknown): void => {
    const text = String(v ?? '');
    const s = readSession(text);
    if (!s) {
      // Several ranges or named sessions: as the script wrote it.
      const raw = h('input', { type: 'text', class: 'field text', value: text, placeholder: '0930-1600' });
      raw.addEventListener('change', () => emit(raw.value.trim()));
      return el.replaceChildren(raw);
    }
    const now = { ...s, to: s.to === '24:00' ? '00:00' : s.to };
    const time = (k: 'from' | 'to'): HTMLElement => {
      const f = h('input', { type: 'time', class: 'field time', value: now[k], 'aria-label': t(`ind.session.${k}`) });
      f.addEventListener('change', () => {
        if (!f.value) return;
        now[k] = f.value;
        emit(writeSession(now));
      });
      return f;
    };
    const on = new Set(now.days ? now.days : '1234567');
    const days = DAYS.map((d) => {
      const b = h('button', { type: 'button', class: `day${on.has(String(d)) ? ' active' : ''}`, 'aria-pressed': String(on.has(String(d))) }, t(`ind.day.${d}`));
      b.addEventListener('click', () => {
        const k = String(d);
        if (on.has(k) && on.size > 1) on.delete(k);
        else on.add(k);
        b.classList.toggle('active', on.has(k));
        b.setAttribute('aria-pressed', String(on.has(k)));
        now.days = Array.from(on).sort().join('');
        emit(writeSession(now));
      });
      return b;
    });
    el.replaceChildren(time('from'), '–', time('to'), h('span', { class: 'days', role: 'group' }, days));
  };
  show(value);
  return { el, set: show };
}

/** Script times count milliseconds. */
function timeField(value: unknown, emit: (v: unknown) => void, pick?: () => Promise<number | null>): FormControl {
  const el = h('input', { type: 'datetime-local', class: 'field datetime' });
  const show = (v: unknown): void => {
    el.value = typeof v === 'number' && v > 0 ? toInputDateTime(Math.floor(v / 1000)) : '';
  };
  show(value);
  el.addEventListener('change', () => {
    const ms = Date.parse(el.value);
    if (Number.isFinite(ms)) emit(ms);
  });
  const go = pick && iconButton('crosshair', 'ind.pickTime', () => void pick().then((sec) => {
    if (sec === null) return;
    show(sec * 1000);
    emit(sec * 1000);
  }));
  return { el: h('span', { class: 'field-with' }, el, go), set: show };
}

function priceField(value: unknown, emit: (v: unknown) => void, pick?: () => Promise<number | null>): FormControl {
  const el = h('input', { type: 'number', step: 'any', class: 'field number', inputMode: 'decimal' });
  const show = (v: unknown): void => void (el.value = v === null || v === undefined ? '' : String(v));
  show(value);
  el.addEventListener('input', () => {
    if (Number.isFinite(el.valueAsNumber)) emit(el.valueAsNumber);
  });
  const go = pick && iconButton('crosshair', 'ind.pickPrice', () => void pick().then((p) => {
    if (p === null) return;
    show(p);
    emit(p);
  }));
  return { el: h('span', { class: 'field-with' }, el, go), set: show };
}

/** What an indicator can take its source from: plots of the others but those based on it, and prices of compared symbols and of those it reads now. */
export function plotChoices(c: ChartController, m: IndicatorManager, key: string): SelectChoice[] {
  const list = m.list();
  const read = Object.values(m.get(key)?.sources ?? {}).flatMap((s) => symbolOf(s.key) ?? []);
  const symbols = new Set([...(comparesOf(c)?.list() ?? []).map((s) => s.symbol), ...read]);
  const prices = Array.from(symbols).flatMap((s) => PRICES.map((p, plot) => ({ value: plotValue({ key: symbolKey(s), plot }), label: `${shortSymbol(s)}: ${p}` })));
  const plots = list
    .filter((i) => i.id && !isNative(i.id) && !makesLoop(list, key, i.key))
    .flatMap((i) => {
      const plots = m.raw(i.key)?.plots ?? [];
      const name = m.label(i.key);
      const twin = list.filter((x) => m.label(x.key) === name).length > 1 ? ` (${i.key.replace('ind-', '#')})` : '';
      return plots.map((p) => ({ value: plotValue({ key: i.key, plot: p.index }), label: plots.length === 1 ? name + twin : `${name}${twin}: ${plotName(i.id, p.title) || `${t('ind.plot')} ${p.index + 1}`}` }));
    });
  return [...plots, ...prices];
}

/** Only what differs from the script's defaults is stored, so that better defaults reach old charts. */
export function changedInputs(specs: readonly InputSpec[], values: Values): Record<string, unknown> | undefined {
  const out = Object.fromEntries(
    specs
      .map((s, i) => [s.id, values[`i${i}`], s.default] as const)
      .filter(([, v, d]) => v !== undefined && !deepEqual(v, d) && !readPlotValue(v))
      .map(([id, v]) => [id, v]),
  );
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The source inputs that take a plot of another indicator. */
export function changedSources(specs: readonly InputSpec[], values: Values): IndicatorInstance['sources'] {
  const out = specs.flatMap((s, i) => {
    const from = readPlotValue(values[`i${i}`]);
    return from ? [[s.id, from] as const] : [];
  });
  return out.length > 0 ? Object.fromEntries(out) : undefined;
}
