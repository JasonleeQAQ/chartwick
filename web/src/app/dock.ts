import { Disposer } from '../core/events';
import { t } from '../core/i18n';
import { panels, type PanelArea, type PanelInstance } from '../panels/registry';
import { menuTarget } from '../ui/contextmenu';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { createSplitter } from '../ui/splitter';

export const SIZE: Record<PanelArea, { dflt: number; min: number; max: () => number }> = {
  right: { dflt: 300, min: 220, max: () => Math.min(720, window.innerWidth * 0.6) },
  bottom: { dflt: 260, min: 120, max: () => window.innerHeight * 0.75 },
  float: { dflt: 640, min: 320, max: () => window.innerWidth - 20 },
};

/** The panels that exist already; one moves from dock to dock with everything in it. */
export type Rooms = Map<string, { host: HTMLElement; inst: PanelInstance | null }>;

/** What app/beside.ts adds to a panel at the side when it has been made */
export const dressed: { up: ((host: HTMLElement) => void) | null } = { up: null };

/** Room for the open panel of one area. Panels are made when first opened and kept until the end. */
export class Dock {
  readonly el: HTMLElement;
  private readonly off = new Disposer();
  /** From top to bottom */
  private shown: string[] = [];
  private readonly middle: HTMLElement | null = null;

  constructor(
    private readonly area: PanelArea,
    private readonly made: Rooms,
  ) {
    const right = area === 'right';
    let from = 0;
    this.el = h(
      'section',
      { class: `dock dock-${area}`, hidden: true },
      area === 'float' ? floatHead(() => this.el) : createSplitter({
        axis: right ? 'x' : 'y',
        className: 'dock-split',
        onStart: () => (from = this.size),
        // Both docks grow towards the charts.
        onDrag: (d) => this.resize(from - d),
        onEnd: () => panels.setSize(area, this.size),
        onReset: () => panels.setSize(area, null),
      }),
    );
    if (right) {
      let part = 0;
      this.middle = createSplitter({
        axis: 'y',
        className: 'dock-middle',
        onStart: () => (part = panels.share),
        onDrag: (d) => {
          panels.setShare(part + d / Math.max(1, this.el.clientHeight));
          this.divide();
        },
        onReset: () => {
          panels.setShare(0.5);
          this.divide();
        },
      });
      this.middle.hidden = true;
      this.el.append(this.middle);
    }
    this.off.add(
      panels.events.on('open', (o) => {
        if (o.area === area) this.sync();
      }),
      panels.events.on('full', () => this.sync()),
      panels.events.on('size', (a) => {
        if (a === area) this.resize(panels.size(area, SIZE[area].dflt));
      }),
    );
    this.resize(panels.size(area, SIZE[area].dflt));
  }

  private size = 0;

  private resize(px: number): void {
    const { min, max } = SIZE[this.area];
    this.size = Math.round(Math.max(min, Math.min(px, max())));
    this.el.style.setProperty('--size', `${this.size}px`);
  }

  sync(): void {
    const top = panels.current(this.area);
    const filled = panels.full && panels.get(top ?? '')?.movable === true;
    const want = [top, this.area === 'right' && !filled ? panels.below : null].filter((x) => x !== null);
    if (want.join() === this.shown.join()) return this.mark();
    const show = (id: string, on: boolean): void => {
      const p = this.made.get(id);
      if (!p) return;
      p.host.hidden = !on;
      p.inst?.shown?.(on);
    };
    const were = this.shown;
    this.shown = want;
    for (const id of were) if (!want.includes(id)) show(id, false);
    this.el.hidden = top === null;
    this.resize(panels.size(this.area, SIZE[this.area].dflt));
    for (const id of want) {
      const there = this.made.get(id);
      if (there && there.host.parentElement !== this.el) this.el.append(there.host);
      if (!there) void this.make(id);
      if (!were.includes(id)) show(id, true);
    }
    this.divide();
    this.mark();
  }

  /** Puts two panels one over the other. They keep their places in the page: moved there, they would lose where they were scrolled to. */
  private divide(): void {
    if (!this.middle) return;
    const two = this.shown.length > 1;
    this.middle.hidden = !two;
    this.shown.forEach((id, i) => {
      const { style } = this.made.get(id)?.host ?? {};
      if (!style) return;
      style.order = String(2 * i);
      style.flex = two ? `${i === 0 ? panels.share : 1 - panels.share} 1 0` : '';
    });
  }

  private mark(): void {
    const d = panels.get(this.shown[0] ?? '');
    this.el.classList.toggle('is-full', panels.full && d?.movable === true);
    const title = this.el.querySelector('.float-title');
    if (title && d) title.textContent = t(d.title);
  }

  private async make(id: string): Promise<void> {
    const def = panels.get(id);
    if (!def) return;
    const host = h('div', { class: 'panel', data: { panel: id }, role: 'region', 'aria-label': t(def.title) });
    const entry: { host: HTMLElement; inst: PanelInstance | null } = { host, inst: null };
    this.made.set(id, entry);
    this.el.append(host);
    let inst: PanelInstance;
    try {
      inst = await def.create(host);
    } catch (err) {
      console.warn(`panel "${id}" could not be made`, err);
      const again = (): void => {
        host.remove();
        void this.make(id);
      };
      host.replaceChildren(h('div', { class: 'panel-failed', role: 'alert' }, t('panel.failed', { error: (err as Error).message }), h('button', { type: 'button', class: 'btn', on: { click: again } }, t('common.retry'))));
      return;
    }
    // The workspace may be gone by the time the code arrives.
    if (this.made.get(id) === entry) {
      entry.inst = inst;
      if (this.area === 'right') dressed.up?.(host);
    } else inst.destroy();
  }

  destroy(): void {
    this.off.dispose();
    this.el.remove();
  }
}

/** Handle of the floating window. It is dragged by the head and sized at its corner (CSS). */
function floatHead(win: () => HTMLElement): HTMLElement {
  let grip: { x: number; y: number } | null = null;
  const head = h(
    'div',
    { class: 'float-head' },
    h('span', { class: 'float-title' }),
    h('span', { class: 'spacer' }),
    h('button', { type: 'button', class: 'icon-btn sm', tip: t('common.close'), on: { click: () => panels.close('float') } }, icon('x')),
  );
  head.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || (ev.target as Element).closest('button')) return;
    const box = win().getBoundingClientRect();
    grip = { x: ev.clientX - box.left, y: ev.clientY - box.top };
    head.setPointerCapture(ev.pointerId);
  });
  head.addEventListener('pointermove', (ev) => {
    if (!grip) return;
    const { style, offsetWidth } = win();
    // The head stays within reach.
    style.left = `${Math.max(80 - offsetWidth, Math.min(ev.clientX - grip.x, window.innerWidth - 80))}px`;
    style.top = `${Math.max(0, Math.min(ev.clientY - grip.y, window.innerHeight - 40))}px`;
  });
  const drop = (): void => void (grip = null);
  head.addEventListener('pointerup', drop);
  head.addEventListener('pointercancel', drop);
  return head;
}

/** Buttons that open the panels of an area; the icon strip at the right, tabs at the bottom. */
export function panelButtons(area: PanelArea, className: string, withText: boolean): { el: HTMLElement; destroy(): void } {
  const el = h('div', { class: className, role: 'toolbar' });
  const draw = (): void => {
    el.replaceChildren(
      // A floating panel keeps its button at the bottom.
      ...[...panels.list(area), ...(area === 'bottom' ? panels.list('float') : [])].map((d) => {
        const open = panels.isOpen(d.id);
        const badge = panels.badge(d.id);
        const b = h(
          'button',
          {
            type: 'button',
            class: `panel-btn${open ? ' active' : ''}${d.spare ? ' not-phone' : ''}`,
            tip: t(d.title),
            tipKeys: d.keys?.[0],
            'aria-pressed': String(open),
            data: { panelButton: d.id, tipSide: area === 'right' ? 'left' : 'top' },
            on: { click: () => panels.toggle(d.id) },
          },
          icon(d.icon),
          withText ? h('span', { class: 'panel-btn-text' }, t(d.title)) : null,
          badge ? h('span', { class: 'badge' }, badge) : null,
        );
        menuTarget(b, () => ({ target: 'panel.tab', ids: [d.id], title: t(d.title) }));
        return b;
      }),
    );
  };
  draw();
  const off = [panels.events.on('list', draw), panels.events.on('open', draw), panels.events.on('badges', draw)];
  return { el, destroy: () => off.forEach((f) => f()) };
}
