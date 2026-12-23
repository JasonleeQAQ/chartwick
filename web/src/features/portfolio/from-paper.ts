import { t } from '../../core/i18n';
import { wallClock, type Zone } from '../../core/time';
import { facts } from '../../panels/watchlist/facts';
import { confirmDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { accountName } from '../paper/format';
import { paper } from '../paper/service';
import type { Fill, PaperAccount } from '../paper/types';
import { newId } from './model';
import './page-messages';
import { blank, freeName, mayCreate } from './settings';
import { showPortfolio } from './show';
import { portfolios } from './store';
import { MOST_TXS, type Tx, type TxType } from './types';

/** A number of the simulation as it is entered: no more digits than it has, without an exponent */
const decimal = (n: number): string => {
  const s = Number(n.toPrecision(14)).toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
  return s === '' ? '0' : s;
};

/** The fills of a simulated account as transactions. One that turns a holding around is two: it closes, and it opens. */
export function txsOf(a: Pick<PaperAccount, 'start' | 'currency' | 'resetAt' | 'createdAt'>, fills: readonly Fill[], zoneOf: (symbol: string) => Zone): Tx[] {
  const day = (sec: number, zone: Zone): string => wallClock(sec, zone).toISOString().slice(0, 10);
  const list = fills.slice().sort((x, y) => x.t - y.t || x.id - y.id);
  const out: Tx[] = [];
  const add = (x: Omit<Tx, 'id' | 'seq'>): void => void out.push({ id: newId('t'), seq: out.length + 1, ...x });
  const began = Math.min(a.resetAt || a.createdAt, list[0]?.t ?? Infinity);
  const dates = list.map((f) => day(f.t, zoneOf(f.symbol)));
  // The money was there before the first trade, wherever that was.
  add({ type: 'deposit', date: [day(began, 'UTC'), ...dates].sort()[0], amount: decimal(a.start) });
  list.forEach((f, i) => {
    const closed = Math.min(f.closed ?? 0, f.qty);
    const parts: Array<[TxType, number]> = [
      [f.side === 'buy' ? 'cover' : 'sell', closed],
      [f.side === 'buy' ? 'buy' : 'short', Number((f.qty - closed).toPrecision(12))],
    ];
    let fee = f.fee;
    for (const [type, qty] of parts) {
      if (!(qty > 0)) continue;
      add({ type, date: dates[i], at: f.t, symbol: f.symbol, qty: decimal(qty), price: decimal(f.price), ...(fee > 0 ? { fee: decimal(fee) } : {}) });
      fee = 0;
    }
  });
  return out;
}

/** Makes a portfolio of an account of the simulated trading, which stays as it is. */
export async function fromPaper(id: string | undefined): Promise<void> {
  const a = (id && paper.get(id)) || paper.current;
  if (!a) return;
  const { fills } = await paper.history(a);
  if (fills.length === 0) return void toast({ title: t('pf.paper.none', { name: accountName(a) }) });
  if (!mayCreate()) return;
  const name = freeName(accountName(a));
  if (!(await confirmDialog({ title: t('pf.paper.title'), message: t('pf.paper.ask', { n: fills.length, account: accountName(a), name }), confirm: t('pf.paper.do') }))) return;
  await portfolios.load();
  const symbols = [...new Set(fills.map((f) => f.symbol))];
  const infos = await facts.of(symbols);
  const zones = new Map(symbols.map((s, i) => [s, infos[i]?.timezone]));
  const txs = txsOf(a, fills, (s) => zones.get(s) ?? 'UTC');
  if (txs.length > MOST_TXS) return void toast({ title: t('pf.import.full', { n: MOST_TXS }), kind: 'error', keep: false });
  await showPortfolio(portfolios.create(blank({ name, currency: a.currency, cash: 'on', txs })));
}
