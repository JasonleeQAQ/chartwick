import { charts } from '../chart/host';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { openPopover, type Anchor } from '../ui/popover';
import { createTabs } from '../ui/tabs';
import './drawing.css';
import { session } from './session';
import { EMOJI, iconName, iconPaths, ICONS } from './symbols';
import { defaultStyle, rememberStyle } from './templates';

const TOOLS = ['emoji', 'icon', 'sticker'] as const;
export type SymbolTool = (typeof TOOLS)[number];
export const isSymbolTool = (id: string): id is SymbolTool => TOOLS.includes(id as SymbolTool);

/** The style key that names the symbol */
export const symbolKey = (tool: SymbolTool): 'emoji' | 'glyph' => (tool === 'emoji' ? 'emoji' : 'glyph');

const RECENT = 'drawing.recentSymbols';
const KEEP = 16;
type Recent = Partial<Record<'emoji' | 'glyph', string[]>>;
const recent = (key: 'emoji' | 'glyph'): string[] => prefs.get<Recent>(RECENT, {})[key] ?? [];

const SVG = 'http://www.w3.org/2000/svg';
function drawn(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  for (const d of iconPaths(name)) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/**
 * A choice of symbols. `pick` gets the tool and the symbol; without it the symbol becomes
 * the tool in hand and the next click on the chart places it.
 */
export function openSymbols(anchor: Anchor, o: { only?: SymbolTool; pick?(tool: SymbolTool, value: string): void } = {}): void {
  const last = session.lastTool('icons', 'emoji');
  let tool: SymbolTool = o.only ?? (isSymbolTool(last) ? last : 'emoji');
  const grid = h('div', { class: 'symbol-grid' });

  const choose = (value: string): void => {
    const key = symbolKey(tool);
    prefs.set(RECENT, { ...prefs.get<Recent>(RECENT, {}), [key]: [value, ...recent(key).filter((x) => x !== value)].slice(0, KEEP) });
    pop?.close();
    if (o.pick) {
      o.pick(tool, value);
      return;
    }
    rememberStyle({ tool, style: { ...defaultStyle(tool), [key]: value } });
    session.setTool(tool);
    charts.active()?.root.focus({ preventScroll: true });
  };
  const cell = (value: string): HTMLElement => {
    const el = tool === 'emoji' ? h('button', { type: 'button', class: 'symbol', 'aria-label': value, data: { symbol: value } }, value) : h('button', { type: 'button', class: 'symbol', 'aria-label': iconName(value), title: iconName(value), data: { symbol: value } }, drawn(value));
    el.addEventListener('click', () => choose(value));
    return el;
  };
  const part = (title: string, list: readonly string[]): HTMLElement[] => (list.length > 0 ? [h('div', { class: 'symbol-head' }, t(title)), h('div', { class: 'symbol-cells' }, ...list.map(cell))] : []);
  const fill = (): void => {
    const key = symbolKey(tool);
    const groups = tool === 'emoji' ? Object.entries(EMOJI).flatMap(([id, list]) => part(`dr.sym.${id}`, list)) : part(`tool.${tool}`, ICONS);
    grid.classList.toggle('stickers', tool === 'sticker');
    grid.replaceChildren(...part('dr.sym.recent', recent(key)), ...groups);
    grid.scrollTop = 0;
    star.replaceChildren(icon(session.isFavorite(tool) ? 'star-on' : 'star'));
    star.setAttribute('aria-label', t(session.isFavorite(tool) ? 'dr.favorite.remove' : 'dr.favorite.add'));
  };
  const star = h('button', { type: 'button', class: 'icon-btn' });
  star.addEventListener('click', () => {
    session.toggleFavorite(tool);
    fill();
  });
  const tabs = createTabs({
    items: TOOLS.map((id) => ({ id, title: `tool.${id}` })),
    active: tool,
    onSelect: (id) => {
      if (!isSymbolTool(id)) return;
      tool = id;
      fill();
    },
  });
  fill();
  const pop = openPopover(anchor, o.only ? grid : [h('div', { class: 'symbol-top' }, tabs.el, star), grid], { side: 'right', className: 'symbol-picker', label: t('dr.group.icons') });
}
