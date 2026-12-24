import { Disposer } from '../core/events';
import { t } from '../core/i18n';
import { formatDate } from '../core/time';
import { getSeriesInfo } from '../net/api-first';
import type { SymbolInfo } from '../net/types';
import { h, setText, setTip } from '../ui/dom';
import type { ChartController } from './controller';

const EVERY = 60_000;

/** What is wrong with the age of the data, '' when nothing is known to be. */
export function lateText(i: SymbolInfo | null): { text: string; tip: string } {
  const late = typeof i?.delay === 'number' && i.delay > 0 ? i.delay : 0;
  const parts: string[] = [];
  const tips: string[] = [];
  if (late) {
    parts.push(t('late.minutes', { n: late }));
    tips.push(t('late.minutesTip', { n: late }));
  }
  if (i?.missing === 'today') {
    parts.push(t('late.missing'));
    tips.push(t('late.missingTip'));
  }
  if (parts.length && i?.source) tips.push(t('late.source', { source: i.source }));
  return { text: parts.join(' · '), tip: tips.join(' ') };
}

/** Up to when opens, highs and lows may be slightly off, '' where all are sure. */
export function tradesText(i: SymbolInfo | null): string {
  if (!i?.tradesFrom) return '';
  return t('info.tradesFrom', { date: formatDate(i.tradesFrom / 1000, { zone: i.timezone ?? 'UTC' }) });
}

/** Says beside the symbol that its bars are behind the market. The source can change while the chart is open, so it keeps asking. */
export class Lateness {
  readonly el = h('span', { class: 'legend-late', hidden: true, role: 'status' });
  /** Of the bars shown, null until known */
  info: SymbolInfo | null = null;
  private readonly off = new Disposer();
  private asked = 0;
  private key = '';

  constructor(
    private readonly c: ChartController,
    private readonly changed: () => void,
  ) {
    this.off.add(
      c.events.on('bars', (x) => {
        if (x.reason !== 'live' || this.key !== this.series()) this.ask();
      }),
    );
    const timer = window.setInterval(() => {
      if (!document.hidden) this.ask(true);
    }, EVERY);
    this.off.add(() => window.clearInterval(timer));
  }

  private series(): string {
    return `${this.c.symbol}|${this.c.tf}`;
  }

  private ask(again = false): void {
    const key = this.series();
    if (!this.c.data.length || (key === this.key && !again)) {
      this.draw();
      return;
    }
    if (key !== this.key) this.info = null;
    this.key = key;
    const n = ++this.asked;
    this.draw();
    getSeriesInfo(this.c.symbol, this.c.tf).then(
      (info) => {
        if (n !== this.asked || key !== this.series()) return;
        this.info = info;
        this.draw();
        this.changed();
      },
      () => {
        // Asked again a minute later; what was known stays.
      },
    );
  }

  private draw(): void {
    const { text, tip } = lateText(this.key === this.series() && !this.c.replay ? this.info : null);
    this.el.hidden = !text;
    setText(this.el, text);
    setTip(this.el, tip);
  }

  destroy(): void {
    this.asked++;
    this.off.dispose();
  }
}
