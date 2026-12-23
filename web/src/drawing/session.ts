import { charts } from '../chart/host';
import { Emitter } from '../core/events';
import { prefs, store } from '../core/store';
import type { SyncMode } from './model';
import type { DrawingManager } from './manager';
import { tool, type ToolGroupId } from './registry';

export type Magnet = 'off' | 'weak' | 'strong';
/** Tools that make no drawing */
export const SPECIAL = ['eraser', 'zoom'] as const;
export type SpecialTool = (typeof SPECIAL)[number];
export const isSpecial = (id: string | null): id is SpecialTool => SPECIAL.includes(id as SpecialTool);

interface Events {
  /** Another tool is active, or none */
  tool: void;
  /** Magnet, keep drawing, lock all, hide all, favourites */
  modes: void;
  selection: void;
}

const KEY = {
  magnet: 'drawing.magnet',
  magnetOn: 'drawing.magnetOn',
  magnetPlots: 'drawing.magnetPlots',
  keep: 'drawing.keep',
  lock: 'drawing.lockAll',
  hide: 'drawing.hideAll',
  keepLocked: 'drawing.keepLocked',
  last: 'drawing.lastTool',
  fav: 'drawing.favorites',
} as const;

/** What all charts of the page share while drawing: the tool in hand, the modes and the selection. */
class Session {
  readonly events = new Emitter<Events>();
  private current: string | null = null;
  private owner: DrawingManager | null = null;
  private picked: readonly string[] = [];

  get tool(): string | null {
    return this.current;
  }

  setTool(id: string | null): void {
    if (id !== null && !tool(id) && !isSpecial(id)) return;
    if (id) {
      this.select(null, []);
      const group = tool(id)?.group;
      if (group) {
        // The newest stands last: see recentTools.
        const { [group]: _, ...others } = this.lastTools();
        prefs.set(KEY.last, { ...others, [group]: id });
      }
    }
    if (id === this.current) return;
    this.current = id;
    this.events.emit('tool', undefined);
  }

  /** The tool a group's button starts: the one used last. */
  private lastTools = (): Partial<Record<ToolGroupId, string>> => prefs.get(KEY.last, {});
  /** The tools used last, one of a group, the newest first; at the beginning those most people begin with. */
  recentTools(): string[] {
    return [...new Set([...Object.values(this.lastTools()).reverse(), 'trendline', 'hline'])].filter((id) => tool(id));
  }
  lastTool(group: ToolGroupId, dflt: string): string {
    const id = this.lastTools()[group];
    return id && tool(id)?.group === group ? id : dflt;
  }

  private mode<T>(key: string, v: T): void {
    prefs.set(key, v);
    this.events.emit('modes', undefined);
  }

  /** The strength; whether it is on is `magnetOn`. */
  get magnetKind(): 'weak' | 'strong' {
    return prefs.get<string>(KEY.magnet, 'weak') === 'strong' ? 'strong' : 'weak';
  }
  get magnet(): Magnet {
    return prefs.get(KEY.magnetOn, false) ? this.magnetKind : 'off';
  }
  set magnet(m: Magnet) {
    if (m !== 'off') prefs.set(KEY.magnet, m);
    this.mode(KEY.magnetOn, m !== 'off');
  }
  /** Ctrl turns the magnet the other way round for the moment. */
  magnetWith(ctrl: boolean): Magnet {
    if (!ctrl) return this.magnet;
    return this.magnet === 'off' ? this.magnetKind : 'off';
  }

  /** The magnet also holds on to indicator lines. */
  get magnetPlots(): boolean {
    return prefs.get(KEY.magnetPlots, false);
  }
  set magnetPlots(on: boolean) {
    this.mode(KEY.magnetPlots, on);
  }

  get keep(): boolean {
    return prefs.get(KEY.keep, false);
  }
  set keep(on: boolean) {
    this.mode(KEY.keep, on);
  }
  get lockAll(): boolean {
    return prefs.get(KEY.lock, false);
  }
  set lockAll(on: boolean) {
    this.mode(KEY.lock, on);
  }
  /** Removing leaves locked drawings alone. */
  get keepLocked(): boolean {
    return prefs.get(KEY.keepLocked, false);
  }
  set keepLocked(on: boolean) {
    this.mode(KEY.keepLocked, on);
  }
  get hideAll(): boolean {
    return prefs.get(KEY.hide, false);
  }
  set hideAll(on: boolean) {
    if (on) this.select(null, []);
    this.mode(KEY.hide, on);
  }

  favorites = (): string[] => prefs.get<string[]>(KEY.fav, []).filter((id) => tool(id));
  isFavorite = (id: string): boolean => this.favorites().includes(id);
  toggleFavorite(id: string): void {
    const now = this.favorites();
    this.mode(KEY.fav, now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
  }

  /** Drawings are selected on one chart at a time. */
  get selection(): { owner: DrawingManager | null; ids: readonly string[] } {
    return { owner: this.owner, ids: this.picked };
  }
  select(owner: DrawingManager | null, ids: readonly string[]): void {
    const next = ids.length > 0 ? owner : null;
    if (next === this.owner && ids.length === this.picked.length && ids.every((id, i) => id === this.picked[i])) return;
    this.owner = next;
    this.picked = next ? ids.slice() : [];
    this.events.emit('selection', undefined);
  }

  /** The open layout, for the place where drawings are stored. */
  layoutId(): string {
    const host = charts.host as { id?: string } | null;
    return host?.id || store.get().activeLayout || 'default';
  }
  /** Sync of new drawings: the layout's switch "drawings" */
  newSync(): SyncMode {
    const host = charts.host as { sync?: { drawings?: boolean } } | null;
    return host?.sync?.drawings ? 'layout' : 'none';
  }
}

export const session = new Session();
