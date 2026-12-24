import { charts } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { dateText } from '../calendar/week';
import { toCsv, toTabs } from '../paper/csv';
import { money, tone } from '../strategy/format';
import { createPlot, legendOf } from '../strategy/plot';
import { basisOf, endOf, firstExpiry, priced, strikesOf, volHint, worldOf, type Basis } from './basis';
import { expiryText, greekText } from './chain';
import { chains } from './data';
import { isTyped, keepTyped, legRow, type LegRow } from './legs';
import { chanceOf, MOST_LEGS, outcome, planned, PLANS, position, stepOf, type Leg, type PlanId, type Position, type World } from './model';
import type { Part } from './part';
import { emptyDraft, look } from './state';

const STEPS = 240;
const DAY = 86_400_000;
const GREEKS = ['delta', 'gamma', 'vega', 'theta', 'rho'] as const;
const MOVES = [-30, -20, -10, -5, 0, 5, 10, 20, 30] as const;

interface Scene {
  b: Basis;
  w: World;
  legs: Leg[];
  p: Position;
}

/** What a few legs win and lose: nothing is ordered, and what no exchange quotes is marked as an estimate. */
export function createPayoff(): Part {
  let basis: Basis | null = null;
  let failed = '';
  let asked = '';
  /** Of the time to the first expiry: 0 is today */
  let part = 0;
  /** Points added to all volatilities */
  let more = 0;
  let rows: LegRow[] = [];

  const draft = () => look.get().draft;
  const pick = h('button', { type: 'button', class: 'mk-pill', data: { act: 'symbol' }, tip: t('opt.symbol'), on: { click: () => commands.run('options.symbol') } }, icon('search'), h('b'));
  const price = h('span', { class: 'opt-now' });
  const trouble = h('p', { class: 'opt-trouble', role: 'alert', hidden: true });
  const plans = h('div', { class: 'opt-expiries', role: 'group', 'aria-label': t('opt.plans') }, PLANS.map((id) => h('button', { type: 'button', class: 'mk-pill', data: { plan: id }, tip: t(`opt.plan.${id}.tip`), on: { click: () => commands.run('options.plan', id) } }, t(`opt.plan.${id}`))));

  const setting = (id: 'vol' | 'rate' | 'paid' | 'size') => {
    const input = h('input', { type: 'text', inputMode: 'decimal', class: 'field short', 'aria-label': t(`opt.set.${id}`), data: { set: id }, on: { change: () => {
      const text = input.value.trim().replace('%', '');
      const v = Number(text);
      const good = text !== '' && Number.isFinite(v) && v >= 0 && v <= (id === 'size' ? 1e6 : 1000);
      const none = id === 'paid' || id === 'size' ? 0 : null;
      if (text === '' || good) look.draft({ [id]: text === '' || (id === 'vol' && v === 0) ? none : v });
      draw();
    } } });
    keepTyped(input);
    const note = h('small', { class: 'opt-muted' });
    return { input, note, el: h('label', { class: 'opt-setting', tip: t(`opt.set.${id}.tip`) }, h('span', null, t(`opt.set.${id}`)), input, note) };
  };
  const [vol, rate, paid, size] = (['vol', 'rate', 'paid', 'size'] as const).map(setting);

  // On a phone they are one line, so that the picture is in sight.
  const settings = h('div', { class: 'opt-settings' }, vol.el, rate.el, paid.el, size.el);
  const fold = h('button', { type: 'button', class: 'opt-fold', 'aria-expanded': 'false', data: { act: 'settings' }, on: { click: () => fold.setAttribute('aria-expanded', String(settings.classList.toggle('open'))) } }, h('span'), icon('chevron-down'));

  const warn = h('p', { class: 'opt-warn', role: 'note', hidden: true }, h('b', null, t('opt.from.estimate')), ' ', t('opt.flat'));
  const heads = h('div', { class: 'opt-leg opt-leg-head', 'aria-hidden': 'true' }, ['side', 'count', 'type', 'strike', 'expiry', 'premium'].map((k) => h('span', null, t(k === 'type' ? 'opt.type' : k === 'strike' ? 'opt.strike' : k === 'expiry' ? 'opt.expiry' : `opt.leg.${k}`))));
  const lines = h('div', { class: 'opt-legs' });
  const add = (['call', 'put', 'asset'] as const).map((k) => h('button', { type: 'button', class: 'btn sm', data: { add: k }, on: { click: () => commands.run('options.leg.add', k) } }, icon('plus'), t(`opt.${k}`)));
  const show = h('button', { type: 'button', class: 'btn sm', data: { act: 'chart' }, tip: t('opt.chart.tip'), on: { click: () => commands.run('options.chart') } }, icon('draw-option'), t('dr.opt.show'));
  const clear = h('button', { type: 'button', class: 'btn sm', data: { act: 'clear' }, on: { click: () => commands.run('options.leg.clear') } }, t('opt.legs.clear'));
  const facts = h('div', { class: 'opt-tiles' });
  const greeks = h('div', { class: 'opt-greeks' });
  const legend = h('div');
  const plot = createPlot({ label: t('opt.payoff') });
  const slide = (id: string, min: number, max: number, set: (v: number) => void) => {
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: '1', value: '0', 'aria-label': t(`opt.slide.${id}`), data: { slide: id }, on: { input: () => {
      set(Number(input.value));
      results();
    } } });
    const text = h('b');
    return { input, text, el: h('label', { class: 'opt-slide' }, h('span', null, t(`opt.slide.${id}`)), input, text) };
  };
  const time = slide('time', 0, 100, (v) => (part = v / 100));
  const shift = slide('vol', -50, 100, (v) => (more = v / 100));
  const table = h('div', { class: 'opt-table opt-moves', tabIndex: 0, role: 'region', 'aria-label': t('opt.moves') });
  const chart = h('section', { class: 'opt-box', data: { chart: 'payoff' }, 'aria-label': t('opt.payoff') }, h('div', { class: 'opt-head' }, h('h2', null, t('opt.payoff')), legend), plot.el, h('div', { class: 'opt-slides' }, time.el, shift.el));
  menuTarget(chart, (p) => (p.el instanceof HTMLInputElement ? 'none' : { target: 'options.chart', data: { which: 'payoff' }, title: t('opt.payoff') }));
  const result = h('div', { class: 'opt-result' }, facts, chart, greeks, h('h2', { class: 'opt-title' }, t('opt.moves')), table);
  const empty = h('p', { class: 'opt-empty' }, t('opt.legs.none'));

  const scene = (): Scene | null => {
    const d = draft();
    if (!basis || basis.symbol !== d.symbol) return null;
    const w = worldOf(basis, d, Date.now());
    if (!(w.spot > 0)) return null;
    const legs = priced(basis, d.legs, w);
    return { b: basis, w, legs, p: position(legs, w) };
  };
  const keep = (legs: Leg[]): void => look.draft({ legs: legs.slice(0, MOST_LEGS) });

  const fresh = (kind: Leg['kind'], s: Scene): Leg => {
    if (kind === 'asset') return { kind, side: 1, count: 1, strike: 0, expiry: '', premium: s.w.spot, from: 'quote' };
    const expiry = draft().legs.find((l) => l.expiry)?.expiry ?? firstExpiry(s.b, s.w.now);
    const step = stepOf(s.w.spot);
    const wish = Math.round(s.w.spot / step) * step;
    const strike = strikesOf(s.b)(expiry).reduce((a, k) => (Math.abs(k - wish) < Math.abs(a - wish) || a === 0 ? k : a), 0) || Number(wish.toPrecision(10));
    return { kind, side: 1, count: 1, strike, expiry, premium: 0, from: 'estimate' };
  };
  const change = (i: number, patch: Partial<Leg>): void => {
    const s = scene();
    const legs = [...draft().legs];
    const old = legs[i];
    if (!old || !s) return;
    let next = { ...old, ...patch };
    if (patch.kind && patch.kind !== old.kind) next = patch.kind === 'asset' || old.kind === 'asset' ? { ...fresh(patch.kind, s), side: old.side, count: old.count } : { ...next, from: 'estimate' };
    legs[i] = next;
    keep(legs);
  };

  const ask = (): void => {
    const { symbol } = draft();
    if (!symbol) return;
    asked = symbol;
    failed = '';
    basisOf(symbol).then(
      (b) => {
        if (asked !== symbol || draft().symbol !== symbol) return;
        basis = b;
        draw();
      },
      (err: Error) => {
        if (asked !== symbol) return;
        failed = t('opt.symbol.failed', { symbol: shortSymbol(symbol), error: err.message });
        draw();
      },
    );
  };

  const range = (s: Scene): [number, number] => {
    const { spot } = s.w;
    const years = Math.max(1 / 365, (s.p.end - s.w.now) / (365 * DAY));
    const far = Math.max(0.1, 2.5 * Math.max(0.1, s.w.vol) * Math.sqrt(years), ...s.legs.filter((l) => l.kind !== 'asset').map((l) => 1.35 * Math.abs(l.strike / spot - 1)));
    return [spot * Math.max(0, 1 - Math.min(0.98, far)), spot * (1 + Math.min(4, far))];
  };
  const chosenTime = (s: Scene): number => s.w.now + part * (s.p.end - s.w.now);
  const guessed = (s: Scene): boolean => s.legs.some((l) => l.from === 'estimate');
  const curves = (s: Scene): { xs: number[]; end: number[]; then: number[] } => {
    const [lo, hi] = range(s);
    const xs = Array.from({ length: STEPS + 1 }, (_, i) => lo + ((hi - lo) * i) / STEPS);
    const at = chosenTime(s);
    return { xs, end: xs.map((x) => s.p.at(x, s.p.end)), then: xs.map((x) => s.p.at(x, at, more)) };
  };
  const dayText = (ms: number): string => dateText(new Date(ms).toISOString().slice(0, 10), new Date().getFullYear());

  /** All that follows from the legs, the two sliders and the prices */
  const results = (): void => {
    const s = scene();
    result.hidden = !s || s.legs.length === 0;
    if (!s || s.legs.length === 0) return;
    const { b, w, p, legs } = s;
    const unit = b.info.currency ?? '';
    const o = outcome(legs, p, w);
    const chance = chanceOf(p, o, w);
    const digits = w.spot < 10 ? 3 : w.spot < 5000 ? 2 : 0;
    const est = (): HTMLElement | null => (guessed(s) ? h('small', { class: 'opt-from', data: { from: 'estimate' } }, t('opt.from.estimate')) : null);
    const later = legs.some((l) => l.kind !== 'asset' && w.endOf(l.expiry) > p.end);
    const tile = (id: string, value: string, cls = '', note: string = '', guess = est()): HTMLElement => h('div', { class: 'opt-tile', data: { fact: id } }, h('span', null, t(`opt.fact.${id}`)), h('b', { class: cls }, value), note ? h('small', { class: 'opt-muted' }, note) : null, guess);
    const share = (v: number): string => (p.cost > 0 ? t('opt.ofCost', { n: `${v < 0 ? '−' : ''}${Math.abs(Math.round((100 * v) / p.cost))}%` }) : '');
    facts.replaceChildren(
      tile('most', o.most === null ? t('opt.unlimited') : `${money(o.most, true)} ${unit}`, 'up', o.most === null ? '' : share(o.most)),
      tile('least', o.least === null ? t('opt.unlimited') : `${money(o.least, true)} ${unit}`, 'down', o.least === null ? '' : share(o.least)),
      tile('even', o.even.length ? o.even.map((x) => formatPrice(x, digits)).join(' · ') : '—', '', o.even.length ? o.even.map((x) => `${money(100 * (x / w.spot - 1), true)}%`).join(' · ') : ''),
      ...(chance === null ? [] : [tile('chance', `${Math.round(chance * 100)}%`, '', t('opt.chance.how', { vol: `${Number((w.vol * 100).toFixed(1))}%` }), h('small', { class: 'opt-from', data: { from: 'estimate' } }, t('opt.from.estimate')))]),
      tile(p.cost >= 0 ? 'cost' : 'credit', `${money(Math.abs(p.cost))} ${unit}`),
    );

    const at = chosenTime(s);
    const thenName = part === 0 ? t('opt.today') : dayText(at);
    const endName = t('opt.at.end', { date: dayText(p.end) });
    legend.replaceChildren(legendOf([{ label: endName, color: '--opt-1' }, { label: `${thenName}${more ? ` · ${t('opt.vol.by', { n: `${more > 0 ? '+' : '−'}${Math.abs(Math.round(more * 100))}` })}` : ''}`, color: '--opt-2' }]));
    const c = curves(s);
    const [lo, hi] = [c.xs[0], c.xs[STEPS]];
    const xOf = (v: number): number => ((v - lo) / (hi - lo)) * STEPS;
    plot.set({
      n: STEPS + 1,
      marks: [{ x: xOf(w.spot), label: formatPrice(w.spot, digits) }],
      panes: [
        {
          share: 1,
          level: 0,
          // Drawn into the picture, so that it is said there too.
          title: guessed(s) ? t('opt.from.estimate') : undefined,
          series: [
            { label: '', color: 'transparent', kind: 'line', y: c.end.map((v) => Math.max(0, v)), fill: '--up-soft' },
            { label: '', color: 'transparent', kind: 'line', y: c.end.map((v) => Math.min(0, v)), fill: '--down-soft' },
            { label: thenName, color: '--opt-2', kind: 'line', y: c.then },
            { label: endName, color: '--opt-1', kind: 'line', y: c.end },
          ],
        },
      ],
      label: (i) => formatPrice(c.xs[i], w.spot < 20 ? 2 : 0),
      tip: (i) => ({
        title: `${formatPrice(c.xs[i], digits)} (${money(100 * (c.xs[i] / w.spot - 1), true)}%)`,
        rows: [
          { label: endName, value: money(c.end[i], true), color: '--opt-1', tone: tone(c.end[i]) },
          { label: thenName, value: money(c.then[i], true), color: '--opt-2', tone: tone(c.then[i]) },
        ],
      }),
    });
    setText(time.text, part === 0 ? t('opt.today') : `${dayText(at)} · ${t('opt.left', { n: Math.round((p.end - at) / DAY) })}`);
    setText(shift.text, `${more > 0 ? '+' : more < 0 ? '−' : ''}${Math.abs(Math.round(more * 100))}`);

    const g = p.greeks(w.spot, at, more);
    greeks.replaceChildren(h('table', null, h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('opt.greeks')), GREEKS.map((k) => h('th', { scope: 'col', tip: t(`opt.about.${k}`) }, t(`opt.col.${k}`))))), h('tbody', null, h('tr', null, h('th', { scope: 'row' }, thenName), GREEKS.map((k) => h('td', null, greekText(k, g[k])))))));
    table.replaceChildren(
      h(
        'table',
        null,
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('opt.price')), h('th', { scope: 'col' }, thenName), h('th', { scope: 'col' }, endName))),
        h('tbody', null, moves(s).map((m) => h('tr', { class: m.by === 0 ? 'opt-price' : '' }, h('th', { scope: 'row' }, formatPrice(m.x, digits), h('small', null, `${m.by > 0 ? '+' : m.by < 0 ? '−' : ''}${Math.abs(m.by)}%`)), h('td', { class: tone(m.then) }, money(m.then, true)), h('td', { class: tone(m.end) }, money(m.end, true))))),
      ),
      ...(later ? [h('p', { class: 'opt-muted' }, t('opt.later'))] : []),
    );
  };
  const moves = (s: Scene): Array<{ by: number; x: number; then: number; end: number }> => {
    const at = chosenTime(s);
    // At the price of now a premium that is an estimate gives nothing but the rest of the arithmetic.
    const clean = (v: number): number => (Math.abs(v) < 1e-8 * s.w.spot * s.w.size ? 0 : v);
    return MOVES.map((by) => {
      const x = s.w.spot * (1 + by / 100);
      return { by, x, then: clean(s.p.at(x, at, more)), end: clean(s.p.at(x, s.p.end)) };
    });
  };

  const draw = (): void => {
    const d = draft();
    if (!d.symbol) return look.set({ draft: emptyDraft(charts.active()?.symbol ?? 'US:SPY') });
    if (asked !== d.symbol) ask();
    const s = scene();
    setText(pick.querySelector('b') as HTMLElement, shortSymbol(d.symbol));
    const b = basis?.symbol === d.symbol ? basis : null;
    trouble.hidden = !failed && !(b && !s);
    setText(trouble, failed || (b && !s ? t('opt.symbol.none', { symbol: shortSymbol(d.symbol) }) : ''));
    const text = (el: HTMLInputElement, v: string, hint: string): void => {
      if (!isTyped(el)) el.value = v;
      el.placeholder = hint;
    };
    const say = (v: number): string => String(Number(v.toFixed(2)));
    const end = s?.p.end ?? 0;
    const hint = b && volHint(b, s && end > s.w.now ? (end - s.w.now) / DAY : 30);
    text(vol.input, d.vol === null ? '' : say(d.vol), hint ? say(hint.value) : '—');
    setText(vol.note, d.vol !== null ? t('opt.set.own') : hint ? t(`opt.vol.${hint.from}`, { date: hint.from === 'chain' ? expiryText(Date.parse(`${hint.day}T08:00:00Z`) / 1000, Date.now() / 1000) : dateText(hint.day), n: hint.days ?? 0 }) : b ? t('opt.vol.none') : '');
    text(rate.input, d.rate === null ? '' : say(d.rate), b?.rate ? say(b.rate.value) : '0');
    setText(rate.note, d.rate !== null ? t('opt.set.own') : b?.rate ? t('opt.rate.bills', { date: dateText(b.rate.day) }) : '');
    text(paid.input, d.paid ? say(d.paid) : '', '0');
    text(size.input, d.size ? String(d.size) : '', s ? String(s.w.size) : '');
    setText(fold.firstElementChild as HTMLElement, [vol, rate, paid, size].map((x) => `${x.input.getAttribute('aria-label')} ${x.input.value || x.input.placeholder}`).join(' · '));
    const delay = b?.info.delay;
    const traded = b?.coin && chains.get(b.coin);
    setText(price, s ? `${formatPrice(s.w.spot)} ${s.b.info.currency ?? ''} · ${traded ? t('opt.price.chain') : t('opt.price.day', { date: dateText(s.b.day) })}${typeof delay === 'number' && delay > 0 && !traded ? ` · ${t('opt.price.delay', { n: delay })}` : ''}` : failed ? '' : b ? '' : t('opt.loading'));

    const legs = s?.legs ?? [];
    if (rows.length !== legs.length) {
      rows = legs.map((_, i) => legRow(i, change));
      lines.replaceChildren(...rows.map((r) => r.el));
    }
    if (s) legs.forEach((l, i) => rows[i].set(l, s.w));
    warn.hidden = !s || !guessed(s);
    heads.hidden = clear.hidden = legs.length === 0;
    show.hidden = !commands.enabled('options.chart');
    empty.hidden = !s || legs.length > 0;
    for (const x of [...add, ...plans.children]) (x as HTMLButtonElement).disabled = !s;
    for (const x of add) x.disabled ||= legs.length >= MOST_LEGS;
    results();
  };

  const iOf = (raw: unknown): number => (raw as { i?: number } | undefined)?.i ?? -1;
  const hidden = { category: 'view', hidden: true } as const;
  const list: Command[] = [
    { ...hidden, id: 'options.symbol', title: 'opt.symbol', icon: 'search', run: () => commands.run('symbol.search', { onPick: (symbol: string) => symbol !== draft().symbol && look.set({ draft: emptyDraft(symbol) }) }) },
    { ...hidden, id: 'options.plan', title: 'opt.plans', run: (raw) => {
      const s = scene();
      const id = PLANS.find((x) => x === raw);
      if (!s || !id) return;
      const near = firstExpiry(s.b, s.w.now);
      const far = firstExpiry(s.b, endOf(s.b, near), 30);
      part = 0;
      time.input.value = '0';
      keep(planned(id satisfies PlanId, s.w.spot, near, far === near ? firstExpiry(s.b, s.w.now, 90) : far, strikesOf(s.b)));
    } },
    { ...hidden, id: 'options.chart', title: 'dr.opt.show', icon: 'draw-option', when: () => scene()?.legs.some((l) => l.kind !== 'asset') ?? false, run: () => {
      const s = scene();
      // The volatility goes along as it counts here, whoever suggested it: the chart would take another.
      if (s) commands.run('drawing.option.legs', { draft: { ...draft(), legs: s.legs, vol: Number((s.w.vol * 100).toFixed(2)) } });
    } },
    { ...hidden, id: 'options.leg.add', title: 'opt.leg.add', icon: 'plus', run: (raw) => {
      const s = scene();
      const kind = (['call', 'put', 'asset'] as const).find((k) => k === raw);
      if (!s || !kind) return;
      if (draft().legs.length >= MOST_LEGS) toast({ title: t('opt.legs.most', { n: MOST_LEGS }), timeout: 3000 });
      else keep([...draft().legs, fresh(kind, s)]);
    } },
    { ...hidden, id: 'options.leg.flip', title: 'opt.leg.flip', icon: 'swap', run: (raw) => change(iOf(raw), { side: draft().legs[iOf(raw)]?.side === 1 ? -1 : 1 }) },
    { ...hidden, id: 'options.leg.copy', title: 'opt.leg.copy', icon: 'copy', when: () => draft().legs.length < MOST_LEGS, run: (raw) => {
      const l = draft().legs[iOf(raw)];
      if (l) keep([...draft().legs, { ...l }]);
    } },
    { ...hidden, id: 'options.leg.suggest', title: 'opt.leg.suggest', icon: 'undo', when: (raw) => draft().legs[iOf(raw)]?.from === 'typed', run: (raw) => change(iOf(raw), { from: 'estimate' }) },
    { ...hidden, id: 'options.leg.remove', title: 'opt.leg.remove', icon: 'x', run: (raw) => keep(draft().legs.filter((_, i) => i !== iOf(raw))) },
    { ...hidden, id: 'options.leg.clear', title: 'opt.legs.clear', icon: 'trash', when: () => draft().legs.length > 0, run: () => {
      const { legs } = draft();
      keep([]);
      toast({ title: t('opt.legs.cleared'), timeout: 6000, action: { label: t('opt.undo'), run: () => keep(legs) } });
    } },
  ];
  const off = [
    commands.register(list),
    contextMenus.register('options.leg', (x) => {
      const arg = x.data;
      return [
        { id: 'edit', order: 10, items: [{ command: 'options.leg.flip', arg }, { command: 'options.leg.copy', arg }, { command: 'options.leg.suggest', arg }] },
        { id: 'add', order: 20, items: [{ label: 'opt.leg.add', icon: 'plus', submenu: (['call', 'put', 'asset'] as const).map((k) => ({ command: 'options.leg.add', arg: k, label: `opt.${k}` })) }] },
        { id: 'remove', order: 90, items: [{ command: 'options.leg.remove', arg, danger: true }, { command: 'options.leg.clear' }] },
      ];
    }),
  ];

  const values = (): { head: string[]; rows: string[][] } => {
    const s = scene();
    if (!s) return { head: [], rows: [] };
    const n = (v: number): string => String(Number(v.toFixed(2)));
    const c = curves(s);
    const mark = guessed(s) ? ` (${t('opt.from.estimate')})` : '';
    return {
      head: [t('opt.price'), `${part === 0 ? t('opt.today') : dayText(chosenTime(s))}${mark}`, `${t('opt.at.end', { date: dayText(s.p.end) })}${mark}`],
      rows: c.xs.filter((_, i) => i % 4 === 0).map((x, i) => [n(x), n(c.then[i * 4]), n(c.end[i * 4])]),
    };
  };

  return {
    el: h(
      'div',
      { class: 'opt-part', data: { part: 'payoff' } },
      h('div', { class: 'opt-bar' }, pick, price),
      trouble,
      h('div', { class: 'opt-bar' }, plans),
      fold,
      settings,
      warn,
      h('div', { class: 'opt-legs-box' }, heads, lines, empty, h('div', { class: 'opt-bar' }, add, clear, show)),
      result,
      h('p', { class: 'opt-muted' }, t('opt.paper')),
    ),
    draw,
    copy: () => {
      const v = values();
      return [v.head, ...v.rows].map(toTabs).join('\n');
    },
    export: () => {
      const v = values();
      saveFile(`payoff-${shortSymbol(draft().symbol)}.csv`, new Blob([toCsv(v.head, v.rows)], { type: 'text/csv;charset=utf-8' }));
    },
    picture: () => ({ name: `payoff-${shortSymbol(draft().symbol)}`, canvas: plot.image() }),
    has: () => (scene()?.legs.length ?? 0) > 0,
    refresh: ask,
    destroy: () => {
      off.forEach((f) => f());
      plot.destroy();
    },
  };
}
