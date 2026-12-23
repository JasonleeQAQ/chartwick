import type { ChartController } from '../../chart/controller';
import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { errorText, orderText } from './format';
import { kindOf, marketOf, ownText, symbolsOn, toMarket } from './market';
import { autoType } from './math';
import { options } from './options';
import { paper } from './service';
import { ensureReplayAccount } from './replay';
import type { AssetClass, OrderRequest, PaperAccount, Side } from './types';

export const failed = (err: unknown): void => void toast({ title: t('common.failed', { error: errorText(err) }), kind: 'error' });

/** Runs something about an account; what goes wrong is said, not thrown. */
export async function attempt<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (err) {
    failed(err);
    return undefined;
  }
}

/** The account a chart trades with; a replay gets its own when it is first needed. */
export const accountFor = async (c: ChartController | null): Promise<PaperAccount | null> => paper.forChart(c) ?? ensureReplayAccount();

/** Asks before something that happens with one click, unless the user does not want to be asked. */
export function ask(message: string, o: { danger?: boolean; confirm?: string; always?: boolean } = {}): Promise<boolean> {
  if (!o.always && !options.flag('confirm')) return Promise.resolve(true);
  return new Promise((resolve) => {
    let result = false;
    const never = h('input', { type: 'checkbox', class: 'check' });
    const ok = button(
      o.confirm ?? t('common.confirm'),
      () => {
        result = true;
        if (never.checked) options.setFlag('confirm', false);
        dlg.close();
      },
      o.danger ? 'danger' : 'primary',
    );
    ok.dataset.autofocus = '';
    const dlg = openDialog({
      title: t('paper.confirm.title'),
      className: 'dialog-small',
      body: h(
        'div',
        { class: 'dialog-body paper-ask' },
        h('div', { class: 'paper-ask-text' }, message),
        h('div', { class: 'muted' }, t('paper.badge')),
        o.always ? null : h('label', { class: 'paper-check' }, never, t('paper.confirm.never')),
      ),
      footer: [h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), ok],
      onClose: () => resolve(result),
    });
  });
}

const classes = new Map<string, AssetClass>();

/** What kind of symbol it is, as well as it can be told without asking the server. */
export function classOf(c: ChartController | null | undefined, symbol = c ? marketOf(c).symbol : ''): AssetClass {
  const known = paper.forChart(c)?.facts[symbol]?.class ?? classes.get(symbol);
  if (known) return known;
  const kind = c?.symbol === symbol ? (c.info?.kind ?? '') : kindOf(symbol);
  const cls: AssetClass = /crypto/.test(kind) ? 'crypto' : /fut/.test(kind) ? 'future' : /fx|forex|curr/.test(kind) ? 'fx' : /ind/.test(kind) ? 'index' : 'stock';
  if (kind) classes.set(symbol, cls);
  return cls;
}

/** The order that waits at a price of the chart, and what kind it is; at a price of its own for a market that is not on the chart. */
export function orderAt(c: ChartController, side: Side, price: number, symbol = marketOf(c).symbol): OrderRequest | null {
  const last = lastOf(c, symbol);
  const at = toMarket(c, symbol, price);
  if (last === undefined || at === null) return null;
  const type = autoType(side, price, last);
  return { symbol, side, type, qty: options.qty(classOf(c, symbol)), [type]: at, tif: 'gtc' };
}

export const marketOrder = (c: ChartController, side: Side): OrderRequest => ({ symbol: marketOf(c).symbol, side, type: 'market', qty: options.qty(classOf(c)) });

/** In a replay the last bar shown, also before there is an account for it: never the live price. */
export function lastPrice(c: ChartController): number | undefined {
  const shown = c.stale ? undefined : c.data.allSourceBars().at(-1)?.close;
  return c.replay ? shown : (paper.price(paper.forChart(c), c.symbol) ?? shown);
}

/** The last price of a market as the chart shows it, or in its own money when it is not on the chart. */
export const lastOf = (c: ChartController, symbol: string): number | undefined => (symbolsOn(c).includes(symbol) ? lastPrice(c) : paper.price(paper.forChart(c), symbol));

/** Says why nothing opens at a price of a chart whose rate is not known yet. */
export const noRate = (): void => void toast({ title: t('paper.error.noRate') });

/** Places an order from a menu, a button or a key. */
export async function quick(c: ChartController, r: OrderRequest): Promise<void> {
  const a = await accountFor(c).catch(() => null);
  if (!a || !(await ask(orderText(a, r), { confirm: t(`paper.${r.side}`), danger: r.side === 'sell' }))) return;
  if (await attempt(paper.place(a, r))) seen();
}

/** What was just ordered is not to stay out of sight. */
export const seen = (): void => void (options.flag('hide') && options.setFlag('hide', false));

/** Text of a menu entry for an order at a price; on a converted chart in the money of the market. */
export function atVars(c: ChartController, r: OrderRequest): Record<string, string> {
  const type = t(`paper.type.${r.type}`);
  const at = r.limit ?? r.stop ?? 0;
  return { side: t(`paper.${r.side}`), type: type.charAt(0).toLowerCase() + type.slice(1), qty: String(r.qty), price: r.symbol === c.symbol ? c.formatPrice(at) : ownText(paper.forChart(c), r.symbol, at) };
}

