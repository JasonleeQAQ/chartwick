import type { ChartController } from '../chart/controller';
import { t } from '../core/i18n';
import { h } from '../ui/dom';

export interface Picked {
  /** When the bar opens, in seconds */
  time: number;
  price: number;
}

/** Waits for a click into a pane of the chart; null when Escape or the button ended it. */
export function pickOnChart(c: ChartController, text: string): Promise<Picked | null> {
  return new Promise((resolve) => {
    const cancel = h('button', { type: 'button', class: 'btn sm', on: { click: () => done(null) } }, t('common.cancel'));
    const bar = h('div', { class: 'ind-pick', role: 'status', data: { overChart: '' } }, h('span', null, text), cancel);
    c.root.append(bar);
    const off = c.pointer.use(
      {
        down: (p) => {
          if (p.area !== 'pane' || p.button !== 0 || p.time === null || p.price === null) return false;
          const i = Math.max(0, Math.min(c.data.length - 1, Math.round(p.logical ?? 0)));
          const inside = (p.logical ?? 0) < c.data.length;
          done({ time: inside ? c.data.bars[i].srcFrom : Math.round(p.time), price: c.roundToTick(p.price) });
          return true;
        },
        hover: (p) => (p?.area === 'pane' ? 'crosshair' : null),
      },
      { order: -10 },
    );
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      done(null);
    };
    window.addEventListener('keydown', onKey, true);
    const done = (v: Picked | null): void => {
      window.removeEventListener('keydown', onKey, true);
      bar.remove();
      // The gesture is still under way: the handler has to see its end.
      setTimeout(off, 0);
      resolve(v);
    };
  });
}
