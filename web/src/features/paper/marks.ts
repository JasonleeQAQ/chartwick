import type { ISeriesPrimitive, IPrimitivePaneView, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import { bunchMiddle, bunchStood, bunchTarget, drawCount, openBunch, type BunchItem } from '../../chart/events/bunch';
import { MAIN } from '../../chart/panes';
import { HIT, type ChartPlugin } from '../../chart/plugins';
import type { PointerInfo } from '../../chart/pointer';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { h } from '../../ui/dom';
import { openDialog } from '../../ui/dialog';
import { fillText, money, priceText, reasonText, signedMoney, tone } from './format';
import { symbolsOn } from './market';
import { options } from './options';
import { paper } from './service';
import type { Fill, PaperAccount } from './types';

interface Mark {
  fill: Fill;
  index: number;
  x: number;
  y: number;
  dir: 1 | -1;
  size: number;
}

const SIZE = 6;
const HIGH = SIZE * 2 + 3;
/** Arrows above each other at one bar; more are a number */
const HIGHEST = 3;
const COLOR = { buy: '#2962ff', sell: '#f23645' } as const;

/** Rows about a fill, for the tooltip and the dialog. */
export function fillRows(a: PaperAccount | null, f: Fill, time: (sec: number) => string): Array<[string, string, string?]> {
  const cur = a?.currency ?? '';
  const facts = a?.facts[f.symbol];
  return [
    [t('paper.col.time'), time(f.t)],
    [t('paper.col.price'), priceText(facts, f.price)],
    [t('paper.col.fee'), money(f.fee, cur)],
    ...(f.closed ? [[t('paper.col.pnl'), signedMoney(f.pnl, cur), tone(f.pnl)] as [string, string, string]] : []),
    ...(f.role ? [[t('paper.col.type'), t(`paper.${f.role}`)] as [string, string]] : []),
    ...(f.reason ? [[t('paper.col.reason'), reasonText(f.reason)] as [string, string]] : []),
    [t('paper.col.source'), t(`paper.source.${f.source}`)],
  ];
}

const facts = (rows: ReturnType<typeof fillRows>): HTMLElement => h('dl', { class: 'paper-info' }, rows.flatMap(([k, v, cls]) => [h('dt', null, k), h('dd', { class: cls ?? '' }, v)]));

export function showFill(a: PaperAccount | null, f: Fill, time: (sec: number) => string): void {
  openDialog({ title: fillText(a, f), className: 'dialog-small', body: h('div', { class: 'dialog-body' }, facts(fillRows(a, f, time))) });
}

/** Arrows where orders filled: up under the bar for a buy, down above it for a sale. */
export class FillMarksPlugin implements ChartPlugin {
  readonly id = 'paper-marks';
  private fills: Fill[] = [];
  private marks: Mark[] = [];
  /** Those drawn one by one, and those that would cover each other */
  private alone: Mark[] = [];
  private bunches: Mark[][] = [];
  private repaint: (() => void) | null = null;
  private selected = 0;

  /** For tests. */
  list = (): readonly Mark[] => this.marks;

  attach(c: ChartController): () => void {
    const off = new Disposer();
    const tip = h('div', { class: 'paper-tip', hidden: true });
    c.root.append(tip);
    let key = '';
    const load = debounce(() => {
      const a = paper.forChart(c);
      const on = c.settings.get().trading.executions && !options.flag('hide') && a && a.fillSeq > 0;
      const next = on ? `${a.id}:${a.resetAt}:${a.fillSeq}:${symbolsOn(c)}` : '';
      if (next === key) return;
      key = next;
      if (!on) {
        this.fills = [];
        this.repaint?.();
        return;
      }
      void paper.history(a).then(
        (x) => {
          if (key !== next) return;
          this.fills = x.fills.filter((f) => symbolsOn(c).includes(f.symbol));
          this.repaint?.();
        },
        () => (key = ''),
      );
    }, 60);

    const view: IPrimitivePaneView = {
      zOrder: () => 'top',
      renderer: () => ({
        draw: (target) => {
          this.layout(c);
          target.useMediaCoordinateSpace(({ context: g }) => {
            for (const b of this.bunches) drawCount(g, bunchMiddle(b), b.length, { color: COLOR[b[0].fill.side], bg: c.palette().bg });
            for (const m of this.alone) {
              const up = m.fill.side === 'buy';
              const dir = up ? 1 : -1;
              g.beginPath();
              g.moveTo(m.x, m.y);
              g.lineTo(m.x - SIZE, m.y + dir * SIZE);
              g.lineTo(m.x - 2, m.y + dir * SIZE);
              g.lineTo(m.x - 2, m.y + dir * SIZE * 2);
              g.lineTo(m.x + 2, m.y + dir * SIZE * 2);
              g.lineTo(m.x + 2, m.y + dir * SIZE);
              g.lineTo(m.x + SIZE, m.y + dir * SIZE);
              g.closePath();
              g.fillStyle = COLOR[m.fill.side];
              g.fill();
              g.lineWidth = m.fill.id === this.selected ? 2 : 1;
              g.strokeStyle = m.fill.id === this.selected ? c.palette().text : c.palette().bg;
              g.stroke();
            }
          });
        },
      }),
    };
    const prim: ISeriesPrimitive<Time> = {
      attached: ({ requestUpdate }) => (this.repaint = requestUpdate),
      detached: () => (this.repaint = null),
      paneViews: () => [view],
    };
    const show = (m: Mark | null): void => {
      const id = m?.fill.id ?? 0;
      if (id !== this.selected) {
        this.selected = id;
        this.repaint?.();
      }
      tip.hidden = !m;
      if (!m) return;
      const a = paper.forChart(c);
      tip.replaceChildren(h('b', null, fillText(a, m.fill)), facts(fillRows(a, m.fill, (sec) => c.formatTime(sec))));
      const pane = c.panes.rects()[0];
      const x = (pane?.left ?? 0) + m.x;
      tip.style.left = `${Math.max(4, Math.min(x + 12, c.root.clientWidth - tip.offsetWidth - 8))}px`;
      tip.style.top = `${Math.max(4, Math.min((pane?.top ?? 0) + m.y - 20, c.root.clientHeight - tip.offsetHeight - 8))}px`;
    };
    off.add(
      c.panes.attachPrimitive(MAIN, prim),
      paper.events.on('changed', load),
      c.events.on('symbol', () => {
        this.fills = [];
        load();
      }),
      c.events.on('settings', load),
      options.onFlag('hide', load),
      c.addHitTester({
        order: HIT.line + 1,
        test: (p) => {
          const b = this.findBunch(p);
          if (b) return bunchTarget(() => this.itemsOf(c, b), b.length);
          const m = this.find(p);
          return m && { target: 'execution', ids: [String(m.fill.id)], data: { account: paper.forChart(c)?.id, fill: m.fill }, title: fillText(paper.forChart(c), m.fill), cursor: 'pointer', open: 'paper.fill.details' };
        },
      }),
      c.pointer.use(
        {
          hover: (p) => {
            const m = p && this.find(p);
            show(m || null);
            return m || (p && this.findBunch(p)) ? 'pointer' : null;
          },
        },
        { order: HIT.line + 1 },
      ),
      // A tap shows what a mouse sees by pointing.
      c.events.on('click', (p) => {
        const b = this.findBunch(p);
        if (b) openBunch(this.itemsOf(c, b), p.clientX, p.clientY);
        else if (p.touch) show(this.find(p));
      }),
      () => load.cancel(),
      () => tip.remove(),
    );
    load();
    return () => off.dispose();
  }

  /** Where the arrows are now; those of one bar stand above each other. */
  private layout(c: ChartController): void {
    const { from, to } = c.visibleBars();
    const stack = new Map<string, number>();
    this.marks = [];
    this.alone = [];
    this.bunches = [];
    const n = c.data.length;
    if (n === 0) return;
    const first = c.data.bars[0].srcFrom;
    // Those a little outside count too: else a bunch at the edge would change while the chart is moved.
    const out = 1 + Math.ceil((SIZE * 8) / c.lwc.timeScale().options().barSpacing);
    for (const fill of this.fills) {
      if (fill.t < first || (c.replay && fill.t >= c.replay.time)) continue;
      const index = c.data.indexAt(fill.t);
      if (index < from - out || index > to + out) continue;
      const bar = c.data.bars[Math.min(index, n - 1)];
      if (!bar) continue;
      const buy = fill.side === 'buy';
      const x = c.time.logicalToX(index);
      const y = c.panes.priceToY(MAIN, buy ? bar.low : bar.high);
      if (x === null || y === null) continue;
      const k = `${index}:${fill.side}`;
      const place = stack.get(k) ?? 0;
      stack.set(k, place + 1);
      const dir = buy ? 1 : -1;
      this.marks.push({ fill, index, x, y: y + dir * (5 + place * HIGH), dir, size: HIGH });
    }
    ({ alone: this.alone, bunches: this.bunches } = bunchStood(this.marks, SIZE * 2 + 2, HIGHEST));
  }

  private itemsOf(c: ChartController, b: readonly Mark[]): BunchItem[] {
    const a = paper.forChart(c);
    return b
      .map(({ fill }) => fill)
      .sort((x, y) => y.t - x.t || y.id - x.id)
      .map((fill) => ({
        sign: fill.side === 'buy' ? '↑' : '↓',
        color: COLOR[fill.side],
        label: fillText(a, fill),
        hint: c.formatTime(fill.t),
        menu: { target: 'execution', chart: c, pane: MAIN, ids: [String(fill.id)], data: { account: a?.id, fill }, title: fillText(a, fill) },
        open: () => showFill(a, fill, (sec) => c.formatTime(sec)),
      }));
  }

  private findBunch(p: PointerInfo): Mark[] | null {
    if (p.area !== 'pane' || p.pane !== MAIN) return null;
    const near = p.touch ? 16 : 10;
    return this.bunches.find((b) => Math.hypot(p.paneX - bunchMiddle(b).x, p.paneY - bunchMiddle(b).y) <= near) ?? null;
  }

  private find(p: PointerInfo): Mark | null {
    if (p.area !== 'pane' || p.pane !== MAIN) return null;
    const near = p.touch ? 14 : 4;
    return (
      [...this.alone].reverse().find((m) => {
        const dy = (p.paneY - m.y) * (m.fill.side === 'buy' ? 1 : -1);
        return Math.abs(p.paneX - m.x) <= SIZE + near && dy >= -near && dy <= SIZE * 2 + near;
      }) ?? null
    );
  }
}
