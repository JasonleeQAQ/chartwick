import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import type { LogLine } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { LogHandle } from './host';
import { clearedAt, countLevels, filterLogs, LEVELS, logText, marked, overlap, since, type Cleared, type LogFilter } from './log-lines';
import './log-messages';
import './log.css';

const MOST = 500;

/** The log of one script: beside its source in the editor, and in the panel for what scripts write. */
export class LogView implements LogHandle {
  readonly el = h('div', { class: 'pine-log', role: 'log', 'aria-live': 'off' });
  readonly tools: HTMLElement;
  private all: LogLine[] = [];
  private filter: LogFilter = { off: new Set(), query: '', line: null };
  private cleared: Cleared | null = null;
  private rows: Array<{ line: LogLine; el: HTMLElement }> = [];
  /** What the rows were made with: with another one all are made anew */
  private look = '';
  /** The newest line stays in view, unless the user has scrolled up to read. */
  private follow = true;
  private readonly drawSoon = perFrame(() => this.el.offsetParent !== null && this.draw());
  private readonly levels: Record<string, HTMLButtonElement>;
  private readonly chip = h('button', { type: 'button', class: 'chip on pine-log-line', hidden: true, tip: t('pine.log.allLines'), on: { click: () => this.only(null) } });
  private readonly find = h('input', { type: 'search', class: 'field text', placeholder: t('pine.log.search'), 'aria-label': t('pine.log.search') });

  constructor(
    private readonly host: {
      /** To a line of the source */
      goTo(line: number): void;
      /** How many lines pass the filter now */
      count?(n: number): void;
    },
  ) {
    this.levels = Object.fromEntries(
      LEVELS.map((l) => [
        l,
        h('button', { type: 'button', class: `chip pine-log-level ${l}`, 'aria-pressed': 'true', data: { level: l }, on: { click: () => this.toggle(l) } }, h('span', null, t(`pine.log.${l}`)), h('b')),
      ]),
    );
    this.find.addEventListener('input', () => this.setFilter({ query: this.find.value }));
    this.tools = h(
      'div',
      { class: 'pine-log-tools' },
      Object.values(this.levels),
      this.chip,
      this.find,
      h('button', { type: 'button', class: 'icon-btn sm', tip: t('pine.log.copyAll'), data: { command: 'pine.log.copyAll' }, on: { click: () => commands.run('pine.log.copyAll', { log: this }) } }, icon('copy')),
      h('button', { type: 'button', class: 'icon-btn sm', tip: t('pine.console.clear'), data: { command: 'pine.log.clear' }, on: { click: () => this.clear() } }, icon('trash')),
    );
    this.el.addEventListener('scroll', () => (this.follow = this.el.scrollTop + this.el.clientHeight >= this.el.scrollHeight - 30));
    menuTarget(this.el, () => (this.all.length > 0 ? { target: 'pine.console', data: { log: this }, title: t('pine.log.title') } : null));
  }

  set(logs: readonly LogLine[]): void {
    this.all = logs.slice(-MOST);
    this.drawSoon();
    this.host.count?.(this.shown().length);
  }

  /** Again from its beginning, after another run */
  reset(): void {
    this.cleared = null;
    this.filter = { ...this.filter, line: null };
    this.drawSoon();
  }

  clear(): void {
    this.cleared = clearedAt(this.all);
    this.draw();
  }

  only(line: number | null): void {
    this.setFilter({ line });
  }

  text = (): string => this.shown().map(logText).join('\n');
  goTo = (line: number): void => this.host.goTo(line);
  written = (line: number): number => since(this.all, this.cleared).filter((l) => l.line === line).length;

  /** At once, for a view that has just come on the screen */
  draw(): void {
    this.drawSoon.cancel();
    const { el } = this;
    const list = this.shown();
    const chart = charts.active();
    const when = (l: LogLine): string => chart?.formatTime(l.t) ?? '';
    // Rows that stay are not touched: a live price must take none from under the pointer, nor the text that is marked.
    const look = JSON.stringify([this.filter.query, chart?.tf, chart?.timeStyle()]);
    const same = look === this.look;
    this.look = look;
    const { drop, keep } = same ? overlap(this.rows.map((r) => r.line), list) : { drop: this.rows.length, keep: 0 };
    for (const r of [...this.rows.splice(drop + keep), ...this.rows.splice(0, drop)]) r.el.remove();
    if (list.length === 0) el.replaceChildren(h('div', { class: 'empty' }, t(this.all.length === 0 || this.cleared ? 'pine.console.none' : 'pine.log.noMatch')));
    else if (this.rows.length === 0) el.replaceChildren();
    const more = list.slice(keep).map((line) => ({ line, el: this.row(line, when(line)) }));
    el.append(...more.map((r) => r.el));
    this.rows.push(...more);
    if (this.follow) el.scrollTop = el.scrollHeight;
    this.drawTools(list.length);
  }

  private shown = (): LogLine[] => filterLogs(since(this.all, this.cleared), this.filter);

  private toggle(level: (typeof LEVELS)[number]): void {
    const off = new Set(this.filter.off);
    if (!off.delete(level)) off.add(level);
    this.setFilter({ off });
  }

  private setFilter(f: Partial<LogFilter>): void {
    this.filter = { ...this.filter, ...f };
    this.draw();
  }

  private drawTools(n: number): void {
    const counts = countLevels(since(this.all, this.cleared), this.filter);
    for (const l of LEVELS) {
      const b = this.levels[l];
      const on = !this.filter.off.has(l);
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      setText(b.querySelector('b') as HTMLElement, String(counts[l]));
    }
    this.chip.hidden = this.filter.line === null;
    this.chip.replaceChildren(t('pine.line', { line: this.filter.line ?? 0 }), icon('x'));
    this.host.count?.(n);
  }

  private row(l: LogLine, when: string): HTMLElement {
    const { line } = l;
    const jump = (): void => goToBar(l.t);
    const el = h(
      'div',
      { class: `pine-row log ${l.level}`, tabIndex: 0 },
      h('span', { class: 'when', tip: t('pine.log.bar') }, when),
      h('span', { class: 'msg' }, marked(l.msg, this.filter.query).map((p) => (p.hit ? h('mark', null, p.text) : p.text))),
      line
        ? h('button', { type: 'button', class: 'where', tip: t('pine.log.line'), on: { click: (ev) => (ev.stopPropagation(), this.goTo(line)) } }, t('pine.line', { line }))
        : null,
    );
    el.addEventListener('click', () => {
      // The end of marking text is no click.
      if (document.getSelection()?.isCollapsed !== false) jump();
    });
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && ev.target === el) jump();
    });
    menuTarget(el, () => ({ target: 'pine.console', data: { row: l, log: this }, title: l.msg }));
    return el;
  }
}

/** Brings the chart to a bar the script spoke of. */
export function goToBar(sec: number): void {
  void charts.active()?.goTo(sec);
}
