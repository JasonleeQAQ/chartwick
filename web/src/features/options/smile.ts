import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { formatPrice } from '../../core/format';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { toCsv, toTabs } from '../paper/csv';
import { plain } from '../strategy/format';
import { createPlot, legendOf } from '../strategy/plot';
import { expiryText, press } from './chain';
import { atMoney, chains, dayOf, ivAt, nearest, type Expiry } from './data';
import { look } from './state';
import type { Part } from './part';

const COLOURS = ['--opt-1', '--opt-2', '--opt-3', '--opt-4'] as const;
const STEPS = 240;
/** Of an axis: 52%, and 52.15% where its lines are that close */
const percent = (v: number): string => `${Number(v.toFixed(2))}%`;

/** Those shown before anything is chosen: about a week, a month, a quarter and half a year away */
export function usual(list: readonly Expiry[], now: number): string[] {
  const out: string[] = [];
  for (const days of [7, 30, 90, 180]) {
    const best = nearest(list, now, days);
    if (best && !out.includes(best.code)) out.push(best.code);
  }
  return out;
}

/** The volatility by strike of up to four expiries, and that at the price by expiry. */
export function createSmile(): Part {
  let picked: string[] | null = null;
  const pills = h('div', { class: 'opt-expiries', role: 'group', 'aria-label': t('opt.expiry') });
  const legend = h('div');
  const curve = createPlot({ label: t('opt.smile') });
  const term = createPlot({ label: t('opt.term') });
  const reading = h('span', { class: 'opt-muted' });

  const chain = () => chains.get(look.get().coin);
  const shown = (): Array<{ e: Expiry; color: string }> => {
    const r = chain();
    if (!r) return [];
    const codes = picked?.filter((c) => r.expiries.some((e) => e.code === c)) ?? usual(r.expiries, r.asOf);
    // A colour stays with its expiry when another one is taken away.
    return r.expiries.flatMap((e) => (codes.includes(e.code) ? [{ e, color: COLOURS[codes.indexOf(e.code)] }] : []));
  };
  const points = (e: Expiry): Array<{ k: number; iv: number }> =>
    e.rows.flatMap((row) => {
      const iv = ivAt(row, e.forward);
      return iv === null ? [] : [{ k: row.strike, iv }];
    });

  const draw = (): void => {
    const r = chain();
    const list = shown();
    pills.replaceChildren(
      ...(r?.expiries ?? []).map((x) => {
        const on = list.some((s) => s.e === x);
        const b = h('button', { type: 'button', class: 'mk-pill', data: { expiry: x.code }, on: { click: () => commands.run('options.curve', x.code) } }, expiryText(x.at, r?.asOf ?? 0));
        press(b, on);
        return b;
      }),
    );
    const now = r?.asOf ?? 0;
    legend.replaceChildren(legendOf(list.map((s) => ({ label: expiryText(s.e.at, now), color: s.color }))));
    const curves = list.map((s) => ({ ...s, points: points(s.e) }));
    // Strikes from half to twice the price: beyond them nobody trades and one far option would flatten the rest.
    const [least, most] = [(r?.index ?? 0) / 2, (r?.index ?? 0) * 2];
    const strikes = curves.flatMap((c) => c.points.map((p) => p.k)).filter((k) => k >= least && k <= most);
    const [lo, hi] = strikes.length ? [Math.min(...strikes), Math.max(...strikes)] : [0, 1];
    const priceAt = (i: number): number => lo + ((hi - lo) * i) / STEPS;
    const inside = curves.map((c) => ({ ...c, points: c.points.filter((p) => p.k >= lo && p.k <= hi) }));
    curve.set({
      n: strikes.length > 1 ? STEPS + 1 : 0,
      panes: [{ share: 1, format: percent, series: inside.map((c) => ({ label: expiryText(c.e.at, now), color: c.color, kind: 'line', x: c.points.map((p) => ((p.k - lo) / (hi - lo)) * STEPS), y: c.points.map((p) => p.iv) })) }],
      marks: r ? [{ x: Math.max(0, Math.min(STEPS, ((r.index - lo) / (hi - lo)) * STEPS)), label: `${r.coin} ${formatPrice(r.index, 0)}` }] : [],
      label: (i) => formatPrice(Number(priceAt(i).toPrecision(3)), 0),
      tip: (i) => ({
        title: t('opt.near', { price: formatPrice(priceAt(i), 0) }),
        rows: inside.flatMap((c) => {
          if (c.points.length === 0) return [];
          const p = c.points.reduce((a, b) => (Math.abs(b.k - priceAt(i)) < Math.abs(a.k - priceAt(i)) ? b : a));
          return [{ label: `${expiryText(c.e.at, now)} · ${plain(p.k)}`, value: `${p.iv.toFixed(1)}%`, color: c.color }];
        }),
      }),
    });
    const terms = (r?.expiries ?? []).flatMap((e) => {
      const iv = atMoney(e);
      return iv === null ? [] : [{ e, iv }];
    });
    term.set({
      n: terms.length,
      categories: true,
      panes: [{ share: 1, format: percent, series: [{ label: t('opt.term'), color: COLOURS[0], kind: 'line', dots: true, y: terms.map((x) => x.iv) }] }],
      label: (i) => expiryText(terms[i].e.at, now),
      tip: (i) => ({ title: expiryText(terms[i].e.at, now), rows: [{ label: t('opt.term'), value: `${terms[i].iv.toFixed(1)}%`, color: COLOURS[0] }, { label: t('opt.forward'), value: formatPrice(terms[i].e.forward, 0) }] }),
    });
    setText(reading, picked && list.length >= COLOURS.length ? t('opt.four') : '');
  };

  const values = (which: string): { name: string; head: string[]; rows: string[][] } => {
    const r = chain();
    if (!r) return { name: '', head: [], rows: [] };
    if (which === 'term') return { name: `volatility-term-${r.coin}`, head: [t('opt.expiry'), t('opt.term'), t('opt.forward')], rows: r.expiries.map((e) => [dayOf(e.at), atMoney(e)?.toFixed(2) ?? '', String(e.forward)]) };
    const list = shown().map((s) => ({ day: dayOf(s.e.at), by: new Map(points(s.e).map((p) => [p.k, p.iv])) }));
    const strikes = [...new Set(list.flatMap((c) => [...c.by.keys()]))].sort((a, b) => a - b);
    return { name: `volatility-${r.coin}`, head: [t('opt.strike'), ...list.map((c) => c.day)], rows: strikes.map((k) => [String(k), ...list.map((c) => String(c.by.get(k) ?? ''))]) };
  };

  const box = (which: 'smile' | 'term', plot: HTMLElement, ...head: Array<HTMLElement | null>): HTMLElement => {
    const el = h('section', { class: 'opt-box', data: { chart: which }, 'aria-label': t(`opt.${which}`) }, h('div', { class: 'opt-head' }, h('h2', null, t(`opt.${which}`)), head), plot);
    menuTarget(el, () => ({ target: 'options.chart', data: { which }, title: t(`opt.${which}`) }));
    return el;
  };
  const list: Command[] = [
    { id: 'options.curve', title: 'opt.curve', category: 'view', hidden: true, checked: (raw) => shown().some((s) => s.e.code === raw), run: (raw) => {
      const code = String(raw);
      const now = shown().map((s) => s.e.code);
      picked = now.includes(code) ? now.filter((c) => c !== code) : [...now, code].slice(-COLOURS.length);
      draw();
    } },
    { id: 'options.curveUsual', title: 'opt.curve.usual', category: 'view', hidden: true, icon: 'undo', when: () => picked !== null, run: () => {
      picked = null;
      draw();
    } },
  ];
  const off = [
    commands.register(list),
    contextMenus.register('options.chart', (x) => {
      if ((x.data as { which?: string }).which !== 'smile') return [];
      return [{ id: 'look', order: 20, items: [{ label: 'opt.expiry', icon: 'calendar', submenu: (chain()?.expiries ?? []).map((e) => ({ command: 'options.curve', arg: e.code, label: expiryText(e.at, chain()?.asOf ?? 0), keepOpen: true })) }, { command: 'options.curveUsual' }] }];
    }),
  ];

  return {
    el: h('div', { class: 'opt-part', data: { part: 'smile' } }, h('div', { class: 'opt-bar' }, pills, reading), box('smile', curve.el, legend), box('term', term.el), h('p', { class: 'opt-muted' }, t('opt.smile.note'))),
    draw,
    copy: (which) => {
      const v = values(which);
      return [v.head, ...v.rows].map(toTabs).join('\n');
    },
    export: (which) => {
      const v = values(which);
      saveFile(`${v.name}.csv`, new Blob([toCsv(v.head, v.rows)], { type: 'text/csv;charset=utf-8' }));
    },
    picture: (which) => ({ name: `volatility-${which}-${look.get().coin}`, canvas: (which === 'term' ? term : curve).image() }),
    has: () => chain() !== null && (chain()?.expiries.length ?? 0) > 0,
    destroy: () => {
      off.forEach((f) => f());
      curve.destroy();
      term.destroy();
    },
  };
}
