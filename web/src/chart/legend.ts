import { commands } from '../core/commands';
import { contextMenus, type MenuContext, type MenuTarget } from '../core/contextmenu';
import { Disposer, type Unsub } from '../core/events';
import { formatPct, formatSigned, formatVolume, shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { perFrame } from '../core/scheduler';
import { menuTarget } from '../ui/contextmenu';
import { h, isPhone, setText, setTip } from '../ui/dom';
import { icon } from '../ui/icons';
import { symbolLogo } from '../ui/symbol-logo';
import type { ChartController } from './controller';
import { MAIN } from './panes';
import { Lateness, tradesText } from './lateness';
import { clockOf, previousClose } from './sessions';

export interface LegendValue {
  text: string;
  color?: string;
  /** Small label before the value */
  label?: string;
  tip?: string;
}

export interface LegendAction {
  id: string;
  icon: string;
  tip: string;
  run(anchor: HTMLElement): void;
}

/** One line of a pane's legend. The legend asks again after `refresh()`; values also with every crosshair move. */
export interface LegendRow {
  id: string;
  pane: string;
  order?: number;
  title(): string;
  /** Muted text after the title */
  detail?(): string;
  /** Title and what tells it apart, in one, for menus; the title when missing */
  label?(): string;
  /** What the title is short for */
  tip?(): string;
  /** index: display bar under the crosshair, or null for the latest */
  values(index: number | null): LegendValue[];
  visible(): boolean;
  status?(): { kind: 'loading' | 'error'; text: string } | null;
  actions(): LegendAction[];
  target: MenuTarget;
  data?: unknown;
  onOpen?(): void;
  onSelect?(): void;
  selected?(): boolean;
}

type MenuAbout = Omit<MenuContext, 'x' | 'y' | 'origin'>;

interface Built {
  row: LegendRow;
  el: HTMLElement;
  title: HTMLElement;
  detail: HTMLElement;
  values: HTMLElement;
  status: HTMLElement;
  actions: HTMLElement;
  key: string;
}

/** For how long it is open or closed: part of a tooltip, which can wait for the later part. */
let marketText: typeof import('./market-time').marketText | undefined;

/** Text over the panes: symbol and prices, indicators with their values, pane buttons. */
export class Legend {
  private readonly layer = h('div', { class: 'legend-layer' });
  private readonly boxes = new Map<string, { box: HTMLElement; rows: HTMLElement; tools: HTMLElement }>();
  private readonly built = new Map<string, Built>();
  private readonly symbolRow: HTMLElement;
  private readonly logo = symbolLogo('legend-logo');
  private readonly symbolTitle = h('span', { class: 'legend-symbol-name' });
  private readonly symbolMeta = h('span', { class: 'legend-meta' });
  private readonly dot = h('span', { class: 'market-dot', hidden: true });
  private readonly late: Lateness;
  private readonly bar = h('div', { class: 'legend-values' });
  private readonly summary: HTMLButtonElement;
  /** Dot of a chart that changes together with others */
  private readonly mark: HTMLButtonElement;
  /** What stands in the summary for each row it folds: name, inputs and the first value */
  private briefs: Array<{ row: LegendRow; value: HTMLElement }> = [];
  private expanded = false;
  private readonly off = new Disposer();
  private readonly update = perFrame(() => this.writeValues());
  private readonly relayout = perFrame(() => this.place());

  constructor(private readonly c: ChartController) {
    c.root.append(this.layer);
    this.late = new Lateness(c, () => this.refresh());
    this.mark = h('button', { type: 'button', class: 'legend-mark', hidden: true, on: { click: () => this.onMark?.(this.mark) } });
    this.symbolRow = h(
      'div',
      { class: 'legend-row legend-main', data: { overChart: '' } },
      this.mark,
      this.logo.el,
      h(
        'button',
        {
          type: 'button',
          class: 'legend-title',
          on: { click: () => this.onSymbol?.() },
        },
        this.symbolTitle,
        this.symbolMeta,
      ),
      h('div', { class: 'legend-actions' }, this.moreButton(() => this.symbolMenu())),
      this.dot,
      this.late.el,
      this.bar,
    );
    this.logo.el.addEventListener('click', () => this.onSymbol?.());
    menuTarget(this.symbolRow, () => this.symbolMenu());
    this.summary = h('button', {
      type: 'button',
      class: 'legend-summary',
      data: { overChart: '' },
      hidden: true,
      on: {
        click: () => {
          if (isPhone()) {
            this.expanded = !this.expanded;
            this.refresh();
          } else commands.run('chart.status.folded', { chart: c });
        },
      },
    });
    for (const k of ['symbol', 'tf', 'info', 'settings', 'type'] as const) this.off.add(c.events.on(k, () => this.refresh()));
    this.off.add(
      c.events.on('bars', (x) => {
        if (x.reason !== 'live' && this.builtAdj !== c.adj) this.refresh();
        this.update();
        // A replay has begun or ended.
        if (x.reason !== 'live' && this.dot.hidden === (c.replay === null)) this.drawMarket();
      }),
      c.events.on('crosshair', () => this.update()),
      c.events.on('crosshair', (x) => {
        for (const [id, b] of this.boxes) b.box.classList.toggle('hover', x?.own === true && x.pane === id);
      }),
      c.events.on('panes', () => this.relayout()),
    );
    const clock = window.setInterval(() => this.drawMarket(), 20_000);
    this.off.add(() => window.clearInterval(clock));
    if (!marketText) {
      void import('./market-time').then((m) => {
        ({ marketText } = m);
        this.drawMarket();
      }, () => undefined);
    }
    this.refresh();
  }

  private symbolMenu(): MenuAbout {
    const { c } = this;
    return { target: 'legend.symbol', chart: c, pane: MAIN, price: c.lastClose, title: shortSymbol(c.symbol) };
  }

  private rowMenu(row: LegendRow): MenuAbout {
    return { target: row.target, chart: this.c, pane: row.pane, ids: [row.id], data: row.data, title: row.label?.() ?? row.title() };
  }

  /** Opens the same menu as a right click on the row, under the button. */
  private moreButton(about: () => MenuAbout): HTMLButtonElement {
    const btn = h('button', { type: 'button', class: 'icon-btn sm', tip: t('common.more'), data: { action: 'more' } }, icon('ellipsis'));
    btn.addEventListener('click', () => {
      const r = btn.getBoundingClientRect();
      contextMenus.open({ ...about(), x: r.left, y: r.bottom, origin: 'mouse' });
    });
    return btn;
  }

  onMark: ((anchor: HTMLElement) => void) | null = null;
  setMark(m: { color: string; tip: string } | null): void {
    this.mark.hidden = !m;
    if (!m) return;
    this.mark.style.background = m.color;
    setTip(this.mark, m.tip);
  }

  /** What a click on the symbol does; set by the layout (symbol search). */
  onSymbol: (() => void) | null = null;

  add(row: LegendRow): { refresh(): void; remove: Unsub } {
    const el = h('div', { class: 'legend-row', data: { overChart: '', row: row.id } });
    const b: Built = {
      row,
      el,
      title: h('button', { type: 'button', class: 'legend-title' }),
      detail: h('span', { class: 'legend-meta' }),
      values: h('div', { class: 'legend-values' }),
      status: h('span', { class: 'legend-status', hidden: true }),
      actions: h('div', { class: 'legend-actions' }),
      key: '',
    };
    el.append(b.title, b.detail, b.actions, b.status, b.values);
    b.title.addEventListener('click', () => row.onSelect?.());
    b.title.addEventListener('dblclick', () => row.onOpen?.());
    menuTarget(el, () => this.rowMenu(row));
    this.built.set(row.id, b);
    this.refresh();
    return {
      refresh: () => this.refresh(),
      remove: () => {
        if (!this.built.delete(row.id)) return;
        el.remove();
        this.refresh();
      },
    };
  }

  private pending = false;
  /** How the bars were adjusted when the titles were written */
  private builtAdj: string | undefined;
  /** Titles, order, buttons and values; several calls in one turn do the work once. */
  refresh(): void {
    if (this.pending) return;
    this.pending = true;
    queueMicrotask(() => {
      this.pending = false;
      if (this.layer.isConnected) this.build();
    });
  }

  private box(id: string): { box: HTMLElement; rows: HTMLElement; tools: HTMLElement } {
    let b = this.boxes.get(id);
    if (!b) {
      const rows = h('div', { class: 'legend-rows' });
      const tools = h('div', { class: 'pane-tools', data: { overChart: '' } });
      b = { rows, tools, box: h('div', { class: 'legend', data: { pane: id } }, rows, tools) };
      this.boxes.set(id, b);
      this.layer.append(b.box);
    }
    return b;
  }

  private build(): void {
    const { c } = this;
    const s = c.settings.get().status;
    this.layer.classList.toggle('one-line', !s.wrap);
    const { side, symbolName, indicatorNames } = c.settings.get().scales;
    this.layer.classList.toggle('beside-names', side === 'left' && (symbolName || indicatorNames));
    this.layer.style.setProperty('--legend-alpha', s.background ? `${s.opacity}%` : '0%');
    const name = c.info?.name ?? '';
    const short = shortSymbol(c.symbol);
    const title = s.titleMode === 'symbol' || !name ? short : s.titleMode === 'name' ? name : `${short} · ${name}`;
    setText(this.symbolTitle, title);
    const source = this.late.info?.source ?? c.info?.source;
    // Its older prices are not those that were paid: that is said beside them.
    const back = c.adj === 'back' && c.info?.rolls === true;
    this.builtAdj = c.adj;
    const meta = [c.tf, back ? t('legend.back') : '', c.type === 'candles' ? '' : `${t(c.typeDef().title)} ${c.data.transformDetail}`.trim(), c.info?.exchange ?? '', s.source && source !== c.info?.exchange ? (source ?? '') : ''];
    setText(this.symbolMeta, meta.filter(Boolean).join(' · '));
    setTip(this.symbolMeta, [back ? t('legend.back.tip') : '', tradesText(this.late.info)].filter(Boolean).join(' '));
    this.symbolRow.querySelector<HTMLElement>('.legend-title')!.hidden = !s.title;

    this.logo.el.hidden = !s.logo;
    if (s.logo) this.logo.set(c.symbol, short, name);

    this.drawMarket();

    const rows = Array.from(this.built.values()).sort((a, b) => (a.row.order ?? 0) - (b.row.order ?? 0));
    const byPane = new Map<string, HTMLElement[]>([[MAIN, [this.symbolRow, this.summary]]]);
    const inMain = rows.filter((b) => b.row.pane === MAIN);
    const phone = isPhone();
    // On a phone the list starts folded, on a desktop the setting says.
    const open = phone ? this.expanded : !s.folded;
    const fold = inMain.length > (phone ? 0 : 1) || (!phone && !open && inMain.length > 0);
    this.summary.hidden = !fold || !s.indicators;
    this.summary.classList.toggle('small', !phone && open);
    this.briefs = [];
    if (fold) {
      const list = open ? null : h('span', { class: 'legend-briefs' });
      for (const { row } of list ? inMain : []) {
        const value = h('b');
        const name = [row.title(), s.indicatorInputs && row.detail?.()].filter(Boolean).join(' ');
        list?.append(h('span', { class: `legend-brief${row.visible() ? '' : ' off'}` }, h('i', null, name), value));
        this.briefs.push({ row, value });
      }
      this.summary.replaceChildren(icon(open ? 'chevron-up' : 'chevron-down'), ...(inMain.length > 1 ? [h('span', { class: 'legend-count' }, String(inMain.length))] : []), ...(list ? [list] : []));
      this.summary.setAttribute('aria-expanded', String(open));
      setTip(this.summary, t(open ? 'legend.fold' : 'legend.unfold'));
    }
    for (const b of rows) {
      this.buildRow(b, s.indicatorInputs, s.indicatorValues);
      b.el.hidden = !s.indicators || (fold && b.row.pane === MAIN && !open);
      const list = byPane.get(b.row.pane) ?? [];
      list.push(b.el);
      byPane.set(b.row.pane, list);
    }
    for (const id of c.panes.ids()) {
      const list = byPane.get(id) ?? [];
      const { rows: host } = this.box(id);
      if (list.length !== host.children.length || list.some((el, i) => host.children[i] !== el)) {
        host.replaceChildren(...list);
      }
    }
    this.place();
    this.writeValues();
  }

  private buildRow(b: Built, detail: boolean, values: boolean): void {
    const { row } = b;
    const status = row.status?.() ?? null;
    const visible = row.visible();
    b.el.classList.toggle('off', !visible);
    b.el.classList.toggle('selected', row.selected?.() ?? false);
    b.el.classList.toggle('no-values', !values);
    const title = row.title();
    setText(b.title, title);
    b.title.classList.toggle('long', title.length > 10);
    b.title.classList.toggle('short', title.length < 9);
    const tip = row.tip?.() ?? '';
    setTip(b.title, tip === row.title() ? '' : tip);
    setText(b.detail, detail ? (row.detail?.() ?? '') : '');
    b.status.hidden = !status;
    b.status.className = `legend-status ${status?.kind ?? ''}`;
    setText(b.status, status?.text ?? '');
    const actions = row.actions();
    const key = actions.map((a) => `${a.id}:${a.icon}:${a.tip}`).join('|');
    if (key === b.key) return;
    b.key = key;
    b.actions.replaceChildren(
      ...actions.map((a) => {
        const btn = h('button', { type: 'button', class: 'icon-btn sm', tip: a.tip, data: { action: a.id } }, icon(a.icon));
        btn.addEventListener('click', () => a.run(btn));
        return btn;
      }),
      this.moreButton(() => this.rowMenu(row)),
    );
  }

  /** Buttons at the right end of a pane; set by the pane commands. */
  paneTools: ((pane: string) => LegendAction[]) | null = null;

  private place(): void {
    const { c } = this;
    const rects = new Map(c.panes.rects().map((r) => [r.id, r]));
    const ids = new Set(c.panes.ids());
    for (const [id, b] of this.boxes) {
      if (!ids.has(id)) {
        b.box.remove();
        this.boxes.delete(id);
        continue;
      }
      const r = rects.get(id);
      b.box.hidden = !r;
      if (!r) continue;
      Object.assign(b.box.style, {
        top: `${r.top}px`,
        left: `${r.left}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
      });
      b.box.classList.toggle('collapsed', c.panes.isCollapsed(id));
      const tools = ids.size > 1 ? (this.paneTools?.(id) ?? []) : [];
      const key = tools.map((a) => a.id + a.icon).join('|');
      if (b.tools.dataset.key === key) continue;
      b.tools.dataset.key = key;
      b.tools.replaceChildren(
        ...tools.map((a) => {
          const btn = h('button', { type: 'button', class: 'icon-btn sm', tip: a.tip, data: { action: a.id } }, icon(a.icon));
          btn.addEventListener('click', () => a.run(btn));
          return btn;
        }),
      );
    }
  }

  /** Open or closed, and for how long, as far as the hours of the exchange tell. */
  private drawMarket(): void {
    const { c } = this;
    const clock = clockOf(c.info);
    this.dot.hidden = !c.settings.get().status.market || !clock.known || c.replay !== null;
    if (this.dot.hidden) return;
    const phase = clock.state(Date.now() / 1000);
    this.dot.dataset.phase = phase;
    setTip(this.dot, marketText?.(clock) ?? t(`market.${phase}`));
  }

  private day: { key: string; close: number | null } = { key: '', close: null };
  /** Close of the last trading day before the newest bar's, looked up once per bar. */
  private closeBefore(): number | null {
    const bars = this.c.data.sourceBars();
    // While a symbol loads, the chart has its name and the bars of the one before, as many as it will have and up to the same time.
    const key = [this.c.symbol, this.c.tf, bars.length, bars.at(-1)?.time, bars[0]?.close, bars.at(-2)?.close, this.c.info ? 1 : 0].join('|');
    if (key !== this.day.key) this.day = { key, close: previousClose(bars, this.c.tf, clockOf(this.c.info)) };
    return this.day.close;
  }

  /** Runs with every crosshair move: only text nodes change. */
  private writeValues(): void {
    const { c } = this;
    const index = c.crosshair ? (c.crosshair.index ?? null) : null;
    const { ohlc, change } = c.settings.get().status;
    this.bar.classList.toggle('with-prices', ohlc && change);
    writeSpans(this.bar, this.barValues(index));
    const show = c.settings.get().status.indicatorValues;
    for (const b of this.built.values()) {
      if (!b.el.hidden) writeSpans(b.values, show && b.row.visible() ? b.row.values(index) : []);
    }
    for (const { row, value } of this.briefs) {
      const v = show && row.visible() ? row.values(index)[0] : undefined;
      setText(value, v?.text ?? '');
      value.style.color = v?.color ?? '';
    }
  }

  private barValues(index: number | null): LegendValue[] {
    const { c } = this;
    const s = c.settings.get().status;
    const i = index ?? c.data.length - 1;
    const b = c.data.bars[i];
    if (!b) return [];
    const prev = i > 0 ? c.data.bars[i - 1].close : b.open;
    const diff = b.close - prev;
    const paint = (v: number): string => (!s.changeColor ? 'var(--text)' : v >= 0 ? 'var(--up)' : 'var(--down)');
    const color = paint(diff);
    const out: LegendValue[] = [];
    if (s.ohlc) {
      out.push(
        { label: t('legend.o'), text: c.formatPrice(b.open), color },
        { label: t('legend.h'), text: c.formatPrice(b.high), color },
        { label: t('legend.l'), text: c.formatPrice(b.low), color },
        { label: t('legend.c'), text: c.formatPrice(b.close), color },
      );
    }
    if (s.change) {
      const pct = prev !== 0 ? formatPct(diff / prev) : '';
      out.push({ text: `${formatSigned(diff, c.decimals())} (${pct})`, color });
    }
    const day = s.dayChange && c.data.last ? this.closeBefore() : null;
    if (day && c.data.last) {
      const change = c.data.last.close - day;
      out.push({ label: t('legend.day'), text: `${formatSigned(change, c.decimals())} (${formatPct(change / day)})`, color: paint(change) });
    }
    if (s.volume && c.info?.hasVolume !== false && b.volume > 0) {
      out.push({ label: t('legend.v'), text: formatVolume(b.volume), color });
    }
    return out;
  }

  destroy(): void {
    this.update.cancel();
    this.relayout.cancel();
    this.late.destroy();
    this.off.dispose();
    this.layer.remove();
  }
}

/** Reuses spans and text nodes, so moving the crosshair never rebuilds the DOM. */
function writeSpans(host: HTMLElement, values: LegendValue[]): void {
  while (host.children.length < values.length) {
    host.append(h('span', { class: 'legend-value' }, h('i'), h('b')));
  }
  for (let i = 0; i < host.children.length; i++) {
    const el = host.children[i] as HTMLElement;
    const v = values[i];
    if (el.hidden !== !v) el.hidden = !v;
    if (!v) continue;
    setText(el.children[0], v.label ?? '');
    setText(el.children[1], v.text);
    if ((el.dataset.tip ?? '') !== (v.tip ?? '')) {
      if (v.tip) el.dataset.tip = v.tip;
      else delete el.dataset.tip;
    }
    const color = v.color ?? '';
    if (el.dataset.color !== color) {
      el.dataset.color = color;
      (el.children[1] as HTMLElement).style.color = color;
    }
  }
}
