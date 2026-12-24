import { Disposer } from '../core/events';
import { t } from '../core/i18n';
import { workspace } from '../layout/workspace';
import { panels } from '../panels/registry';
import { h, isLow, isPhone, TABLET_MAX } from '../ui/dom';
import { icon } from '../ui/icons';
import { menu } from './complete';
import { Dock, panelButtons, type Rooms } from './dock';
import { chartStrip, leftToolbar, type ToolbarSlot } from './slots';
import { createStatusBar } from './statusbar';
import { createTopBar } from './topbar';

const narrow = (): boolean => window.innerWidth <= TABLET_MAX;

/** The frame around the charts: top bar, tools at the left, panels at the right and bottom, status bar. */
export class Shell {
  private readonly off = new Disposer();
  private readonly rooms: Rooms = new Map();
  private readonly right = new Dock('right', this.rooms);
  private readonly bottom = new Dock('bottom', this.rooms);
  private readonly float = new Dock('float', this.rooms);

  constructor(root: HTMLElement) {
    // On phones and tablets a panel covers the chart, so none is open at the start.
    if (narrow() && !panels.beside) panels.close('right');
    else if (!narrow()) panels.preset('right', 'watchlist');
    if (isPhone() || isLow()) panels.close('bottom');

    const top = createTopBar();
    const status = createStatusBar();
    const rail = panelButtons('right', 'rail-buttons', false);
    const left = toolbar(leftToolbar, 'left-bar');
    const strip = toolbar(chartStrip, 'chart-strip');
    // A bar with buttons, once something is in it: messages stand above it.
    strip.el.dataset.lift = '';
    const more = h(
      'button',
      { type: 'button', class: 'panel-btn only-phone', 'aria-label': t('app.menu'), data: { command: 'app.menu' }, on: { click: () => menu('openAppMenu', more) } },
      icon('menu'),
    );
    const phoneTabs = panelButtons('bottom', 'rail-buttons only-phone', false);
    const leave = h('button', { type: 'button', class: 'icon-btn full-exit', tip: t('app.fullscreen.exit'), tipKeys: 'Escape', on: { click: () => void document.exitFullscreen() } }, icon('minimize'));
    const scrim = h('div', { class: 'dock-scrim', on: { click: () => panels.close('right') } });
    root.replaceChildren(
      h(
        'div',
        { class: 'shell' },
        top.el,
        left.el,
        h('main', { class: 'center' }, workspace.el, strip.el, this.bottom.el),
        scrim,
        this.right.el,
        this.float.el,
        h('nav', { class: 'rail' }, rail.el, phoneTabs.el, more),
        status.el,
        leave,
      ),
    );
    const frame = root.firstElementChild as HTMLElement;
    const mark = (): void => {
      frame.classList.toggle('right-open', panels.current('right') !== null);
      frame.classList.toggle('bottom-open', panels.current('bottom') !== null);
      frame.classList.toggle('beside', panels.beside && panels.current('right') !== null);
    };
    mark();
    const full = (): void => void frame.classList.toggle('full', document.fullscreenElement === document.documentElement);
    full();
    this.off.listen(document, 'fullscreenchange', full);
    this.off.add(
      panels.events.on('open', mark),
      () => [top, status, rail, phoneTabs, left, strip].forEach((x) => x.destroy()),
      () => root.replaceChildren(),
    );
  }

  /** The layout is there: panels may ask for the active chart now. */
  ready(): void {
    this.right.sync();
    this.bottom.sync();
    this.float.sync();
  }

  destroy(): void {
    [this.right, this.bottom, this.float].forEach((d) => d.destroy());
    for (const p of this.rooms.values()) p.inst?.destroy();
    this.rooms.clear();
    this.off.dispose();
  }
}

function toolbar(slot: ToolbarSlot, className: string): { el: HTMLElement; destroy(): void } {
  const el = h('div', { class: className, role: 'toolbar', data: { tipSide: 'right' } });
  let off: Array<() => void> = [];
  const clear = (): void => {
    off.forEach((f) => f());
    off = [];
    el.replaceChildren();
  };
  const draw = (): void => {
    clear();
    el.hidden = slot.list().length === 0 && !slot.expected;
    for (const p of slot.list()) {
      const host = h('div', { class: 'toolbar-part', data: { part: p.id } });
      el.append(host);
      const undo = p.create(host);
      if (undo) off.push(undo);
    }
  };
  draw();
  const stop = slot.events.on('changed', draw);
  return {
    el,
    destroy: () => {
      stop();
      clear();
    },
  };
}
