import { ChartController } from '../chart/controller';
import { attachChartMenu } from '../chart/target';
import { chartPlugins, pluginEvents } from '../chart/plugins';
import type { ChartCellState } from '../chart/state';
import { commands } from '../core/commands';
import { contextMenus } from '../core/contextmenu';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { putBack, type Left } from '../core/left';
import { intervalWords } from '../core/time';
import type { UndoStack } from '../core/undo';
import { ApiError } from '../net/api-first';
import { marketApi } from '../net/market';
import type { Theme } from '../net/types';
import { menuTarget } from '../ui/contextmenu';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { toast } from '../ui/toast';
import { GROUPS, isGroup, type GroupId } from './groups';
import { newCell, normalizeCell } from './model';

let close: (() => void) | null = null;
/** It is about a symbol and an interval that are no longer shown. */
function unsay(): void {
  close?.();
  close = null;
}
/** Charts that change together would say the same several times. */
function sayOnce(text: string): void {
  unsay();
  close = toast({ title: text, keep: false });
}

/** One place of the grid: its chart, and what is shown while there is none. */
export class Cell {
  readonly el = h('div', { class: 'cell' });
  chart: ChartController | null = null;
  private readonly body = h('div', { class: 'cell-body' });
  private readonly notice = h('div', { class: 'cell-notice', hidden: true });
  private off: Array<() => void> = [];

  constructor(
    private state: ChartCellState,
    private readonly deps: { theme(): Theme; undo: UndoStack; onReady(c: ChartController): void; onAgain(): void },
  ) {
    this.el.append(this.body, this.notice);
    this.el.dataset.cell = state.id;
    menuTarget(this.notice, () => ({ target: 'layout.cell', ids: [this.id], chart: this.chart ?? undefined, title: shortSymbol(this.state.symbol) }));
  }

  get id(): string {
    return this.state.id;
  }

  get group(): GroupId | null {
    return isGroup(this.state.group) ? this.state.group : null;
  }

  setGroup(group: GroupId | null): void {
    const { group: _old, ...rest } = this.state;
    this.state = group ? { ...rest, group } : rest;
    this.setLeft(this.left.filter((l) => l.path[0] !== 'group'));
    this.markGroup();
  }

  private markGroup(): void {
    const { group } = this;
    this.chart?.legend.setMark(group && { color: GROUPS[group], tip: t('layout.group.tip', { name: t(`layout.group.${group}`) }) });
  }

  /** Makes the chart when the cell is seen for the first time; without one the cell says why, and the others go on. */
  show(): void {
    if (this.chart || this.broken) return;
    try {
      this.make();
    } catch (err) {
      console.warn('a chart could not be made', err);
      this.broken = true;
      this.tearDown();
      this.cannotShow(err as Error);
    }
  }

  /** The stored chart as a whole could not be shown; it stays stored as it was. */
  broken = false;

  /** Makes the chart anew from what is stored of it, also what was left out. */
  again(state = this.whole()): void {
    this.destroyChart();
    this.state = state;
    this.broken = false;
    this.notice.hidden = true;
    this.show();
    this.deps.onAgain();
  }

  /** Gives up what is stored of the chart but its symbol and interval. */
  plain(): void {
    const { symbol, tf, group } = this.state;
    this.again(newCell(this.id, { symbol, tf, ...(group && { group }) }));
  }

  private whole(): ChartCellState {
    const { left, ...now } = this.snapshot();
    return normalizeCell(putBack(now, left), this.id);
  }

  private make(): void {
    const c = new ChartController(this.body, this.state, {
      api: marketApi,
      theme: this.deps.theme(),
      undo: this.deps.undo,
      plugins: chartPlugins(),
    });
    this.chart = c;
    this.off = [
      attachChartMenu(c),
      pluginEvents.on('add', (make) => c.useOrLeave(make())),
      c.events.on('status', (s) => {
        if (s.state === 'loading') this.loading();
        else if (s.state === 'error') this.failed(s.error);
        else if (c.data.length === 0) this.failed(null);
        else this.notice.hidden = true;
      }),
      c.events.on('symbol', unsay),
      c.events.on('tf', unsay),
      c.events.on('instead', ({ wanted }) => sayOnce(t('layout.instead', { symbol: shortSymbol(c.symbol), wanted: intervalWords(wanted), tf: intervalWords(c.tf) }))),
      // Not at once: bars that come from memory would make the numbers blink.
      c.events.on('late', (on) => {
        c.root.classList.toggle('late', on);
        c.root.classList.toggle('stale', on && c.stale);
      }),
    ];
    c.legend.onSymbol = () => commands.run('symbol.search', { chart: c });
    c.legend.onMark = (at) => {
      const r = at.getBoundingClientRect();
      contextMenus.open({ target: 'layout.group', chart: c, title: t('layout.group'), x: r.left, y: r.bottom, origin: 'mouse' });
    };
    c.legend.paneTools = (pane) => {
      const arg = { chart: c, pane };
      const tool = (id: string, name: string, tip: string) => ({ id, icon: name, tip: t(tip), run: () => commands.run(id, arg) });
      const big = c.panes.maximisedPane !== null;
      const flat = c.panes.isCollapsed(pane);
      return [
        !big && c.panes.canMove(pane, -1) && tool('pane.up', 'arrow-up', 'cmd.pane.up'),
        !big && c.panes.canMove(pane, 1) && tool('pane.down', 'arrow-down', 'cmd.pane.down'),
        !big && commands.enabled('pane.collapse', arg) && tool('pane.collapse', flat ? 'expand' : 'collapse', flat ? 'cmd.pane.expand' : 'cmd.pane.collapse'),
        !flat && tool('pane.maximise', big ? 'minimize' : 'maximize', big ? 'cmd.pane.restore' : 'cmd.pane.maximise'),
        !big && commands.enabled('pane.remove', arg) && tool('pane.remove', 'trash', 'cmd.pane.remove'),
      ].filter((x) => x !== false);
    };
    this.markGroup();
    this.deps.onReady(c);
    void c.start();
  }

  /** What of the stored chart is not on the screen */
  get left(): readonly Left[] {
    return this.chart?.left ?? this.state.left ?? [];
  }

  /** The same after another tab has changed the chart */
  setLeft(left: readonly Left[] = []): void {
    if (this.chart) this.chart.left = left;
  }

  dropLeft(list: readonly Left[]): void {
    this.chart?.dropLeft(list);
  }

  snapshot(): ChartCellState {
    if (!this.chart) return this.state;
    const { group: _old, ...now } = this.chart.snapshot();
    return this.group ? { ...now, group: this.group } : now;
  }

  private loading(): void {
    const c = this.chart;
    if (!c) return;
    this.notice.className = 'cell-notice loading';
    this.notice.replaceChildren(h('span', { class: 'cell-loading' }, t('layout.loading', { symbol: shortSymbol(c.symbol), tf: c.tf })));
    this.notice.hidden = false;
  }

  private failed(error: unknown): void {
    const c = this.chart;
    if (!c) return;
    const known = error instanceof ApiError && error.status === 400 ? error : null;
    const finest = (known?.body as { finest?: string } | undefined)?.finest;
    const why = finest ? t('layout.error.finest', { tf: intervalWords(c.tf), finest: intervalWords(finest) }) : (known?.message ?? t('layout.error.detail'));
    const other = finest ? h('button', { type: 'button', class: 'btn primary', on: { click: () => commands.run('chart.interval', { tf: finest, chart: c }) } }, t('layout.error.show', { finest: intervalWords(finest) })) : null;
    this.card(
      t('layout.error.title', { symbol: shortSymbol(c.symbol), tf: c.tf }),
      why,
      h('button', { type: 'button', class: 'btn', on: { click: () => commands.run('symbol.search', { chart: c }) } }, t('layout.error.other')),
      other,
      h('button', { type: 'button', class: `btn chart-error-retry${finest ? '' : ' primary'}`, on: { click: () => void c.reload() } }, t('common.retry')),
    );
  }

  private cannotShow(err: Error): void {
    const { symbol, tf } = this.state;
    this.card(
      t('layout.broken', { symbol: shortSymbol(symbol), tf }),
      t('layout.broken.why', { error: err.message }),
      h('button', { type: 'button', class: 'btn chart-error-plain', tip: t('layout.broken.plain.tip'), on: { click: () => this.plain() } }, t('layout.broken.plain')),
      h('button', { type: 'button', class: 'btn primary chart-error-retry', on: { click: () => this.again() } }, t('common.retry')),
    );
  }

  private card(title: string, detail: string, ...actions: Array<HTMLElement | null>): void {
    this.notice.className = 'cell-notice error';
    this.notice.replaceChildren(
      h('div', { class: 'chart-error-card', role: 'alert' }, icon('warning'), h('div', { class: 'chart-error-title' }, title), h('div', { class: 'chart-error-detail' }, detail), h('div', { class: 'chart-error-actions' }, actions)),
    );
    this.notice.hidden = false;
  }

  private tearDown(): void {
    this.off.forEach((f) => f());
    this.off = [];
    try {
      this.chart?.destroy();
    } catch (err) {
      console.warn('a chart did not go cleanly', err);
    }
    this.chart = null;
    this.body.replaceChildren();
  }

  private destroyChart(): void {
    this.state = this.snapshot();
    this.tearDown();
  }

  destroy(): void {
    this.destroyChart();
    this.el.remove();
  }
}
