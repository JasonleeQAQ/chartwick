import { Emitter } from '../../core/events';
import type { ToastOptions } from '../../ui/toast';

/** A message that was shown and is kept. What a click on it did is known only until the page is loaded again. */
export interface Notice {
  id: string;
  /** Unix seconds, of the last time */
  at: number;
  title: string;
  body?: string;
  note?: string;
  bad: boolean;
  /** How often it came in a row */
  times: number;
  read: boolean;
}

export const MOST = 100;
export const KEY = 'chartwick.notices';

const isNotice = (x: unknown): x is Notice => {
  const n = x as Notice | null;
  return typeof n?.id === 'string' && typeof n.at === 'number' && typeof n.title === 'string' && typeof n.times === 'number';
};

/** The messages of this tab, the newest first. They go with the tab, and when the user signs out. */
export class NoticeLog {
  readonly events = new Emitter<{ changed: void }>();
  private items: readonly Notice[] = [];
  private acts = new Map<string, () => void>();
  private next = 0;

  constructor(
    private readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => sessionStorage,
    private readonly now = () => Date.now() / 1000,
  ) {
    try {
      const old: unknown = JSON.parse(this.storage().getItem(KEY) ?? '[]');
      if (Array.isArray(old)) this.items = old.filter(isNotice).slice(0, MOST);
    } catch {
      // Then it begins empty.
    }
  }

  get list(): readonly Notice[] {
    return this.items;
  }

  get unread(): number {
    return this.items.filter((n) => !n.read).length;
  }

  add(o: ToastOptions): void {
    const { title, body, note, kind, onClick } = o;
    const [last] = this.items;
    const again = last && last.title === title && last.body === body && last.note === note ? last : null;
    const n: Notice = { id: again?.id ?? `n${this.now().toString(36)}-${this.next++}`, at: this.now(), title, body, note, bad: kind === 'error', times: (again?.times ?? 0) + 1, read: false };
    this.set([n, ...this.items.filter((x) => x !== again)].slice(0, MOST));
    if (onClick) this.acts.set(n.id, onClick);
  }

  /** What a click on the message does, if it still can. */
  action(id: string): (() => void) | undefined {
    return this.acts.get(id);
  }

  markRead(): void {
    if (this.unread > 0) this.set(this.items.map((n) => (n.read ? n : { ...n, read: true })));
  }

  remove(id: string): void {
    this.set(this.items.filter((n) => n.id !== id));
  }

  clear(): void {
    this.set([]);
  }

  private set(items: readonly Notice[]): void {
    this.items = items;
    for (const id of this.acts.keys()) if (!items.some((n) => n.id === id)) this.acts.delete(id);
    try {
      this.storage().setItem(KEY, JSON.stringify(items));
    } catch {
      // No storage: they last as long as the page.
    }
    this.events.emit('changed', undefined);
  }
}

export const notices = new NoticeLog();
