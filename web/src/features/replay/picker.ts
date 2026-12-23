import type { ChartController } from '../../chart/controller';
import type { PointerInfo } from '../../chart/pointer';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import { pushOverlay } from '../../ui/overlay';

/** A line under the pointer on every chart; a click takes the bar it stands on. */
export function pickBar(list: readonly ChartController[], onPick: (c: ChartController, time: number) => void, onCancel: () => void): () => void {
  const off = new Disposer();
  const stop = (): void => off.dispose();
  for (const c of list) {
    const label = h('span', { class: 'replay-pick-label' });
    const el = h('div', { class: 'replay-pick', hidden: true }, label);
    c.root.append(el);
    const barAt = (p: PointerInfo): number | null => {
      const n = c.data.length;
      const at = p.area === 'priceAxis' ? null : c.time.xToLogical(p.paneX);
      return at === null || n === 0 ? null : Math.max(0, Math.min(n - 1, Math.round(at)));
    };
    const draw = (p: PointerInfo | null): void => {
      const i = p && barAt(p);
      const x = i === null || i === undefined ? null : c.time.logicalToX(i + 0.5);
      const pane = c.panes.rects()[0];
      el.hidden = x === null || !pane;
      if (el.hidden || x === null || i === null || !pane) return;
      el.style.left = `${Math.max(0, pane.left + x)}px`;
      el.style.width = `${Math.max(0, pane.width - x)}px`;
      setText(label, `${t('replay.pick.label')} · ${c.formatTime(c.data.bars[i].srcTo)}`);
      label.classList.toggle('flip', x > pane.width - 230);
    };
    const take = (p: PointerInfo): void => {
      const i = barAt(p);
      if (i === null) return;
      stop();
      onPick(c, c.data.bars[i].srcTo);
    };
    off.add(
      c.pointer.use(
        {
          down: (p) => {
            draw(p);
            return p.button === 0;
          },
          move: draw,
          up: take,
          hover: (p) => {
            draw(p);
            return p && 'col-resize';
          },
          menu: () => {
            stop();
            onCancel();
            return true;
          },
        },
        { order: -10 },
      ),
      () => el.remove(),
    );
  }
  off.add(
    pushOverlay({
      el: document.createElement('div'),
      dismiss: () => {
        stop();
        onCancel();
      },
      modal: false,
    }),
  );
  return stop;
}
