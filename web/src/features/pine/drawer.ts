import { t } from '../../core/i18n';
import { said } from '../../core/said';
import { perFrame } from '../../core/scheduler';
import type { Diagnostic, LineCost, LogLine } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { createTabs } from '../../ui/tabs';
import type { DrawerTab } from './host';
import { LogView } from './log-view';

export interface DrawerHost {
  goTo(line: number, col?: number): void;
  closed(): void;
  startProfiler(): void;
}

/** Below the text: what is wrong with it, what it wrote, and where its time goes. */
export class PineDrawer {
  readonly el: HTMLElement;
  tab: DrawerTab | null = null;
  private readonly body = h('div', { class: 'pine-drawer-body' });
  private readonly tools = h('div', { class: 'pine-drawer-tools' });
  private readonly tabs;
  private problems: Array<Diagnostic & { kind: 'error' | 'warning' }> = [];
  readonly log = new LogView({ goTo: (line) => this.host.goTo(line), count: (n) => this.count('console', n) });
  private costs: LineCost[] | null = null;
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

  setLogs = (logs: readonly LogLine[]): void => this.log.set(logs);

  setCosts(costs: LineCost[] | null): void {
    this.costs = costs;
    if (this.tab === 'profiler') this.drawSoon();
  }

  private count(tab: DrawerTab, n: number): void {
    this.tabs.setTitle(tab, n > 0 ? `${t(`pine.tab.${tab}`)} ${n}` : t(`pine.tab.${tab}`));
  }

  private drawTools(): void {
    if (this.tab === 'console') this.tools.replaceChildren(this.log.tools);
    else this.tools.replaceChildren();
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
    if (this.log.el.parentElement !== this.body) this.body.replaceChildren(this.log.el);
    this.log.draw();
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
