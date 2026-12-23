import { docs } from '../../core/docs';
import { Emitter } from '../../core/events';
import type { Doc } from '../../net/types';
import { readFlow, type Flow } from './flow';

export interface SavedFlow {
  name: string;
  /** Its place among the others */
  order: number;
  flow: Flow;
}

/** A name that is not taken: "Chips (2)". */
export function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  const base = name.replace(/ \(\d+\)$/, '');
  let n = 2;
  while (taken.includes(`${base} (${n})`)) n++;
  return `${base} (${n})`;
}

/** The order with one moved by a step; the same list when there is no place to go. */
export function moved(ids: readonly string[], id: string, step: number): string[] {
  const from = ids.indexOf(id);
  const to = from + step;
  const out = [...ids];
  if (from < 0 || to < 0 || to >= ids.length) return out;
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

/** Sets of filters the user has given a name, on the server. */
class Flows {
  readonly events = new Emitter<{ changed: void }>();
  /** They were read at least once. */
  known = false;
  private all: Array<Doc<SavedFlow>> = [];
  private started = false;

  list(): ReadonlyArray<Doc<SavedFlow>> {
    if (!this.started) {
      this.started = true;
      docs.onChange('newsflow', () => void this.load());
      void this.load();
    }
    return this.all;
  }

  get = (id: string): Doc<SavedFlow> | undefined => this.list().find((d) => d.id === id);

  async load(): Promise<void> {
    const got = await docs.list<Partial<SavedFlow> | null>('newsflow').catch(() => null);
    if (!got) return;
    this.known = true;
    this.all = got
      .filter((d) => typeof d.data?.name === 'string' && d.data.name !== '')
      .map((d) => ({ ...d, data: { name: String(d.data?.name), order: Number(d.data?.order) || 0, flow: readFlow(d.data?.flow) } }))
      .sort((a, b) => a.data.order - b.data.order || a.data.name.localeCompare(b.data.name));
    this.events.emit('changed', undefined);
  }

  names = (but = ''): string[] => this.all.filter((d) => d.id !== but).map((d) => d.data.name);

  /** Puts a new one at the end, or behind another. Gives its id. */
  async add(name: string, flow: Flow, after?: string): Promise<string> {
    await this.load();
    const id = `f-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const last = this.all.at(-1)?.data.order ?? 0;
    await docs.put<SavedFlow>('newsflow', id, { name: freeName(name, this.names()), order: last + 1, flow });
    await this.load();
    if (after !== undefined) {
      const ids = this.all.map((d) => d.id).filter((x) => x !== id);
      ids.splice(ids.indexOf(after) + 1, 0, id);
      await this.arrange(ids);
    }
    return id;
  }

  async change(id: string, part: Partial<SavedFlow>): Promise<void> {
    const d = this.get(id);
    if (!d) return;
    await docs.put<SavedFlow>('newsflow', id, { ...d.data, ...part });
    await this.load();
  }

  move = (id: string, step: number): Promise<void> => this.arrange(moved(this.all.map((d) => d.id), id, step));

  private async arrange(ids: readonly string[]): Promise<void> {
    for (const [i, id] of ids.entries()) {
      const d = this.all.find((x) => x.id === id);
      if (d && d.data.order !== i + 1) await docs.put<SavedFlow>('newsflow', id, { ...d.data, order: i + 1 });
    }
    await this.load();
  }

  async remove(id: string): Promise<void> {
    await docs.del('newsflow', id);
    await this.load();
  }

  /** Puts a deleted one back under the id it had: alerts are about that. */
  async restore(id: string, data: SavedFlow): Promise<void> {
    await docs.put<SavedFlow>('newsflow', id, data);
    await this.load();
  }
}

export const flows = new Flows();
