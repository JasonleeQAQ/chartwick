import { commands } from '../core/commands';
import type { ContextEntry } from '../core/contextmenu';
import { Emitter, type Unsub } from '../core/events';
import { isPhone } from '../ui/dom';

/** `float` is a window over the charts. */
export type PanelArea = 'right' | 'bottom' | 'float';

export interface PanelInstance {
  /** The panel is on screen again, or not any more */
  shown?(on: boolean): void;
  destroy(): void;
}

export interface PanelDef {
  id: string;
  /** i18n key */
  title: string;
  icon: string;
  area: PanelArea;
  /** The user may put it into another area, and let it fill the window. */
  movable?: boolean;
  /** Its width at the right to begin with, when it is movable: 500 without this, which text needs */
  width?: number;
  /** A phone has it in its menu instead of the bar, where eight buttons fit. */
  spare?: boolean;
  order: number;
  keys?: string[];
  /** Fills `host`. Runs when the panel is opened for the first time; use import() for anything large. */
  create(host: HTMLElement): PanelInstance | Promise<PanelInstance>;
}

interface UiState {
  open: Partial<Record<PanelArea, string | null>>;
  /** By area; a movable panel at the right has a width of its own, under its id */
  size: Record<string, number>;
  /** Where the user has put a movable panel */
  place: Record<string, PanelArea>;
  /** The second panel at the right, under the open one */
  below?: string | null;
  /** Part of the height that the upper one has */
  share?: number;
  /** On a phone or an upright tablet: the panel stands beside the chart instead of over it */
  beside?: boolean;
}

const KEY = 'chartwick.panels';

/**
 * The panels that exist and which one is open in each area. Open panels and sizes
 * belong to the device (a phone and a desktop differ), so they stay in the browser.
 */
class Panels {
  readonly events = new Emitter<{ list: void; open: { area: PanelArea; id: string | null }; size: PanelArea; badges: void; full: boolean }>();
  private defs = new Map<string, PanelDef>();
  private texts = new Map<string, string>();
  private state: UiState = { open: {}, size: {}, place: {} };
  private filled = false;

  constructor() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<UiState> | null;
      const only = <T>(from: object | undefined, ok: (v: unknown) => boolean): Record<string, T> => Object.fromEntries(Object.entries(from ?? {}).filter(([, v]) => ok(v)));
      this.state = {
        ...raw,
        open: only(raw?.open, (v) => v === null || typeof v === 'string'),
        size: only(raw?.size, (v) => typeof v === 'number'),
        place: only(raw?.place, (v) => v === 'right' || v === 'bottom' || v === 'float'),
        share: typeof raw?.share === 'number' ? raw.share : undefined,
        beside: raw?.beside === true,
      };
    } catch {
      // Blocked storage or damaged value: start with the defaults.
    }
  }

  register(def: PanelDef): Unsub {
    // A phone has one place for each panel.
    const d = { ...def, area: (def.movable && !isPhone() && this.state.place[def.id]) || def.area };
    this.defs.set(d.id, d);
    const off = commands.register({
      id: `panel.${d.id}`,
      title: d.title,
      category: 'panel',
      icon: d.icon,
      keys: d.keys,
      checked: () => this.isOpen(d.id),
      run: () => this.toggle(d.id),
    });
    this.events.emit('list', undefined);
    return () => {
      off();
      this.defs.delete(d.id);
      this.events.emit('list', undefined);
    };
  }

  get = (id: string): PanelDef | undefined => this.defs.get(id);

  list(area: PanelArea): PanelDef[] {
    return Array.from(this.defs.values())
      .filter((d) => d.area === area)
      .sort((a, b) => a.order - b.order);
  }

  current(area: PanelArea): string | null {
    const id = this.state.open[area];
    return id && this.defs.has(id) ? id : null;
  }

  isOpen(id: string): boolean {
    const d = this.defs.get(id);
    return d !== undefined && (this.current(d.area) === id || this.below === id);
  }

  /** The panel under the open one at the right; a phone has no room for two. */
  get below(): string | null {
    const { below } = this.state;
    const top = this.current('right');
    return below && top && below !== top && !isPhone() && this.defs.get(below)?.area === 'right' ? below : null;
  }

  /** Shows a panel under the open one; null closes the lower one. */
  setBelow(id: string | null): void {
    this.state.below = id;
    this.store();
    this.events.emit('open', { area: 'right', id: this.current('right') });
  }

  /** The lower panel becomes the upper one. */
  swap(): void {
    const { below } = this;
    if (!below) return;
    this.state.below = this.current('right');
    this.set('right', below);
  }

  /** What was tapped in a panel is on the chart now, which on a phone lies under the panel. */
  uncover(): void {
    if (isPhone() && !this.beside) this.close('right');
  }

  /** Does the right panel leave the chart in sight where there is no room for both? Under it on a phone, else at its side. */
  get beside(): boolean {
    return this.state.beside === true;
  }

  setBeside(on: boolean): void {
    this.state.beside = on;
    this.store();
    this.events.emit('open', { area: 'right', id: this.current('right') });
  }

  get share(): number {
    return Math.max(0.15, Math.min(0.85, this.state.share ?? 0.5));
  }

  setShare(part: number): void {
    this.state.share = part;
    this.store();
  }

  /** What is open when the user has never opened or closed anything here. */
  preset(area: PanelArea, id: string | null): void {
    if (this.state.open[area] === undefined) this.state.open[area] = id;
  }

  open(id: string): void {
    const d = this.defs.get(id);
    if (d && this.below !== id) this.set(d.area, id);
  }

  toggle(id: string): void {
    const d = this.defs.get(id);
    if (!d) return;
    if (this.below === id) return this.setBelow(null);
    if (this.current(d.area) !== id) return this.set(d.area, id);
    // Without the upper one the lower one has the place to itself.
    const rest = d.area === 'right' ? this.below : null;
    if (rest) this.state.below = null;
    this.set(d.area, rest);
  }

  close(area: PanelArea): void {
    this.set(area, null);
  }

  /** Puts a movable panel into another area and opens it there. */
  move(id: string, area: PanelArea): void {
    const d = this.defs.get(id);
    if (!d?.movable || d.area === area) return;
    if (this.isOpen(id)) this.toggle(id);
    d.area = area;
    this.state.place[id] = area;
    this.events.emit('list', undefined);
    this.set(area, id);
  }

  /** Does the open movable panel fill the window? Not kept: a reload shows the charts. */
  get full(): boolean {
    return this.filled;
  }

  setFull(on: boolean): void {
    if (on === this.filled) return;
    this.filled = on;
    this.events.emit('full', on);
  }

  private set(area: PanelArea, id: string | null): void {
    const old = this.current(area);
    if (old !== id && old && this.defs.get(old)?.movable) this.setFull(false);
    this.state.open[area] = id;
    this.store();
    this.events.emit('open', { area, id });
  }

  /** Text needs more room than the lists that are at the right otherwise. */
  private roomy(area: PanelArea): string | null {
    const id = this.current(area);
    return area === 'right' && id && this.defs.get(id)?.movable ? id : null;
  }

  size(area: PanelArea, dflt: number): number {
    const id = this.roomy(area);
    return this.state.size[id ?? area] ?? (id ? Math.max(dflt, this.defs.get(id)?.width ?? 500) : dflt);
  }

  /** Null goes back to the default. */
  setSize(area: PanelArea, px: number | null): void {
    const key = this.roomy(area) ?? area;
    if (px === null) delete this.state.size[key];
    else this.state.size[key] = Math.round(px);
    this.store();
    this.events.emit('size', area);
  }

  badge = (id: string): string => this.texts.get(id) ?? '';

  /** Text on the panel's icon, e.g. a count. */
  setBadge(id: string, text: string): void {
    if (this.badge(id) === text) return;
    this.texts.set(id, text);
    this.events.emit('badges', undefined);
  }

  private store(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // Only a convenience; without storage the panels open as by default.
    }
  }
}

export const panels = new Panels();

/** A menu entry that shows a panel; none while it is open. */
export const panelEntry = (id: string): ContextEntry | null => (panels.isOpen(id) ? null : { command: `panel.${id}`, checked: undefined });
