import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { menuTarget } from '../../ui/contextmenu';
import { svg } from '../../panels/details/svg';
import { facts } from '../../panels/watchlist/facts';
import { labelOf, watchlists } from '../../panels/watchlist/service';
import { sectorName } from '../markets/format';
import '../markets/page-messages';
import { feed } from './feed';
import { applies } from './model';
import type { Part } from './view';

const COLORS = ['#2962ff', '#ff9800', '#26a69a', '#ab47bc', '#ef5350', '#00acc1', '#9ccc65', '#8d6e63', '#ec407a', '#5c6bc0', '#d4a017', '#78909c'];

export interface Slice {
  name: string;
  symbols: string[];
}

/** Puts symbols together by a name; the most numerous first. An undefined name is not known yet, a null one does not count. */
export function group(symbols: readonly string[], nameOf: (symbol: string) => string | null | undefined): { slices: Slice[]; open: number } {
  const by = new Map<string, string[]>();
  let open = 0;
  for (const s of symbols) {
    const name = nameOf(s);
    if (name === undefined) open++;
    else if (name !== null) by.set(name, [...(by.get(name) ?? []), s]);
  }
  return { slices: Array.from(by, ([name, list]) => ({ name, symbols: list })).sort((a, b) => b.symbols.length - a.symbols.length || a.name.localeCompare(b.name)), open };
}

/** A ring in parts, clockwise from the top */
function ring(slices: readonly Slice[], pick: (n: number | null) => void): SVGElement[] {
  const all = slices.reduce((n, s) => n + s.symbols.length, 0);
  const at = (part: number, r: number): string => `${(80 + r * Math.sin(2 * Math.PI * part)).toFixed(2)} ${(80 - r * Math.cos(2 * Math.PI * part)).toFixed(2)}`;
  let from = 0;
  return slices.map((s, i) => {
    const part = s.symbols.length / all;
    // An arc cannot end where it began.
    const to = from + Math.min(part, 0.99999);
    const big = part > 0.5 ? 1 : 0;
    const d = `M${at(from, 76)}A76 76 0 ${big} 1 ${at(to, 76)}L${at(to, 48)}A48 48 0 ${big} 0 ${at(from, 48)}Z`;
    from += part;
    const el = svg('path', { d, fill: COLORS[i % COLORS.length], class: 'wt-slice', 'data-slice': String(i) });
    el.addEventListener('pointerenter', () => pick(i));
    el.addEventListener('pointerleave', () => pick(null));
    return el;
  });
}

function pie(id: 'kind' | 'sector', slices: readonly Slice[], open: number, note: string, names: Map<string, string>): HTMLElement {
  const all = slices.reduce((n, s) => n + s.symbols.length, 0);
  const share = (s: Slice): string => `${((100 * s.symbols.length) / all).toFixed(1)}%`;
  const count = svg('text', { x: '80', y: '80', class: 'wt-count' }, String(all));
  const label = svg('text', { x: '80', y: '97', class: 'wt-count-of' }, t('wt.symbols.short'));
  const box = h('section', { class: 'wt-pie', data: { pie: id } });
  const lines = slices.map((s, i) => {
    const el = h(
      'div',
      { class: 'wt-part', data: { slice: String(i) } },
      h('i', { style: { background: COLORS[i % COLORS.length] } }),
      h('span', { class: 'wt-part-name' }, s.name),
      h('b', null, s.symbols.length),
      h('span', { class: 'wt-part-share' }, share(s)),
      h('div', { class: 'wt-part-of' }, s.symbols.map((x) => h('button', { type: 'button', class: 'wt-code', on: { click: () => commands.run('markets.chart', { symbol: x }) } }, names.get(x) ?? x))),
    );
    el.addEventListener('pointerenter', () => pick(i));
    el.addEventListener('pointerleave', () => pick(null));
    return el;
  });
  const pick = (n: number | null): void => {
    for (const el of box.querySelectorAll<HTMLElement | SVGElement>('[data-slice]')) el.classList.toggle('off', n !== null && el.dataset.slice !== String(n));
    count.textContent = n === null ? String(all) : share(slices[n]);
    label.textContent = n === null ? t('wt.symbols.short') : slices[n].name;
  };
  box.append(
    h('h3', { class: 'dt-title' }, t(`wt.by.${id}`)),
    h('div', { class: 'wt-pie-body' }, svg('svg', { viewBox: '0 0 160 160', class: 'wt-ring', role: 'img', 'aria-label': `${t(`wt.by.${id}`)}: ${slices.map((s) => `${s.name} ${share(s)}`).join(', ')}` }, ...ring(slices, pick), count, label), h('div', { class: 'wt-parts' }, lines)),
    h('div', { class: 'wt-source' }, [open > 0 ? t('wt.reading', { n: open }) : '', note].filter(Boolean).join(' · ')),
  );
  menuTarget(box, (p) => {
    const n = p.el.closest<HTMLElement | SVGElement>('[data-slice]')?.dataset.slice;
    const s = n === undefined ? undefined : slices[Number(n)];
    return { target: 'watchTable.share', title: s ? `${s.name} · ${share(s)}` : t(`wt.by.${id}`), data: { symbols: s?.symbols ?? [], text: (s ? [s] : slices).map((x) => `${x.name}\t${x.symbols.length}\t${share(x)}`).join('\n') } };
  });
  return box;
}

/** What the list is made of, counted by symbols */
export function createShares(): Part {
  const el = h('div', { class: 'wt-pies' });
  let sig = '';
  return {
    el,
    draw() {
      const all = watchlists.active()?.sections.flatMap((s) => s.symbols) ?? [];
      const names = new Map(all.map((x) => [x.symbol, labelOf(x)]));
      const symbols = Array.from(names.keys());
      feed.want(symbols.filter((s) => applies('market', s, null)).map((symbol) => ({ kind: 'market', symbol, arg: '' })));
      const market = (s: string) => (applies('market', s, null) ? feed.get('market', s) : null);
      // The server's list of listed stocks gives their names; without any name it has not been read.
      const listed = symbols.some((s) => market(s)?.name);
      const stock = (s: string): boolean | undefined => {
        const m = market(s);
        return m === undefined ? undefined : !listed || Boolean(m?.name ?? m?.sector);
      };
      const kind = group(symbols, (s) => {
        const info = facts.get(s);
        if (info === undefined) return undefined;
        if (!applies('market', s, info)) return info?.kind ? t(`kind.${info.kind}`) : t('wt.other');
        const is = stock(s);
        return is === undefined ? undefined : !listed ? t('wt.stockOrFund') : t(is ? 'kind.stock' : 'wt.fund');
      });
      const sector = group(symbols, (s) => {
        const m = market(s);
        if (m === undefined) return undefined;
        return m && stock(s) ? sectorName(m.sector) : null;
      });
      const now = JSON.stringify([kind, sector]);
      if (now === sig) return;
      sig = now;
      const parts = [
        kind.slices.length > 0 && pie('kind', kind.slices, kind.open, '', names),
        sector.slices.length > 0 && pie('sector', sector.slices, sector.open, t('wt.sector.note'), names),
      ].filter((x) => x !== false);
      el.replaceChildren(...(parts.length > 0 ? parts : [h('div', { class: 'empty' }, t(symbols.length > 0 ? 'det.wait' : 'watch.empty'))]));
    },
    destroy: () => undefined,
  };
}
