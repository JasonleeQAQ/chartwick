/*! Icons: lucide-static, ISC License, https://github.com/lucide-icons/lucide */
// Each icon is imported by name so that only used ones are bundled.
import alarm from 'lucide-static/icons/alarm-clock.svg?raw';
import arrowDown from 'lucide-static/icons/arrow-down.svg?raw';
import arrowUp from 'lucide-static/icons/arrow-up.svg?raw';
import calendar from 'lucide-static/icons/calendar.svg?raw';
import camera from 'lucide-static/icons/camera.svg?raw';
import chevronDown from 'lucide-static/icons/chevron-down.svg?raw';
import chevronLeft from 'lucide-static/icons/chevron-left.svg?raw';
import chevronRight from 'lucide-static/icons/chevron-right.svg?raw';
import chevronUp from 'lucide-static/icons/chevron-up.svg?raw';
import compare from 'lucide-static/icons/git-compare-arrows.svg?raw';
import code from 'lucide-static/icons/code-xml.svg?raw';
import collapse from 'lucide-static/icons/chevrons-down-up.svg?raw';
import ellipsis from 'lucide-static/icons/ellipsis.svg?raw';
import expand from 'lucide-static/icons/chevrons-up-down.svg?raw';
import eye from 'lucide-static/icons/eye.svg?raw';
import eyeOff from 'lucide-static/icons/eye-off.svg?raw';
import filter from 'lucide-static/icons/list-filter.svg?raw';
import flame from 'lucide-static/icons/flame.svg?raw';
import funnel from 'lucide-static/icons/funnel.svg?raw';
import fullscreen from 'lucide-static/icons/fullscreen.svg?raw';
import globe from 'lucide-static/icons/globe.svg?raw';
import indicators from 'lucide-static/icons/chart-spline.svg?raw';
import layers from 'lucide-static/icons/layers.svg?raw';
import list from 'lucide-static/icons/list.svg?raw';
import maximize from 'lucide-static/icons/maximize-2.svg?raw';
import menu from 'lucide-static/icons/menu.svg?raw';
import minimize from 'lucide-static/icons/minimize-2.svg?raw';
import moon from 'lucide-static/icons/moon.svg?raw';
import pencil from 'lucide-static/icons/pencil.svg?raw';
import plus from 'lucide-static/icons/plus.svg?raw';
import redo from 'lucide-static/icons/redo-2.svg?raw';
import search from 'lucide-static/icons/search.svg?raw';
import settings from 'lucide-static/icons/settings.svg?raw';
import sun from 'lucide-static/icons/sun.svg?raw';
import tableSvg from 'lucide-static/icons/table-2.svg?raw';
import template from 'lucide-static/icons/layout-template.svg?raw';
import trash from 'lucide-static/icons/trash-2.svg?raw';
import undo from 'lucide-static/icons/undo-2.svg?raw';
import user from 'lucide-static/icons/circle-user-round.svg?raw';
import x from 'lucide-static/icons/x.svg?raw';
import infoSvg from 'lucide-static/icons/info.svg?raw';
import layoutSvg from 'lucide-static/icons/layout-grid.svg?raw';
import warningSvg from 'lucide-static/icons/triangle-alert.svg?raw';
import starSvg from 'lucide-static/icons/star.svg?raw';
import bellSvg from 'lucide-static/icons/bell.svg?raw';

const icons = new Map<string, string>();

/** Adds build-time SVG sources (never network or user text). Lazy features register their own. */
export function registerIcons(map: Record<string, string>): void {
  for (const [name, svg] of Object.entries(map)) icons.set(name, svg);
}

/** Source of a 24×24 stroke icon drawn by us. */
export const strokeIcon = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

// Those of the first screen; all others are in more-icons.ts, which comes with app/later.ts.
registerIcons({
  alarm,
  'arrow-down': arrowDown,
  'arrow-up': arrowUp,
  calendar,
  camera,
  'chevron-down': chevronDown,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  'chevron-up': chevronUp,
  code,
  collapse,
  compare,
  ellipsis,
  expand,
  eye,
  'eye-off': eyeOff,
  filter,
  flame,
  funnel,
  fullscreen,
  globe,
  indicators,
  layers,
  list,
  maximize,
  menu,
  minimize,
  moon,
  pencil,
  plus,
  redo,
  search,
  settings,
  sun,
  table: tableSvg,
  template,
  trash,
  undo,
  user,
  x,
  info: infoSvg,
  layout: layoutSvg,
  warning: warningSvg,
  star: starSvg,
  ladder: strokeIcon('<path d="M12 3v18"/><path d="M8 6H5"/><path d="M8 11H3"/><path d="M8 16H6"/><path d="M16 6h3"/><path d="M16 11h2"/><path d="M16 16h5"/>'),
  bell: bellSvg,
  trade: strokeIcon('<path d="M7 4v16"/><path d="m3 8 4-4 4 4"/><path d="M17 20V4"/><path d="m13 16 4 4 4-4"/>'),
  replay: strokeIcon('<path d="m11 6-7 6 7 6V6Z"/><path d="m20 6-7 6 7 6V6Z"/>'),
});

const parsed = new Map<string, SVGElement>();

/** A fresh SVG element; an empty box when the name is unknown. */
export function icon(name: string, className = ''): SVGElement {
  let tpl = parsed.get(name);
  if (!tpl) {
    const src = icons.get(name);
    if (src) {
      const holder = document.createElement('template');
      holder.innerHTML = src;
      tpl = holder.content.querySelector('svg') ?? undefined;
    }
    tpl ??= document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    tpl.setAttribute('aria-hidden', 'true');
    if (src) parsed.set(name, tpl);
  }
  const el = tpl.cloneNode(true) as SVGElement;
  el.setAttribute('class', `icon ${className}`.trim());
  return el;
}

export const hasIcon = (name: string): boolean => icons.has(name);
