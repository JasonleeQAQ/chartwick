import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { facts } from '../../panels/watchlist/facts';
import { dateField } from '../../ui/date-field';
import { button, openDialog } from '../../ui/dialog';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { money, plain } from '../strategy/format';
import { segments } from '../strategy/parts';
import { check } from './api';
import { apply, hasAmount, hasSymbol, heldAt, isTrade, lacking, localToday, newId, nextSeq, only, readNumber, readRatio, type Op } from './model';
import './portfolio.css';
import { portfolios } from './store';
import { problemText, txText } from './text';
import { CURRENCIES, NOTE_LENGTH, TYPES, type Portfolio, type Tx, type TxType } from './types';

export interface FormOptions {
  portfolio: string;
  /** What the fields begin with */
  tx: Partial<Tx>;
  /** The entry that is changed; none for a new one */
  was?: Tx;
  onSaved?(portfolio: string): void;
}

const COUNTS = { all: 0, part: 1, none: 2 } as const;

/** Problems that a change brings about, in other entries too: an earlier sale may leave a later one without shares. */
async function newProblems(before: Portfolio, after: Portfolio): Promise<string[]> {
  try {
    const [old, now] = await Promise.all([check(before), check(after)]);
    const had = new Map(old.map((p) => [`${p.tx} ${p.code}`, COUNTS[p.counted]]));
    return now
      .filter((p) => COUNTS[p.counted] > (had.get(`${p.tx} ${p.code}`) ?? -1))
      .slice(0, 5)
      .map((p) => {
        const x = after.txs.find((y) => y.id === p.tx);
        return `${x ? `${x.date} ${txText(x)}: ` : ''}${problemText(p)}`;
      });
  } catch {
    // Without the server it is saved as it is; the page shows the problem later.
    return [];
  }
}

/** The form of one transaction. Its fields are those the type has. */
export function openForm(o: FormOptions): void {
  let { portfolio } = o;
  let type: TxType = o.tx.type ?? 'buy';
  let symbol = o.tx.symbol ?? '';
  let warned = '';
  let quote = (): void => undefined;
  const today = localToday();
  const data = (): Portfolio => portfolios.get(portfolio) as Portfolio;

  const text = (name: string, value: string | undefined, more: object = {}): HTMLInputElement =>
    h('input', { type: 'text', class: 'field', value: value ?? '', autocomplete: 'off', spellcheck: false, inputMode: 'decimal', data: { field: name }, ...more });
  const fields = {
    qty: text('qty', o.tx.qty),
    price: text('price', o.tx.price),
    amount: text('amount', o.tx.amount),
    fee: text('fee', o.tx.fee),
    ratio: text('ratio', o.tx.ratio, { placeholder: '4:1', inputMode: 'text' }),
    rate: text('rate', o.tx.rate),
  };
  const date = dateField(o.tx.date ?? today, { time: false, today });
  date.input.dataset.field = 'date';
  const currency = h('input', { type: 'text', class: 'field', value: o.tx.currency ?? '', maxLength: 5, autocomplete: 'off', data: { field: 'currency' } });
  currency.setAttribute('list', 'pf-currencies');
  const note = h('textarea', { class: 'field area', rows: 2, maxLength: NOTE_LENGTH, value: o.tx.note ?? '', data: { field: 'note' } });
  const name = h('span', { class: 'pf-form-symbol' });
  const pick = h(
    'button',
    { type: 'button', class: 'field pf-pick', data: { field: 'symbol' }, on: { click: () => commands.run('symbol.search', { onPick: setSymbol }) } },
    name,
    icon('search'),
  );
  const sum = h('div', { class: 'pf-form-sum', role: 'status' });
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const which = h(
    'select',
    { class: 'field', data: { field: 'portfolio' } },
    portfolios.list().map((p) => h('option', { value: p.id, selected: p.id === portfolio }, `${p.data.name} · ${p.data.currency}`)),
  );
  const kinds = h('div');
  const row = (label: string, ...inner: HTMLElement[]): HTMLElement => h('label', { class: 'stack-field' }, h('span', null, label), ...inner);
  const rows = {
    symbol: h('div', { class: 'stack-field' }, h('span', null, t('pf.f.symbol')), pick),
    qty: row(t('pf.f.qty'), fields.qty),
    price: row('', fields.price),
    ratio: row(t('pf.f.ratio'), fields.ratio),
    amount: row('', fields.amount),
    fee: row('', fields.fee),
    currency: row(t('pf.f.currency'), currency),
    rate: row('', fields.rate),
  };
  const label = (r: HTMLElement, s: string): void => setText(r.firstElementChild as Element, s);
  const own = (): string => (symbol && facts.get(symbol)?.currency) || '';
  /** What its amounts are in; coins that stand for dollars are taken for them */
  const cur = (): string => {
    const typed = currency.value.trim().toUpperCase();
    const c = (isTrade(type) ? own() || typed : typed || own()) || data().currency;
    return /^(USDT|USDC|FDUSD|TUSD|BUSD)$/.test(c) ? 'USD' : c;
  };

  const read = (): Partial<Tx> => {
    const n = (el: HTMLInputElement): string | undefined => (el.value.trim() === '' ? undefined : (readNumber(el.value) ?? el.value));
    return only({
      ...(o.was ?? { id: '', seq: 0 }),
      type,
      date: date.value() ?? '',
      symbol,
      qty: n(fields.qty),
      price: n(fields.price),
      amount: n(fields.amount),
      fee: n(fields.fee),
      ratio: fields.ratio.value.trim() === '' ? undefined : (readRatio(fields.ratio.value) ?? fields.ratio.value),
      currency: isTrade(type) && own() ? undefined : currency.value.trim().toUpperCase(),
      rate: cur() === data().currency ? undefined : n(fields.rate),
      note: note.value,
    });
  };

  const draw = (): void => {
    const p = data();
    const trade = isTrade(type);
    rows.symbol.hidden = !hasSymbol(type);
    rows.qty.hidden = rows.price.hidden = !trade;
    rows.ratio.hidden = type !== 'split';
    rows.amount.hidden = !hasAmount(type);
    rows.fee.hidden = !trade && type !== 'dividend';
    rows.currency.hidden = type === 'split' || (trade && (symbol === '' || own() !== ''));
    rows.rate.hidden = type === 'split' || cur() === p.currency;
    currency.placeholder = own() || p.currency;
    label(rows.price, t('pf.f.price', { currency: cur() }));
    label(rows.amount, t(type === 'dividend' ? 'pf.f.dividend' : 'pf.f.amount', { currency: cur() }));
    label(rows.fee, t(type === 'dividend' ? 'pf.f.tax' : 'pf.f.fee', { currency: cur() }));
    label(rows.rate, t('pf.f.rate', { from: cur(), to: p.currency }));
    fields.rate.placeholder = t('pf.f.rate.day');
    setText(name, symbol ? shortSymbol(symbol) : t('pf.f.symbol.pick'));
    pick.classList.toggle('empty', !symbol);
    if (symbol) pick.dataset.symbol = symbol;
    kinds.replaceChildren(segments({ label: t('pf.f.type'), items: TYPES.map((id) => ({ id, title: t(`pf.type.${id}`) })), value: type, onPick: (id) => ((type = id), draw()) }));
    say();
  };
  /** The total, and what is held on that day */
  const say = (): void => {
    const x = read();
    const parts: string[] = [];
    const [q, price, fee] = [Number(x.qty), Number(x.price), Number(x.fee ?? 0)];
    if (isTrade(type) && x.qty && x.price && Number.isFinite(q * price + fee)) {
      const minus = type === 'sell' || type === 'short';
      parts.push(t('pf.f.total', { total: `${money(q * price + (minus ? -fee : fee))} ${cur()}` }));
    }
    if (symbol && x.date && hasSymbol(type) && type !== 'fee') {
      const long = heldAt(data(), symbol, false, x.date, o.was?.id);
      const short = heldAt(data(), symbol, true, x.date, o.was?.id);
      const held = type === 'cover' || type === 'short' ? short : long;
      if (held > 0 || type !== 'buy') parts.push(t(type === 'cover' || type === 'short' ? 'pf.f.short' : 'pf.f.held', { qty: plain(held) }));
      if ((type === 'sell' || type === 'cover') && q > held) parts.push(t('pf.f.more'));
    }
    setText(sum, parts.join(' · '));
  };
  const fail = (s: string, field?: string): void => {
    setText(error, s);
    error.hidden = s === '';
    if (field) dlg.el.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus();
  };

  function setSymbol(s: string): void {
    symbol = s;
    quote();
    quote = () => undefined;
    void facts.of([s]).then(draw, () => undefined);
    // The price of now is only an offer, and only for today.
    if (!o.was && isTrade(type) && fields.price.value === '' && date.value() === today) {
      quote = quotes.subscribe([s], ([q]) => {
        if (fields.price.value === '' && symbol === s && date.value() === today) fields.price.placeholder = String(q.last);
      });
    } else fields.price.placeholder = '';
    draw();
  }

  const save = async (another: boolean): Promise<void> => {
    const x = read();
    const lack = lacking(x, today);
    if (lack) return fail(t(`pf.lack.${lack}`), lack);
    const p = data();
    const tx = { ...x, id: o.was?.id ?? newId('t'), seq: o.was?.seq ?? nextSeq(p) } as Tx;
    const { was } = o;
    const patch = was ? Object.fromEntries([...new Set([...Object.keys(was), ...Object.keys(tx)])].filter((k) => was[k as keyof Tx] !== tx[k as keyof Tx]).map((k) => [k, tx[k as keyof Tx] ?? null])) : {};
    const ops: Op[] = was ? [{ op: 'edit', id: was.id, patch, was }] : [{ op: 'put', tx }];
    const key = JSON.stringify([portfolio, x]);
    if (warned !== key) {
      const found = await newProblems(p, apply(p, ops));
      if (!open) return;
      if (found.length > 0) {
        warned = key;
        return fail(`${found.join('\n')}\n${t('pf.f.again')}`);
      }
    }
    if (!was || Object.keys(patch).length > 0) portfolios.change(portfolio, ops, `${t(was ? 'pf.undo.edit' : 'pf.undo.add')}: ${txText(tx)}`);
    o.onSaved?.(portfolio);
    if (!another) return dlg.close();
    fail('');
    for (const el of [fields.qty, fields.price, fields.amount, fields.fee, note]) el.value = '';
    draw();
    setText(sum, t('pf.f.saved', { tx: txText(tx) }));
    (hasSymbol(type) ? pick : fields.amount).focus();
  };

  let open = true;
  const body = h(
    'form',
    {
      class: 'dialog-form',
      on: {
        submit: (ev) => {
          ev.preventDefault();
          void save(false);
        },
        input: () => {
          fail('');
          draw();
        },
      },
    },
    h(
      'div',
      { class: 'dialog-body pf-form' },
      !o.was && portfolios.list().length > 1 && row(t('pf.f.portfolio'), which),
      kinds,
      h('div', { class: 'pf-form-grid' }, rows.symbol, h('div', { class: 'stack-field' }, h('span', null, t('pf.f.date')), date.el), rows.qty, rows.price, rows.ratio, rows.amount, rows.fee, rows.currency, rows.rate),
      h('datalist', { id: 'pf-currencies' }, CURRENCIES.map((c) => h('option', { value: c }))),
      row(t('pf.f.note'), note),
      sum,
      error,
    ),
    h(
      'div',
      { class: 'dialog-foot' },
      h('span', { class: 'spacer' }),
      button(t('common.cancel'), () => dlg.close()),
      !o.was && button(t('pf.f.another'), () => void save(true)),
      h('button', { type: 'submit', class: 'btn primary' }, t('common.save')),
    ),
  );
  which.addEventListener('change', () => {
    portfolio = which.value;
    draw();
  });
  // A click on the price that is offered takes it.
  fields.price.addEventListener('focus', () => {
    if (fields.price.value === '' && fields.price.placeholder !== '') {
      fields.price.value = readNumber(fields.price.placeholder) ?? '';
      fields.price.select();
      draw();
    }
  });
  const dlg = openDialog({
    title: t(o.was ? 'pf.form.edit' : 'pf.form.new'),
    className: 'pf-dialog',
    body,
    onClose: () => {
      open = false;
      quote();
    },
  });
  draw();
  if (symbol) setSymbol(symbol);
  (symbol && isTrade(type) ? fields.qty : hasSymbol(type) ? pick : fields.amount).focus({ preventScroll: true });
}
