import type { ChartController } from '../../chart/controller';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import type { AlertCondition, AlertDrawing } from '../../net/types';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { check, field } from './controls';
import { asDrawnNow, canExtend, endOf, extendRight, onLogScale, slopes, watchDrawings } from './drawings';
import { timeText } from './format';

export interface LineHost {
  chart: ChartController | null;
  conditions(): readonly AlertCondition[];
  /** What the alert that is edited had, nothing for a new one */
  had: readonly AlertCondition[];
  now(): number;
  /** When the bar that runs now began: a line that ends on it still has a price there */
  barNow(): number;
  change(conditions: AlertCondition[]): void;
}

const drawingIn = (x: AlertCondition): AlertDrawing | undefined => x.right?.drawing;

/** What the editor says and offers about the drawings an alert waits at. */
export class LineFields {
  /** Moved elsewhere since the editor was opened, or gone */
  news: 'moved' | 'gone' | null = null;
  private readonly seen = new Set<string>();
  private readonly off: () => void;

  constructor(private readonly host: LineHost) {
    this.off = watchDrawings(host.chart, () => this.follow(true));
  }

  close(): void {
    this.off();
  }

  private each(fn: (d: AlertDrawing) => AlertDrawing | null): boolean {
    let changed = false;
    const next = this.host.conditions().map((x) => {
      const was = drawingIn(x);
      const now = was && fn(was);
      if (!now || deepEqual(now, was)) return x;
      changed = true;
      return { ...x, right: { ...x.right, type: 'drawing' as const, drawing: now } };
    });
    if (changed) this.host.change(next);
    return changed;
  }

  /** Takes over the lines as they are on the chart now: another tab or device may have moved them. */
  follow(say: boolean): void {
    let gone = false;
    const before = this.host.conditions().map(drawingIn);
    const moved = this.each((d) => {
      const now = asDrawnNow(this.host.chart, d);
      if (d.id && now) this.seen.add(d.id);
      else if (d.id && this.seen.has(d.id)) gone = true;
      return now;
    });
    const after = this.host.conditions().map(drawingIn);
    // Another colour is no news, nor is a word at a level.
    const shape = (d?: AlertDrawing): unknown => d && { ...d, mod: 0, texts: undefined };
    const news = gone ? 'gone' : moved && !after.every((d, i) => deepEqual(shape(d), shape(before[i]))) ? 'moved' : this.news === 'gone' ? null : this.news;
    if (!say || news === this.news) return;
    this.news = news;
    this.host.change([...this.host.conditions()]);
  }

  /** Lines that are over, but for those an alert had already: it may be edited in other ways. */
  over(): AlertDrawing[] {
    const { host } = this;
    const had = host.had.map(drawingIn).filter((x) => x !== undefined && endOf(x, host.barNow()) !== null);
    const same = (x: AlertDrawing, y?: AlertDrawing): boolean => (x.id ? x.id === y?.id : deepEqual(x, y));
    return host.conditions().map(drawingIn).filter((x) => x !== undefined).filter((x) => endOf(x, host.barNow()) !== null && !had.some((y) => same(x, y)));
  }

  /** A line that is over has no price any more: said before the alert is made, not after. */
  private ended(): HTMLElement | null {
    const { chart, now, barNow } = this.host;
    const ending = this.host.conditions().map(drawingIn).filter((x) => endOf(x, now()) !== null);
    if (ending.length === 0) return null;
    const can = ending.every((x) => canExtend(chart, x?.id));
    const gone = ending.some((x) => endOf(x, barNow()) !== null);
    const extend = (): void => void this.each((d) => (endOf(d, now()) === null ? null : extendRight(chart, d)));
    return field(
      '',
      h('span', { class: 'alert-bad', data: { hint: gone ? 'ended' : 'endsNow' } }, t(!gone ? 'alert.f.endsNow' : can ? 'alert.f.endedShort' : 'alert.f.ended', { time: timeText(endOf(ending[0], now()) ?? 0) })),
      can && h('button', { type: 'button', class: 'btn sm', data: { f: 'extend' }, on: { click: extend } }, icon('latest'), t('alert.f.extend')),
    );
  }

  /** On a logarithmic scale a line is straight in another way: whether the alert follows that one; null where there is no difference. */
  get logScale(): boolean | null {
    const lines = this.host.conditions().map(drawingIn).filter((d) => d !== undefined && slopes(d));
    const on = lines.some((d) => d?.logScale);
    return lines.length === 0 || (!on && !onLogScale(this.host.chart)) ? null : on;
  }

  set logScale(v: boolean) {
    this.each((d) => (slopes(d) ? { ...d, logScale: v } : null));
  }

  private scale(): HTMLElement | null {
    const on = this.logScale;
    return on === null ? null : field('', check('logScale', t('alert.f.logScale'), on, (v) => (this.logScale = v)));
  }

  rows(): Array<HTMLElement | null> {
    return [this.news && field('', h('span', { class: this.news === 'gone' ? 'alert-bad' : 'muted', data: { hint: this.news } }, t(`alert.f.line.${this.news}`))), this.ended(), this.scale()];
  }
}
