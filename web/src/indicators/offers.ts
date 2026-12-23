import { getLang, t } from '../core/i18n';
import type { IndicatorInfo } from '../net/types';
import messages from './figure-messages';
import { FIGURES, type Figure } from './figures';
import { FINANCIALS, optionNames, settingNames, variantId } from './option-names';

const text = (lang: 'en' | 'zh', key: string): string => (messages[lang] as Record<string, string>)[key] ?? key;
/** Names of the script's own, for the options that have one; in English they are what the script calls them. */
const known = new Map<string, string>([
  ...FIGURES.map((f): [string, string] => [f.option, `fin.${f.id}`]),
  ...['FQ', 'FY', 'TTM'].map((p): [string, string] => [p, `fin.period.${p}`]),
  ...['Step line', 'Columns'].map((l): [string, string] => [l, `fin.look.${l}`]),
  ...['Item', 'Period', 'Show as'].map((i): [string, string] => [i, `fin.input.${i}`]),
]);
optionNames.set(FINANCIALS, (v) => (getLang() === 'zh' && known.has(v) ? t(known.get(v) ?? '') : v));

const byOption = new Map(FIGURES.map((f) => [f.option, f]));
settingNames.set(FINANCIALS, (input) => {
  const f = byOption.get(input('Item')) ?? FIGURES[0];
  // What has a price in it always takes twelve months, whatever the period says.
  return f.group === 'price' ? t(`fin.${f.id}`) : `${t(`fin.${f.id}`)} · ${t(`fin.period.${input('Period') || 'FQ'}`)}`;
});

const offer = (info: IndicatorInfo, f: Figure): IndicatorInfo => ({
  ...info,
  id: variantId(FINANCIALS, 'Item', f.option),
  name: text('en', `fin.${f.id}`),
  nameZh: text('zh', `fin.${f.id}`),
  desc: text('en', `fin.group.${f.group}`),
  descZh: text('zh', `fin.group.${f.group}`),
  alias: `${f.option} ${info.nameZh ?? ''} financials`,
});

/** The list as it is offered: a script that draws one of many figures is there once for each. */
export const offers = (all: readonly IndicatorInfo[]): IndicatorInfo[] => all.flatMap((i) => (i.id === FINANCIALS ? FIGURES.map((f) => offer(i, f)) : [i]));
