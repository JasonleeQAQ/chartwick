import type { ChartController } from '../chart/controller';
import type { PaneRect } from '../chart/panes';
import { HIT, type ChartPlugin } from '../chart/plugins';
import type { PointerInfo } from '../chart/pointer';
import { t } from '../core/i18n';
import { session } from '../drawing/session';
import { h, setText } from '../ui/dom';
import { onEscape } from '../ui/escape';
import './drag.css';
import * as edits from './edits';
import { indicatorsOf, type IndicatorManager } from './manager';
import { isNative } from './native/registry';

/** Where an indicator would go that is let go here. */
export type Drop = { to: 'pane'; pane: string } | { to: 'new'; pane: string; below: boolean } | { to: 'scale'; pane: string; side: 'left' | 'right' };

/** The strip along the edge of a pane that stands for a new one */
const EDGE = 22;
const SLOP = 5;

/** What is at a place of the chart. `own`: the pane it is in, `alone`: with nothing else in it. */
export function dropAt(rects: readonly PaneRect[], x: number, y: number, width: number, own: string, alone: boolean): Drop | null {
  const i = rects.findIndex((r) => y >= r.top && y <= r.top + r.height);
  const r = rects[i];
  if (!r || x < 0 || x > width) return null;
  if (r.id === own && (x < r.left || x > r.left + r.width)) return { to: 'scale', pane: own, side: x < r.left ? 'left' : 'right' };
  const edge = Math.min(EDGE, r.height * 0.22);
  const above = y - r.top < edge;
  if (above || r.top + r.height - y < edge) {
    // The same gap for the pane over it and the one under it.
    const up = above && i > 0 ? rects[i - 1] : r;
    const below = !above || i > 0;
    const next = rects[i + (above ? 0 : 1)];
    return alone && (up.id === own || (below && next?.id === own)) ? null : { to: 'new', pane: up.id, below };
  }
  return r.id === own ? null : { to: 'pane', pane: r.id };
}

/** Moves an indicator by its name in the legend, or by the curve of the chosen one: into another pane, a new one, or to a price scale. */
export class IndicatorDragPlugin implements ChartPlugin {
  readonly id = 'indicator-drag';

  attach(c: ChartController): (() => void) | void {
    const m = indicatorsOf(c);
    if (!m) return;
    const words = h('span', { class: 'ind-drop-text' });
    const place = h('div', { class: 'ind-drop', hidden: true }, words);
    const name = h('div', { class: 'ind-drag-name', hidden: true });
    c.root.append(place, name);
    let drag: { key: string; x: number; y: number; moved: boolean; drop: Drop | null } | null = null;

    const movable = (key: string | undefined): key is string => key !== undefined && m.get(key) !== undefined && !isNative(m.get(key)?.id);
    const begin = (key: string, clientX: number, clientY: number): void => void (drag = { key, x: clientX, y: clientY, moved: false, drop: null });
    const move = (clientX: number, clientY: number): void => {
      if (!drag || (!drag.moved && Math.hypot(clientX - drag.x, clientY - drag.y) < SLOP)) return;
      if (!drag.moved) setText(name, m.label(drag.key));
      drag.moved = true;
      const { x, y } = c.pointer.locate(clientX, clientY);
      const own = m.paneOf(drag.key);
      const drop = dropAt(c.panes.rects(), x, y, c.pointer.box().width, own, !edits.sharesPane(m, drag.key));
      drag.drop = drop && useful(c, m, drag.key, drop) ? drop : null;
      show(place, words, c, drag.drop);
      name.hidden = false;
      // At the right edge it stands on the other side of the pointer.
      const left = x + 12 + name.offsetWidth > c.pointer.box().width ? x - 12 - name.offsetWidth : x + 12;
      name.style.transform = `translate(${Math.round(left)}px, ${Math.round(y + 14)}px)`;
    };
    const end = (keep: boolean): boolean => {
      const d = drag;
      drag = null;
      place.hidden = name.hidden = true;
      if (keep && d?.drop) carryOut(c, m, d.key, d.drop);
      return d?.moved === true;
    };

    const byName = (ev: PointerEvent): void => {
      const title = (ev.target as Element).closest<HTMLElement>('.legend-title');
      const key = title?.closest<HTMLElement>('.legend-row')?.dataset.row;
      if (!title || ev.button !== 0 || ev.pointerType === 'touch' || !movable(key)) return;
      begin(key, ev.clientX, ev.clientY);
      const { pointerId } = ev;
      title.setPointerCapture(pointerId);
      const go = (e: PointerEvent): void => move(e.clientX, e.clientY);
      const stop = (keep: boolean): void => {
        title.removeEventListener('pointermove', go);
        title.removeEventListener('pointerup', up);
        title.removeEventListener('pointercancel', lost);
        deaf();
        // The click that comes of it does not choose the indicator.
        if (!end(keep)) return;
        const mute = (e: Event): void => e.stopImmediatePropagation();
        window.addEventListener('click', mute, true);
        const off = (): void => void setTimeout(() => window.removeEventListener('click', mute, true));
        if (keep) off();
        else window.addEventListener('pointerup', off, { once: true, capture: true });
      };
      const up = (): void => stop(true);
      const lost = (): void => stop(false);
      const deaf = onEscape(() => stop(false));
      title.addEventListener('pointermove', go);
      title.addEventListener('pointerup', up);
      title.addEventListener('pointercancel', lost);
    };
    c.root.addEventListener('pointerdown', byName);

    /** The chosen indicator, when p is on one of its lines: columns fill the pane, and there one scrolls. */
    const onCurve = (p: PointerInfo): string | null => {
      const key = m.selection;
      if (p.touch || p.area !== 'pane' || session.tool || !key || !movable(key)) return null;
      const hit = c.hitTest(p);
      const plot = hit?.target === 'indicator' && hit.ids?.[0] === key ? (hit.data as { plot?: number }).plot : undefined;
      const style = m.raw(key)?.plots.find((x) => x.index === plot)?.style;
      return style && style !== 'columns' && style !== 'histogram' ? key : null;
    };
    const off = [
      c.pointer.use(
        {
          clicks: true,
          escape: true,
          down: (p) => {
            const key = p.button === 0 && !p.shift && !p.ctrl ? onCurve(p) : null;
            if (key) begin(key, p.clientX, p.clientY);
            return key !== null;
          },
          move: (p) => move(p.clientX, p.clientY),
          up: () => void end(true),
          cancel: () => void end(false),
        },
        { order: HIT.indicator },
      ),
    ];
    return () => {
      off.forEach((f) => f());
      c.root.removeEventListener('pointerdown', byName);
      place.remove();
      name.remove();
    };
  }
}

/** Would it change anything? */
function useful(c: ChartController, m: IndicatorManager, key: string, d: Drop): boolean {
  if (d.to === 'new') return !c.panes.maximisedPane;
  return d.to === 'pane' || m.scaleOf(key) !== scaleAt(c, d.side);
}

const scaleAt = (c: ChartController, side: 'left' | 'right'): 'pane' | 'second' => (side === c.scales.side() ? 'pane' : 'second');

function carryOut(c: ChartController, m: IndicatorManager, key: string, d: Drop): void {
  if (d.to === 'pane') edits.moveTo(m, key, d.pane);
  else if (d.to === 'scale') edits.setScale(m, key, scaleAt(c, d.side));
  else edits.moveBeside(m, key, d.pane, d.below);
}

function show(el: HTMLElement, words: HTMLElement, c: ChartController, d: Drop | null): void {
  const r = d && c.panes.rect(d.pane);
  el.hidden = !r;
  if (!d || !r) return;
  el.dataset.to = d.to;
  setText(words, t(d.to === 'scale' ? `ind.drag.${d.side}` : `ind.drag.${d.to}`));
  const width = c.pointer.box().width;
  const box =
    d.to === 'new'
      ? { left: r.left, top: r.top + (d.below ? r.height : 0) - 1, width: r.width, height: 3 }
      : d.to === 'pane'
        ? r
        : { top: r.top, height: r.height, left: d.side === 'left' ? 0 : r.left + r.width, width: d.side === 'left' ? r.left : width - r.left - r.width };
  Object.assign(el.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${Math.max(box.width, 8)}px`, height: `${box.height}px` });
}
