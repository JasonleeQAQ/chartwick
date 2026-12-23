import type { EconomicEvent } from '../calendar/api';

/** Names of the calendar, in Chinese as its source has them, and the indicator that says the same of all countries */
const SAME: ReadonlyArray<readonly [RegExp, string]> = [
  [/失业率/, 'unemployment-m'],
  [/参与率/, 'participation'],
  [/^(?!.*(核心|预期|东京)).*CPI.*同比/, 'inflation-m'],
  [/^(?!.*(平减|预测|核心)).*GDP.*同比/, 'growth-q'],
  [/^(?!.*(环比|核心|除)).*零售销售.*同比/, 'retail-m'],
  [/^(工业产出|规模以上工业增加值).*同比/, 'industry-m'],
  [/利率决策|政策利率|现金利率|回购利率|再融资利率|存款便利利率/, 'policy'],
  [/经常帐|经常账/, 'account'],
];
/** For what is not named above, the indicator nearest to it; nothing where there is none */
const NEAR: Partial<Record<EconomicEvent['topic'], string>> = { rates: 'policy', prices: 'inflation-m', jobs: 'unemployment-m', growth: 'growth-q', trade: 'account' };

export const indicatorOf = (e: Pick<EconomicEvent, 'name' | 'topic'>): string | undefined => SAME.find(([re]) => re.test(e.name))?.[1] ?? NEAR[e.topic];
/** The calendar's EU is the euro area. */
export const placeOfEvent = (country: string): string => (country === 'EU' ? 'EA' : country);
