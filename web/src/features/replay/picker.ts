import type { ChartController } from '../../chart/controller';
import { countUntil } from '../../chart/data';
import type { PointerInfo } from '../../chart/pointer';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { intervalSeconds, isIntraday } from '../../core/time';
import { h, setText } from '../../ui/dom';
import { pushOverlay } from '../../ui/overlay-open';

/** A line under the pointer, on the other charts too when they start `together`; a click takes the bar it stands on. */
export function pickBar(list: readonly ChartController[], together: () => boolean, onPick: (c: ChartController, time: number) => void, onCancel: () => void): () => void {
  const off = new Disposer();
  const stop = (): void => off.dispose();
  const lines = new Map<ChartController, (bar: number | null) => void>();
  for (const c of list) {
    const label = h('span', { class: 'replay-pick-label' });
    const el = h('div', { class: 'replay-pick', hidden: true }, label);
    c.root.append(el);
    const barAt = (p: PointerInfo): number | null => {
      const n = c.data.length;
      const at = p.area === 'priceAxis' ? null : c.time.xToLogical(p.paneX);
      return at === null || n === 0 ? null : Math.max(0, Math.min(n - 1, Math.round(at)));
    };
    lines.set(c, (i) => {
      const x = i === null ? null : c.time.logicalToX(i + 0.5);
      const pane = c.panes.rects()[0];
      el.hidden = x === null || !pane;
      if (el.hidden || x === null || i === null || !pane) return;
      el.style.left = `${Math.max(0, pane.left + x)}px`;
      el.style.width = `${Math.max(0, pane.width - x)}px`;
      setText(label, `${t('replay.pick.label')} · ${c.formatTime(c.data.bars[i].srcTo)}`);
      label.classList.toggle('flip', x > pane.width - 230);
    });
    const draw = (p: PointerInfo | null): void => {
      const i = p && barAt(p);
      lines.get(c)?.(i);
      const end = i === null || !together() ? null : endOf(c, i);
      for (const [other, line] of lines) if (other !== c) line(end === null ? null : lastBar(other, end));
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

/** When a bar is over, which is when the replay begins: a day when the next one opens. */
function endOf(c: ChartController, i: number): number {
  const next = c.data.bars[i + 1]?.time ?? Infinity;
  return isIntraday(c.tf) ? Math.min(next, c.data.bars[i].srcTo + intervalSeconds(c.tf)) : next;
}

/** The last bar that began before a time; null when its bars begin later. */
function lastBar(c: ChartController, end: number): number | null {
  const n = countUntil(c.data.bars, end - 1);
  return n > 0 ? n - 1 : null;
}
