import { inLang } from '../../core/i18n';
import { texts } from '../../core/texts';
import { familyOf } from './fundamental';
import { paramOf } from './params';
import { colName } from './market';

/** What else a column is called, in English and Chinese: abbreviations, and words for what it means. The first ones mean only this. */
const WORDS: Record<string, string> = {
  price: 'last|close|last price|share price|quote|收盘|收盘价|现价|股价|最新价|价',
  pct: 'change|change %|change percent|chg|gain|day change|涨跌|涨幅|跌幅|今日涨跌|涨跌百分比',
  chg: 'change in dollars|change amount|涨跌金额',
  gap: 'gap up|gap down|opening gap|高开|低开|缺口|跳空高开',
  open: 'opening price|开盘价|今开',
  high: 'day high|最高价|日内最高',
  low: 'day low|最低价|日内最低',
  range: 'amplitude|day range|high low|振幅百分比|波动',
  volume: 'vol|shares traded|量|交易量',
  avgVolume: 'average volume|avg vol|mean volume|均量|日均量|日均成交量',
  relVolume: 'relative volume|rvol|rel vol|unusual volume|量比|放量|缩量',
  turnover: 'dollar volume|value traded|traded value|成交金额|资金|成交额',
  cap: 'market cap|mcap|mktcap|mkt cap|market value|capitalization|company size|总市值|市值|规模',
  pe: 'p/e|pe ratio|price earnings|price to earnings|valuation|本益比|估值',
  yearHigh: '52 week high|year high|52wh|一年最高|52周高点',
  yearLow: '52 week low|year low|52wl|一年最低|52周低点',
  fromHigh: 'distance from high|below high|drawdown|off high|回撤|距52周最高|离高点',
  fromLow: 'distance from low|above low|off low|距52周最低|离低点',
  extPrice: 'premarket price|after hours price|extended price|pre market|post market|盘前价|盘后价|盘前|盘后',
  extChg: 'premarket change|after hours change|盘前涨跌|盘后涨跌',
  extPct: 'premarket change %|after hours change %|pre market gainers|盘前涨幅|盘后涨幅',
  extVolume: 'premarket volume|after hours volume|盘前成交量|盘后成交量|盘前量',
  rating: 'technical rating|buy sell rating|recommendation|signal|总评级|买卖评级|买入|卖出',
  ratingAvg: 'moving average rating|ma rating|均线|均线信号',
  ratingOsc: 'oscillator rating|oscillators|震荡指标评级',
  rsi: 'relative strength index|relative strength|overbought|oversold|相对强弱|相对强弱指数|强弱|超买|超卖',
  stoch: 'stochastic|stochastic oscillator|kd|kdj|随机指标|随机|超买|超卖',
  cci: 'commodity channel index|顺势指标|顺势',
  adx: 'average directional index|trend strength|dmi|趋势强度|动向指标|趋势',
  momentum: 'mom|动能',
  ao: 'awesome oscillator|动量振荡|ao',
  macd: 'moving average convergence divergence|macd line|异同移动平均|指数平滑',
  macdSignal: 'signal line|dea|信号线',
  macdHist: 'histogram|macd histogram|macd柱|红绿柱|柱',
  candles: 'candlestick pattern|candle pattern|doji|hammer|engulfing|K线|k线|形态|蜡烛图|十字星|锤子线|吞没',
  sma20: 'distance from sma 20|price vs moving average|ma20|均线|距均线|20日均线|简单均线',
  sma50: 'distance from sma 50|price vs moving average|ma50|均线|距均线|50日均线|简单均线',
  sma200: 'distance from sma 200|price vs moving average|ma200|均线|距均线|200日均线|年线|简单均线',
  ema20: 'distance from ema 20|price vs exponential average|均线|距均线|20日指数均线|指数均线',
  ema50: 'distance from ema 50|price vs exponential average|均线|距均线|50日指数均线|指数均线',
  ema200: 'distance from ema 200|price vs exponential average|均线|距均线|200日指数均线|指数均线',
  smaCross: 'golden cross|death cross|moving average cross|金叉|死叉|均线|均线交叉',
  bollPos: 'bollinger|bollinger position|bb %b|%b|bb|布林|布林带|boll',
  bollWidth: 'bollinger width|bbw|squeeze|bb|布林|布林带|带宽|收口',
  keltPos: 'keltner|keltner channel|kc|肯特纳|肯特纳通道',
  atr: 'average true range|true range|平均真实波幅|波幅',
  atrPct: 'atr percent|average true range percent|波幅百分比',
  perfW: 'week change|performance week|weekly return|5 days|1w|周涨幅|一周涨跌|近一周|周涨跌',
  perfM: 'month change|performance month|monthly return|1m|月涨幅|一个月涨跌|近一月|月涨跌',
  perf3M: 'quarter change|performance 3 months|3m|季涨幅|三个月涨跌|近三月',
  perf6M: 'half year change|performance 6 months|6m|半年涨幅|半年涨跌|近半年',
  perfYtd: 'ytd|year to date|performance this year|年初至今|今年涨幅',
  perfY: 'year change|performance year|yearly return|1y|12 months|年涨幅|一年涨跌|近一年',
  volatW: 'volatility week|volatility|weekly volatility|波动率|波动',
  volatM: 'volatility month|volatility|monthly volatility|波动率|波动',
  volatY: 'volatility year|volatility|historical volatility|hv|波动率|历史波动率|波动',
  beta: 'market risk|贝塔|贝塔系数|beta|β',
  newHigh: 'new high|breakout|highest in days|新高|突破|n日新高',
  newLow: 'new low|breakdown|lowest in days|新低|破位|n日新低',
  sector: 'branch|板块|类别|大行业',
  industry: 'sub sector|subsector|子行业|细分',
  country: 'headquarters|region|nation|总部|国家|地区',
  venue: 'exchange|nasdaq|nyse|market place|交易所|纳斯达克|纽交所',
  rank: 'position by size|市值排名|名次',
  pct60m: 'hour change|1h|last hour|一小时涨跌|近一小时',
  pct240m: '4 hour change|4h|四小时涨跌',
  pct1h: 'hour change|1h|一小时涨跌',
  pct6h: '6h|六小时涨跌',
  pct7d: 'week change|7d|周涨跌|七天涨跌',
  pct30d: 'month change|30d|月涨跌|三十天涨跌',
  pct1y: 'year change|1y|年涨跌',
  diluted: 'fdv|fully diluted|fully diluted value|完全稀释市值|fd市值',
  supply: 'circulating supply|circulation|流通供应量',
  maxSupply: 'max supply|maximum supply|总量|最大供应',
  top: 'ath|all time high|历史高点',
  fromTop: 'from ath|below ath|距ath|离历史最高',
  age: 'days listed|new coins|上市天数|新币|天数',
  liquidity: 'liq|tvl|depth|流动性|池子大小',
  trades: 'transactions|txns|number of trades|成交笔数|笔数',
  buys: 'buy trades|买单|买入',
  sells: 'sell trades|卖单|卖出',
  buyers: 'buying wallets|买方',
  sellers: 'selling wallets|卖方',
  grossM: 'gross profit margin|gm|毛利|利润率',
  operM: 'operating margin|operating profit margin|om|营业利润|利润率',
  ebitdaM: 'ebitda margin|利润率',
  netM: 'net profit margin|profit margin|npm|净利润率|利润率|销售净利率',
  fcfM: 'free cash flow margin|自由现金流利润率|利润率',
  roe: 'return on equity|净资产收益率|股东权益回报率|回报率',
  roa: 'return on assets|总资产收益率|资产回报率|回报率',
  roic: 'return on invested capital|return on capital|投入资本回报率|资本回报率|回报率',
  revenueG: 'sales growth|revenue growth|营收增速|收入增长|增长|增速',
  incomeG: 'net income growth|profit growth|利润增长|净利润增速|增长|增速',
  epsG: 'earnings growth|eps growth|每股收益增长|盈利增长|增长|增速',
  ebitdaG: 'ebitda growth|增长|增速',
  fcfG: 'free cash flow growth|现金流增长|增长|增速',
  revenue: 'sales|turnover of the company|收入|营业收入|销售额',
  gross: 'gross income|毛利',
  oper: 'operating income|operating profit|ebit|经营利润|息税前利润',
  ebitda: 'earnings before interest tax|息税折旧摊销前利润',
  income: 'net profit|net income|earnings|profit|净利|盈利|利润',
  research: 'r&d|research and development|研发|研发支出|研发投入',
  epsD: 'eps|diluted eps|earnings per share|每股收益|每股盈利',
  cash: 'cash and equivalents|现金及等价物|货币资金',
  assets: 'total assets|资产',
  owed: 'total liabilities|liabilities|负债',
  debt: 'total debt|borrowings|有息负债|借款|负债',
  netDebt: 'debt less cash|净负债',
  equity: 'shareholders equity|book value|净资产|所有者权益',
  book: 'book value per share|bvps|bps|每股账面价值|净资产',
  current: 'current assets to liabilities|流动性比率|偿债',
  quick: 'acid test|酸性测试|偿债',
  debtEquity: 'd/e|leverage|debt to equity|负债权益比|杠杆|负债率',
  debtEbitda: 'leverage|debt to ebitda|杠杆',
  cover: 'interest coverage|icr|times interest earned|利息覆盖|偿债',
  cashOper: 'operating cash flow|cfo|ocf|cash from operations|经营活动现金流',
  capex: 'capital expenditure|capital spending|资本开支|投资支出',
  fcf: 'free cash flow|现金流',
  paidOut: 'dividend payments|分红总额|分红',
  buyback: 'repurchases|share repurchases|股票回购|回购金额',
  payout: 'payout ratio|dividend payout|分红率|分红比例|股利支付率',
  ps: 'p/s|price to sales|price sales ratio|估值|市售率',
  pb: 'p/b|price to book|price book ratio|估值|市账率',
  ptb: 'p/tb|p/tbv|price to tangible book|tangible book|有形净值|估值',
  earnYield: 'earnings yield|e/p|盈利率|市盈率倒数|估值',
  buyYield: 'buyback yield|repurchase yield|回购率|股票回购',
  pfcf: 'p/fcf|price to free cash flow|市现率|估值',
  evEbitda: 'ev/ebitda|enterprise multiple|企业价值倍数|估值',
  peg: 'pe to growth|price earnings to growth|估值|市盈增长比',
  ev: 'enterprise value|企业总价值',
  divYield: 'dividend yield|dividend|dy|股息|分红率|股利率|分红|红利',
  divShare: 'dividend per share|dps|dividend|每股分红|股息|分红',
  divYears: 'years of dividend growth|dividend aristocrats|dividend streak|连续增长年数|股息增长|分红增长',
  exDays: 'ex dividend date|ex day|ex date|除权除息|除权日|股息',
};
/** Averages with a length of one's own, and what an RSI of other days is */
export const FAMILY_WORDS = {
  rsi: 'rsi|relative strength index|相对强弱|相对强弱指数|强弱',
  sma: 'sma|ma|simple moving average|moving average|average|均线|移动平均|移动平均线|简单均线|平均线',
  ema: 'ema|exponential moving average|moving average|average|均线|移动平均|移动平均线|指数均线|平均线',
} as const;

/** As it is compared: small letters, one kind of digits and brackets, nothing around the words */
export const norm = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[$()…·,，。"'“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** 'P/E' is 'pe', 'EV/EBITDA' is 'ev ebitda' */
const tight = (s: string): string => s.replace(/[\s/.&_-]/g, '');

export const wordsOf = (list: string): string[] => list.split('|').map(norm);
const cache = new Map<string, string[]>();
/** Names are looked for in both languages, and the page has loaded the texts of its own only. */
export const bothLanguages = (): Promise<void> =>
  Promise.all((['en', 'zh'] as const).map((lang) => texts('later', lang))).then(
    () => cache.clear(),
    () => undefined, // found by the names of the page's language then
  );
/** Every name of a column, normalised: what the page calls it, both languages, and the words above */
export function namesOf(id: string): string[] {
  const shown = colName(id);
  const key = `${id} ${shown}`;
  let names = cache.get(key);
  if (!names) {
    const base = paramOf(id)?.family ?? familyOf(id) ?? id;
    names = [...new Set([shown, inLang('en', `mkt.col.${base}`), inLang('zh', `mkt.col.${base}`), ...(WORDS[base]?.split('|') ?? [])].map(norm))].filter(Boolean);
    cache.set(key, names);
  }
  return names;
}
/** What it is, in both languages: searched when no name has the words */
export const aboutOf = (id: string): string[] => {
  const base = familyOf(id) ?? id;
  return [inLang('en', `mkt.about.${base}`), inLang('zh', `mkt.about.${base}`)].filter(Boolean).map(norm);
};

const CJK = /[\u3400-\u9fff]/;
/** How well names answer what was typed: 0 for not at all. The earlier of two alike names counts a little more. */
export function scoreOf(query: string, names: readonly string[]): number {
  const q = norm(query);
  const short = tight(q);
  if (!short) return 0;
  let best = 0;
  names.forEach((name, i) => {
    const n = tight(name);
    const words = name.split(/[\s/]/);
    const one = n === short ? 100 : name.startsWith(q) || n.startsWith(short) ? 80 : words.some((w) => w.startsWith(q)) ? 60 : (CJK.test(q) || short.length > 2) && n.includes(short) ? 40 : q.includes(' ') && q.split(' ').every((part) => words.some((w) => w.startsWith(part))) ? 30 : 0;
    if (one > 0) best = Math.max(best, one - Math.min(i, 9) / 10);
  });
  if (best > 0 || !q.includes(' ')) return best;
  // Its words may be in different names.
  const all = names.flatMap((x) => x.split(/[\s/]/));
  return q.split(' ').every((part) => all.some((w) => w.startsWith(part))) ? 20 : 0;
}
/** Whether it is a name of the column, not only like one */
export const isNamed = (query: string, id: string): boolean => {
  const q = tight(norm(query));
  return q !== '' && namesOf(id).some((n) => tight(n) === q);
};
/** Which of several columns of that name is meant: where it comes first among its names. */
export function placeOfName(query: string, id: string): number {
  const q = tight(norm(query));
  return namesOf(id).findIndex((n) => tight(n) === q);
}
