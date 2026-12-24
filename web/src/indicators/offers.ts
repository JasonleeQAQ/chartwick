import { getLang, t } from '../core/i18n';
import type { IndicatorInfo } from '../net/types';
import { COIN_FIGURES, COINS } from './coin-figures';
import coinMessages from './coin-figure-messages';
import messages from './figure-messages';
import { FIGURES, type Figure } from './figures';
import { FINANCIALS, optionNames, settingNames } from './option-names';
import { variantId } from './variants';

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

const coinNames = new Map<string, string>([
  ...COIN_FIGURES.map(([id, option]): [string, string] => [option, `chain.${id}`]),
  ...['Line', 'Columns'].map((l): [string, string] => [l, `chain.look.${l}`]),
  ...['Figure', 'Mean of days', 'Show as'].map((i): [string, string] => [i, `chain.input.${i}`]),
]);
optionNames.set(COINS, (v) => (getLang() === 'zh' && coinNames.has(v) ? t(coinNames.get(v) ?? '') : v));
settingNames.set(COINS, (input) => {
  const name = t(coinNames.get(input('Figure')) ?? 'chain.fees');
  const n = Number(input('Mean of days'));
  return n > 1 ? t('chain.mean', { name, n }) : name;
});

const coinOffer = (info: IndicatorInfo, id: string, option: string): IndicatorInfo => {
  const say = (lang: 'en' | 'zh', key: string): string => (coinMessages[lang] as Record<string, string>)[key] ?? key;
  const [name, nameZh] = [say('en', `chain.${id}`), say('zh', `chain.${id}`)];
  return {
    ...info,
    id: variantId(COINS, 'Figure', option),
    name: `${name} (coin)`,
    nameZh: `${nameZh}（币）`,
    desc: say('en', 'chain.offer').replace('{name}', name.toLowerCase()),
    descZh: say('zh', 'chain.offer').replace('{name}', nameZh),
    alias: `${option} ${info.alias ?? ''} ${info.nameZh ?? ''}`,
  };
};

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
export const offers = (all: readonly IndicatorInfo[]): IndicatorInfo[] => all.flatMap((i) => (i.id === FINANCIALS ? FIGURES.map((f) => offer(i, f)) : i.id === COINS ? COIN_FIGURES.map(([id, option]) => coinOffer(i, id, option)) : [i]));
