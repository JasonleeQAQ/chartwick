import { t } from '../../core/i18n';
import { h, setText, setTip } from '../../ui/dom';
import { ageText } from './format';
import { market, mt, type MarketId } from './market';
import { fundamentalNotice, fundamentalText } from './fundamental-view';
import { technicalNotice, technicalText, unknownText } from './technical-view';
import type { StockReply } from './types';

/** Their terms ask for the name where the numbers are. */
const NAMED: Partial<Record<MarketId, readonly [string, string]>> = { coins: ['CoinGecko', 'https://www.coingecko.com'], pools: ['GeckoTerminal', 'https://www.geckoterminal.com'] };

/** How many stocks there are, how old their prices are and what is wrong with them. */
export class Status {
  private readonly count = h('span', { class: 'mk-count' });
  private readonly age = h('span', { class: 'mk-age' });
  private readonly tech = h('span', { class: 'mk-age' });
  private readonly from = h('a', { class: 'mk-from', target: '_blank', rel: 'noopener noreferrer', hidden: true });
  readonly el = h('div', { class: 'mk-status', role: 'status' }, this.count, this.age, this.tech, this.from);
  readonly notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  private last: StockReply | null = null;
  private readonly timer = setInterval(() => this.draw(), 20_000);
  /** Its own words for the number of stocks, of a view that shows all it asked for */
  private own: string | null = null;

  answered(r: StockReply, own: string | null = null): void {
    this.last = r;
    this.own = own;
    this.draw();
  }

  /** Of a view that is not made of the table of stocks */
  plain(text: string): void {
    this.last = null;
    setText(this.count, text);
    setTip(this.count, '');
    setText(this.age, '');
    this.say('');
  }

  failed(err: Error): void {
    this.say(t('mkt.failed', { error: err.message }));
  }

  /** Another market or view: what was said is about the one before. */
  clear(): void {
    this.last = null;
    [this.count, this.age, this.tech].forEach((el) => setText(el, ''));
    this.from.hidden = true;
    this.say('');
  }

  destroy(): void {
    clearInterval(this.timer);
  }

  private say(text: string): void {
    this.notice.hidden = text === '';
    setText(this.notice, text);
  }

  private draw(): void {
    const r = this.last;
    if (!r) return;
    const n = (v: number): string => v.toLocaleString('en-US');
    setText(this.count, this.own ?? (r.total === r.count ? mt('mkt.all', { n: n(r.count) }) : mt('mkt.found', { n: n(r.total), all: n(r.count) })));
    setTip(this.count, mt('mkt.covers', { n: '1,500' }));
    setText(this.tech, [technicalText(r), fundamentalText(r), unknownText(r)].filter(Boolean).join(' '));
    setTip(this.tech, [r.technical && t('mkt.tech.source'), r.fundamentals && t('mkt.fund.source')].filter(Boolean).join('\n'));
    const named = NAMED[market.id];
    this.from.hidden = !named;
    if (named) {
      setText(this.from, named[0]);
      this.from.href = named[1];
      setTip(this.from, market.id === 'pools' ? t('mkt.pools.care') : '');
    }
    setText(this.age, r.asOf ? `· ${t('mkt.prices', { age: ageText(r.asOf) })}` : '');
    setTip(this.age, r.earningsAt ? t('mkt.source', { date: new Date(r.earningsAt * 1000).toLocaleDateString() }) : mt('mkt.source.noFilings', { sources: r.sources.join(', ') }));
    const clock = (at?: number): { time: string } => ({ time: at ? new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '' });
    const said = [
      r.state === 'reading' ? mt('mkt.reading', { n: n(r.count) }) : r.state === 'unavailable' ? t(r.count > 0 ? 'mkt.unavailable' : 'mkt.unavailable.empty', clock(r.next)) : '',
      r.filingsNext ? t(r.earningsAt ? 'mkt.down.filings' : 'mkt.down.filings.empty', clock(r.filingsNext)) : '',
      r.countsNext ? t('mkt.down.counts', clock(r.countsNext)) : '',
      r.without ? t('mkt.without', { names: r.without.join(', '), ...clock(r.next) }) : '',
      technicalNotice(r),
      fundamentalNotice(r),
    ];
    this.say(said.filter(Boolean).join(' '));
  }
}
