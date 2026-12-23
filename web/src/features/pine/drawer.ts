import { charts } from '../../chart/host';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import { said } from '../../core/said';
import { perFrame } from '../../core/scheduler';
import type { Diagnostic, LineCost, LogLine } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { createTabs } from '../../ui/tabs';
import type { DrawerTab } from './host';

/** One line of the console: a log.*() call, or an error of the script while it ran */
export interface ConsoleRow extends LogLine {
  text: string;
}

export interface DrawerHost {
  goTo(line: number, col?: number): void;
  closed(): void;
  startProfiler(): void;
}

const MOST = 500;
const LEVELS = ['info', 'warning', 'error'] as const;

/** Below the text: what is wrong with it, what it wrote, and where its time goes. */
export class PineDrawer {
  readonly el: HTMLElement;
  tab: DrawerTab | null = null;
  private readonly body = h('div', { class: 'pine-drawer-body' });
  private readonly tools = h('div', { class: 'pine-drawer-tools' });
  private readonly tabs;
  private problems: Array<Diagnostic & { kind: 'error' | 'warning' }> = [];
  private logs: LogLine[] = [];
  /** Lines up to this many were cleared away */
  private costs: LineCost[] | null = null;
  private level: (typeof LEVELS)[number] | 'all' = 'all';
  private query = '';
  private clearedTo = -Infinity;
  /** Draws again even what has not changed */
  private stale = true;
  private readonly drawSoon = perFrame(() => this.draw());

  constructor(private readonly host: DrawerHost) {
    this.tabs = createTabs({
      items: [
        { id: 'problems', title: 'pine.tab.problems' },
        { id: 'console', title: 'pine.tab.console' },
        { id: 'profiler', title: 'pine.tab.profiler' },
      ],
      active: 'problems',
      onSelect: (id) => this.show(id as DrawerTab),
    });
    this.el = h(
      'section',
      { class: 'pine-drawer', hidden: true },
      h(
        'div',
        { class: 'pine-drawer-head' },
        this.tabs.el,
        this.tools,
        h('button', { type: 'button', class: 'icon-btn sm', tip: t('common.close'), on: { click: () => this.show(null) } }, icon('x')),
      ),
      this.body,
    );
  }

  show(tab: DrawerTab | null): void {
    const was = this.tab;
    this.tab = tab;
    this.el.hidden = tab === null;
    if (tab) {
      this.tabs.select(tab);
      this.drawTools();
      this.draw();
    } else if (was) this.host.closed();
  }

  setProblems(errors: readonly Diagnostic[], warnings: readonly Diagnostic[]): void {
    this.problems = [...errors.map((d) => ({ ...d, kind: 'error' as const })), ...warnings.map((d) => ({ ...d, kind: 'warning' as const }))];
    this.count('problems', this.problems.length);
    if (this.tab === 'problems') this.drawSoon();
  }

  setLogs(logs: readonly LogLine[]): void {
    const next = logs.slice(-MOST);
    // Comes with every live price: rows that stay the same must not go from under the pointer.
    if (!this.stale && deepEqual(next, this.logs)) return;
    this.stale = false;
    this.logs = next;
    this.count('console', this.shownLogs().length);
    if (this.tab === 'console') this.drawSoon();
  }

  setCosts(costs: LineCost[] | null): void {
    this.costs = costs;
    if (this.tab === 'profiler') this.drawSoon();
  }

  clearLogs(): void {
    this.clearedTo = this.logs.at(-1)?.t ?? -Infinity;
    this.count('console', 0);
    this.draw();
  }

  /** The console again from its beginning, after another run */
  resetLogs(): void {
    this.clearedTo = -Infinity;
    this.stale = true;
  }

  allLogs = (): string => this.shownLogs().map(logText).join('\n');

  private count(tab: DrawerTab, n: number): void {
    this.tabs.setTitle(tab, n > 0 ? `${t(`pine.tab.${tab}`)} ${n}` : t(`pine.tab.${tab}`));
  }

  private shownLogs(): LogLine[] {
    const q = this.query.toLowerCase();
    return this.logs.filter((l) => l.t > this.clearedTo && (this.level === 'all' || l.level === this.level) && (!q || l.msg.toLowerCase().includes(q)));
  }

  private drawTools(): void {
    if (this.tab !== 'console') return this.tools.replaceChildren();
    const level = h('select', { class: 'field short', 'aria-label': t('pine.log.level') }, ...['all', ...LEVELS].map((l) => h('option', { value: l }, t(`pine.log.${l}`))));
    level.value = this.level;
    level.addEventListener('change', () => {
      this.level = level.value as typeof this.level;
      this.draw();
    });
    const find = h('input', { type: 'search', class: 'field text', placeholder: t('pine.log.search'), value: this.query, 'aria-label': t('pine.log.search') });
    find.addEventListener('input', () => {
      this.query = find.value;
      this.draw();
    });
    const clear = h('button', { type: 'button', class: 'icon-btn sm', tip: t('pine.console.clear'), on: { click: () => this.clearLogs() } }, icon('trash'));
    this.tools.replaceChildren(level, find, clear);
  }

  private draw(): void {
    if (this.tab === 'problems') this.drawProblems();
    else if (this.tab === 'console') this.drawConsole();
    else if (this.tab === 'profiler') this.drawProfiler();
  }

  private empty(key: string): void {
    this.body.replaceChildren(h('div', { class: 'empty' }, t(key)));
  }

  private drawProblems(): void {
    if (this.problems.length === 0) return this.empty('pine.problems.none');
    this.body.replaceChildren(
      ...this.problems.map((d) => {
        const el = h(
          'button',
          { type: 'button', class: `pine-row ${d.kind}`, on: { click: () => !d.file && d.line > 0 && this.host.goTo(d.line, d.col) } },
          icon(d.kind === 'error' ? 'x' : 'warning'),
          h('span', { class: 'msg' }, said(d.message, d.zh)),
          h('span', { class: 'where' }, d.line > 0 ? `${d.file ? `${d.file} ` : ''}${d.line}:${d.col}` : ''),
        );
        menuTarget(el, () => ({ target: 'pine.problem', data: d, title: said(d.message, d.zh) }));
        return el;
      }),
    );
  }

  private drawConsole(): void {
    const rows = this.shownLogs();
    this.count('console', rows.length);
    if (rows.length === 0) return this.empty('pine.console.none');
    const { body } = this;
    // Follows the newest line, unless the user has scrolled up to read.
    const follow = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
    const chart = charts.active();
    body.replaceChildren(
      ...rows.map((l) => {
        const el = h(
          'button',
          { type: 'button', class: `pine-row log ${l.level}`, on: { click: () => goToBar(l.t) } },
          h('span', { class: 'when' }, chart ? chart.formatTime(l.t) : ''),
          h('span', { class: 'msg' }, l.msg),
          l.line ? h('span', { class: 'where' }, t('pine.line', { line: l.line })) : null,
        );
        menuTarget(el, () => ({ target: 'pine.console', data: l, title: l.msg }));
        return el;
      }),
    );
    if (follow) body.scrollTop = body.scrollHeight;
  }

  private drawProfiler(): void {
    if (!this.costs) {
      this.body.replaceChildren(
        h('div', { class: 'empty' }, h('p', null, t('pine.profiler.none')), h('button', { type: 'button', class: 'btn sm', on: { click: () => this.host.startProfiler() } }, t('pine.profiler.start'))),
      );
      return;
    }
    const total = this.costs.reduce((n, c) => n + c.selfMs, 0) || 1;
    const rows = this.costs.slice().sort((a, b) => b.selfMs - a.selfMs);
    this.body.replaceChildren(
      h(
        'table',
        { class: 'pine-table' },
        h('thead', null, h('tr', null, ...['line', 'share', 'self', 'ms', 'count'].map((k) => h('th', null, t(`pine.cost.${k}`))))),
        h(
          'tbody',
          null,
          rows.map((c) =>
            h(
              'tr',
              { tabIndex: 0, on: { click: () => !c.file && this.host.goTo(c.line) } },
              h('td', null, c.file ? `${c.file}:${c.line}` : String(c.line)),
              h('td', null, `${((100 * c.selfMs) / total).toFixed(1)}%`),
              h('td', null, c.selfMs.toFixed(2)),
              h('td', null, c.ms.toFixed(2)),
              h('td', null, c.count.toLocaleString()),
            ),
          ),
        ),
      ),
    );
  }
}

export const logText = (l: LogLine): string => `[${new Date(l.t * 1000).toISOString()}] ${l.level}: ${l.msg}`;

/** Brings the chart to a bar the script spoke of. */
export function goToBar(sec: number): void {
  void charts.active()?.goTo(sec);
}
