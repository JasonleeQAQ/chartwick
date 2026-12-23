import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { formatPrice, formatVolume } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { writeText } from '../../ui/clipboard';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { dateText } from '../calendar/week';
import { toCsv, toTabs } from '../paper/csv';
import { plain } from '../strategy/format';
import { atMoney, chains, dayOf, daysTo, greeksHere, nameOf, nearMoney, theirGreeks, totals, type Expiry, type Quote, type Row, type TheirGreeks } from './data';
import type { Greeks, Kind, Side } from './model';
import { look } from './state';
import type { Part } from './part';

/** One option, for its menu */
export interface QuoteArg {
  code: string;
  strike: number;
  kind: Kind;
}
const read = (raw: unknown): Partial<QuoteArg & { side: Side }> => (raw ?? {}) as Partial<QuoteArg & { side: Side }>;

const COLUMNS = ['open', 'volume', 'delta', 'gamma', 'vega', 'theta', 'iv', 'bid', 'ask', 'mark'] as const;
type Column = (typeof COLUMNS)[number];
const NEAR = 12;
const GREEKS = ['delta', 'gamma', 'vega', 'theta', 'rho'] as const;

export const greekText = (k: keyof Greeks, v: number): string => {
  const digits = k === 'delta' ? 3 : k === 'gamma' ? Math.min(8, Math.max(3, 2 - Math.floor(Math.log10(Math.abs(v) || 1)))) : 2;
  return (Object.is(Number(v.toFixed(digits)), -0) ? 0 : v).toFixed(digits).replace('-', '−');
};
export const expiryText = (at: number, now: number): string => dateText(dayOf(at), new Date(now * 1000).getUTCFullYear());

/** Calls at the left and puts at the right of each strike, of one expiry. */
export function createChain(): Part {
  let code = '';
  let chosen: QuoteArg | null = null;
  let theirs: TheirGreeks | 'wait' | 'failed' | null = null;
  let drawn = '';

  const expiries = h('div', { class: 'opt-expiries', role: 'group', 'aria-label': t('opt.expiry') });
  const sums = h('p', { class: 'opt-muted opt-sums' });
  const detail = h('div', { class: 'opt-detail', hidden: true });
  const table = h('div', { class: 'opt-table', tabIndex: 0, role: 'region', 'aria-label': t('opt.chain') });
  const toggle = (id: string, label: string, run: () => void): HTMLButtonElement => h('button', { type: 'button', class: 'mk-pill', data: { act: id }, on: { click: run } }, label);
  const units = (['usd', 'coin'] as const).map((u) => toggle(`units-${u}`, u === 'usd' ? 'USD' : '', () => commands.run('options.units', u)));
  const all = toggle('all', t('opt.all'), () => commands.run('options.all'));
  const sides = (['call', 'put'] as const).map((s) => toggle(`side-${s}`, t(`opt.${s}s`), () => commands.run('options.side', s)));

  const chain = () => chains.get(look.get().coin);
  const expiry = (): Expiry | undefined => {
    const list = chain()?.expiries ?? [];
    // The first that has some days to go: the last hours of one say little.
    return list.find((e) => e.code === code) ?? list.find((e) => daysTo(e.at, chain()?.asOf ?? 0) >= 5) ?? list[0];
  };
  const priceText = (v: number | null, e: Expiry): string => (v === null ? '—' : look.get().units === 'coin' ? v.toFixed(4) : formatPrice(v * e.forward, v * e.forward < 10 ? 2 : v * e.forward < 1000 ? 1 : 0));
  const cell = (c: Column, q: Quote | undefined, g: Greeks | null, e: Expiry): string => {
    if (!q) return '';
    switch (c) {
      case 'open':
      case 'volume':
        return q[c] === 0 ? '—' : formatVolume(q[c]);
      case 'iv':
        return `${q.iv.toFixed(1)}%`;
      case 'bid':
      case 'ask':
      case 'mark':
        return priceText(q[c], e);
      default:
        return g ? greekText(c, g[c]) : '';
    }
  };
  const find = (a: Partial<QuoteArg>): { e: Expiry; row: Row; q: Quote; kind: Kind } | null => {
    const e = chain()?.expiries.find((x) => x.code === a.code);
    const row = e?.rows.find((r) => r.strike === a.strike);
    const q = a.kind && row?.[a.kind];
    return e && row && q && a.kind ? { e, row, q, kind: a.kind } : null;
  };
  const titleOf = (a: QuoteArg): string => {
    const x = find(a);
    return x ? `${look.get().coin} ${expiryText(x.e.at, chain()?.asOf ?? 0)} ${plain(a.strike)} ${t(`opt.${a.kind}`)}` : '';
  };

  const drawDetail = (): void => {
    const x = chosen && find(chosen);
    const r = chain();
    detail.hidden = !x;
    if (!x || !chosen || !r) return detail.replaceChildren();
    const own = greeksHere(x.e, x.row, x.kind, r.asOf);
    const at = chosen;
    const say = (label: string, value: string): HTMLElement => h('span', { class: 'opt-fact' }, h('small', null, label), h('b', null, value));
    const act = (side: Side): HTMLElement => h('button', { type: 'button', class: 'btn sm', data: { act: side === 1 ? 'buy' : 'sell' }, on: { click: () => commands.run('options.take', { ...at, side }) } }, t(side === 1 ? 'opt.take.buy' : 'opt.take.sell'));
    const row = (label: string, of: Greeks | null, source: string): HTMLElement => h('tr', { data: { greeks: source } }, h('th', { scope: 'row' }, label), GREEKS.map((k) => h('td', null, of ? greekText(k, of[k]) : '—')));
    const known = theirs !== null && theirs !== 'wait' && theirs !== 'failed' ? theirs : null;
    detail.replaceChildren(
      h('div', { class: 'opt-head' }, h('h2', null, titleOf(at)), h('span', { class: 'spacer' }), act(1), act(-1), h('button', { type: 'button', class: 'icon-btn sm', tip: t('common.close'), data: { act: 'unpick' }, on: { click: () => commands.run('options.pick') } }, icon('x'))),
      h('div', { class: 'opt-facts' }, say(t('opt.col.mark'), priceText(x.q.mark, x.e)), say(t('opt.col.bid'), priceText(x.q.bid, x.e)), say(t('opt.col.ask'), priceText(x.q.ask, x.e)), say(t('opt.col.last'), priceText(x.q.last, x.e)), say(t('opt.col.iv'), `${x.q.iv.toFixed(2)}%`), say(t('opt.col.open'), plain(x.q.open)), say(t('opt.col.volume'), plain(x.q.volume)), say(t('opt.forward'), formatPrice(x.e.forward, 2))),
      h(
        'div',
        { class: 'opt-greeks' },
        h('table', null, h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('opt.greeks')), GREEKS.map((k) => h('th', { scope: 'col', tip: t(`opt.about.${k}`) }, t(`opt.col.${k}`))))), h('tbody', null, row(t('opt.greeks.own'), own, 'own'), row(t('opt.greeks.theirs'), known, 'theirs'))),
      ),
      h('p', { class: 'opt-muted' }, theirs === 'failed' ? t('opt.greeks.failed') : theirs === 'wait' ? t('opt.loading') : t('opt.greeks.note')),
    );
  };

  const draw = (): void => {
    const r = chain();
    const e = expiry();
    const { units: unit, all: every, side, coin } = look.get();
    press(units[0], unit === 'usd');
    press(units[1], unit === 'coin');
    setText(units[1], coin);
    press(all, every);
    press(sides[0], side === 'call');
    press(sides[1], side === 'put');
    if (!r || !e) {
      expiries.replaceChildren();
      setText(sums, '');
      return table.replaceChildren();
    }
    expiries.replaceChildren(
      ...r.expiries.map((x) => {
        const b = h('button', { type: 'button', class: 'mk-pill', data: { expiry: x.code }, tip: new Date(x.at * 1000).toLocaleString(getLang() === 'zh' ? 'zh-CN' : 'en-US'), on: { click: () => commands.run('options.expiry', x.code) } }, expiryText(x.at, r.asOf), h('small', null, t('opt.days', { n: Math.round(daysTo(x.at, r.asOf)) })));
        press(b, x === e);
        return b;
      }),
    );
    const sum = totals([e]);
    const iv = atMoney(e);
    setText(sums, t('opt.sums', { forward: formatPrice(e.forward, 0), iv: iv === null ? '—' : `${iv.toFixed(1)}%`, calls: formatVolume(sum.calls), puts: formatVolume(sum.puts), ratio: sum.calls > 0 ? (sum.puts / sum.calls).toFixed(2) : '—', coin }));

    const rows = every ? e.rows : nearMoney(e, NEAR);
    const mirrored = [...COLUMNS].reverse();
    const head = (list: readonly Column[], kind: Kind): HTMLElement[] => list.map((c) => h('th', { scope: 'col', class: `of-${kind}`, tip: t(`opt.about.${c}`) }, t(`opt.col.${c}`)));
    let below = false;
    const lines = rows.map((row) => {
      const cells = (list: readonly Column[], kind: Kind): HTMLElement[] => {
        const g = greeksHere(e, row, kind, r.asOf);
        const inside = kind === 'call' ? row.strike < e.forward : row.strike > e.forward;
        const on = chosen?.code === e.code && chosen.strike === row.strike && chosen.kind === kind;
        return list.map((c) => h('td', { class: `of-${kind}${inside ? ' in' : ''}${on ? ' on' : ''}`, data: { kind, col: c } }, cell(c, row[kind], g, e)));
      };
      const first = !below && row.strike >= e.forward;
      below ||= first;
      const strike = h('th', { scope: 'row' }, plain(row.strike));
      return h('tr', { class: first ? 'opt-price' : '', data: { strike: String(row.strike) } }, cells(COLUMNS, 'call'), strike, cells(mirrored, 'put'));
    });
    const key = [coin, e.code, every].join();
    const [x, y] = [table.scrollLeft, table.scrollTop];
    table.dataset.side = side;
    table.replaceChildren(
      h('table', null, h('thead', null, h('tr', null, h('th', { class: 'of-call', colSpan: COLUMNS.length }, t('opt.calls')), h('th', null, ''), h('th', { class: 'of-put', colSpan: COLUMNS.length }, t('opt.puts'))), h('tr', null, head(COLUMNS, 'call'), h('th', { scope: 'col' }, t('opt.strike')), head(mirrored, 'put'))), h('tbody', null, lines)),
    );
    if (key === drawn) table.scrollTo(x, y);
    else {
      // The strikes near the price in the middle, whatever does not fit at the edges.
      table.scrollLeft = (table.scrollWidth - table.clientWidth) / 2;
      const at = table.querySelector<HTMLElement>('.opt-price');
      if (at) table.scrollTop = at.offsetTop - table.clientHeight / 2;
    }
    drawn = key;
    drawDetail();
  };

  const argAt = (target: EventTarget | null): QuoteArg | null => {
    const td = target instanceof Element ? target.closest<HTMLElement>('td[data-kind]') : null;
    const strike = Number(td?.closest('tr')?.dataset.strike);
    const e = expiry();
    if (!td || !e || !Number.isFinite(strike)) return null;
    const a = { code: e.code, strike, kind: td.dataset.kind as Kind };
    return find(a) ? a : null;
  };
  table.addEventListener('click', (ev) => {
    const a = argAt(ev.target);
    if (a) void commands.run('options.pick', a);
  });
  menuTarget(table, (p) => {
    const a = argAt(p.el);
    return a ? { target: 'options.quote', data: a, title: titleOf(a) } : { target: 'options.chart', data: { which: 'chain' }, title: t('opt.chain') };
  });

  const askTheirs = (a: QuoteArg): void => {
    const x = find(a);
    if (!x) return;
    theirs = 'wait';
    const still = (): boolean => chosen === a;
    theirGreeks(nameOf(look.get().coin, x.e, a.strike, a.kind)).then(
      (g) => {
        if (!still()) return;
        theirs = g;
        drawDetail();
      },
      () => {
        if (!still()) return;
        theirs = 'failed';
        drawDetail();
      },
    );
  };

  const values = (): { name: string; head: string[]; rows: string[][] } => {
    const e = expiry();
    const r = chain();
    const columns = [...COLUMNS, 'last'] as const;
    if (!e || !r) return { name: '', head: [], rows: [] };
    return {
      name: `options-${r.coin}-${dayOf(e.at)}`,
      head: [t('opt.strike'), t('opt.type'), ...columns.map((c) => (c === 'bid' || c === 'ask' || c === 'mark' || c === 'last' ? `${t(`opt.col.${c}`)} (${r.coin})` : t(`opt.col.${c}`)))],
      rows: e.rows.flatMap((row) =>
        (['call', 'put'] as const).flatMap((kind) => {
          const q = row[kind];
          const g = greeksHere(e, row, kind, r.asOf);
          if (!q || !g) return [];
          return [[String(row.strike), t(`opt.${kind}`), ...columns.map((c) => (c in g ? String(Number(g[c as keyof Greeks].toPrecision(6))) : String(q[c as keyof Quote] ?? '')))]];
        }),
      ),
    };
  };

  const hidden = { category: 'view', hidden: true } as const;
  const list: Command[] = [
    { ...hidden, id: 'options.expiry', title: 'opt.expiry', checked: (raw) => expiry()?.code === raw, run: (raw) => {
      code = String(raw);
      chosen = null;
      draw();
    } },
    { ...hidden, id: 'options.units', title: 'opt.units', checked: (raw) => look.get().units === raw, run: (raw) => look.set({ units: raw === 'coin' ? 'coin' : 'usd' }) },
    { ...hidden, id: 'options.all', title: 'opt.all', checked: () => look.get().all, run: () => look.set({ all: !look.get().all }) },
    { ...hidden, id: 'options.side', title: 'opt.side', checked: (raw) => look.get().side === raw, run: (raw) => look.set({ side: raw === 'put' ? 'put' : 'call' }) },
    { ...hidden, id: 'options.pick', title: 'opt.pick', icon: 'info', run: (raw) => {
      const a = read(raw);
      chosen = find(a) ? (a as QuoteArg) : null;
      theirs = null;
      if (chosen) askTheirs(chosen);
      draw();
      if (chosen) detail.scrollIntoView({ block: 'nearest' });
    } },
    { ...hidden, id: 'options.copyQuote', title: 'opt.copyQuote', icon: 'copy', run: async (raw) => {
      const x = find(read(raw));
      if (!x) return;
      const g = greeksHere(x.e, x.row, x.kind, chain()?.asOf ?? 0);
      await writeText([titleOf(read(raw) as QuoteArg), ...COLUMNS.map((c) => `${t(`opt.col.${c}`)}: ${cell(c, x.q, g, x.e)}`)].join('\n'));
      toast({ title: t('opt.copied'), timeout: 2000 });
    } },
  ];
  const off = [
    commands.register(list),
    contextMenus.register('options.quote', (x) => {
      const a = x.data as QuoteArg;
      return [
        { id: 'trade', order: 10, items: [{ command: 'options.take', arg: { ...a, side: 1 }, label: 'opt.take.buy', icon: 'plus' }, { command: 'options.take', arg: { ...a, side: -1 }, label: 'opt.take.sell', icon: 'minus' }, { command: 'options.pick', arg: a }] },
        { id: 'look', order: 30, items: [
          { command: 'options.all' },
          { label: 'opt.units', icon: 'swap', submenu: [{ command: 'options.units', arg: 'usd', label: 'USD' }, { command: 'options.units', arg: 'coin', label: look.get().coin }] },
          { label: 'opt.expiry', icon: 'calendar', submenu: (chain()?.expiries ?? []).map((e) => ({ command: 'options.expiry', arg: e.code, label: expiryText(e.at, chain()?.asOf ?? 0) })) },
        ] },
        { id: 'edit', order: 50, items: [{ command: 'options.copyQuote', arg: a }, { command: 'options.copy', arg: { which: 'chain' } }] },
        { id: 'file', order: 80, items: [{ command: 'options.export', arg: { which: 'chain' } }, { command: 'markets.refresh' }] },
      ];
    }),
  ];

  return {
    el: h('div', { class: 'opt-part', data: { part: 'chain' } }, h('div', { class: 'opt-bar' }, expiries), h('div', { class: 'opt-bar' }, h('div', { class: 'opt-sides' }, sides), all, h('div', { class: 'opt-units' }, units), sums), detail, table, h('p', { class: 'opt-muted' }, t('opt.chain.note'))),
    draw,
    copy: () => {
      const v = values();
      return [v.head, ...v.rows].map(toTabs).join('\n');
    },
    export: () => {
      const v = values();
      saveFile(`${v.name}.csv`, new Blob([toCsv(v.head, v.rows)], { type: 'text/csv;charset=utf-8' }));
    },
    has: () => expiry() !== undefined,
    destroy: () => off.forEach((f) => f()),
  };
}

export const press = (b: HTMLElement, on: boolean): void => {
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
};
