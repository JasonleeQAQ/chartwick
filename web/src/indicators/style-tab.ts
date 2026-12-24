import type { IndicatorRunResult } from '../net/types';
import { t } from '../core/i18n';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import type { FormControl, OptionSpec, SelectChoice, Values } from '../ui/options';
import { OBJECT_KINDS, type IndicatorStyles, type ItemStyle } from './styles';
import { distinctColors } from './distinct-colors';
import { plotName } from './plot-names';
import './settings-messages';

const PLOT_STYLES = ['line', 'linebr', 'step', 'stepbr', 'stepdiamond', 'histogram', 'cross', 'area', 'areabr', 'columns', 'circles'];
const WIDTHS: SelectChoice[] = [1, 2, 3, 4, 5, 6, 8, 10].map((n) => ({ value: n, label: `${n} px` }));
const LINES: SelectChoice[] = ['solid', 'dashed', 'dotted'].map((s) => ({ value: s, label: `ui.line.${s}` }));

const LINELESS = new Set(['circles', 'cross', 'columns', 'histogram']);

/** A box without a word beside the lists would say nothing. */
function priceLineToggle(value: unknown, emit: (v: unknown) => void): FormControl {
  let on = false;
  const el = h('button', { type: 'button', class: 'icon-btn' }, icon('price-line'));
  const set = (v: unknown): void => {
    on = v === true;
    el.classList.toggle('active', on);
    el.setAttribute('aria-pressed', String(on));
  };
  el.addEventListener('click', () => {
    set(!on);
    emit(on);
  });
  set(value);
  return { el, set };
}

/** One line of the tab: what it changes, and its script's look. */
interface Item {
  key: string;
  title: string;
  group: string;
  /** Distinct colours by the script; null: too many to list */
  colors: string[] | null;
  width?: number;
  style?: string;
  lineStyle?: string;
  trackPrice?: boolean;
  price?: number;
}

/** Everything a script draws that can be given another look; `id` is the script's, for its names in Chinese. */
export function styleItems(res: IndicatorRunResult, id?: string): Item[] {
  const out: Item[] = [];
  const name = (title: string | undefined, kind: string, i: number): string => plotName(id, title ?? '') || `${t(`ind.item.${kind}`)} ${i + 1}`;
  for (const p of res.plots) {
    if (p.hidden) continue;
    out.push({
      key: `plot:${p.index}`,
      title: name(p.title, 'plot', p.index),
      group: 'ind.group.plots',
      colors: p.colors ? distinctColors([p.colors]) : p.color ? [p.color] : [],
      width: p.width,
      style: p.style,
      lineStyle: p.lineStyle ?? 'solid',
      trackPrice: p.trackPrice ?? false,
    });
  }
  for (const c of res.candles ?? []) {
    if (!c.hidden) out.push({ key: `candle:${c.index}`, title: name(c.title, 'candle', c.index), group: 'ind.group.plots', colors: c.colors ? distinctColors([c.colors]) : c.color ? [c.color] : [] });
  }
  for (const s of res.shapes ?? []) {
    out.push({ key: `shape:${s.index ?? 0}`, title: name(s.title, 'shape', s.index ?? 0), group: 'ind.group.plots', colors: distinctColors([[s.color], s.points.map((p) => p.c)]) });
  }
  for (const l of res.hlines ?? []) {
    out.push({ key: `hline:${l.index}`, title: name(l.title, 'hline', l.index), group: 'ind.group.levels', colors: l.color ? [l.color] : [], width: l.width, lineStyle: l.style, price: l.price });
  }
  for (const f of res.fills ?? []) {
    out.push({ key: `fill:${f.index ?? 0}`, title: name(f.title, 'fill', f.index ?? 0), group: 'ind.group.areas', colors: f.gradient ? distinctColors([f.topColors, f.bottomColors]) : f.colors ? distinctColors([f.colors]) : f.color ? [f.color] : [] });
  }
  for (const [kind, list] of [['bg', res.bgcolors], ['barcolor', res.barcolors]] as const) {
    for (const b of list ?? []) out.push({ key: `${kind}:${b.index ?? 0}`, title: name(b.title, kind, b.index ?? 0), group: 'ind.group.areas', colors: distinctColors([b.runs.map((r) => r.c)]) });
  }
  return out;
}

export function styleSpecs(res: IndicatorRunResult, id?: string): OptionSpec[] {
  const out: OptionSpec[] = [];
  for (const it of styleItems(res, id)) {
    const k = `items.${it.key}`;
    const off = (v: Values): boolean => ((v.items as Values)[it.key] as Values).visible === false;
    out.push({ key: `${k}.visible`, label: it.title, kind: 'bool', group: it.group });
    (it.colors ?? []).forEach((_, i) => out.push({ key: `${k}.c${i}`, label: `${it.title} ${t('ind.color')}${i ? ` ${i + 1}` : ''}`, kind: 'color', opacity: true, inline: true, disabled: off }));
    if (it.width !== undefined) {
      const choices = WIDTHS.some((w) => w.value === it.width) ? WIDTHS : [{ value: it.width, label: `${it.width} px` }, ...WIDTHS];
      out.push({ key: `${k}.width`, label: 'ind.width', kind: 'select', choices, inline: true, disabled: off });
    }
    if (it.style) out.push({ key: `${k}.style`, label: 'ind.plotStyle', kind: 'select', choices: PLOT_STYLES.map((s) => ({ value: s, label: `ind.ps.${s}` })), inline: true, disabled: off });
    // Dots, crosses and columns have no line that could be dashed.
    const lineless = (v: Values): boolean => off(v) || LINELESS.has(((v.items as Values)[it.key] as Values).style as string);
    if (it.lineStyle) out.push({ key: `${k}.lineStyle`, label: 'ind.lineStyle', kind: 'select', choices: LINES, inline: true, disabled: lineless });
    if (it.price !== undefined) out.push({ key: `${k}.price`, label: 'ind.level', kind: 'number', inline: true, disabled: off });
    if (it.trackPrice !== undefined) out.push({ key: `${k}.trackPrice`, label: 'ind.trackPrice', kind: 'custom', make: priceLineToggle, inline: true, disabled: off });
  }
  const drawn = OBJECT_KINDS.filter((x) => res[x]?.length);
  for (const x of drawn) out.push({ key: `items.${x}.visible`, label: `ind.objects.${x}`, kind: 'bool', group: 'ind.group.objects' });
  out.push(
    {
      key: 'precision',
      label: 'ind.precision',
      kind: 'select',
      group: 'ind.group.values',
      choices: [{ value: -1, label: 'common.default' }, ...Array.from({ length: 9 }, (_, n) => ({ value: n, label: n === 0 ? '1' : (1 / 10 ** n).toFixed(n) }))],
    },
    { key: 'scaleLabels', label: 'ind.scaleLabels', kind: 'bool' },
    { key: 'statusValues', label: 'ind.statusValues', kind: 'bool' },
    { key: 'statusInputs', label: 'ind.statusInputs', kind: 'bool' },
  );
  return out;
}

/** The look as the form shows it: the script's with the user's on top. */
export function styleValues(res: IndicatorRunResult, styles: IndicatorStyles = {}): Values {
  const items: Values = {};
  for (const it of styleItems(res)) {
    const s: ItemStyle = styles.items?.[it.key] ?? {};
    const v: Values = { visible: s.visible !== false };
    (it.colors ?? []).forEach((c, i) => (v[`c${i}`] = s.color ?? s.colors?.[c] ?? c));
    if (it.width !== undefined) v.width = s.width ?? it.width;
    if (it.style) v.style = s.style ?? it.style;
    if (it.lineStyle) v.lineStyle = s.lineStyle ?? it.lineStyle;
    if (it.price !== undefined) v.price = s.price ?? it.price;
    if (it.trackPrice !== undefined) v.trackPrice = s.trackPrice ?? it.trackPrice;
    items[it.key] = v;
  }
  for (const k of OBJECT_KINDS) if (res[k]?.length) items[k] = { visible: styles.items?.[k]?.visible !== false };
  return {
    items,
    precision: styles.precision ?? -1,
    scaleLabels: styles.scaleLabels !== false,
    statusValues: styles.statusValues !== false,
    statusInputs: styles.statusInputs !== false,
  };
}

/** Only what differs from the script's look; what the form does not show now stays as it was. */
export function readStyles(res: IndicatorRunResult, v: Values, was: IndicatorStyles = {}): IndicatorStyles | undefined {
  const items: Record<string, ItemStyle> = { ...was.items };
  const given = v.items as Record<string, Values>;
  for (const it of styleItems(res)) {
    const f = given[it.key];
    if (!f) continue;
    const s: ItemStyle = {};
    if (f.visible === false) s.visible = false;
    const colors = Object.fromEntries((it.colors ?? []).map((c, i) => [c, f[`c${i}`] as string]).filter(([c, to]) => c !== to));
    if (Object.keys(colors).length > 0) s.colors = colors;
    if (it.width !== undefined && f.width !== it.width) s.width = Number(f.width);
    if (it.style && f.style !== it.style) s.style = String(f.style);
    if (it.lineStyle && f.lineStyle !== it.lineStyle) s.lineStyle = f.lineStyle as ItemStyle['lineStyle'];
    if (it.price !== undefined && f.price !== it.price) s.price = Number(f.price);
    if (it.trackPrice !== undefined && f.trackPrice !== it.trackPrice) s.trackPrice = Boolean(f.trackPrice);
    if (Object.keys(s).length > 0) items[it.key] = s;
    else delete items[it.key];
  }
  for (const k of OBJECT_KINDS) {
    if (!given[k]) continue;
    if (given[k].visible === false) items[k] = { visible: false };
    else delete items[k];
  }
  const out: IndicatorStyles = {};
  if (Object.keys(items).length > 0) out.items = items;
  if (Number(v.precision) >= 0) out.precision = Number(v.precision);
  for (const k of ['scaleLabels', 'statusValues', 'statusInputs'] as const) if (v[k] === false) out[k] = false;
  return Object.keys(out).length > 0 ? out : undefined;
}
