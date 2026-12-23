import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { charts, chartOf } from '../../chart/host';
import './messages';

/** Opens the page with the legs on `symbol`; those of another symbol make room. */
async function plan(symbol: string | undefined): Promise<void> {
  const { look, emptyDraft } = await import('./state');
  const { draft } = look.get();
  look.set({ view: 'payoff', draft: symbol && symbol !== draft.symbol ? emptyDraft(symbol) : draft });
  await commands.run('markets.view', { tab: 'options' });
}

/** The page itself is loaded when it is opened. */
export function registerOptions(): () => void {
  const off = [
    commands.register([
      { id: 'markets.options', title: 'mkt.options', category: 'view', icon: 'options', run: () => commands.run('markets.view', { tab: 'options' }) },
      { id: 'options.payoff', title: 'opt.payoff.open', category: 'view', icon: 'options', when: (raw) => (raw as { symbol?: string } | undefined)?.symbol !== undefined || charts.active() !== null, run: (raw) => plan((raw as { symbol?: string } | undefined)?.symbol ?? chartOf(raw)?.symbol) },
    ]),
    contextMenus.register('legend.symbol', (x) => [{ id: 'symbol', order: 10, items: [{ command: 'options.payoff', arg: { symbol: x.chart?.symbol } }] }]),
  ];
  return () => off.forEach((f) => f());
}
