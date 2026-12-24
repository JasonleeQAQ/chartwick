import { deepEqual } from '../../core/equal';
import { CASH, CURRENCIES, NAME_LENGTH, NOTE_LENGTH, TYPES, type Meta, type Portfolio, type Tx, type TxType } from './types';

/**
 * A change of a portfolio. Changes and not whole portfolios are what waits for the server: they are done once more on
 * whatever another tab has stored meanwhile, so that no entry of either is lost.
 */
export type Op =
  | { op: 'put'; tx: Tx }
  /** `was`: the whole entry before, which comes back changed when another tab has removed it */
  | { op: 'edit'; id: string; patch: Partial<Record<keyof Tx, unknown>>; was: Tx }
  /** Stays when another tab has changed it since */
  | { op: 'drop'; was: Tx }
  | { op: 'meta'; patch: Partial<Meta> }
  | { op: 'skip'; keys: string[]; on: boolean };

let count = 0;
export const newId = (prefix: 't' | 'p-'): string => `${prefix}${Date.now().toString(36)}${(count++ % 1296).toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 7)}`;

/** An entry without the fields that are undefined or empty: what is stored */
function lean(tx: Tx): Tx {
  return Object.fromEntries(Object.entries(tx).filter(([, v]) => v !== undefined && v !== '' && v !== null)) as unknown as Tx;
}

export function apply(p: Portfolio, ops: readonly Op[]): Portfolio {
  if (ops.length === 0) return p;
  const txs = new Map(p.txs.map((x) => [x.id, x]));
  let out = { ...p };
  let skip = new Set(p.skip ?? []);
  for (const o of ops) {
    if (o.op === 'put') {
      if (!txs.has(o.tx.id)) txs.set(o.tx.id, lean(o.tx));
    } else if (o.op === 'edit') txs.set(o.id, lean({ ...(txs.get(o.id) ?? o.was), ...o.patch, id: o.id } as Tx));
    else if (o.op === 'drop') {
      const now = txs.get(o.was.id);
      if (now && deepEqual(now, lean(o.was))) txs.delete(o.was.id);
    } else if (o.op === 'meta') out = { ...out, ...o.patch };
    else {
      skip = new Set(skip);
      for (const k of o.keys) if (o.on) skip.add(k);
      else skip.delete(k);
    }
  }
  out.txs = Array.from(txs.values());
  if (skip.size > 0) out.skip = Array.from(skip);
  else delete out.skip;
  return out;
}

/** What takes `ops` back, for the state they are about to be done on */
export function inverse(p: Portfolio, ops: readonly Op[]): Op[] {
  const out: Op[] = [];
  let now = p;
  for (const o of ops) {
    const next = apply(now, [o]);
    const at = (state: Portfolio, id: string): Tx | undefined => state.txs.find((x) => x.id === id);
    if (o.op === 'put') {
      const tx = at(next, o.tx.id);
      if (tx && !at(now, o.tx.id)) out.unshift({ op: 'drop', was: tx });
    } else if (o.op === 'edit') {
      const was = at(now, o.id);
      const tx = at(next, o.id);
      if (was && tx) out.unshift({ op: 'edit', id: o.id, patch: Object.fromEntries(
        // null and not undefined, which a stored change would lose
        Object.keys(o.patch).map((k) => [k, was[k as keyof Tx] ?? null])), was: tx });
    } else if (o.op === 'drop') {
      const was = at(now, o.was.id);
      if (was && !at(next, o.was.id)) out.unshift({ op: 'put', tx: was });
    } else if (o.op === 'meta') {
      const before = now;
      out.unshift({ op: 'meta', patch: Object.fromEntries(Object.keys(o.patch).map((k) => [k, before[k as keyof Meta]])) });
    } else {
      const had = new Set(now.skip ?? []);
      const keys = o.keys.filter((k) => had.has(k) !== o.on);
      if (keys.length > 0) out.unshift({ op: 'skip', keys, on: !o.on });
    }
    now = next;
  }
  return out;
}

const NUMBER = /^\d{1,15}(\.\d{1,10})?$/;
export const isNumber = (s: string | undefined): s is string => s !== undefined && NUMBER.test(s);

/** A number that was worked out as it is stored: digits only. String() writes one below a millionth as "1.2e-7", which neither isNumber nor the server reads. */
export const decimal = (n: number, digits = 14): string => Number(n.toPrecision(digits)).toFixed(10).replace(/\.?0+$/, '');

/** A number as people type it: '1 234,5', '1,234.50', '１２' or '.5'; null for what is none. */
export function readNumber(text: string, comma = false): string | null {
  let s = text.normalize('NFKC').replace(/[\s'’_]/g, '');
  if (comma) s = s.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) s = s.replaceAll(',', '');
  if (s.startsWith('.')) s = `0${s}`;
  if (s.endsWith('.')) s = s.slice(0, -1);
  s = s.replace(/^0+(?=\d)/, '');
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return NUMBER.test(s) ? s : null;
}

/** '4:1' from '4:1', '4/1', '4 for 1' or '4'; null for what is none */
export function readRatio(text: string): string | null {
  if (text.length > 60) return null;
  const m = /^\s*([\d.]+)\s*(?:(?::|\/|：|-?for-?|比|拆|换|to)\s*([\d.]+))?\s*$/i.exec(text.normalize('NFKC'));
  const a = m && readNumber(m[1]);
  const b = m && readNumber(m[2] ?? '1');
  return a && b && Number(a) > 0 && Number(b) > 0 ? `${a}:${b}` : null;
}

export const isTrade = (type: TxType): boolean => type === 'buy' || type === 'sell' || type === 'short' || type === 'cover';
export const hasSymbol = (type: TxType): boolean => type !== 'deposit' && type !== 'withdrawal';
export const needsSymbol = (type: TxType): boolean => hasSymbol(type) && type !== 'fee';
export const hasAmount = (type: TxType): boolean => type === 'deposit' || type === 'withdrawal' || type === 'dividend' || type === 'fee';

/** The field of an entry that is missing or wrong */
export function lacking(tx: Partial<Tx>, today: string): keyof Tx | null {
  const type = tx.type;
  if (!type || !TYPES.includes(type)) return 'type';
  if (!tx.date || !/^\d{4}-\d\d-\d\d$/.test(tx.date) || tx.date > today || tx.date < '1900-01-01') return 'date';
  if (needsSymbol(type) && !tx.symbol) return 'symbol';
  const some = (v: string | undefined): boolean => isNumber(v) && Number(v) > 0;
  if (isTrade(type)) {
    if (!some(tx.qty)) return 'qty';
    if (!isNumber(tx.price)) return 'price';
  }
  if (hasAmount(type) && !some(tx.amount)) return 'amount';
  if (type === 'split' && !(tx.ratio && readRatio(tx.ratio) === tx.ratio)) return 'ratio';
  if (tx.fee && !isNumber(tx.fee)) return 'fee';
  if (tx.rate && !some(tx.rate)) return 'rate';
  return null;
}

/** Only the fields that its type has */
export function only(tx: Tx): Tx {
  const { type } = tx;
  return lean({
    ...tx,
    symbol: hasSymbol(type) ? tx.symbol : undefined,
    qty: isTrade(type) ? tx.qty : undefined,
    price: isTrade(type) ? tx.price : undefined,
    amount: hasAmount(type) ? tx.amount : undefined,
    fee: isTrade(type) || type === 'dividend' ? tx.fee : undefined,
    ratio: type === 'split' ? tx.ratio : undefined,
    currency: type === 'split' ? undefined : tx.currency,
    rate: type === 'split' ? undefined : tx.rate,
    note: tx.note?.trim().slice(0, NOTE_LENGTH),
  });
}

/** In the order they count: by day, splits first */
export const byDay = (a: Tx, b: Tx): number =>
  a.date !== b.date ? (a.date < b.date ? -1 : 1) : Number(a.type !== 'split') - Number(b.type !== 'split') || a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const nextSeq = (p: Pick<Portfolio, 'txs'>): number => p.txs.reduce((n, x) => Math.max(n, x.seq), 0) + 1;

export const symbolsOf = (p: Pick<Portfolio, 'txs'>): string[] => Array.from(new Set(p.txs.flatMap((x) => (x.symbol ? [x.symbol] : []))));

/** How much of a symbol there is after all entries up to a day, as the server counts, but in ordinary numbers: for a suggestion */
export function heldAt(p: Pick<Portfolio, 'txs'>, symbol: string, short: boolean, date: string, without?: string): number {
  let qty = 0;
  for (const x of p.txs.filter((y) => y.symbol === symbol && y.date <= date && y.id !== without).sort(byDay)) {
    if (x.type === (short ? 'short' : 'buy')) qty += Number(x.qty);
    else if (x.type === (short ? 'cover' : 'sell')) qty = Math.max(0, qty - Number(x.qty));
    else if (x.type === 'split') {
      const [a, b] = (x.ratio ?? '1:1').split(':').map(Number);
      qty = (qty * a) / b;
    }
  }
  return Number(qty.toFixed(10));
}

const text = (v: unknown, most: number): string | undefined => (typeof v === 'string' ? v.slice(0, most) : undefined);

/** A stored document as this version uses it; null for what is no portfolio. Entries that cannot be read stay as they are. */
export function readPortfolio(raw: unknown): Portfolio | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.txs)) return null;
  const seen = new Set<string>();
  const txs = (r.txs as unknown[]).flatMap((x, i): Tx[] => {
    if (typeof x !== 'object' || x === null) return [];
    const y = x as Tx;
    let id = typeof y.id === 'string' && y.id !== '' ? y.id : `x${i}`;
    while (seen.has(id)) id += "'";
    seen.add(id);
    return [{ ...y, id, seq: Number.isFinite(y.seq) ? y.seq : i, date: String(y.date ?? '') }];
  });
  return {
    ...(r as object),
    name: text(r.name, NAME_LENGTH) || '?',
    currency: CURRENCIES.find((c) => c === r.currency) ?? 'USD',
    benchmark: text(r.benchmark, 200) ?? '',
    cash: CASH.find((c) => c === r.cash) ?? 'auto',
    riskFree: typeof r.riskFree === 'number' && Math.abs(r.riskFree) <= 100 ? r.riskFree : 0,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
    ...(Array.isArray(r.skip) ? { skip: (r.skip as unknown[]).filter((x): x is string => typeof x === 'string') } : {}),
    txs,
  };
}

export const localToday = (now = new Date()): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
