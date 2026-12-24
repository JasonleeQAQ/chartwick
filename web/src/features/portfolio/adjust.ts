import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { promptDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { decimal, heldAt, isNumber, localToday, newId, nextSeq, readNumber } from './model';
import { portfolios } from './store';
import { exact, priceText, txText } from './text';
import type { Holding, Portfolio, Tx } from './types';

/** The trade that makes `held` out of what there is; null when it is that already. Without a price nobody knows what it cost. */
export function tradeFor(h: Pick<Holding, 'symbol' | 'short' | 'qty'>, held: string, price: number, date: string): Omit<Tx, 'id' | 'seq'> | null {
  const by = Number((Number(held) - Number(h.qty)).toPrecision(12));
  if (by === 0) return null;
  // All of it goes as it was written, to the last digit.
  const qty = Number(held) === 0 ? h.qty : decimal(Math.abs(by));
  const type = by > 0 ? (h.short ? 'short' : 'buy') : h.short ? 'cover' : 'sell';
  return { type, date, symbol: h.symbol, qty, price: decimal(price, 10) };
}

/** The holding with what was entered between two states of its portfolio, as by another device while the dialog was open */
function since(h: Holding, before: Portfolio | undefined, now: Portfolio): Holding {
  const [was, is] = [before ?? now, now].map((p) => heldAt(p, h.symbol, h.short, localToday()));
  return was === is ? h : { ...h, qty: decimal(Math.max(0, Number(h.qty) + is - was)) };
}

/** Asks how much is held now, and enters what was bought or sold since at the last price. */
export async function askHeld(portfolio: string, h: Holding): Promise<void> {
  const price = quotes.get(h.symbol)?.last ?? h.price;
  if (price === null) return void toast({ title: t('pf.held.noPrice', { symbol: shortSymbol(h.symbol) }), kind: 'error', keep: false });
  const before = portfolios.get(portfolio);
  const answer = await promptDialog({
    title: t('pf.held.title', { symbol: shortSymbol(h.symbol) }),
    label: t(h.short ? 'pf.held.short' : 'pf.held.now', { qty: exact(h.qty), price: `${priceText(price)} ${h.currency}` }),
    value: h.qty,
    validate: (v) => (((n) => n !== null && isNumber(n) && Number(n) >= 0)(readNumber(v)) ? null : t('pf.held.bad')),
  });
  const held = answer === null ? null : readNumber(answer);
  const p = portfolios.get(portfolio);
  const x = held !== null && p ? tradeFor(since(h, before, p), held, price, localToday()) : null;
  if (!x || !p) return;
  const tx: Tx = { id: newId('t'), seq: nextSeq(p), ...x };
  const undo = portfolios.change(portfolio, [{ op: 'put', tx }], `${t('pf.undo.add')}: ${txText(tx)}`);
  if (undo) toast({ title: t('pf.held.done'), body: txText(tx), action: { label: t('cmd.undo'), run: undo } });
}
