import { contextMenus, type MenuContext } from '../../core/contextmenu';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { ChartController, CrosshairInfo } from '../controller';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import type { PointerInfo } from '../pointer';

const SIZE = 20;
/** Down to here the buttons of the pane take the place, when there are several panes. */
const TOOLS = 42;
/** From the pointer to the "+" beside it */
const BESIDE = 10;

/** Opens what can be done at a price: with the "+" where the crosshair meets the price scale, or with Ctrl+Alt and a click anywhere. */
export class PlusPlugin implements ChartPlugin {
  readonly id = 'plus';

  attach(c: ChartController): () => void {
    const off = new Disposer();
    const open = (at: { pane: string; price: number | null; time: number | null }, x: number, y: number, origin: MenuContext['origin']): void => {
      const { pane, price, time } = at;
      if (price === null) return;
      contextMenus.open({ target: 'chart.plus', chart: c, pane, price: pane === MAIN ? c.roundToTick(price) : price, time: time ?? undefined, title: c.formatPrice(price), x, y, origin });
    };
    this.onScale(c, off, open);
    this.atPointer(c, off, open);
    return () => off.dispose();
  }

  private onScale(c: ChartController, off: Disposer, open: Open): void {
    let at: CrosshairInfo | null = null;
    const btn = h('button', { type: 'button', class: 'plus-btn', tip: t('chart.plus'), hidden: true, tabIndex: -1, data: { overChart: '' } }, icon('plus'));
    c.root.append(btn);
    btn.addEventListener('click', (ev) => {
      if (!at) return;
      const r = btn.getBoundingClientRect();
      open(at, r.left, r.bottom, (ev as PointerEvent).pointerType === 'touch' ? 'touch' : 'mouse');
    });
    const hide = (): void => void (btn.hidden = true);
    // A finger leaves with every tap, before its click.
    btn.addEventListener('pointerleave', (ev) => ev.pointerType !== 'touch' && hide());
    off.add(
      c.events.on('crosshair', (x) => {
        const rect = x?.own && x.price !== null && c.settings.get().scales.plus ? c.panes.rect(x.pane) : null;
        // The crosshair leaves when the pointer comes onto the button.
        const taken = x !== null && x.y < TOOLS && c.panes.ids().length > 1 && c.settings.get().canvas.paneButtons !== 'hidden';
        if (!x || !rect || taken) return btn.matches(':hover') ? undefined : hide();
        at = x;
        const left = c.settings.get().scales.side === 'left' ? rect.left + 1 : rect.left + rect.width - SIZE - 1;
        btn.style.transform = `translate(${left}px, ${Math.round(rect.top + x.y - SIZE / 2)}px)`;
        btn.hidden = false;
      }),
      c.events.on('settings', hide),
      c.events.on('panes', hide),
      () => btn.remove(),
    );
  }

  /** The mark only says what a click will do; the crosshair goes on under it and shows the price. */
  private atPointer(c: ChartController, off: Disposer, open: Open): void {
    const mark = h('div', { class: 'plus-mark', hidden: true, 'aria-hidden': 'true' }, icon('plus'));
    c.root.append(mark);
    let over: PointerInfo | null = null;
    let from: PointerInfo | null = null;
    const show = (held: boolean): void => {
      const p = held && over?.area === 'pane' && over.price !== null && !over.touch ? over : null;
      mark.hidden = p === null;
      if (p) mark.style.transform = `translate(${Math.round(p.x + BESIDE)}px, ${Math.round(p.y - BESIDE - SIZE)}px)`;
    };
    const keys = (ev: KeyboardEvent): void => {
      if (over && ['Control', 'Alt', 'Meta'].includes(ev.key)) show((ev.ctrlKey || ev.metaKey) && ev.altKey);
    };
    off.listen(window, 'keydown', keys);
    off.listen(window, 'keyup', keys);
    off.listen(window, 'blur', () => show(false));
    off.add(
      // After an armed drawing tool, before everything that lies on the chart.
      c.pointer.use(
        {
          hover: (p) => {
            over = p;
            show(p !== null && p.ctrl && p.alt);
            return null;
          },
          down: (p) => {
            if (!p.ctrl || !p.alt || p.button !== 0 || p.area !== 'pane' || p.touch) return false;
            from = p;
            return true;
          },
          up: (p) => {
            show(false);
            if (from && Math.hypot(p.x - from.x, p.y - from.y) < 5) open(from, p.clientX, p.clientY, 'mouse');
            from = null;
          },
          cancel: () => (from = null),
        },
        { order: 5 },
      ),
      () => mark.remove(),
    );
  }
}

type Open = (at: { pane: string; price: number | null; time: number | null }, x: number, y: number, origin: MenuContext['origin']) => void;
