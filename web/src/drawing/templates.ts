import { docs, type Doc } from '../core/docs';
import { Emitter } from '../core/events';
import { isObj } from '../core/left';
import { prefs } from '../core/store';
import type { Values } from '../ui/options';
import type { Drawing } from './model';
import { styleDiff, styleOf, tool } from './registry';

/** A document of kind `drawing_template`. */
export interface Template {
  tool: string;
  name: string;
  style: Values;
}

/** One of another version, or a damaged one, stays stored and is not offered. */
const usableTemplate = (d: unknown): boolean => isObj(d) && typeof d.tool === 'string' && typeof d.name === 'string' && d.name !== '' && isObj(d.style);

const KIND = 'drawing_template';
const LAST = 'drawing.lastStyle';
const DEFAULTS = 'drawing.defaults';
type ByTool = Record<string, Values>;

const put = (key: string, id: string, style: Values | undefined): void => {
  const next: ByTool = { ...prefs.get<ByTool>(key, {}) };
  if (style && Object.keys(style).length > 0) next[id] = style;
  else delete next[id];
  prefs.set(key, next);
};

const clean = (style: Values): Values => Object.fromEntries(Object.entries(style).filter(([, v]) => v !== undefined));

/** New drawings look like the last one of their tool, else like the user's default. */
export const defaultStyle = (id: string): Values => ({ ...(prefs.get<ByTool>(LAST, {})[id] ?? userDefault(id)) });
export const userDefault = (id: string): Values => prefs.get<ByTool>(DEFAULTS, {})[id] ?? {};
export const hasUserDefault = (id: string): boolean => id in prefs.get<ByTool>(DEFAULTS, {});

export function rememberStyle(d: Pick<Drawing, 'tool' | 'style'>): void {
  // An empty style is remembered too: it means "back to the tool's own look".
  prefs.set(LAST, { ...prefs.get<ByTool>(LAST, {}), [d.tool]: clean(d.style) });
}

export function saveDefault(d: Drawing): void {
  put(DEFAULTS, d.tool, styleDiff(d.tool, styleOf<Values>(d)));
  rememberStyle(d);
}

export function clearDefault(id: string): void {
  put(DEFAULTS, id, undefined);
  put(LAST, id, undefined);
}

class Templates {
  readonly events = new Emitter<{ changed: void }>();
  private map = new Map<string, Doc<Template>>();
  private started = false;

  async load(): Promise<void> {
    if (!this.started) {
      this.started = true;
      docs.onChange(KIND, (id, rev, remote) => {
        if (!remote) return;
        if (rev > 0) void docs.get<Template>(KIND, id).then((d) => d && usableTemplate(d.data) && this.keep(d), () => undefined);
        else if (this.map.delete(id)) this.events.emit('changed', undefined);
      });
    }
    const list = await docs.list<Template>(KIND);
    this.map = new Map(list.filter((d) => usableTemplate(d.data)).map((d) => [d.id, d]));
    this.events.emit('changed', undefined);
  }

  reset(): void {
    this.started = false;
    this.map.clear();
  }

  private keep(d: Doc<Template>): void {
    this.map.set(d.id, d);
    this.events.emit('changed', undefined);
  }

  of = (toolId: string): Array<Doc<Template>> =>
    Array.from(this.map.values())
      .filter((d) => d.data.tool === toolId)
      .sort((a, b) => a.data.name.localeCompare(b.data.name));
  get = (id: string): Doc<Template> | undefined => this.map.get(id);

  /** A template with the same name for the same tool is replaced. */
  async save(d: Drawing, name: string): Promise<void> {
    const data: Template = { tool: d.tool, name, style: styleDiff(d.tool, styleOf<Values>(d)) };
    const id = this.of(d.tool).find((x) => x.data.name === name)?.id ?? `t-${Date.now().toString(36)}`;
    this.keep({ id, rev: this.map.get(id)?.rev ?? 0, updatedAt: Date.now() / 1000, data });
    this.keep(await docs.put<Template>(KIND, id, data));
  }

  async remove(id: string): Promise<void> {
    if (this.map.delete(id)) this.events.emit('changed', undefined);
    await docs.del(KIND, id);
  }
}

export const templates = new Templates();
export const toolTitle = (id: string): string => tool(id)?.title ?? id;
