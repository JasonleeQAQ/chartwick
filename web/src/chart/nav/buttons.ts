import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import './messages';
import './nav.css';

const ZONE = 130;
/** Room for the event marks under the buttons */
const LIFT = 30;
/** In a lower pane they would lie on the names and buttons of its study. */
const LOW = 110;

/** Zoom and scroll buttons low on the chart, and the way back to the newest bar. */
export class NavButtonsPlugin implements ChartPlugin {
  readonly id = 'nav-buttons';

  attach(c: ChartController): () => void {
    const make = (id: string, name: string, cls = 'icon-btn'): HTMLButtonElement => {
      const cmd = commands.get(id);
      return h('button', { type: 'button', class: cls, tip: t(cmd?.title ?? id), tipKeys: cmd?.keys?.[0], data: { command: id }, on: { click: () => commands.run(id, { chart: c }) } }, icon(name));
    };
    const bar = h(
      'div',
      { class: 'nav-buttons', data: { overChart: '' } },
      make('chart.zoomOut', 'minus'),
      make('chart.zoomIn', 'plus'),
      make('chart.scrollLeft', 'chevron-left'),
      make('chart.scrollRight', 'chevron-right'),
      make('chart.reset', 'refresh'),
    );
    const latest = make('chart.latest', 'latest', 'icon-btn nav-latest');
    latest.dataset.overChart = '';
    latest.hidden = true;
    c.root.append(bar, latest);

    const place = (): void => {
      const rects = c.panes.rects();
      const last = rects.at(-1);
      if (!last) return;
      const below = c.root.clientHeight - last.top - last.height;
      const tall = rects.slice().reverse().find((r) => r.height >= LOW) ?? last;
      bar.style.bottom = `${c.root.clientHeight - tall.top - tall.height + LIFT}px`;
      bar.style.left = `${last.left + last.width / 2}px`;
      latest.style.bottom = `${below + LIFT}px`;
      latest.style.right = `${c.root.clientWidth - last.left - last.width + 10}px`;
    };
    const look = (): void => {
      const { navButtons, paneButtons } = c.settings.get().canvas;
      bar.dataset.show = navButtons;
      c.root.dataset.paneButtons = paneButtons;
    };
    const follow = (): void => {
      latest.hidden = c.data.length === 0 || c.atLatest;
    };
    const move = (ev: PointerEvent): void => {
      bar.classList.toggle('near', ev.pointerType !== 'touch' && c.pointer.box().bottom - ev.clientY < ZONE + 30);
    };
    const leave = (): void => bar.classList.remove('near');
    c.root.addEventListener('pointermove', move, { passive: true });
    c.root.addEventListener('pointerleave', leave);
    look();
    place();
    const off = [
      c.events.on('panes', place),
      c.events.on('settings', () => {
        look();
        place();
      }),
      c.events.on('range', follow),
      c.events.on('bars', follow),
    ];
    return () => {
      off.forEach((f) => f());
      c.root.removeEventListener('pointermove', move);
      c.root.removeEventListener('pointerleave', leave);
      bar.remove();
      latest.remove();
    };
  }
}
