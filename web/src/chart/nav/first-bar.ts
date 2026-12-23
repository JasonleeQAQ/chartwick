import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { formatDate, intervalSeconds as seconds, isIntraday } from '../../core/time';
import { getBars } from '../../net/api-first';
import { h } from '../../ui/dom';
import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import './messages';
import './nav.css';

/** Asked in turn whether they go back further; days nearly always do. */
const LONGER = ['5m', '15m', '1h', '1D'] as const;
const DAY = 86_400;
const WIDE = 230;

/** Which longer interval has bars from at least a day before `first`, null for none. */
export async function reachesFurther(tf: string, first: number, ask: (tf: string, before: number) => Promise<number>): Promise<string | null> {
  for (const longer of LONGER) {
    if (seconds(longer) > seconds(tf) && (await ask(longer, first - DAY)) > 0) return longer;
  }
  return null;
}

/** Says beside the first bar of an intraday chart that the source has none before it, and which interval goes back further. */
export class FirstBarPlugin implements ChartPlugin {
  readonly id = 'first-bar';

  attach(c: ChartController): () => void {
    const text = h('span', {});
    const go = h('button', { type: 'button', class: 'first-bar-go', hidden: true });
    const el = h('div', { class: 'first-bar', role: 'note', hidden: true, data: { overChart: '' } }, text, go);
    c.root.append(el);
    let key = '';
    let further: string | null = null;
    go.addEventListener('click', () => further && void commands.run('chart.interval', { tf: further, chart: c }));

    const ask = async (mine: string, first: number): Promise<void> => {
      const { symbol, session, adj } = c;
      const found = await reachesFurther(c.tf, first, (tf, before) => getBars(symbol, tf, { before, limit: 1, session, adj }).then((r) => r.t.length)).catch(() => null);
      if (mine !== key || c.gone) return;
      further = found;
      go.hidden = !found;
      if (found) go.textContent = t('nav.first.go', { tf: found });
      place();
    };

    const place = (): void => {
      const first = c.data.allSourceBars()[0]?.time;
      const rect = c.panes.rect('main');
      const range = c.lwc.timeScale().getVisibleLogicalRange();
      const shown = first !== undefined && !!rect && !!range && range.from < 0 && !c.data.more && !c.loading && !c.replay && isIntraday(c.tf);
      el.hidden = !shown;
      if (!shown) return;
      const mine = `${c.symbol}|${c.tf}|${first}`;
      if (mine !== key) {
        key = mine;
        further = null;
        go.hidden = true;
        void ask(mine, first);
      }
      text.textContent = t('nav.first', { tf: c.tf, date: formatDate(first, c.timeStyle()) }) + (seconds(c.tf) < 300 ? ` ${t('nav.first.kept')}` : '');
      const x = c.lwc.timeScale().logicalToCoordinate(0 as never) ?? 0;
      // In the empty space when it is wide enough, else low on the chart, off the bars.
      const beside = x > WIDE + 20;
      el.style.left = `${rect.left + (beside ? x - WIDE - 10 : 10)}px`;
      el.style.top = beside ? `${rect.top + rect.height / 2 - 30}px` : '';
      el.style.bottom = beside ? '' : `${c.root.clientHeight - rect.top - rect.height + 34}px`;
    };
    const off = [c.events.on('range', place), c.events.on('bars', (b) => b.reason !== 'live' && place()), c.events.on('panes', place), c.events.on('settings', place)];
    return () => {
      off.forEach((f) => f());
      key = '';
      el.remove();
    };
  }
}
