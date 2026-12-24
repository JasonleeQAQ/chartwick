import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { store } from '../../core/store';
import { formatDate, intervalSeconds as seconds, isIntraday } from '../../core/time';
import { getBars } from '../../net/api-first';
import { h } from '../../ui/dom';
import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import './first-bar-messages';
import './nav.css';

/** Asked in turn whether they go back further; days nearly always do. */
const LONGER = ['5m', '15m', '1h', '1D'] as const;
const DAY = 86_400;
/** Of longer bars the source has months, which the minutes kept do not reach for long. */
const SHORT = 900;
const WIDE = 230;

/** Which longer interval has bars from at least a day before `first`, null for none. */
export async function reachesFurther(tf: string, first: number, ask: (tf: string, before: number) => Promise<number>): Promise<string | null> {
  for (const longer of LONGER) {
    if (seconds(longer) > seconds(tf) && (await ask(longer, first - DAY)) > 0) return longer;
  }
  return null;
}

/** The same for a chart; null also when the server does not answer. */
export const furtherOn = (c: ChartController, first: number): Promise<string | null> => {
  const { symbol, session, adj, tf } = c;
  return reachesFurther(tf, first, (longer, before) => getBars(symbol, longer, { before, limit: 1, session, adj }).then((r) => r.t.length)).catch(() => null);
};

const onList = (symbol: string): boolean => store.get().watchlists.some((w) => w.sections.some((s) => s.symbols.some((x) => x.symbol === symbol)));

/** Says beside the first bar of an intraday chart that the source has none before it, why, and which interval goes back further. */
export class FirstBarPlugin implements ChartPlugin {
  readonly id = 'first-bar';

  attach(c: ChartController): () => void {
    const text = h('span', {});
    const go = h('button', { type: 'button', class: 'first-bar-go', hidden: true });
    const kept = h('span', {});
    const add = h('button', { type: 'button', class: 'first-bar-go', on: { click: () => void commands.run('watchlist.add', { symbol: c.symbol }) } }, t('nav.first.add'));
    const el = h('div', { class: 'first-bar', role: 'note', hidden: true, data: { overChart: '' } }, text, go, kept, add);
    c.root.append(el);
    let key = '';
    let further: string | null = null;
    go.addEventListener('click', () => further && void commands.run('chart.interval', { tf: further, chart: c }));

    const ask = async (mine: string, first: number): Promise<void> => {
      const found = await furtherOn(c, first);
      if (mine !== key || c.gone) return;
      further = found;
      go.hidden = !found;
      if (found) go.textContent = t('nav.first.go', { tf: found });
      place();
    };

    const write = (): void => {
      const first = c.data.allSourceBars()[0]?.time;
      if (el.hidden || first === undefined) return;
      const collected = c.info?.collected === true && seconds(c.tf) <= SHORT;
      const listed = collected && onList(c.symbol);
      text.textContent = t(collected ? 'nav.first.free' : 'nav.first', { tf: c.tf, date: formatDate(first, c.timeStyle()) });
      kept.hidden = !collected;
      kept.textContent = t(listed ? 'nav.first.kept' : 'nav.first.keep', { symbol: shortSymbol(c.symbol) });
      add.hidden = !collected || listed || !commands.enabled('watchlist.add', { symbol: c.symbol });
    };

    const place = (): void => {
      const first = c.data.allSourceBars()[0]?.time;
      const rect = c.panes.rect('main');
      const range = c.lwc.timeScale().getVisibleLogicalRange();
      const shown = first !== undefined && !!rect && !!range && range.from < 0 && !c.data.more && !c.loading && !c.replay && isIntraday(c.tf);
      const mine = `${c.symbol}|${c.tf}|${first}`;
      const fresh = shown && (el.hidden || mine !== key);
      el.hidden = !shown;
      if (!shown) return;
      if (mine !== key) {
        key = mine;
        further = null;
        go.hidden = true;
        void ask(mine, first);
      }
      if (fresh) write();
      const x = c.lwc.timeScale().logicalToCoordinate(0 as never) ?? 0;
      // In the empty space when it is wide enough, else low on the chart, off the bars.
      const beside = x > WIDE + 20;
      el.style.left = `${rect.left + (beside ? x - WIDE - 10 : 10)}px`;
      el.style.top = beside ? `${rect.top + rect.height / 2 - 30}px` : '';
      el.style.bottom = beside ? '' : `${c.root.clientHeight - rect.top - rect.height + 34}px`;
    };
    const off = [
      c.events.on('range', place),
      c.events.on('bars', (b) => b.reason !== 'live' && place()),
      c.events.on('panes', place),
      c.events.on('settings', write),
      c.events.on('info', write),
      store.subscribe((s) => s.watchlists, write),
    ];
    return () => {
      off.forEach((f) => f());
      key = '';
      el.remove();
    };
  }
}
