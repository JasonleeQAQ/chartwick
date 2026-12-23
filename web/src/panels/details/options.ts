import { commands } from '../../core/commands';
import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { dateText } from '../../features/calendar/week';
import { coinOf, deribit } from '../../features/options/coins';
import { h } from '../../ui/dom';
import { line, type Block } from './block';

/** Volatility and open interest of the options on bitcoin and ether; nothing for all else, and nothing until the source is turned on. */
export const optionsBlock: Block = {
  id: 'options',
  draw(c) {
    const coin = coinOf(c.symbol);
    if (!coin || !deribit.on()) return null;
    const x = c.get('options');
    if (x === undefined) return 'wait';
    if (x === null) return 'failed';
    if (!x.data) return null;
    const { near, calls, puts, volume } = x.data;
    return {
      body: h(
        'div',
        { class: 'dt-lines' },
        near.map((e) => line(c, { label: t('det.options.iv', { date: dateText(e.day), n: e.days }), value: `${e.iv.toFixed(1)}%` }, t('det.options.iv.tip'))),
        line(c, { label: t('det.options.open'), value: `${formatVolume(calls + puts)} ${coin}` }),
        calls > 0 ? line(c, { label: t('det.options.ratio'), value: (puts / calls).toFixed(2) }, t('det.options.ratio.tip')) : null,
        line(c, { label: t('det.options.volume'), value: `${formatVolume(volume)} ${coin}` }),
        h('button', { type: 'button', class: 'btn sm dt-more', data: { act: 'options' }, on: { click: () => void open(coin) } }, t('det.options.all')),
      ),
      source: 'Deribit',
      date: `${new Date(x.data.asOf * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    };
  },
};

async function open(coin: 'BTC' | 'ETH'): Promise<void> {
  (await import('../../features/options/state')).look.set({ view: 'chain', coin });
  await commands.run('markets.view', { tab: 'options' });
}
