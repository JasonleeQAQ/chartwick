import { getLang } from '../../core/i18n';
import { getPineReference } from '../../net/api';
import type { PineReference, ReferenceItem } from '../../net/types';

/** All that the engine knows by name, read once from the server. */
class Reference {
  private wait: Promise<PineReference> | null = null;
  private data: PineReference = { items: [], params: {} };
  private byName = new Map<string, ReferenceItem>();

  load(): Promise<PineReference> {
    this.wait ??= getPineReference().then(
      (r) => {
        this.data = r;
        this.byName = new Map();
        // A name can be a variable and a function, as `time`: the function has more to say.
        for (const i of r.items) if (i.kind === 'function' || !this.byName.has(i.name)) this.byName.set(i.name, i);
        return r;
      },
      (err: unknown) => {
        this.wait = null;
        throw err;
      },
    );
    return this.wait;
  }

  items = (): readonly ReferenceItem[] => this.data.items;
  get = (name: string): ReferenceItem | undefined => this.byName.get(name);

  /** `x.push` for a method whose first argument stands before the dot */
  method(name: string): ReferenceItem | undefined {
    const last = name.split('.').at(-1);
    return this.data.items.find((i) => i.method && i.name.split('.').at(-1) === last);
  }

  find = (name: string): ReferenceItem | undefined => this.get(name) ?? (name.includes('.') ? this.method(name) : undefined);

  param(name: string): string {
    const p = this.data.params[name.replace(/…$/, '')];
    return p ? p[getLang()] : '';
  }
}

export const reference = new Reference();
export const about = (i: ReferenceItem): string => i[getLang()];
export const signature = (i: ReferenceItem): string => (i.kind === 'function' ? `${i.name}(${(i.params ?? []).join(', ')})` : i.name);

/** Items that hold every word of the query, those whose name begins with it first. */
export function searchReference(items: readonly ReferenceItem[], query: string): ReferenceItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice();
  const words = q.split(/\s+/);
  const rank = (i: ReferenceItem): number => {
    const name = i.name.toLowerCase();
    const last = name.slice(name.lastIndexOf('.') + 1);
    return name === q || last === q ? 0 : name.startsWith(q) || last.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
  };
  return items
    .filter((i) => {
      const hay = `${i.name} ${i.en} ${i.zh}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .map((i) => ({ i, r: rank(i) }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.i);
}
