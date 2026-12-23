import { argOf } from '../../chart/host';
import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { panelEntry } from '../../panels/registry';
import { ask, atVars, attempt, classOf, lastPrice, orderAt, quick } from '../paper/actions';
import { positionText } from '../paper/format';
import { priced } from '../paper/market';
import { options } from '../paper/options';
import { paper } from '../paper/service';
import type { Side } from '../paper/types';
import './messages';
import { depth } from './service';

/** What a menu of the ladder is about. */
export interface DepthRow {
  price: number;
  /** Own orders in this row */
  orders: string[];
}

const mine = (): { orders: number; position: boolean } => {
  const a = paper.forChart(depth.chart);
  return { orders: a?.orders.filter((o) => o.symbol === depth.symbol).length ?? 0, position: Boolean(a?.positions[depth.symbol]) };
};

/** Out of the market: nothing held, nothing waiting. Orders go first, or one could fill after the position is closed. */
async function flat(): Promise<void> {
  const { chart, symbol } = depth;
  const a = paper.forChart(chart);
  if (!a) return;
  const { orders: n, position } = mine();
  const vars = { n, symbol: shortSymbol(symbol), position: ` ${positionText(a, symbol)}` };
  const text = !position ? t('depth.flat.orders', vars) : n > 0 ? t('depth.flat.ask', vars) : t('paper.confirm.close', { position: vars.position.trim() });
  if (!(await ask(text, { danger: true, confirm: t('depth.flat.short') }))) return;
  if (n > 0 && !(await attempt(paper.cancelAll(a, symbol)))) return;
  if (paper.get(a.id)?.positions[symbol]) await attempt(paper.close(a, symbol));
}

export const stepText = (step: number): string => String(step >= 1e-6 ? step : step.toFixed(12).replace(/0+$/, ''));

const steps = (): ContextEntry => ({ label: 'depth.step', icon: 'sort', submenu: depth.steps.map((step) => ({ command: 'depth.step', arg: { step }, label: stepText(step), variant: true })) });

const look = (): MenuSection => ({ id: 'look', order: 50, items: [{ command: 'depth.centre' }, { command: 'depth.auto' }, steps(), { command: 'paper.confirm' }] });

function rowMenu(x: MenuContext): MenuSection[] {
  const c = depth.trading;
  const { price, orders } = x.data as DepthRow;
  if (!c) return [];
  const one = (side: Side): ContextEntry | null => {
    const r = orderAt(c, side, price);
    return r && { command: 'paper.at', arg: { chart: c, side, price }, label: 'paper.at', vars: atVars(c, r), icon: side === 'buy' ? 'arrow-up' : 'arrow-down' };
  };
  const at = { price: c.formatPrice(price) };
  return [
    { id: 'trade', order: 10, items: [one('buy'), one('sell'), priced(c) && { command: 'paper.order', arg: { chart: c, price }, label: 'paper.ticketAt', vars: at }] },
    { id: 'own', order: 20, items: [orders.length > 0 && { command: 'depth.cancelAt', arg: { orders }, vars: at }, mine().orders + Number(mine().position) > 0 && { command: 'depth.flat', danger: true }] },
    { id: 'price', order: 30, items: [{ command: 'alert.create', arg: { symbol: c.symbol, price }, label: 'paper.alertAt', vars: at }, { command: 'price.copy', arg: { chart: c, price }, label: 'menu.copyPrice', vars: at }] },
    look(),
  ];
}

const headMenu = (): MenuSection[] => [
  {
    id: 'trade',
    order: 10,
    items: [
      ...(['buy', 'sell'] as const).map((side): ContextEntry | null => (depth.missing ? null : { command: 'depth.market', arg: { side }, label: t('depth.market', { side: t(`paper.${side}`) }), icon: side === 'buy' ? 'arrow-up' : 'arrow-down' })),
      { command: 'paper.order', arg: { chart: depth.chart ?? undefined } },
      { command: 'depth.flat', danger: true },
    ],
  },
  ...(depth.missing ? [] : [look()]),
  { id: 'panels', order: 60, items: [panelEntry('paper'), { command: 'panel.depth', label: 'panel.close', icon: 'x' }] },
];

/** The ladder itself is loaded when it is opened. */
export function registerDepth(): () => void {
  const shown = (): boolean => depth.open && depth.missing === null;
  const off = [
    commands.register([
      { id: 'depth.centre', title: 'depth.centre', category: 'trade', icon: 'crosshair', keys: ['Alt+Shift+C'], when: shown, run: () => depth.centre() },
      { id: 'depth.auto', title: 'depth.auto', category: 'trade', when: shown, checked: () => depth.auto, run: () => depth.setAuto(!depth.auto) },
      {
        id: 'depth.step',
        title: 'depth.step',
        category: 'trade',
        hidden: true,
        when: shown,
        checked: (raw) => argOf<{ step: number }>(raw).step === depth.step,
        run: (raw) => {
          const { step } = argOf<{ step: number }>(raw);
          if (step) depth.setStep(step);
        },
      },
      { id: 'depth.flat', title: 'depth.flat', category: 'trade', icon: 'x', when: () => depth.open && mine().orders + Number(mine().position) > 0, run: flat },
      {
        id: 'depth.market',
        title: 'depth.flat',
        category: 'trade',
        hidden: true,
        when: () => shown() && depth.trading !== null && lastPrice(depth.trading) !== undefined,
        run: async (raw) => {
          const { side } = argOf<{ side: Side }>(raw);
          const c = depth.trading;
          if (c && side) await quick(c, { symbol: c.symbol, side, type: 'market', qty: options.qty(classOf(c)) });
        },
      },
      {
        id: 'depth.cancelAt',
        title: 'depth.cancelAt',
        category: 'trade',
        icon: 'x',
        hidden: true,
        run: async (raw) => {
          const { orders = [] } = argOf<{ orders: string[] }>(raw);
          const a = paper.forChart(depth.chart);
          if (a) for (const id of orders) await attempt(paper.cancel(a, id));
        },
      },
    ]),
    contextMenus.register('depth.row', rowMenu),
    contextMenus.register('depth.head', headMenu),
    contextMenus.register(['chart.empty', 'chart.series', 'chart.priceAxis'], (x) => (x.chart?.info?.kind === 'crypto' && !x.chart.replay ? [{ id: 'trade', order: 32, items: [panelEntry('depth')] }] : []), { order: 5 }),
  ];
  return () => off.forEach((f) => f());
}
