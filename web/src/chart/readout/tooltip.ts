import { perFrame } from '../../core/scheduler';
import { h } from '../../ui/dom';
import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import './readout.css';
import { readings } from './rows';

const GAP = 16;

/** A small card with the values, beside the cursor. */
export class TooltipPlugin implements ChartPlugin {
  readonly id = 'tooltip';

  attach(c: ChartController): () => void {
    const card = h('div', { class: 'readout-card', hidden: true, 'aria-hidden': 'true' });
    c.root.append(card);
    const draw = perFrame(() => {
      const x = c.crosshair;
      const rect = x?.own && x.index !== undefined && c.settings.get().status.tooltip ? c.panes.rect(x.pane) : null;
      const at = x && rect ? c.time.logicalToX(x.logical) : null;
      card.hidden = at === null;
      if (!x || !rect || at === null) return;
      card.replaceChildren(
        ...readings(c, x.index ?? null).map((g, n) =>
          h(
            'div',
            { class: 'readout-group' },
            n > 0 ? h('div', { class: 'readout-title' }, g.color ? h('i', { style: { background: g.color } }) : null, h('span', null, g.title)) : null,
            g.items.map((r) => h('div', { class: 'readout-row' }, h('span', null, r.label), h('b', { style: { color: r.color ?? '' } }, r.text))),
          ),
        ),
      );
      const { clientWidth: w, clientHeight: ht } = c.root;
      const px = rect.left + at;
      const left = px + GAP + card.offsetWidth > w ? px - GAP - card.offsetWidth : px + GAP;
      const top = Math.min(rect.top + x.y + GAP, ht - card.offsetHeight - 4);
      card.style.transform = `translate(${Math.max(4, Math.round(left))}px, ${Math.max(4, Math.round(top))}px)`;
    });
    const off = (['crosshair', 'settings', 'bars'] as const).map((k) => c.events.on(k, () => draw()));
    return () => {
      draw.cancel();
      off.forEach((f) => f());
      card.remove();
    };
  }
}
