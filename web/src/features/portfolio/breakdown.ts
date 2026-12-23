import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { svg } from '../../panels/details/svg';
import { facts } from '../../panels/watchlist/facts';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { industryName } from '../markets/industries';
import { money } from '../strategy/format';
import { segments } from '../strategy/parts';
import { getLook, GROUPS, SHAPES, type Group } from './desk';
import type { Row } from './live';
import { fill } from './fill';
import { part } from './text';
import type { Scene, TabView } from './view';

/** The last colour is that of everything the others have no room for. */
const COLORS = Array.from({ length: 8 }, (_, i) => `var(--gr-${i + 1})`);
const REST = 'var(--text-muted)';
export const MOST_SLICES = COLORS.length;

export interface Slice {
  id: string;
  name: string;
  value: number;
  symbols: string[];
}

/** Puts holdings together, the largest first; what is beyond the colours becomes one. */
export function slicesOf(rows: readonly Row[], free: number, nameOf: (x: Row) => string, cash: string, rest: (n: number) => string): Slice[] {
  const by = new Map<string, Slice>();
  const add = (name: string, value: number, symbol?: string): void => {
    const s = by.get(name) ?? { id: name, name, value: 0, symbols: [] };
    s.value += value;
    if (symbol && !s.symbols.includes(symbol)) s.symbols.push(symbol);
    by.set(name, s);
  };
  for (const x of rows) if (Number(x.h.qty) > 0 && x.value !== null && x.value > 0) add(nameOf(x), x.value, x.h.symbol);
  if (free > 0) add(cash, free);
  const list = Array.from(by.values()).sort((a, b) => b.value - a.value);
  if (list.length <= MOST_SLICES) return list;
  const left = list.splice(MOST_SLICES - 1);
  return [...list, { id: 'rest', name: rest(left.length), value: left.reduce((n, x) => n + x.value, 0), symbols: left.flatMap((x) => x.symbols) }];
}

const colorOf = (s: Slice, i: number): string => (s.id === 'rest' ? REST : COLORS[i]);

/** A ring in parts, clockwise from the top */
function ring(slices: readonly Slice[], all: number): SVGElement[] {
  const at = (share: number, r: number): string => `${(80 + r * Math.sin(2 * Math.PI * share)).toFixed(2)} ${(80 - r * Math.cos(2 * Math.PI * share)).toFixed(2)}`;
  let from = 0;
  return slices.map((s, i) => {
    const share = s.value / all;
    // An arc cannot end where it began.
    const to = from + Math.min(share, 0.99999);
    const big = share > 0.5 ? 1 : 0;
    const d = `M${at(from, 76)}A76 76 0 ${big} 1 ${at(to, 76)}L${at(to, 50)}A50 50 0 ${big} 0 ${at(from, 50)}Z`;
    from += share;
    return svg('path', { d, style: `fill:${colorOf(s, i)}`, class: 'pf-slice', 'data-slice': String(i) });
  });
}

export function createBreakdown(): TabView {
  let scene: Scene | null = null;
  let slices: Slice[] = [];
  let sig = '';
  const picks = h('div', { class: 'pf-picks' });
  const box = h('section', { class: 'gr-box pf-shares', 'aria-label': t('pf.tab.breakdown') });
  const note = h('p', { class: 'gr-muted' });
  const pane = h('div', { class: 'gr-scroll pf-scroll', tabIndex: -1 }, picks, box, note);

  const nameOf = (group: Group) => (x: Row): string => {
    const f = facts.get(x.h.symbol);
    if (group === 'holding') return shortSymbol(x.h.symbol) + (x.h.short ? ` · ${t('pf.side.short')}` : '');
    if (group === 'currency') return x.h.currency;
    if (group === 'kind') return x.h.kind ? t(`kind.${x.h.kind}`) : t('pf.unknown');
    if (group === 'exchange') return f?.exchange || t('pf.unknown');
    return f?.industry ? industryName(f.industry) || f.industry : t(x.h.kind === 'stock' ? 'pf.industry.none' : 'pf.industry.other');
  };
  const all = (): number => slices.reduce((n, s) => n + s.value, 0);
  const share = (s: Slice): string => part(s.value / all(), false);
  const line = (s: Slice): Array<string | number | null> => [s.name, s.value, s.value / all(), s.symbols.join(' ')];

  const light = (n: number | null): void => {
    for (const el of box.querySelectorAll<HTMLElement | SVGElement>('[data-slice]')) el.classList.toggle('off', n !== null && el.dataset.slice !== String(n));
    const [value, name] = [box.querySelector('.pf-ring-value'), box.querySelector('.pf-ring-name')];
    if (value) value.textContent = n === null ? money(all()) : share(slices[n]);
    if (name) name.textContent = n === null ? (scene?.data.currency ?? '') : slices[n].name;
  };
  const sliceAt = (el: Element | null): number | null => {
    const n = el?.closest<HTMLElement | SVGElement>('[data-slice]')?.dataset.slice;
    return n === undefined ? null : Number(n);
  };
  box.addEventListener('pointerover', (ev) => light(sliceAt(ev.target as Element)));
  box.addEventListener('pointerleave', () => light(null));
  menuTarget(pane, (p) => {
    const n = sliceAt(p.el);
    const s = n === null ? undefined : slices[n];
    return { target: 'portfolio.share', title: s ? `${s.name} · ${share(s)}` : t('pf.tab.breakdown'), data: { portfolio: scene?.id, symbols: s?.symbols, text: s ? `${s.name}\t${money(s.value)}\t${share(s)}` : undefined } };
  });

  const draw = (s: Scene): void => {
    scene = s;
    const { group, shape } = getLook();
    fill(picks, `${group} ${shape}`, () => [
      segments({ label: t('pf.group'), items: GROUPS.map((id) => ({ id, title: t(`pf.group.${id}`) })), value: group, onPick: (id) => commands.run('portfolio.group', id) }),
      segments({ label: t('pf.shape'), items: SHAPES.map((id) => ({ id, title: t(`pf.shape.${id}`) })), value: shape, onPick: (id) => commands.run('portfolio.shape', id) }),
    ]);
    const cash = group === 'currency' ? s.data.currency : t('pf.cash');
    slices = slicesOf(s.rows, s.totals?.free ?? 0, nameOf(group), cash, (n) => t('pf.rest', { n }));
    const without = s.rows.filter((x) => Number(x.h.qty) > 0 && !(x.value !== null && x.value > 0)).map((x) => shortSymbol(x.h.symbol));
    note.textContent = [without.length > 0 && t('pf.shares.without', { names: without.join(', ') }), (s.totals?.free ?? 0) < 0 && t('pf.shares.debt'), group === 'industry' && t('pf.shares.industry')].filter(Boolean).join(' ');
    const now = JSON.stringify([shape, group, slices]);
    if (now === sig) return;
    sig = now;
    if (slices.length === 0) return void box.replaceChildren(h('p', { class: 'gr-empty' }, t(s.report ? 'pf.holdings.none' : 'pf.reading')));
    const sum = all();
    const most = slices[0].value;
    const list = h(
      'div',
      { class: `pf-parts ${shape}` },
      slices.map((x, i) =>
        h(
          'div',
          { class: 'pf-part', data: { slice: String(i) }, tabIndex: 0 },
          h('i', { style: { background: colorOf(x, i) } }),
          h('span', { class: 'pf-part-name' }, x.name),
          h('b', null, share(x)),
          h('span', { class: 'pf-part-value' }, money(x.value)),
          shape === 'bars' ? h('div', { class: 'pf-part-bar' }, h('div', { style: { width: `${(100 * x.value) / most}%`, background: colorOf(x, i) } })) : null,
        ),
      ),
    );
    if (shape === 'bars') box.replaceChildren(list);
    else {
      const label = `${t(`pf.group.${group}`)}: ${slices.map((x) => `${x.name} ${share(x)}`).join(', ')}`;
      box.replaceChildren(svg('svg', { viewBox: '0 0 160 160', class: 'pf-ring', role: 'img', 'aria-label': label }, ...ring(slices, sum), svg('text', { x: '80', y: '79', class: 'pf-ring-value' }, money(sum)), svg('text', { x: '80', y: '95', class: 'pf-ring-name' }, s.data.currency)), list);
    }
  };
  const off = facts.events.on('changed', () => scene && draw(scene));
  return {
    el: h('div', { class: 'pf-pane' }, pane),
    draw,
    shown: { title: t('pf.tab.breakdown'), table: () => ({ head: [t(`pf.group.${getLook().group}`), t('pf.col.value'), t('pf.col.share'), t('pf.col.symbol')], rows: slices.map(line) }) },
    destroy: off,
  };
}
