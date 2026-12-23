// lucide-static (ISC). Each icon is imported by name so that only used ones are bundled.
import alarm from 'lucide-static/icons/alarm-clock.svg?raw';
import arrowDown from 'lucide-static/icons/arrow-down.svg?raw';
import arrowUp from 'lucide-static/icons/arrow-up.svg?raw';
import chart from 'lucide-static/icons/chart-candlestick.svg?raw';
import sort from 'lucide-static/icons/arrow-down-wide-narrow.svg?raw';
import calendar from 'lucide-static/icons/calendar.svg?raw';
import camera from 'lucide-static/icons/camera.svg?raw';
import check from 'lucide-static/icons/check.svg?raw';
import chevronDown from 'lucide-static/icons/chevron-down.svg?raw';
import chevronLeft from 'lucide-static/icons/chevron-left.svg?raw';
import chevronRight from 'lucide-static/icons/chevron-right.svg?raw';
import chevronUp from 'lucide-static/icons/chevron-up.svg?raw';
import compare from 'lucide-static/icons/git-compare-arrows.svg?raw';
import code from 'lucide-static/icons/code-xml.svg?raw';
import collapse from 'lucide-static/icons/chevrons-down-up.svg?raw';
import copy from 'lucide-static/icons/copy.svg?raw';
import crosshair from 'lucide-static/icons/crosshair.svg?raw';
import ellipsis from 'lucide-static/icons/ellipsis.svg?raw';
import expand from 'lucide-static/icons/chevrons-up-down.svg?raw';
import eye from 'lucide-static/icons/eye.svg?raw';
import eyeOff from 'lucide-static/icons/eye-off.svg?raw';
import fullscreen from 'lucide-static/icons/fullscreen.svg?raw';
import globe from 'lucide-static/icons/globe.svg?raw';
import indicators from 'lucide-static/icons/chart-spline.svg?raw';
import latest from 'lucide-static/icons/chevrons-right.svg?raw';
import layers from 'lucide-static/icons/layers.svg?raw';
import list from 'lucide-static/icons/list.svg?raw';
import maximize from 'lucide-static/icons/maximize-2.svg?raw';
import menu from 'lucide-static/icons/menu.svg?raw';
import minimize from 'lucide-static/icons/minimize-2.svg?raw';
import minus from 'lucide-static/icons/minus.svg?raw';
import moon from 'lucide-static/icons/moon.svg?raw';
import panes from 'lucide-static/icons/rows-2.svg?raw';
import paste from 'lucide-static/icons/clipboard-paste.svg?raw';
import pause from 'lucide-static/icons/pause.svg?raw';
import pencil from 'lucide-static/icons/pencil.svg?raw';
import play from 'lucide-static/icons/play.svg?raw';
import plus from 'lucide-static/icons/plus.svg?raw';
import printer from 'lucide-static/icons/printer.svg?raw';
import redo from 'lucide-static/icons/redo-2.svg?raw';
import refresh from 'lucide-static/icons/refresh-cw.svg?raw';
import save from 'lucide-static/icons/save.svg?raw';
import scale from 'lucide-static/icons/move-vertical.svg?raw';
import search from 'lucide-static/icons/search.svg?raw';
import settings from 'lucide-static/icons/settings.svg?raw';
import swap from 'lucide-static/icons/arrow-right-left.svg?raw';
import sun from 'lucide-static/icons/sun.svg?raw';
import tableSvg from 'lucide-static/icons/table-2.svg?raw';
import template from 'lucide-static/icons/layout-template.svg?raw';
import toBack from 'lucide-static/icons/send-to-back.svg?raw';
import toFront from 'lucide-static/icons/bring-to-front.svg?raw';
import trash from 'lucide-static/icons/trash-2.svg?raw';
import undo from 'lucide-static/icons/undo-2.svg?raw';
import user from 'lucide-static/icons/circle-user-round.svg?raw';
import x from 'lucide-static/icons/x.svg?raw';
import folderSvg from 'lucide-static/icons/folder-open.svg?raw';
import infoSvg from 'lucide-static/icons/info.svg?raw';
import keySvg from 'lucide-static/icons/key-round.svg?raw';
import keyboardSvg from 'lucide-static/icons/keyboard.svg?raw';
import languagesSvg from 'lucide-static/icons/languages.svg?raw';
import layoutSvg from 'lucide-static/icons/layout-grid.svg?raw';
import linkSvg from 'lucide-static/icons/link-2.svg?raw';
import logoutSvg from 'lucide-static/icons/log-out.svg?raw';
import noteSvg from 'lucide-static/icons/notebook-pen.svg?raw';
import warningSvg from 'lucide-static/icons/triangle-alert.svg?raw';
import clockSvg from 'lucide-static/icons/clock.svg?raw';
import commandSvg from 'lucide-static/icons/command.svg?raw';
import starSvg from 'lucide-static/icons/star.svg?raw';
import externalSvg from 'lucide-static/icons/external-link.svg?raw';
import downloadSvg from 'lucide-static/icons/download.svg?raw';
import eraserSvg from 'lucide-static/icons/eraser.svg?raw';
import uploadSvg from 'lucide-static/icons/upload.svg?raw';
import bellSvg from 'lucide-static/icons/bell.svg?raw';
import bellOffSvg from 'lucide-static/icons/bell-off.svg?raw';

const icons = new Map<string, string>();

/** Adds build-time SVG sources (never network or user text). Lazy features register their own. */
export function registerIcons(map: Record<string, string>): void {
  for (const [name, svg] of Object.entries(map)) icons.set(name, svg);
}

/** Source of a 24×24 stroke icon drawn by us. */
export const strokeIcon = (body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

registerIcons({
  download: downloadSvg,
  external: externalSvg,
  eraser: eraserSvg,
  upload: uploadSvg,
  alarm,
  'arrow-down': arrowDown,
  'arrow-up': arrowUp,
  calendar,
  camera,
  chart,
  check,
  'chevron-down': chevronDown,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  'chevron-up': chevronUp,
  code,
  collapse,
  compare,
  copy,
  crosshair,
  ellipsis,
  expand,
  eye,
  'eye-off': eyeOff,
  fullscreen,
  globe,
  indicators,
  latest,
  layers,
  list,
  maximize,
  menu,
  minimize,
  minus,
  moon,
  panes,
  paste,
  pause,
  pencil,
  play,
  plus,
  printer,
  redo,
  refresh,
  save,
  scale,
  search,
  settings,
  sort,
  swap,
  sun,
  table: tableSvg,
  template,
  'to-back': toBack,
  'to-front': toFront,
  trash,
  undo,
  user,
  x,
  folder: folderSvg,
  info: infoSvg,
  key: keySvg,
  keyboard: keyboardSvg,
  languages: languagesSvg,
  layout: layoutSvg,
  link: linkSvg,
  note: noteSvg,
  logout: logoutSvg,
  warning: warningSvg,
  clock: clockSvg,
  command: commandSvg,
  star: starSvg,
  dot: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="6"/></svg>',
  'star-on': starSvg.replace('fill="none"', 'fill="currentColor"'),
  ladder: strokeIcon('<path d="M12 3v18"/><path d="M8 6H5"/><path d="M8 11H3"/><path d="M8 16H6"/><path d="M16 6h3"/><path d="M16 11h2"/><path d="M16 16h5"/>'),
  bell: bellSvg,
  'bell-off': bellOffSvg,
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
