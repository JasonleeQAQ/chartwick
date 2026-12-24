import { isObj, noteLeft, vet, type Left, type Shape } from '../core/left';
import { isZone, parseInterval } from '../core/time';
import { parseColor } from '../ui/color';
import { SOURCES, type OptionSpec, type Values } from '../ui/options';
import { DEFAULT_SETTINGS, SETTING_CHOICES, SETTING_RANGES } from './settings';
import type { ChartCellState, CompareState, IndicatorInstance, PaneState } from './state';
import { typeOf } from './types/registry';

/** Each one is a stream of its own and is redrawn with every page of history. */
export const MOST_COMPARES = 10;
/** More than anybody can add; what is above that was not written by this page. */
const MOST_STORED = 50;

type Test = (v: unknown) => boolean;
const bool: Test = (v) => typeof v === 'boolean';
const text: Test = (v) => typeof v === 'string' && v.trim() !== '';
const num =
  (min: number, max: number): Test =>
  (v) =>
    typeof v === 'number' && v >= min && v <= max;
const oneOf =
  (...list: readonly unknown[]): Test =>
  (v) =>
    list.includes(v);
const color: Test = (v) => typeof v === 'string' && (v === '' || parseColor(v) !== null);
const tf: Test = (v) => typeof v === 'string' && parseInterval(v) !== null;
const pane: Test = (v) => typeof v === 'string' && /^(main$|(ind|cmp):.)/.test(v);
const lineStyle = oneOf('solid', 'dashed', 'dotted');
const seconds = num(0, 1e10);
const axis: Test = (v) => typeof v === 'string' && /^((left|right)[2-4])?$/.test(v);

const scale = { auto: bool, mode: oneOf('normal', 'percent', 'indexed', 'log'), invert: bool, ratio: num(1e-12, 1e12) };

const INDICATOR: Shape = {
  inputs: isObj,
  strategy: isObj,
  visible: bool,
  pane,
  scale: oneOf('pane', 'second', 'none'),
  axis,
  layer: oneOf(-1, 1),
  intervals: { from: tf, to: tf },
  spans: { '*': (v) => v === false || (isObj(v) && num(0, 1e4)(v.from) && num(0, 1e4)(v.to)) },
  styles: {
    items: { '*': { visible: bool, color, colors: { '*': color }, width: num(0, 100), style: text, lineStyle, trackPrice: bool, price: num(-1e15, 1e15) } },
    precision: num(0, 16),
    scaleLabels: bool,
    statusValues: bool,
    statusInputs: bool,
  },
  tables: oneOf('below'),
  calcTf: tf,
  waitClose: bool,
  sources: { '*': (v) => isObj(v) && text(v.key) && num(0, 1e4)(v.plot) },
};

const COMPARE: Shape = {
  type: oneOf('line', 'step', 'area', 'candles', 'bars'),
  source: oneOf(...SOURCES),
  color,
  width: num(1, 20),
  up: color,
  down: color,
  visible: bool,
  pane,
  scale: oneOf('same', 'second', 'none'),
  axis,
  only: { from: seconds, to: seconds },
};

/** What an option takes: as its form offers it, else what is of the kind of its default. */
function valueOf(dflt: unknown, spec?: OptionSpec): Test {
  if (spec?.kind === 'select') {
    const list = typeof spec.choices === 'function' ? spec.choices() : spec.choices;
    return (v) => v === dflt || list.some((c) => c.value === v);
  }
  if (spec?.kind === 'lineStyle') return lineStyle;
  if (typeof dflt === 'boolean') return bool;
  if (typeof dflt === 'number') {
    const { min = -1e12, max = 1e12 } = spec?.kind === 'fontSize' || spec?.kind === 'lineWidth' ? { min: 0, max: 100 } : ((spec ?? {}) as { min?: number; max?: number });
    return num(min, max);
  }
  if (typeof dflt === 'string') return dflt === '' || parseColor(dflt) ? color : text;
  return () => true;
}

const optionShape = (specs: readonly OptionSpec[], defaults: Values): Shape =>
  Object.fromEntries(Object.entries(defaults).map(([k, d]) => [k, valueOf(d, specs.find((s) => s.key === k))]));

/** What a setting of the chart takes. Its form is not here yet when the first chart is made. */
function settingOf(key: string, dflt: unknown): Test {
  if (key === 'symbol.timezone') return (v) => v === 'exchange' || (typeof v === 'string' && isZone(v));
  const choices = (SETTING_CHOICES as Record<string, readonly unknown[]>)[key];
  if (choices) return oneOf(...choices);
  const range = (SETTING_RANGES as Record<string, { min: number; max: number }>)[key];
  if (range) return num(range.min, range.max);
  return lineStyle(dflt) ? lineStyle : valueOf(dflt);
}

const SETTINGS: Shape = Object.fromEntries(
  Object.entries(DEFAULT_SETTINGS).map(([part, dflt]) => [part, Object.fromEntries(Object.entries(dflt).map(([k, d]) => [k, settingOf(`${part}.${k}`, d)]))]),
);

/** The options of an option list that can be used; for the others the defaults count. */
export const usable = (specs: readonly OptionSpec[], defaults: Values, given: unknown): Values => (vet(given, optionShape(specs, defaults), [], []) as Values | undefined) ?? {};

interface ListOf<T> {
  shape: Shape;
  /** Without this there is nothing to show */
  needs: Test;
  most: number;
  make(v: Record<string, unknown>, key: string): T;
}

function vetList<T extends { key: string }>(raw: unknown, name: string, prefix: string, o: ListOf<T>, left: Left[]): T[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    left.push({ path: [name], raw });
    return [];
  }
  const used = new Set<string>();
  const out: T[] = [];
  raw.forEach((v: unknown, at) => {
    if (v === null) return;
    if (!isObj(v) || !o.needs(v) || out.length >= o.most) return left.push({ path: [name], raw: v, at });
    let key = typeof v.key === 'string' ? v.key.trim() : '';
    for (let n = out.length + 1; !key || used.has(key); n++) key = `${prefix}${n}`;
    used.add(key);
    out.push(o.make(vet(v, o.shape, [name, key], left) as Record<string, unknown>, key));
  });
  return out;
}

export const vetIndicators = (raw: unknown, left: Left[]): IndicatorInstance[] =>
  vetList(raw, 'indicators', 'ind-', { shape: INDICATOR, needs: (v) => text((v as { id?: unknown }).id), most: MOST_STORED, make: (v, key) => ({ ...v, key, id: v.id as string, visible: v.visible !== false }) }, left);

/** How a chart looks: its type, the options of the types and the settings. Also what a template has. */
export function vetLook(raw: Record<string, unknown>, left: Left[]): Pick<ChartCellState, 'type' | 'typeOptions' | 'settings'> {
  const out: Pick<ChartCellState, 'type' | 'typeOptions' | 'settings'> = { type: 'candles' };
  const { type } = raw;
  if (typeof type === 'string' && typeOf(type)) out.type = type;
  else if (type !== undefined && type !== null) left.push({ path: ['type'], raw: type });
  const all = vet(raw.typeOptions, { '*': isObj }, ['typeOptions'], left) as Record<string, Values> | undefined;
  if (all) {
    out.typeOptions = Object.fromEntries(
      Object.entries(all).map(([id, v]) => {
        const def = typeOf(id);
        return [id, def ? (vet(v, optionShape(def.options, def.defaults), ['typeOptions', id], left) as Values) : v];
      }),
    );
  }
  const settings = vet(raw.settings, SETTINGS, ['settings'], left);
  if (settings) out.settings = settings;
  return out;
}

const REST: Shape = {
  secondsTf: tf,
  session: oneOf('rth', 'eth'),
  adj: oneOf('splits', 'back'),
  scale,
  secondScales: { '*': scale },
  scaleBefore: scale.mode,
};

/** Heights that make no sense are not worth keeping: the pane gets the usual one. */
function vetPanes(raw: unknown, left: Left[]): PaneState[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<unknown>();
  return raw.flatMap((p: unknown): PaneState[] => {
    if (!isObj(p) || !pane(p.id) || seen.has(p.id)) return [];
    seen.add(p.id);
    return [vet({ ...p, stretch: num(0, 1e4)(p.stretch) ? p.stretch : 0 }, { collapsed: (v) => typeof v === 'boolean', scale }, ['panes', p.id as string], left) as unknown as PaneState];
  });
}

const orLeft = (raw: unknown, ok: Test, name: string, dflt: string, left: Left[]): string => {
  if (ok(raw)) return (raw as string).trim();
  if (raw !== undefined && raw !== null) left.push({ path: [name], raw });
  return dflt;
};

/** One stored chart as one that can be shown; `left` has the rest. */
export function vetChart(r: Record<string, unknown>, dflt: { symbol: string; tf: string }): Omit<ChartCellState, 'id'> {
  const left: Left[] = [];
  const { range, barSpacing, left: _, typeOptions: _t, settings: _s, panes: _p, compares: _c, ...rest } = r;
  const panes = vetPanes(r.panes, left);
  const compares = vetList<CompareState>(r.compares, 'compares', 'c', { shape: COMPARE, needs: (v) => text((v as CompareState).symbol), most: MOST_COMPARES, make: (v, key) => ({ ...v, key, symbol: v.symbol as string }) }, left);
  const out: Omit<ChartCellState, 'id'> = {
    ...(vet(rest, REST, [], left) as object),
    ...vetLook(r, left),
    symbol: orLeft(r.symbol, text, 'symbol', dflt.symbol, left),
    tf: parseInterval(orLeft(r.tf, tf, 'tf', dflt.tf, left)) ?? dflt.tf,
    indicators: vetIndicators(r.indicators, left),
    ...(panes && { panes }),
    ...(compares.length > 0 && { compares }),
  };
  // Where one was scrolled to is stored anew all the time.
  if (isObj(range) && seconds(range.from) && seconds(range.to) && Number(range.from) < Number(range.to)) out.range = range as ChartCellState['range'];
  if (num(0.01, 1000)(barSpacing)) out.barSpacing = barSpacing as number;
  if (left.length > 0) out.left = noteLeft(out, left);
  return out;
}
