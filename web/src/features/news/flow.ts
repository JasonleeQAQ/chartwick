import { getLang } from '../../core/i18n';

/** What a list of stories is of. The server reads saved ones too, for alerts: internal/news has the same names. */

export const MARKETS = ['stocks', 'crypto', 'currencies', 'commodities', 'economy'] as const;
export type Market = (typeof MARKETS)[number];
export const WHATS = ['news', 'filings', 'both'] as const;
export type What = (typeof WHATS)[number];
export const LANGS = ['en', 'zh'] as const;
export type Lang = (typeof LANGS)[number];

/** Stands for the symbol of the chart, whichever that is. */
export const CHART = 'chart';
export const MOST_PAPERS = 60;
export const MOST_WORDS = 90;

export interface Flow {
  /** A symbol and a watchlist exclude each other; without either it is of the markets. */
  symbol: string;
  watchlist: string;
  /** Empty for all */
  markets: Market[];
  what: What;
  langs: Lang[];
  /** Only these; empty for all */
  papers: string[];
  /** None of these */
  without: string[];
  /** Lists with commas: one of these must be in the title, none of those may be. */
  words: string;
  not: string;
}

/** The parts that can be set back one by one */
export const PARTS = ['about', 'markets', 'what', 'langs', 'papers', 'words'] as const;
export type Part = (typeof PARTS)[number];

export const ownLang = (): Lang => (getLang() === 'zh' ? 'zh' : 'en');
export const empty = (): Flow => ({ symbol: '', watchlist: '', markets: [], what: 'news', langs: [ownLang()], papers: [], without: [], words: '', not: '' });

const text = (v: unknown, most: number): string => (typeof v === 'string' ? v.slice(0, most) : '');
const texts = (v: unknown): string[] => (Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))) : []);

/** What is stored may come from another version. */
export function readFlow(raw: unknown): Flow {
  const o = (raw ?? {}) as Partial<Record<keyof Flow, unknown>>;
  const symbol = text(o.symbol, 200);
  const langs = LANGS.filter((l) => texts(o.langs).includes(l));
  return {
    symbol,
    watchlist: symbol ? '' : text(o.watchlist, 80),
    markets: MARKETS.filter((m) => texts(o.markets).includes(m)),
    what: WHATS.find((w) => w === o.what) ?? 'news',
    langs: langs.length > 0 ? langs : [ownLang()],
    papers: texts(o.papers).slice(0, MOST_PAPERS),
    without: texts(o.without).slice(0, MOST_PAPERS),
    words: text(o.words, MOST_WORDS),
    not: text(o.not, MOST_WORDS),
  };
}

export const flip = <T>(list: readonly T[], x: T): T[] => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

export const ofSymbol = (f: Flow, symbol: string): Flow => ({ ...f, symbol, watchlist: '', markets: [] });
export const ofList = (f: Flow, watchlist: string): Flow => ({ ...f, watchlist, symbol: '' });
export const isOnlyPaper = (f: Flow, paper: string): boolean => f.papers.length === 1 && f.papers[0] === paper;
export const onlyPaper = (f: Flow, paper: string): Flow => ({ ...f, papers: isOnlyPaper(f, paper) ? [] : [paper], without: [] });
export const hidePaper = (f: Flow, paper: string): Flow => ({ ...f, papers: f.papers.filter((p) => p !== paper), without: flip(f.without, paper).slice(-MOST_PAPERS) });
export const onlyMarket = (f: Flow, m: Market): Flow => ({ ...f, markets: f.markets.length === 1 && f.markets[0] === m ? [] : [m] });

export function without(f: Flow, part: Part): Flow {
  const e = empty();
  switch (part) {
    case 'about':
      return { ...f, symbol: '', watchlist: '' };
    case 'papers':
      return { ...f, papers: [], without: [] };
    case 'words':
      return { ...f, words: '', not: '' };
    default:
      return { ...f, [part]: e[part] };
  }
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
export const isSet = (f: Flow, part: Part): boolean => {
  switch (part) {
    case 'about':
      return f.symbol !== '' || f.watchlist !== '';
    case 'papers':
      return f.papers.length + f.without.length > 0;
    case 'words':
      return f.words !== '' || f.not !== '';
    case 'langs':
      return !same(f.langs, [ownLang()]);
    case 'what':
      return f.what !== 'news';
    case 'markets':
      return f.markets.length > 0;
  }
};
export const isFiltered = (f: Flow): boolean => PARTS.some((p) => isSet(f, p));

export const sameFlow = (a: Flow, b: Flow): boolean =>
  a.symbol === b.symbol && a.watchlist === b.watchlist && a.what === b.what && a.words === b.words && a.not === b.not && same(a.markets, b.markets) && same(a.langs, b.langs) && same(a.papers, b.papers) && same(a.without, b.without);

/** As the server takes it */
export function paramsOf(f: Flow, limit: number): string {
  const q = new URLSearchParams();
  const put = (name: string, v: string): void => {
    if (v) q.append(name, v);
  };
  put('symbol', f.symbol);
  put('watchlist', f.watchlist);
  put('market', f.markets.join(','));
  put('what', f.what);
  put('lang', f.langs.join(','));
  f.papers.forEach((p) => put('paper', p));
  f.without.forEach((p) => put('without', p));
  put('words', f.words);
  put('not', f.not);
  put('limit', String(limit));
  return q.toString();
}
