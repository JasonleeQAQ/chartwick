import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext } from '../../core/contextmenu';
import { getLang, t } from '../../core/i18n';
import { compactItems, commandItem, openMenu, type MenuItem } from '../../ui/menu';
import { onChart } from '../commands';
import type { ChartController } from '../controller';
import { charts } from '../host';
import './icons';
import './messages';
import { currenciesOf, inCurrency, inUnit, ownCurrency, unitsOf } from './model';

const currency = (c: ChartController): string => (c.info?.symbol === c.symbol ? (c.info.currency ?? '') : '');
const choices = (c: ChartController) => ({ currencies: currenciesOf(c.symbol, currency(c)), units: currency(c) ? unitsOf(c.symbol) : null });

const UNIT: Record<string, string> = { ozt: 'oz', t: 't', l: 'L', m3: 'm³' };
const short = (unit: string): string => UNIT[unit] ?? unit;
const change = (c: ChartController, symbol: string | null): void => {
  if (symbol && symbol !== c.symbol) charts.host?.setSymbol(symbol, c);
};

const wanted = (arg: object, key: 'currency' | 'unit'): string => (arg as Record<string, unknown>)[key] as string;

const list = [
  onChart('chart.currency', 'convert.currency', (c, arg) => change(c, inCurrency(c.symbol, currency(c), wanted(arg, 'currency'))), {
    hidden: true,
    need: (c, arg) => choices(c).currencies.includes(wanted(arg, 'currency')),
    on: (c, arg) => currency(c) === wanted(arg, 'currency'),
  }),
  onChart('chart.unit', 'convert.unit', (c, arg) => change(c, inUnit(c.symbol, wanted(arg, 'unit'))), {
    hidden: true,
    need: (c, arg) => choices(c).units?.list.includes(wanted(arg, 'unit')) === true,
    on: (c, arg) => choices(c).units?.now === wanted(arg, 'unit'),
  }),
];

/** "JPY · Japanese Yen", in the language of the page */
function nameOf(code: string): string {
  // Browsers have no name for the yuan outside China.
  const name = code === 'CNH' ? t('convert.cnh') : new Intl.DisplayNames([getLang()], { type: 'currency' }).of(code);
  return name && name !== code ? `${code} · ${name}` : code;
}

interface Choice {
  command: string;
  arg: Record<string, unknown>;
  label: string;
  hint?: string;
}

function entries(c: ChartController): Record<'currency' | 'unit', Choice[]> {
  const { currencies, units } = choices(c);
  const own = ownCurrency(c.symbol, currency(c));
  const hint = (is: boolean): { hint?: string } => (is ? { hint: t('convert.own') } : {});
  return {
    currency: currencies.map((x) => ({ command: 'chart.currency', arg: { chart: c, currency: x }, label: nameOf(x), ...hint(x === own) })),
    unit: (units?.list ?? []).map((x) => ({ command: 'chart.unit', arg: { chart: c, unit: x }, label: `convert.unit.${x}`, ...hint(x === units?.own) })),
  };
}

const submenus = (x: MenuContext): Array<ContextEntry | false> => {
  if (!x.chart) return [];
  const all = entries(x.chart);
  return (['currency', 'unit'] as const).map((k) => all[k].length > 0 && { label: `convert.${k}`, icon: k, submenu: all[k] });
};

/** What the prices are in, for the top of the price scale: `USD`, `USD/oz`. */
export function priceUnit(c: ChartController): { text: string; choice: boolean } {
  const { currencies, units } = choices(c);
  const text = currency(c);
  return { text: text && units ? `${text}/${short(units.now)}` : text, choice: currencies.length > 0 || units !== null };
}

export function openConvertMenu(c: ChartController, anchor: HTMLElement): void {
  const all = entries(c);
  const items = (k: 'currency' | 'unit'): Array<MenuItem | null> =>
    all[k].length > 0 ? [{ header: `convert.${k}` }, ...all[k].map((i) => commandItem(i.command, { arg: i.arg, label: i.label, hint: i.hint, icon: undefined }))] : [];
  openMenu(anchor, compactItems([...items('currency'), 'separator', ...items('unit')]), { align: 'end', sheet: true, title: t('convert.currency') });
}

export function registerConvert(): () => void {
  const off = [
    commands.register(list),
    contextMenus.register('chart.priceAxis', (x) => [{ id: 'convert', order: 12, items: submenus(x) }]),
    contextMenus.register(['chart.series', 'legend.symbol'], (x) => [{ id: 'symbol', order: 10, items: submenus(x) }]),
  ];
  return () => off.reverse().forEach((f) => f());
}
