import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { isTypingTarget } from '../../core/hotkeys';
import { formatChord } from '../../core/chord-text';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { focusables } from '../../ui/focusables';
import { isOverlayOpen, overlayWatch, topOverlay } from '../../ui/overlay';
import { step } from './step';
import './keynav.css';
import './messages';

interface Region {
  name: string;
  el: HTMLElement;
  /** Arrow keys go from button to button; elsewhere they belong to what is there. */
  bar: boolean;
}

/** Areas of the page in the order Tab goes through them. */
const AREAS: ReadonlyArray<[name: string, selector: string, bar: boolean]> = [
  ['top', '.topbar', true],
  ['tools', '.left-bar', true],
  ['charts', '.workspace', false],
  ['strip', '.chart-strip', true],
  ['bottom', '.dock-bottom', false],
  ['panel', '.dock-right', false],
  ['float', '.dock-float', false],
  ['rail', '.rail', true],
  ['status', '.statusbar', true],
];

const chartRoot = (): HTMLElement | null => charts.active()?.root ?? null;
/** What of an area can have the focus. In the charts it is the chart in use: its own keys work then. */
const stops = (r: Region): HTMLElement[] => (r.name === 'charts' ? [chartRoot()].filter((x) => x !== null) : focusables(r.el));

/** What a button is, also once its bar has drawn it anew. */
const mark = (el: HTMLElement): string => JSON.stringify(Object.entries(el.dataset).sort());

/** Which keys do what, while they do it. */
function hint(where: HTMLElement): HTMLElement {
  const key = (...chords: string[]): HTMLElement[] => chords.map((c) => h('kbd', null, formatChord(c)));
  const part = (text: string, ...chords: string[]): HTMLElement => h('span', null, key(...chords), t(`keynav.hint.${text}`));
  return h('div', { class: 'keynav-hint', role: 'status' }, where, part('move', 'Left', 'Right'), part('region', 'Tab'), part('run', 'Enter'), part('menu', 'Shift+F10'), part('end', 'Escape'));
}

/** The keyboard alone operates the page: Tab goes from area to area, arrows from button to button. */
class KeyNav {
  private off: Disposer | null = null;
  /** Where the focus was last in each area */
  private last = new Map<string, HTMLElement>();
  private now = '';
  private readonly where = h('strong');

  get on(): boolean {
    return this.off !== null;
  }

  start(): void {
    if (this.off) return;
    const off = (this.off = new Disposer());
    const root = document.documentElement;
    const box = hint(this.where);
    const soon = (): void => void setTimeout(this.follow);
    root.classList.add('key-nav');
    document.body.append(box);
    off.add(
      () => root.classList.remove('key-nav'),
      () => box.remove(),
      () => overlayWatch.delete(soon),
    );
    overlayWatch.add(soon);
    off.listen(window, 'keydown', this.key, { capture: true });
    off.listen(window, 'keydown', this.inOverlay);
    off.listen(document, 'focusin', () => this.note(document.activeElement));
    // A button may be drawn anew by its own click.
    off.listen(window, 'click', () => setTimeout(this.follow, 50));
    off.listen(window, 'pointerdown', () => this.stop(false), { capture: true });
    this.last.clear();
    this.enter(this.regions()[0]);
  }

  /** `back`: the focus goes to the chart. */
  stop(back = true): void {
    this.off?.dispose();
    this.off = null;
    if (back) chartRoot()?.focus({ preventScroll: true });
  }

  private regions(): Region[] {
    return AREAS.flatMap(([name, selector, bar]) => {
      const el = document.querySelector<HTMLElement>(`.shell ${selector}`);
      if (!el) return [];
      const r = { name, el, bar };
      return stops(r).length > 0 ? [r] : [];
    });
  }

  private note(el: Element | null): void {
    if (!(el instanceof HTMLElement)) return;
    const area = AREAS.find(([, selector]) => el.closest(`.shell ${selector}`));
    if (!area) return;
    this.last.set(area[0], el);
    this.now = area[0];
    this.where.textContent = t(`keynav.${area[0]}`);
  }

  private enter(r: Region | undefined, end = false): void {
    if (!r) return;
    const list = stops(r);
    const was = this.last.get(r.name);
    const same = was && (list.includes(was) ? was : list.find((x) => Object.keys(x.dataset).length > 0 && mark(x) === mark(was)));
    const to = same ?? list.at(end && !r.bar ? -1 : 0);
    to?.focus();
    to?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** Before anything else sees the key. */
  private key = (ev: KeyboardEvent): void => {
    if (isOverlayOpen() || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing) return;
    const use = (): void => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    if (ev.key === 'Escape') {
      use();
      return this.stop();
    }
    const all = this.regions();
    const at = all.findIndex((r) => r.name === this.now);
    const here = all.at(at);
    const el = document.activeElement as HTMLElement | null;
    if (!here || at < 0) {
      if (ev.key === 'Tab') (use(), this.enter(all[0]));
      return;
    }
    if (ev.key === 'Tab') {
      const list = stops(here);
      const by = ev.shiftKey ? -1 : 1;
      const next = list.indexOf(el as HTMLElement) + by;
      // In a panel the browser goes from one to the next, and only at its end on to the next area.
      if (!here.bar && here.name !== 'charts' && next > 0 && next < list.length) return;
      use();
      if (!here.bar) this.last.delete(here.name);
      return this.enter(all[(at + by + all.length) % all.length], by < 0);
    }
    if (!here.bar || isTypingTarget(el) || ev.shiftKey) return;
    const list = stops(here);
    const to = step(ev.key, el ? list.indexOf(el) : -1, list.length);
    if (to === null) return;
    use();
    list[to].focus();
    list[to].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  /** In what has opened Tab stays, and arrows go on where nothing else uses them. */
  private inOverlay = (ev: KeyboardEvent): void => {
    const top = topOverlay();
    if (!top || ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const el = document.activeElement as HTMLElement | null;
    const key = ev.key === 'Tab' ? (ev.shiftKey ? 'ArrowUp' : 'ArrowDown') : ev.key;
    if (ev.key !== 'Tab' && (isTypingTarget(el) || el?.closest('input, select'))) return;
    const list = focusables(top);
    const to = step(key, el ? list.indexOf(el) : -1, list.length);
    if (to === null) return;
    ev.preventDefault();
    list[to].focus();
  };

  /** Something opened or closed: the focus goes into it, or back to its button. */
  private follow = (): void => {
    if (!this.off) return;
    const el = document.activeElement;
    const top = topOverlay();
    if (top) {
      if (!top.contains(el)) focusables(top)[0]?.focus();
    } else if (!el || el === document.body) {
      const r = this.regions().find((x) => x.name === this.now);
      this.enter(r ?? this.regions()[0]);
    }
  };
}

const nav = new KeyNav();

export function registerKeyNav(): () => void {
  const off = commands.register([
    { id: 'app.keynav', title: 'keynav.title', category: 'help', icon: 'keyboard', keys: ['Alt+Z'], checked: () => nav.on, run: () => (nav.on ? nav.stop() : nav.start()) },
  ]);
  return () => {
    nav.stop(false);
    off();
  };
}
