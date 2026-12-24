import { t } from '../../core/i18n';
import { wallClock, type Zone } from '../../core/time';
import { facts } from '../../panels/watchlist/facts';
import { button, openDialog } from '../../ui/dialog';
import { h, setText } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { accountName } from '../paper/format';
import { paper } from '../paper/service';
import type { Fill, PaperAccount, Payout } from '../paper/types';
import { apply, byDay, decimal, type Op } from './model';
import './page-messages';
import './portfolio.css';
import { previewOf } from './preview';
import { newProblems } from './problems';
import { blank, freeName, mayCreate, noRoom } from './settings';
import { showPortfolio } from './show';
import { portfolios } from './store';
import { feeOf, paperId, placed, sortOut, tally, type Sorted } from './taken';
import { exact } from './text';
import type { Portfolio, Tx, TxType } from './types';

type Account = Pick<PaperAccount, 'id' | 'start' | 'currency' | 'resetAt' | 'createdAt'> & { facts?: PaperAccount['facts'] };

/** The fills of a simulated account as transactions, and its dividends. A fill that turns a holding around is two: it closes, and it opens. */
export function txsOf(a: Account, fills: readonly Fill[], zoneOf: (symbol: string) => Zone, payouts: readonly Payout[] = []): Tx[] {
  const day = (sec: number, zone: Zone): string => wallClock(sec, zone).toISOString().slice(0, 10);
  const list = fills.slice().sort((x, y) => x.t - y.t || x.id - y.id);
  const out: Tx[] = [];
  const add = (what: string, x: Omit<Tx, 'id' | 'seq'>): void => void out.push({ id: paperId(a, what), seq: out.length + 1, ...x });
  const began = Math.min(a.resetAt || a.createdAt, list[0]?.t ?? Infinity);
  const dates = list.map((f) => day(f.t, zoneOf(f.symbol)));
  // The money was there before the first trade, wherever that was.
  add('start', { type: 'deposit', date: [day(began, 'UTC'), ...dates].sort()[0], amount: decimal(a.start) });
  // On the ex-date, before its trades: then it is known whether the holding was a short one, which pays.
  for (const p of payouts) add(`${p.symbol}-${p.ex}-${p.t ?? 0}`, { type: 'dividend', date: day(p.ex, zoneOf(p.symbol)), symbol: p.symbol, amount: decimal(Math.abs(p.amount)), currency: a.currency });
  list.forEach((f, i) => {
    const closed = Math.min(f.closed ?? 0, f.qty);
    const parts: Array<[TxType, number]> = [
      [f.side === 'buy' ? 'cover' : 'sell', closed],
      [f.side === 'buy' ? 'buy' : 'short', Number((f.qty - closed).toPrecision(12))],
    ];
    let { fee } = f;
    for (const [type, qty] of parts) {
      if (!(qty > 0)) continue;
      add(`${f.id}-${type}`, { type, date: dates[i], at: f.t, symbol: f.symbol, qty: decimal(qty), price: decimal(f.price), ...(fee > 0 ? { fee: feeOf(fee, a.facts?.[f.symbol]?.rate) } : {}) });
      fee = 0;
    }
  });
  return out;
}

/** What an account has to give, null while it has no trades */
async function entriesOf(a: PaperAccount): Promise<Tx[] | null> {
  const { fills, payouts } = await paper.history(a);
  if (fills.length === 0) return null;
  const symbols = [...new Set([...fills, ...payouts].map((x) => x.symbol))];
  const infos = await facts.of(symbols);
  const zones = new Map(symbols.map((s, i) => [s, infos[i]?.timezone]));
  return txsOf(a, fills, (s) => zones.get(s) ?? 'UTC', payouts);
}

/** The portfolio that has the most of the account already: what came since goes there. */
function home(entries: readonly Tx[]): string {
  const trades = entries.filter((x) => x.type !== 'deposit' && x.type !== 'dividend');
  const [best] = portfolios
    .list()
    .map((p) => ({ id: p.id, n: sortOut(p.data.txs, trades).known.length }))
    .sort((a, b) => b.n - a.n);
  return best && best.n > 0 ? best.id : '';
}

const sumText = (list: readonly Tx[]): string => {
  const n = tally(list);
  return (['trades', 'dividends', 'deposits'] as const).flatMap((k) => (n[k] > 0 ? [t(`pf.paper.n.${k}`, { n: n[k] })] : [])).join(t('pf.paper.and'));
};

/**
 * Asks where the trades and dividends of a simulated account are to go: into a new portfolio, or into one that is there,
 * which gets only what it does not have. The account stays as it is. Nothing is written before the button that says how
 * many entries go where.
 */
export async function fromPaper(want: { account?: string; portfolio?: string } = {}): Promise<void> {
  const first = (want.account && paper.get(want.account)) || paper.current;
  if (!first) return;
  let account = first;
  let entries: Tx[] | null;
  try {
    [entries] = await Promise.all([entriesOf(account), portfolios.load()]);
  } catch (err) {
    return void toast({ title: t('pf.failed'), body: (err as Error).message, kind: 'error' });
  }
  const others = paper.list().filter((a) => a !== account);
  if (!entries && others.length === 0) return void toast({ title: t('pf.paper.none', { name: accountName(account) }) });

  let open = true;
  /** Another account is on its way: what stands there is still of the one before. */
  let loading = false;
  let turn = 0;
  let asked = '';
  const which = h('select', { class: 'field', data: { field: 'account' } }, [account, ...others].map((a) => h('option', { value: a.id }, accountName(a))));
  const target = h('select', { class: 'field', data: { field: 'target' } });
  const state = h('p', { class: 'pf-import-state', role: 'status' });
  const start = h('input', { type: 'checkbox', class: 'check', data: { field: 'start' } });
  const startText = h('span');
  const startRow = h('label', { class: 'pf-check' }, start, startText);
  const notes = h('div', { class: 'pf-paper-notes' });
  const wrong = h('p', { class: 'pf-warn pf-paper-wrong', hidden: true });
  const table = h('div');
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const fail = (s: string): void => {
    setText(error, s);
    error.hidden = s === '';
  };
  const old = (): Portfolio | undefined => (target.value ? portfolios.get(target.value) : undefined);

  const fillTargets = (id: string): void => {
    target.replaceChildren(h('option', { value: '' }, t('pf.import.new')), ...portfolios.list().map((p) => h('option', { value: p.id }, t('pf.import.into', { name: p.data.name }))));
    target.value = portfolios.get(id) ? id : '';
  };
  /** What goes into the portfolio that is chosen, as it is now */
  const chosen = (): Sorted & { list: Tx[]; deposit: Tx | undefined } => {
    const p = old();
    const all = entries ?? [];
    if (!p) return { fresh: all, known: [], covered: [], list: all, deposit: undefined };
    const got = sortOut(p.txs, all);
    const deposit = got.fresh.find((x) => x.type === 'deposit');
    const list = got.fresh.filter((x) => x !== deposit || start.checked);
    // Its amounts are in the currency of the account, whatever that of the portfolio is.
    return { ...got, deposit, list: list.map((x) => (x === deposit && p.currency !== account.currency ? { ...x, currency: account.currency } : x)) };
  };

  const draw = (): void => {
    fail('');
    const p = old();
    const { list, known, covered, deposit } = chosen();
    const name = p?.name ?? freeName(accountName(account));
    startRow.hidden = !p || !deposit || p.cash === 'off';
    // A deposit has a portfolio count its cash that did not before: every figure of it is another then.
    const counted = p?.cash === 'on' || p?.txs.some((x) => x.type === 'deposit' || x.type === 'withdrawal');
    setText(startText, t(counted ? 'pf.paper.start' : 'pf.paper.start.auto', { amount: `${exact(deposit?.amount)} ${account.currency}` }));
    setText(state, !entries ? t('pf.paper.none', { name: accountName(account) }) : list.length === 0 ? t('pf.paper.nothing', { account: accountName(account), name }) : t(p ? 'pf.paper.into' : 'pf.paper.new', { what: sumText(list), account: accountName(account), name }));
    const stays = known.filter((x) => x.type !== 'deposit').length;
    notes.replaceChildren(
      ...[
        stays > 0 && list.length > 0 && h('p', { class: 'muted', data: { note: 'known' } }, t('pf.paper.known', { n: stays, name })),
        covered.length > 0 && h('p', { class: 'pf-warn', data: { note: 'covered' } }, t('pf.paper.covered', { n: covered.length, name, list: covered.slice(0, 5).map((x) => `${x.symbol} ${x.date}`).join(', ') + (covered.length > 5 ? ' …' : '') })),
        h('p', { class: 'muted' }, t('pf.paper.stays')),
      ].filter((x) => x !== false),
    );
    table.replaceChildren(...(list.length > 0 ? [previewOf(list.slice().sort(byDay).map((tx) => ({ tx })))] : []));
    setText(go, list.length === 0 ? t('pf.paper.do.none') : t(p ? 'pf.paper.do.into' : 'pf.paper.do.new', { n: list.length, name }));
    go.disabled = loading || list.length === 0;
    if (p) judge(p, list);
    else wrong.hidden = true;
  };
  /** What would not fit with what is there, as when a sale finds nothing to sell */
  const judge = (p: Portfolio, list: readonly Tx[]): void => {
    const key = JSON.stringify([target.value, p.txs.length, list.map((x) => x.id)]);
    if (key === asked) return;
    asked = key;
    wrong.hidden = true;
    if (list.length === 0) return;
    void newProblems(p, apply(p, placed(p, list).map((tx): Op => ({ op: 'put', tx })))).then((found) => {
      if (!open || key !== asked) return;
      setText(wrong, [t('pf.paper.wrong'), ...found].join('\n'));
      wrong.hidden = found.length === 0;
    });
  };

  const store = async (): Promise<void> => {
    const id = target.value;
    const p = old();
    const { list } = chosen();
    if (loading || list.length === 0) return;
    const no = noRoom(p, list);
    if (no) return fail(no);
    if (!p) {
      if (id) return draw(); // It was removed meanwhile.
      if (!mayCreate()) return;
      const made = portfolios.create(blank({ name: freeName(accountName(account)), currency: account.currency, cash: 'on', txs: list }));
      dlg.close();
      return showPortfolio(made);
    }
    const undo = portfolios.change(id, placed(p, list).map((tx): Op => ({ op: 'put', tx })), t('pf.undo.import', { n: list.length }));
    dlg.close();
    toast({ title: t('pf.import.done', { n: list.length, name: p.name }), ...(undo ? { action: { label: t('cmd.undo'), run: undo } } : {}), timeout: 10_000 });
    await showPortfolio(id);
  };

  which.addEventListener('change', () => {
    const mine = ++turn;
    const a = paper.get(which.value);
    if (!a) return;
    loading = go.disabled = true;
    entriesOf(a).then(
      (got) => {
        if (!open || mine !== turn) return;
        loading = false;
        [account, entries] = [a, got];
        fillTargets(home(got ?? []));
        draw();
      },
      (err: unknown) => {
        if (!open || mine !== turn) return;
        loading = false;
        which.value = account.id;
        draw();
        fail((err as Error).message);
      },
    );
  });
  target.addEventListener('change', draw);
  start.addEventListener('change', draw);
  const go = button('', () => void store(), 'primary');
  go.dataset.act = 'take';
  const row = (label: string, el: HTMLElement): HTMLElement => h('label', { class: 'stack-field' }, h('span', null, label), el);
  const body = h('div', { class: 'dialog-body pf-import pf-paper' }, h('div', { class: 'pf-form-grid' }, others.length > 0 && row(t('pf.paper.account'), which), row(t('pf.import.to'), target)), state, notes, startRow, wrong, table, error);
  fillTargets(want.portfolio ?? home(entries ?? []));
  draw();
  const off = portfolios.events.on('changed', () => {
    fillTargets(target.value);
    draw();
  });
  const dlg = openDialog({
    title: t('pf.paper.title'),
    className: 'pf-dialog wide',
    body,
    footer: [h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), go],
    onClose: () => {
      open = false;
      off();
    },
  });
}
