import { t } from '../../core/i18n';
import { monthText } from '../calendar/week';
import { niceTicks, plain } from '../strategy/format';
import type { PlotData, PlotSeries, TipRow } from '../strategy/plot';
import { wrapped } from '../../ui/wrapped';
import { axisText, growthText, lookOf, nameOf, titleOf, valueText } from './look';
import { logTicks, MONTH, panesOf, scaled, type Line } from './model';
import type { GraphView } from './state';
import { whenText } from './table';

/** More would be taller than the picture. */
const MOST_ROWS = 14;

export interface Drawn {
  data: PlotData;
  panes: number;
  /** Lines of which something could not be drawn on this scale */
  bad: Line[];
}

/** What the plot draws: the lines from `begin` to now, a position for each month. */
export function pictureOf(v: GraphView, lines: readonly Line[], begin: number, now: number): Drawn {
  const all = lines.map((l) => scaled(l, begin, v.scale));
  const seen = all.filter((l) => l.y.some((y) => y !== null));
  const end = Math.max(now, ...seen.map((l) => l.points[l.points.length - 1].at));
  const n = Math.max(2, Math.ceil((end - begin) / MONTH) + 1);
  const measured = v.scale === 'percent' || v.scale === 'indexed';
  const panes = panesOf(seen, v);
  const position = (at: number): number => (at - begin) / MONTH;

  const series = (l: (typeof seen)[number]): PlotSeries => {
    // A value between two that are missing would not be seen without a dot.
    const lonely = l.y.some((y, i) => y !== null && (l.y[i - 1] ?? null) === null && (l.y[i + 1] ?? null) === null);
    return { label: titleOf(l), kind: 'line', ...lookOf(v, l), x: l.points.map((p) => position(p.at)), y: l.y, dots: l.reported && (lonely || (l.points.length <= 24 && seen.length <= 12)) };
  };
  const heading = (list: readonly Line[]): string => {
    if (measured) return [v.apart ? nameOf(list[0].figure) : '', t(`gr.scale.${v.scale}`)].filter(Boolean).join(' · ');
    const names = [...new Set(list.map((l) => nameOf(l.figure)))];
    const unit = list[0].kind === 'money' || list[0].kind === 'share' ? list[0].currency : '';
    return [names.length > 3 ? `${names.slice(0, 3).join(', ')} …` : names.join(', '), unit].filter(Boolean).join(' · ');
  };
  const tip = (i: number): { title: string; rows: TipRow[] } => {
    const rows = seen.flatMap((l): TipRow[] => {
      // The newest value that was there by the end of this month; one from long before is none of now.
      let k = -1;
      l.points.forEach((p, m) => {
        if (position(p.at) <= i + 0.5) k = m;
      });
      const p = l.points[k];
      if (!p || p.value === null || position(p.at) < i - (l.reported ? 12.5 : 1)) return [];
      const y = l.y[k];
      const drawn = measured && y !== null ? ` · ${v.scale === 'percent' ? growthText(y) : plain(Number(y.toFixed(1)))}` : '';
      return [{ label: `${titleOf(l)} · ${whenText(l, p.day)}`, value: `${valueText(l, p.value)}${drawn}`, color: lookOf(v, l).color }];
    });
    const more = rows.length - MOST_ROWS;
    return { title: monthText(monthAt(begin, i)), rows: more > 0 ? [...rows.slice(0, MOST_ROWS), { label: t('gr.more', { n: more }), value: '' }] : rows };
  };
  return {
    bad: all.filter((l) => l.bad),
    panes: panes.length,
    data: {
      n: seen.length ? n : 0,
      panes: panes.map(({ lines: list }) => {
        const text = (y: number): string => (v.scale === 'percent' ? `${plain(y)}%` : v.scale === 'indexed' ? plain(y) : axisText(list[0].kind, v.scale === 'log' ? Number((10 ** y).toPrecision(3)) : y));
        return { share: 1, title: heading(list), format: text, ticks: v.scale === 'log' ? logTicks : niceTicks, series: list.map(series), ...(measured ? { level: v.scale === 'percent' ? 0 : 100 } : {}) };
      }),
      label: (i) => (n > 40 ? monthAt(begin, i).slice(0, 4) : monthText(monthAt(begin, i))),
      tip,
    },
  };
}

const monthAt = (begin: number, i: number): string => new Date(begin + i * MONTH).toISOString().slice(0, 7);

/** The picture with a heading and the names of the lines below it, to be read without the page */
export function captioned(plot: HTMLCanvasElement, o: { title: string; note: string; words?: string; items: Array<{ text: string; color: string; dash: readonly number[] }>; css: CSSStyleDeclaration }): HTMLCanvasElement {
  const dpr = window.devicePixelRatio || 1;
  const w = plot.width / dpr;
  const ink = (name: string): string => o.css.getPropertyValue(name).trim() || name;
  const font = `12px ${o.css.fontFamily}`;
  const out = document.createElement('canvas');
  const g = out.getContext('2d') as CanvasRenderingContext2D;
  g.font = font;
  // First where each name goes, then how tall it gets
  let [x, line] = [12, 0];
  const places = o.items.map((it) => {
    const wide = 34 + g.measureText(it.text).width + 16;
    if (x > 12 && x + wide > w) [x, line] = [12, line + 1];
    const place = { x, line };
    x += wide;
    return place;
  });
  const top = 34;
  const below = top + plot.height / dpr + 8;
  const words = o.words ? wrapped(g, o.words, w - 24) : [];
  out.width = plot.width;
  out.height = Math.round((below + (line + 1) * 20 + 26 + words.length * 18) * dpr);
  g.scale(dpr, dpr);
  g.fillStyle = ink('--panel');
  g.fillRect(0, 0, w, out.height / dpr);
  g.textBaseline = 'middle';
  g.fillStyle = ink('--text-strong');
  g.font = `600 14px ${o.css.fontFamily}`;
  g.fillText(o.title, 12, 18);
  g.drawImage(plot, 0, top, w, plot.height / dpr);
  g.font = font;
  o.items.forEach((it, i) => {
    const y = below + places[i].line * 20 + 10;
    g.strokeStyle = ink(it.color);
    g.lineWidth = 2.5;
    g.setLineDash([...it.dash]);
    g.beginPath();
    g.moveTo(places[i].x, y);
    g.lineTo(places[i].x + 28, y);
    g.stroke();
    g.fillStyle = ink('--text');
    g.fillText(it.text, places[i].x + 34, y);
  });
  g.setLineDash([]);
  g.fillStyle = ink('--text-muted');
  [o.note, ...words].forEach((text, i) => g.fillText(text, 12, below + (line + 1) * 20 + 12 + i * 18));
  return out;
}
