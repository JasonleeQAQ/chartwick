import { readDate } from '../../ui/date-field';
import { toCsv } from '../paper/csv';
import { byDay, hasAmount, isTrade, lacking, newId, only, readNumber, readRatio } from './model';
import { CASH, CURRENCIES, NAME_LENGTH, type Cash, type Portfolio, type Tx, type TxType } from './types';

/** The columns of a file, by the names an export gives them */
export const FIELDS = ['date', 'type', 'symbol', 'quantity', 'price', 'amount', 'fee', 'currency', 'rate', 'ratio', 'note', 'at', 'portfolio', 'portfolio_settings'] as const;
export type Field = (typeof FIELDS)[number];
export type DateOrder = 'ymd' | 'dmy' | 'mdy';

export interface Line {
  /** In the file, from 1 */
  line: number;
  cells: string[];
}
export interface Reading {
  /** Whether the first line names the columns */
  head: boolean;
  /** Which column a field is in */
  columns: Partial<Record<Field, number>>;
  order: DateOrder;
  /** Numbers are written 1.234,50 */
  comma: boolean;
}
export interface Entry {
  line: number;
  /** null when it cannot be read; `why` says what of it */
  tx: Tx | null;
  why?: { code: string; value: string };
  portfolio: string;
  settings: string;
}

/** Most lines of a file that are read */
export const MOST_LINES = 50_000;
/** Of a longer cell only the beginning is read. */
const MOST_CELL = 4000;
/** No name of a column or a type, and no number, is longer: a longer cell is none, and no pattern is tried on it. */
const MOST_WORD = 200;
const MOST_DIGITS = 60;

/** Lines of cells, of whatever a spreadsheet writes between them. A quoted cell may have line ends in it. */
export function readCells(text: string): Line[] {
  const s = text.replace(/^\uFEFF/, '');
  const named = /^sep=(.)\r?\n/i.exec(s);
  const first = s.slice(named?.[0].length ?? 0).split(/\r?\n/).find((x) => x.trim() !== '') ?? '';
  const outside = first.replace(/"[^"]*"/g, '');
  const by = named?.[1] ?? [',', ';', '\t', '|'].map((c) => ({ c, n: outside.split(c).length })).reduce((a, b) => (b.n > a.n ? b : a)).c;
  const out: Line[] = [];
  let [cell, quoted, line, from] = ['', false, named ? 2 : 1, named ? 2 : 1];
  let cells: string[] = [];
  /** Whether the cell was in quotes: what is behind them is no part of it */
  let done = false;
  const end = (): void => {
    // With a mark, so that the beginning of a cell never passes for the whole.
    cells.push(cell.length > MOST_CELL ? `${cell.slice(0, MOST_CELL)}…` : cell);
    cell = '';
    done = false;
  };
  const next = (): void => {
    end();
    if (cells.some((c) => c.trim() !== '')) out.push({ line: from, cells });
    cells = [];
    from = line;
  };
  for (let i = named?.[0].length ?? 0; i < s.length && out.length <= MOST_LINES; i++) {
    const c = s[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') cell += s[i++];
      else [quoted, done] = [false, true];
    } else if (c === '"' && cell.trim() === '' && !done) [quoted, cell] = [true, ''];
    else if (c === by) end();
    else if (c === '\n') next();
    else if (c !== '\r' && !done) cell += c;
  }
  if (cell !== '' || cells.length > 0) next();
  return out;
}

const NAMES: Record<Field, RegExp> = {
  portfolio_settings: /^portfolio[_ ]settings$/,
  portfolio: /^(portfolio|account|组合|投资组合|账户)( name)?$/,
  date: /^(trade |transaction |activity |run |settlement )?date( ?\/? ?time)?$|^(time|day|日期|成交日期|交易日期|时间|成交时间|发生日期)$/,
  type: /^(type|side|action|transaction|transaction type|activity type|direction|buy\/sell|类型|方向|操作|买卖|买卖方向|业务名称|交易类型|买卖标志)$/,
  symbol: /^(symbol|ticker|code|instrument|security|stock|代码|证券代码|股票代码|标的|品种)$/,
  quantity: /^(quantity|qty|shares|units|size|no\. of shares|数量|成交数量|股数|份额)$/,
  price: /^(price|trade price|unit price|share price|fill price|avg\.? price|average price|t\. price|价格|成交价格|成交价|成交均价|单价)$/,
  amount: /^(amount|total|value|net amount|gross amount|proceeds|total amount|金额|成交金额|发生金额|总额)$/,
  fee: /^(fees?|commissions?|comm\/fee|fees & comm|commission & fees|tax|手续费|佣金|费用|税|税费)$/,
  currency: /^(currency|ccy|curr|币种|货币)$/,
  rate: /^(rate|fx rate|exchange rate|汇率)$/,
  ratio: /^(ratio|split|split ratio|拆分比例|比例|拆股比例)$/,
  note: /^(notes?|comments?|memo|description|remarks?|备注|说明|摘要)$/,
  at: /^(at|timestamp)$/,
};
const plain = (s: string): string => s.slice(0, MOST_WORD).normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ').replace(/\s*[(（].*[)）]$/, '');

const TYPES: Array<[TxType, RegExp]> = [
  ['short', /^(short|sell ?short|short ?sell|short ?sale|sell to open|sto|卖空|融券卖出|做空)$/],
  ['cover', /^(cover|buy ?to ?cover|buy ?cover|short ?cover|buy to close|btc|买回|回补|平空|买券还券)$/],
  ['buy', /^(buy|b|bought|bot|purchase|buy to open|bto|you bought|reinvest( shares)?|买|买入|证券买入|买进|申购)$/],
  ['sell', /^(sell|s|sold|sld|sale|sell to close|stc|you sold|卖|卖出|证券卖出|赎回)$/],
  ['deposit', /^(deposit|cash in|transfer in|contribution|funding|cash deposit|moneylink (transfer|deposit)|wire (funds )?received|funds received|入金|存入|转入|银行转存|银行转证券)$/],
  ['withdrawal', /^(withdrawal|withdraw|cash out|transfer out|cash withdrawal|wire (funds )?sent|出金|取出|转出|银行转取|证券转银行)$/],
  ['dividend', /^(dividends?|div|cash dividend|qualified dividend|ordinary dividend|distribution|股息|分红|红利|股息入账|派息)$/],
  ['fee', /^(fees?|charge|commission|service fee|custody fee|interest charged|费用|手续费|管理费)$/],
  ['split', /^(split|stock split|share split|拆股|拆分|送股|合股)$/],
];
const typeOf = (s: string): TxType | null => TYPES.find(([, r]) => r.test(plain(s)))?.[0] ?? null;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const NUMERIC = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/;

/** A day as programs and banks write it */
export function dateOf(text: string, order: DateOrder, today: string): string | null {
  const s = text.normalize('NFKC').trim();
  const n = NUMERIC.exec(s);
  if (n) {
    const [, a, b, y] = n;
    // Two digits first are a year where the year comes first.
    if (y.length === 2 && order === 'ymd') return readDate(`20${a.padStart(2, '0')}-${b}-${y}`, today);
    const year = y.length === 2 ? `20${y}` : y;
    const [day, month] = order === 'mdy' ? [b, a] : [a, b];
    return readDate(`${year}-${month}-${day}`, today);
  }
  const w = /^(?:[a-z]{3,9}\.?,? )?(?:(\d{1,2})[ -]([a-z]{3})[a-z]*\.?,?[ -](\d{4})|([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4}))\b/i.exec(s);
  if (w) {
    const month = MONTHS.indexOf((w[2] ?? w[4]).toLowerCase()) + 1;
    return month === 0 ? null : readDate(`${w[3] ?? w[6]}-${month}-${w[1] ?? w[5]}`, today);
  }
  const full = /^(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?|\d{8})(?=$|[\sT,;])/.exec(s);
  return full ? readDate(full[1], today) : null;
}

const cellOf = (r: Reading, cells: readonly string[], f: Field): string => {
  const i = r.columns[f];
  return i === undefined ? '' : (cells[i] ?? '');
};

/** How a file is probably to be read; what cannot be told from it is for the person to say. */
export function guess(lines: readonly Line[], today: string): Reading & { unsure: boolean } {
  const head = (lines[0]?.cells ?? []).map(plain);
  const columns: Reading['columns'] = {};
  for (const f of FIELDS) {
    const i = head.findIndex((name, at) => NAMES[f].test(name) && !Object.values(columns).includes(at));
    if (i >= 0) columns[f] = i;
  }
  const named = Object.keys(columns).length >= 2;
  const rows = lines.slice(named ? 1 : 0, 500);
  if (!named) {
    for (const f of FIELDS) delete columns[f];
    const most = (test: (s: string) => boolean): number => {
      const wide = Math.max(0, ...rows.map((r) => r.cells.length));
      for (let i = 0; i < wide; i++) if (!Object.values(columns).includes(i) && rows.filter((r) => test(r.cells[i] ?? '')).length > rows.length / 2) return i;
      return -1;
    };
    const find = (f: Field, test: (s: string) => boolean): void => {
      const i = most(test);
      if (i >= 0) columns[f] = i;
    };
    find('date', (s) => dateOf(s, 'dmy', today) !== null || dateOf(s, 'mdy', today) !== null);
    find('type', (s) => typeOf(s) !== null);
    find('symbol', (s) => /^[A-Z0-9]*[A-Z][A-Z0-9.:_-]*$|^\d{6}$/.test(s.trim()));
    find('quantity', (s) => /^-?[\d.,]*\d$/.test(s.trim()));
    find('price', (s) => /^[\d.,]*\d$/.test(s.trim()));
  }
  const days = rows.map((r) => NUMERIC.exec(cellOf({ head: named, columns, order: 'ymd', comma: false }, r.cells, 'date').trim())).filter((m) => m !== null);
  const [a, b] = [days.some((m) => Number(m[1]) > 12), days.some((m) => Number(m[2]) > 12)];
  const numbers = rows.flatMap((r) => (['quantity', 'price', 'amount', 'fee'] as const).map((f) => (columns[f] === undefined ? '' : (r.cells[columns[f]] ?? '').trim())));
  const comma = numbers.some((s) => /\d,\d{1,2}$|\d,\d{4,}$|\.\d{3},\d+$/.test(s)) && !numbers.some((s) => /\d\.\d{1,2}$|\d\.\d{4,}$/.test(s));
  return { head: named, columns, order: days.length === 0 ? 'ymd' : a ? 'dmy' : 'mdy', comma, unsure: days.length > 0 && a === b };
}

/** A text that a spreadsheet would have taken for a formula has an apostrophe before it. */
const unguard = (s: string): string => (/^'+[=+\-@\t]/.test(s) ? s.slice(1) : s);
const guard = (s: string): string => (/^'+[=+\-@\t]/.test(s) ? `'${s}` : s);

export function readLine(l: Line, r: Reading, today: string): Entry {
  const cell = (f: Field): string => cellOf(r, l.cells, f).trim();
  const base = { line: l.line, portfolio: unguard(cell('portfolio')).slice(0, NAME_LENGTH), settings: cell('portfolio_settings') };
  const bad = (code: string, value = ''): Entry => ({ ...base, tx: null, why: { code, value: value.slice(0, 60) } });
  /** Amounts have signs and names of currencies in some files. */
  const number = (f: Field): { v: string | undefined; minus: boolean; wrong: boolean } => {
    const text = cell(f);
    if (text.length > MOST_DIGITS) return { v: undefined, minus: false, wrong: true };
    // Without spaces there is one way to read it, so the pattern never goes back over them.
    const raw = text.normalize('NFKC').replace(/\s+/g, '');
    const m = /^(\()?([-+−])?(?:[A-Z]{0,3}[$€£¥])?([-+−])?([\d.,'’]*\d[.]?)(?:[A-Z]{3,4}|[$€£¥元股])?(\))?$/.exec(raw);
    if (raw === '' || raw === '-' || raw === '--' || raw === '—') return { v: undefined, minus: false, wrong: false };
    const v = m ? readNumber(m[4], r.comma) : null;
    return { v: v ?? undefined, minus: Boolean(m && (m[1] || /[-−]/.test(`${m[2] ?? ''}${m[3] ?? ''}`))), wrong: v === null };
  };
  const date = dateOf(cell('date'), r.order, today);
  if (!date) return bad('date', cell('date'));
  if (date > today) return bad('future', cell('date'));
  const [qty, price, amount, fee, rate] = (['quantity', 'price', 'amount', 'fee', 'rate'] as const).map(number);
  for (const [f, x] of [['quantity', qty], ['price', price], ['amount', amount], ['fee', fee], ['rate', rate]] as const) if (x.wrong) return bad(f, cell(f));
  let type = typeOf(cell('type'));
  if (!type && cell('type') !== '') return bad('type', cell('type'));
  // Without a word for it the sign tells.
  if (!type) type = qty.v && cell('symbol') ? (qty.minus ? 'sell' : 'buy') : amount.v && !cell('symbol') ? (amount.minus ? 'withdrawal' : 'deposit') : null;
  if (!type) return bad('type');
  if ((type === 'buy' || type === 'cover') && qty.minus) return bad('sign', cell('quantity'));
  if (type === 'deposit' && amount.minus) type = 'withdrawal';
  if (type === 'dividend' && amount.minus) return bad('sign', cell('amount'));
  if (price.minus || rate.minus) return bad('sign', cell(price.minus ? 'price' : 'rate'));
  const ratio = cell('ratio') ? readRatio(cell('ratio')) : undefined;
  if (type === 'split' && !ratio) return bad('ratio', cell('ratio'));
  let each = price.v;
  if (isTrade(type) && !each && amount.v && qty.v && Number(qty.v) > 0) each = readNumber((Number(amount.v) / Number(qty.v)).toFixed(8)) ?? undefined;
  let total = amount.v;
  // A dividend may be told by share.
  if (type === 'dividend' && !total && qty.v && price.v) total = readNumber((Number(qty.v) * Number(price.v)).toFixed(4)) ?? undefined;
  // Some files have what a fee is in the column of fees.
  if (type === 'fee' && !total) total = fee.v;
  const at = cell('at');
  const time = at === '' ? NaN : /^\d{9,10}$/.test(at) ? Number(at) : Date.parse(at) / 1000;
  const currency = cell('currency').toUpperCase();
  if (currency !== '' && !/^[A-Z]{3,5}$/.test(currency)) return bad('currency', cell('currency'));
  const tx = only({
    id: newId('t'),
    type,
    date,
    seq: l.line,
    symbol: unguard(cell('symbol')),
    qty: qty.v,
    price: each,
    amount: hasAmount(type) ? total : undefined,
    fee: fee.v === '0' ? undefined : fee.v,
    currency,
    rate: rate.v,
    ratio: ratio ?? undefined,
    note: unguard(cell('note')),
    at: Number.isFinite(time) ? Math.round(time) : undefined,
  });
  const lack = lacking(tx, today);
  return lack ? bad(`${lack === 'qty' ? 'quantity' : lack}.none`) : { ...base, tx };
}

/** All lines, in the order things happened: some files begin with the newest. */
export function readEntries(lines: readonly Line[], r: Reading, today: string): Entry[] {
  const out = lines.slice(r.head ? 1 : 0).map((l) => readLine(l, r, today));
  const days = out.flatMap((e) => (e.tx ? [e.tx.date] : []));
  const down = days.length > 1 && days[0] > days[days.length - 1];
  const n = out.length;
  out.forEach((e, i) => {
    if (e.tx) e.tx.seq = down ? n - i : i + 1;
  });
  return out;
}

const content = (x: Tx): string => JSON.stringify(Object.entries(x).filter(([k]) => k !== 'id' && k !== 'seq').sort(([a], [b]) => (a < b ? -1 : 1)));

/** Which of the new entries are there already, each as often as it is there */
export function repeated(have: readonly Tx[], come: readonly Tx[]): Set<string> {
  const left = new Map<string, number>();
  for (const x of have) left.set(content(x), (left.get(content(x)) ?? 0) + 1);
  const out = new Set<string>();
  for (const x of come) {
    const k = content(x);
    const n = left.get(k) ?? 0;
    if (n === 0) continue;
    left.set(k, n - 1);
    out.add(x.id);
  }
  return out;
}

export function writeCsv(list: ReadonlyArray<Portfolio>): string {
  const rows = list.flatMap((p) =>
    p.txs
      .slice()
      .sort(byDay)
      .map((x) => [x.date, x.type, x.symbol, x.qty, x.price, x.amount, x.fee, x.currency, x.rate, x.ratio, guard(x.note ?? ''), x.at ? new Date(x.at * 1000).toISOString() : '', guard(p.name), settingsText(p)].map((v) => v ?? '')),
  );
  return toCsv(FIELDS, rows);
}

const settingsText = (p: Portfolio): string => `${p.currency} ${p.cash} ${p.riskFree} ${p.benchmark}`.trim();

/** What an export says of its portfolio */
export function readSettings(text: string): Partial<Pick<Portfolio, 'currency' | 'cash' | 'riskFree' | 'benchmark'>> {
  const m = /^([A-Z]{3}) (\w+) (-?[\d.]+)(?: (.*))?$/.exec(text.trim());
  if (!m || !CURRENCIES.some((c) => c === m[1])) return {};
  return { currency: m[1], cash: CASH.find((c): c is Cash => c === m[2]) ?? 'auto', riskFree: Number(m[3]) || 0, benchmark: m[4] ?? '' };
}
