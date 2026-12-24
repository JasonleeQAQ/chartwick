import { argOf, chartOf, charts, type ChartArg } from '../../chart/host';
import { editSettings } from '../../chart/edit';
import { MAIN } from '../../chart/panes';
import { commands, type Command } from '../../core/commands';
import { isTypingTarget } from '../../core/hotkeys';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { promptDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { replay } from '../replay/service';
import { ask, attempt, classOf, failed, lastOf, lastPrice, marketOrder, noRate, orderAt, pairAt, quick } from './actions';
import { formatQty, positionText } from './format';
import './icons';
import { ALIGN, type PaperLineData } from './items';
import { marketOf, toMarket } from './market';
import { levelsOf, partnerOf, partOf, type PairKind } from './math';
import './messages';
import { options, type PaperFlag, type PnlUnit } from './options';
import { paper } from './service';
import type { Fill, OrderRequest, OrderType, PaperAccount, PaperOrder, Position, Side } from './types';

/** What the drawing of a long or short position hands over to become an order. */
export interface FromPosition {
  chart?: ChartArg['chart'];
  symbol?: string;
  side: 'long' | 'short' | Side;
  entry: number;
  stop?: number;
  target?: number;
  qty?: number;
}

type Arg = ChartArg & { data?: Partial<PaperLineData> & { id?: string; fill?: Fill; time?: number } };

/** The order or position an argument is about: that of the menu, or the one of the active chart. */
export function subject(raw: unknown): { a: PaperAccount; symbol: string; order?: PaperOrder; position?: Position; data: NonNullable<Arg['data']> } | null {
  const { data = {} } = argOf<Arg>(raw) as Arg;
  const c = chartOf(raw);
  const a = (data.account ? paper.get(data.account) : null) ?? paper.forChart(c) ?? null;
  const symbol = data.symbol ?? (c ? marketOf(c).symbol : undefined);
  if (!a || !symbol) return null;
  return { a, symbol, order: data.order ? a.orders.find((o) => o.id === data.order) : undefined, position: a.positions[symbol], data };
}

const hasPosition = (raw: unknown): boolean => Boolean(subject(raw)?.position);
const hasPartner = (raw: unknown): boolean => ((x) => Boolean(x?.order && partnerOf(x.a, x.order)))(subject(raw));
const hasOrder = (raw: unknown): boolean => Boolean(subject(raw)?.order);
const trade = (id: string, title: string, icon: string | undefined, run: Command['run'], more: Partial<Command> = {}): Command => ({ id, title, icon, category: 'trade', run, ...more });

async function ticket(raw: unknown): Promise<void> {
  const { price, side, type, symbol, limit, stop, qty, levels, pair } = argOf<OrderRequest & { price: number; pair: boolean }>(raw);
  const c = chartOf(raw);
  const of = symbol ?? (c ? marketOf(c).symbol : undefined);
  const at = price && c && of ? toMarket(c, of, price) : undefined;
  if (at === null) return noRate();
  const { openTicket } = await import('./ticket');
  const last = c && of && lastOf(c, of);
  // A price without a type: the side that waits there as a limit, as most orders do.
  const s = side ?? (price && last && price > last ? 'sell' : 'buy');
  const auto = price && c ? orderAt(c, s, price, of) : null;
  await openTicket(c, { symbol: of, side: s, type: type ?? auto?.type, limit: limit ?? at, stop: stop ?? at, qty, levels, oco: pair });
}

async function closeSome(raw: unknown): Promise<void> {
  const x = subject(raw);
  if (!x?.position) return;
  const size = Math.abs(x.position.qty);
  const { percent } = argOf<{ percent: number }>(raw);
  let qty = percent ? partOf(size, percent, x.a.facts[x.symbol]?.class) : 0;
  if (percent) {
    if (qty === 0) return;
  } else {
    const text = await promptDialog({
      title: t('paper.closePart').replace('…', ''),
      label: t('paper.closePart.ask', { n: formatQty(size) }),
      value: String(size / 2),
      type: 'number',
      confirm: t('paper.close'),
      validate: (v) => (Number(v) > 0 && Number(v) <= size ? null : t('paper.error.qty')),
    });
    if (!text) return;
    qty = Number(text);
  }
  await attempt(paper.close(x.a, x.symbol, { qty }));
}

async function cancel(raw: unknown): Promise<void> {
  const x = subject(raw);
  if (!x?.order) return;
  const { level, field } = x.data;
  // The cross of a take-profit or stop-loss that waits with its entry takes only that away.
  if (level !== undefined && (field === 'tp' || field === 'sl')) {
    const levels = (x.order.levels ?? []).map((l, i) => {
      if (i !== level) return l;
      const next = { ...l };
      delete next[field];
      return next;
    });
    await attempt(paper.modify(x.a, x.order.id, { levels: levels.filter((l) => l.tp || l.sl || l.trail) }));
    return;
  }
  await attempt(paper.cancel(x.a, x.order.id));
}

const flag = (id: string, title: string, f: PaperFlag, more: Partial<Command> = {}): Command => trade(id, title, undefined, () => options.setFlag(f, !options.flag(f)), { checked: () => options.flag(f), ...more });
const setting = (id: string, title: string, key: 'orders' | 'positions' | 'executions' | 'reverse'): Command =>
  trade(
    id,
    title,
    undefined,
    (raw) => {
      const c = chartOf(raw);
      if (c) editSettings(c, { trading: { [key]: !c.settings.get().trading[key] } }, t(title));
    },
    { checked: (raw) => chartOf(raw)?.settings.get().trading[key] ?? false, when: (raw) => chartOf(raw) !== null },
  );

/** Orders by key: only when the user has switched them on, and with a chart that has a price. */
const hot = (id: string, title: string, keys: string, side: Side, limit: boolean): Command =>
  trade(
    id,
    title,
    limit ? 'trade' : side === 'buy' ? 'arrow-up' : 'arrow-down',
    async () => {
      const c = charts.active();
      if (!c) return;
      const at = c.crosshair;
      const price = at?.pane === MAIN && at.price !== null ? at.price : lastPrice(c);
      if (!limit) return quick(c, marketOrder(c, side));
      const { symbol } = marketOf(c);
      if (price === undefined) return;
      const own = toMarket(c, symbol, price);
      if (own === null) return noRate();
      await quick(c, { symbol, side, type: 'limit', qty: options.qty(classOf(c)), limit: own });
    },
    { keys: [keys], when: () => options.flag('hotkeys') && charts.active() !== null },
  );

const HINT = 'paper.hotkeysHint';
/** Shift+B and Shift+S go to the symbol search as long as order hotkeys are off; the first time it is said where they are. */
export function hintHotkeys(): () => void {
  const fn = (ev: KeyboardEvent): void => {
    if (!ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey || !['KeyB', 'KeyS'].includes(ev.code) || isTypingTarget(ev.target)) return;
    if (options.flag('hotkeys') || prefs.get(HINT, false) || !charts.active() || document.querySelector('.dialog, .menu-pop, .menu-sheet')) return;
    prefs.set(HINT, true);
    toast({ title: t('paper.hotkeys.hint'), action: { label: t('paper.hotkeys.on'), run: () => void commands.run('paper.hotkeys') }, timeout: 10_000 });
  };
  window.addEventListener('keydown', fn, true);
  return () => window.removeEventListener('keydown', fn, true);
}

const accountOf = (raw: unknown): PaperAccount | null => {
  const { data } = argOf<Arg>(raw) as Arg;
  return (data?.id ? paper.get(data.id) : null) ?? paper.shown();
};
const onAccount = (id: string, title: string, icon: string, run: (a: PaperAccount, m: typeof import('./accounts')) => unknown, when: (a: PaperAccount) => boolean = () => true): Command =>
  trade(
    id,
    title,
    icon,
    async (raw) => {
      const a = accountOf(raw);
      if (a) await run(a, await import('./accounts'));
    },
    { when: (raw) => ((a) => a !== null && when(a))(accountOf(raw)) },
  );

export const list: Command[] = [
  trade('paper.order', 'paper.order.new', 'trade', ticket, {
    keys: ['Shift+T'],
    // The key asks for no price and no other symbol.
    keysFor: (raw) => ((a) => a.price === undefined && a.side === undefined && [undefined, charts.active()?.symbol].includes(a.symbol))(argOf<{ side: Side }>(raw)),
    when: (raw) => Boolean(argOf(raw).symbol ?? chartOf(raw)),
  }),
  trade(
    'paper.at',
    'paper.menu',
    undefined,
    async (raw) => {
      const { side, price } = argOf<{ side: Side }>(raw);
      const c = chartOf(raw);
      const r = c && side && price ? orderAt(c, side, price) : null;
      if (c && r) await quick(c, r);
    },
    { hidden: true, when: (raw) => ((c) => c !== null && lastPrice(c) !== undefined)(chartOf(raw)) },
  ),
  trade(
    'paper.pair',
    'paper.oco.menu',
    'trade',
    async (raw) => {
      const { kind, price } = argOf<{ kind: PairKind }>(raw);
      const c = chartOf(raw);
      const r = c && kind && price ? pairAt(c, kind, price) : null;
      if (c && r) await quick(c, r);
    },
    { hidden: true, when: (raw) => ((c) => c !== null && lastPrice(c) !== undefined)(chartOf(raw)) },
  ),
  trade(
    'paper.fromPosition',
    'paper.order.new',
    'trade',
    async (raw) => {
      const p = argOf(raw) as unknown as FromPosition;
      const c = chartOf(raw);
      if (!c || !p.entry) return;
      const side: Side = p.side === 'long' || p.side === 'buy' ? 'buy' : 'sell';
      const symbol = p.symbol ?? marketOf(c).symbol;
      if (toMarket(c, symbol, p.entry) === null) return noRate();
      const o = orderAt(c, side, p.entry, symbol);
      const f = (x?: number): number | undefined => (x ? (toMarket(c, symbol, x) ?? undefined) : undefined);
      const { openTicket } = await import('./ticket');
      await openTicket(c, { symbol, side, type: o?.type ?? 'limit', limit: f(p.entry), stop: f(p.entry), qty: p.qty, levels: p.stop || p.target ? [{ percent: 100, tp: f(p.target), sl: f(p.stop) }] : [] });
    },
    { hidden: true, when: (raw) => Number((argOf(raw) as unknown as FromPosition).entry) > 0 },
  ),
  // Positions
  trade(
    'paper.close',
    'paper.close',
    'x',
    async (raw) => {
      const x = subject(raw);
      if (x?.position && (await ask(t('paper.confirm.close', { position: ` ${positionText(x.a, x.symbol)}`.trim() }), { confirm: t('paper.close') }))) await attempt(paper.close(x.a, x.symbol));
    },
    { when: hasPosition },
  ),
  trade('paper.closePart', 'paper.closePart', 'part', closeSome, { when: hasPosition }),
  trade(
    'paper.reverse',
    'paper.reverse',
    'reverse',
    async (raw) => {
      const x = subject(raw);
      if (x?.position && (await ask(t('paper.confirm.reverse', { position: positionText(x.a, x.symbol) }), { confirm: t('paper.reverse') }))) await attempt(paper.close(x.a, x.symbol, { reverse: true }));
    },
    { when: hasPosition },
  ),
  trade(
    'paper.protect',
    'paper.protect',
    'protect',
    async (raw) => {
      const x = subject(raw);
      if (x?.position) (await import('./protect')).openProtect(x.a, x.symbol, levelsOf(x.a, x.position));
    },
    { when: hasPosition },
  ),
  trade(
    'paper.closeAll',
    'paper.closeAll',
    'x',
    async (raw) => {
      const a = accountOf(raw);
      const symbols = Object.keys(a?.positions ?? {});
      if (!a || !(await ask(t('paper.confirm.closeAll', { n: symbols.length }), { danger: true, always: true }))) return;
      for (const s of symbols) await attempt(paper.close(a, s));
    },
    { when: (raw) => Object.keys(accountOf(raw)?.positions ?? {}).length > 0 },
  ),
  // Orders
  trade(
    'paper.modify',
    'paper.order.modify',
    'pencil',
    async (raw) => {
      const x = subject(raw);
      if (x?.order) await (await import('./ticket')).openTicket(chartOf(raw), {}, { account: x.a, order: x.order });
    },
    { hidden: true, when: hasOrder },
  ),
  trade('paper.cancel', 'paper.cancel', 'x', cancel, { hidden: true, when: hasOrder }),
  trade(
    'paper.link',
    'paper.oco.link',
    'link',
    async (raw) => {
      const x = subject(raw);
      const { other } = argOf<{ other: string }>(raw);
      if (x?.order && other) await attempt(paper.modify(x.a, x.order.id, { oco: other }));
    },
    { hidden: true, when: hasOrder },
  ),
  trade(
    'paper.unlink',
    'paper.oco.unlink',
    'link',
    async (raw) => {
      const x = subject(raw);
      if (x?.order) await attempt(paper.modify(x.a, x.order.id, { oco: '' }));
    },
    { hidden: true, when: hasPartner },
  ),
  trade(
    'paper.cancelPair',
    'paper.oco.cancel',
    'x',
    async (raw) => {
      const x = subject(raw);
      const other = x?.order && partnerOf(x.a, x.order);
      if (x?.order && other) for (const o of [x.order, other]) await attempt(paper.cancel(x.a, o.id));
    },
    { hidden: true, when: hasPartner },
  ),
  trade(
    'paper.trailing',
    'paper.toTrailing',
    'refresh',
    async (raw) => {
      const x = subject(raw);
      const o = x?.order;
      if (!x || !o) return;
      const f = x.a.facts[o.symbol];
      const last = paper.price(x.a, o.symbol) ?? 0;
      const stop = o.stop ?? last;
      if (o.type === 'trailing') return void (await attempt(paper.modify(x.a, o.id, { stop })));
      await attempt(paper.modify(x.a, o.id, { trail: { value: Math.max(1, Math.round(Math.abs(last - stop) / (f?.tick ?? 0.01))), unit: 'ticks' } }));
    },
    { hidden: true, when: (raw) => ['stop', 'trailing'].includes(subject(raw)?.order?.type ?? '') },
  ),
  trade(
    'paper.cancelSymbol',
    'paper.cancelSymbol',
    'x',
    async (raw) => {
      const x = subject(raw);
      if (x) await attempt(paper.cancelAll(x.a, x.symbol));
    },
    { hidden: true, when: (raw) => ((x) => x?.a.orders.some((o) => o.symbol === x.symbol) ?? false)(subject(raw)) },
  ),
  trade(
    'paper.cancelAll',
    'paper.cancelAll',
    'x',
    async (raw) => {
      const a = accountOf(raw);
      if (a && (await ask(t('paper.confirm.cancelAll', { n: a.orders.length }), { danger: true, always: true }))) await attempt(paper.cancelAll(a));
    },
    { when: (raw) => (accountOf(raw)?.orders.length ?? 0) > 0 },
  ),
  // The first line of a menu says what it is about.
  trade('paper.summary', 'paper.title', undefined, () => undefined, { hidden: true, when: () => false }),
  trade(
    'paper.fill.details',
    'paper.fill.details',
    'info',
    async (raw) => {
      const { data } = argOf<Arg>(raw) as Arg;
      const c = chartOf(raw);
      if (data?.fill && c) (await import('./marks')).showFill(paper.get(data.account ?? '') ?? null, data.fill, (sec) => c.formatTime(sec));
    },
    { hidden: true, when: (raw) => Boolean((argOf<Arg>(raw) as Arg).data?.fill) },
  ),
  trade(
    'paper.locate',
    'paper.locate',
    'chart',
    async (raw) => {
      const { data } = argOf<Arg>(raw) as Arg;
      const c = charts.active();
      if (!c || !data?.symbol) return;
      // A chart that shows it in another currency is on it already.
      if (c.symbol !== data.symbol && marketOf(c).symbol !== data.symbol) {
        charts.host?.setSymbol(data.symbol, c);
        await new Promise<void>((done) => {
          const stop = c.events.on('status', (s) => {
            if (s.state === 'loading') return;
            stop();
            done();
          });
        });
      }
      if (data.time) await c.goTo(data.time);
    },
    { hidden: true, when: (raw) => Boolean((argOf<Arg>(raw) as Arg).data?.symbol) },
  ),
  trade(
    'paper.qty',
    'paper.quantity',
    undefined,
    (raw) => {
      const { qty } = argOf<{ qty: number }>(raw);
      const c = chartOf(raw);
      if (c && qty) options.setQty(classOf(c), qty);
    },
    {
      hidden: true,
      checked: (raw) => {
        const c = chartOf(raw);
        return Boolean(c) && options.qty(classOf(c)) === argOf<{ qty: number }>(raw).qty;
      },
    },
  ),
  // Look
  flag('paper.buttons', 'paper.buttons', 'buttons'),
  flag('paper.spread', 'paper.spread', 'spread'),
  flag('paper.hide', 'paper.hide', 'hide', { icon: 'eye-off', when: () => paper.list().length > 0 }),
  flag('paper.confirm', 'paper.confirm', 'confirm'),
  flag('paper.hotkeys', 'paper.hotkeys', 'hotkeys'),
  flag('paper.toast', 'paper.toast', 'toast'),
  flag('paper.sound', 'paper.sound', 'sound'),
  trade(
    'paper.system',
    'paper.system',
    undefined,
    async () => {
      const on = !options.flag('system');
      options.setFlag('system', on && (await (await import('./notify')).askForNotifications()));
    },
    { checked: () => options.flag('system'), when: () => typeof Notification !== 'undefined' && Notification.permission !== 'denied' },
  ),
  setting('paper.lines.orders', 'paper.lines.orders', 'orders'),
  setting('paper.lines.positions', 'paper.lines.positions', 'positions'),
  setting('paper.marks', 'paper.marks', 'executions'),
  setting('paper.reverseButton', 'paper.reverseButton', 'reverse'),
  trade(
    'paper.align',
    'paper.align',
    undefined,
    (raw) => {
      const c = chartOf(raw);
      const { align } = argOf<{ align: (typeof ALIGN)[number] }>(raw);
      if (c && align) editSettings(c, { trading: { align } }, t('paper.align'));
    },
    { hidden: true, checked: (raw) => chartOf(raw)?.settings.get().trading.align === argOf<{ align: string }>(raw).align },
  ),
  trade('paper.unit', 'paper.unit', undefined, (raw) => options.setUnit(argOf<{ unit: PnlUnit }>(raw).unit ?? 'money'), { hidden: true, checked: (raw) => (raw as { unit?: PnlUnit } | undefined)?.unit === options.unit() }),
  hot('paper.hot.buy', 'paper.hot.buy', 'Shift+B', 'buy', false),
  hot('paper.hot.sell', 'paper.hot.sell', 'Shift+S', 'sell', false),
  hot('paper.hot.buyLimit', 'paper.hot.buyLimit', 'Alt+Shift+B', 'buy', true),
  hot('paper.hot.sellLimit', 'paper.hot.sellLimit', 'Alt+Shift+S', 'sell', true),
  // Accounts
  trade('paper.account.select', 'paper.accounts', 'user', (raw) => paper.select(argOf<{ id: string }>(raw).id ?? ''), { hidden: true, checked: (raw) => (raw as { id?: string } | undefined)?.id === paper.current?.id }),
  trade('paper.account.new', 'paper.account.new', 'plus', async () => (await import('./accounts')).newAccount()),
  onAccount('paper.account.edit', 'paper.account.edit', 'settings', (a, m) => m.editAccount(a)),
  onAccount('paper.account.reset', 'paper.account.reset', 'refresh', (a, m) => m.resetAccount(a), (a) => a.kind === 'paper' || !replay.on || Object.keys(a.positions).length + a.orders.length === 0),
  onAccount('paper.account.delete', 'paper.account.delete', 'trash', (a, m) => m.deleteAccount(a), (a) => a.kind === 'paper' && paper.list().length > 1),
  trade('paper.account.backups', 'paper.account.backups', 'folder', async () => (await import('./accounts')).openBackups()),
  trade('paper.column', 'paper.columns', undefined, async (raw) => {
    const { table, column } = argOf<{ table: 'positions'; column: string }>(raw);
    if (table && column) (await import('./panel')).toggleColumn(table, column);
  }, { hidden: true, checked: (raw) => Boolean((raw as { on?: boolean } | undefined)?.on) }),
  trade('paper.export', 'paper.export', 'export', async () => (await import('./panel')).paperView()?.save(), { hidden: true }),
];

commands.events.on('error', ({ id, error }) => {
  if (id.startsWith('paper.')) failed(error);
});

