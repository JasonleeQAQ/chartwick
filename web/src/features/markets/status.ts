import { t } from '../../core/i18n';
import { h, isPhone, setText, setTip } from '../../ui/dom';
import { openPopover } from '../../ui/popover';
import './find-messages';
import { ageText } from './format';
import { market, mt, type MarketId } from './market';
import { extendedNotice, extendedText } from './extended';
import { fundamentalNotice, fundamentalText } from './fundamental-view';
import { technicalNotice, technicalText, unknownText } from './technical-view';
import type { StockReply } from './types';

/** Their terms ask for the name where the numbers are. */
const NAMED: Partial<Record<MarketId, readonly [string, string]>> = { coins: ['CoinGecko', 'https://www.coingecko.com'], pools: ['GeckoTerminal', 'https://www.geckoterminal.com'] };

/** How many stocks there are, how old their prices are and what is wrong with them. */
export class Status {
  private readonly count = h('span', { class: 'mk-count' });
  private readonly unknown = h('span', { class: 'mk-left' });
  private readonly age = h('span', { class: 'mk-age' });
  private readonly tech = h('span', { class: 'mk-age' });
  private readonly from = h('a', { class: 'mk-from', target: '_blank', rel: 'noopener noreferrer', hidden: true });
  /** All a phone has room for beside the choice of the market; a tap tells the rest. */
  private readonly short: HTMLButtonElement = h('button', { type: 'button', class: 'mk-short', hidden: true, 'aria-haspopup': 'true', on: { click: () => this.tell() } });
  readonly el = h('div', { class: 'mk-status', role: 'status' }, this.count, this.unknown, this.age, this.tech, this.short, this.from);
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
    this.brief(text);
    this.say('');
  }

  failed(err: Error): void {
    this.say(t('mkt.failed', { error: err.message }));
  }

  /** Another market or view: what was said is about the one before. */
  clear(): void {
    this.last = null;
    [this.count, this.unknown, this.age, this.tech].forEach((el) => setText(el, ''));
    this.brief('');
    this.from.hidden = true;
    this.say('');
  }

  destroy(): void {
    clearInterval(this.timer);
  }

  private brief(text: string): void {
    this.short.hidden = text === '';
    setText(this.short, text);
  }

  /** What the line of a wide screen says, and what its parts say when they are pointed at */
  private tell(): void {
    const lines = [this.count, this.unknown, this.age, this.tech].flatMap((el) => [el.textContent ?? '', ...(el.dataset.tip ?? '').split('\n')]);
    const texts = [...new Set(lines.map((x) => x.replace(/^· /, '').trim()))].filter(Boolean);
    openPopover(this.short, h('div', { class: 'mk-told' }, texts.map((x) => h('p', null, x))), { label: t('mkt.short.more'), align: 'end' });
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
    // The screener has it beside its conditions; on a phone these are out of sight.
    setText(this.unknown, this.own !== null ? unknownText(r) : isPhone() && r.unknown ? t('mkt.unknown.short', { n: n(r.unknown) }) : '');
    setText(this.tech, [technicalText(r), fundamentalText(r), extendedText(r)].filter(Boolean).join(' '));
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
    const found = this.own ?? (r.total === r.count ? t('mkt.short.all', { n: n(r.count) }) : t('mkt.short.found', { n: n(r.total), all: n(r.count) }));
    this.brief([found, r.asOf ? ageText(r.asOf) : ''].filter(Boolean).join(' · '));
    const clock = (at?: number): { time: string } => ({ time: at ? new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '' });
    const said = [
      r.state === 'reading' ? mt('mkt.reading', { n: n(r.count) }) : r.state === 'unavailable' ? t(r.count > 0 ? 'mkt.unavailable' : 'mkt.unavailable.empty', clock(r.next)) : '',
      r.filingsNext ? t(r.earningsAt ? 'mkt.down.filings' : 'mkt.down.filings.empty', clock(r.filingsNext)) : '',
      r.countsNext ? t('mkt.down.counts', clock(r.countsNext)) : '',
      r.without ? t('mkt.without', { names: r.without.join(', '), ...clock(r.next) }) : '',
      technicalNotice(r),
      fundamentalNotice(r),
      extendedNotice(r),
    ];
    this.say(said.filter(Boolean).join(' '));
  }
}
