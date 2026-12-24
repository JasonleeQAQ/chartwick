import { Emitter } from './events';

export interface UndoEntry {
  label: string;
  undo(): void;
  redo(): void;
  /** Entries with the same key within 500 ms collapse into one (dragging, typing). */
  mergeKey?: string;
  /** Called once when nobody can go back or forth over it any more: what it kept for that can go. */
  drop?(): void;
}

const MERGE_MS = 500;

/** One stack per layout. */
export class UndoStack {
  readonly events = new Emitter<{ changed: void }>();
  private past: UndoEntry[] = [];
  private future: UndoEntry[] = [];
  private lastPush = 0;
  private open: UndoEntry[] | null = null;
  private replaying = false;

  constructor(
    private readonly limit = 200,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** What `undo` would take back */
  get last(): UndoEntry | undefined {
    return this.past.at(-1);
  }

  /** What `redo` would do again */
  get next(): UndoEntry | undefined {
    return this.future.at(-1);
  }

  get undoLabel(): string {
    return this.past.at(-1)?.label ?? '';
  }

  get redoLabel(): string {
    return this.future.at(-1)?.label ?? '';
  }

  push(e: UndoEntry): void {
    // Code that runs inside undo()/redo() may call the same actions; that must not record again.
    if (this.replaying) return e.drop?.();
    if (this.open) {
      this.open.push(e);
      return;
    }
    const at = this.now();
    const last = this.past.at(-1);
    if (e.mergeKey && last?.mergeKey === e.mergeKey && at - this.lastPush <= MERGE_MS) {
      this.past[this.past.length - 1] = {
        label: e.label,
        mergeKey: e.mergeKey,
        undo: last.undo.bind(last),
        redo: e.redo.bind(e),
        drop: () => [last, e].forEach((x) => x.drop?.()),
      };
    } else {
      this.past.push(e);
      if (this.past.length > this.limit) this.past.shift()?.drop?.();
    }
    this.lastPush = at;
    this.leave(this.future.splice(0));
    this.events.emit('changed', undefined);
  }

  /** Lets go of this step and of all before it, which only fit when it is taken back. */
  forget(e: UndoEntry): void {
    const i = this.past.indexOf(e);
    if (i < 0) return;
    this.leave(this.past.splice(0, i + 1));
    this.events.emit('changed', undefined);
  }

  private leave(list: readonly UndoEntry[]): void {
    for (const e of list) e.drop?.();
  }

  /** Everything pushed while fn runs becomes one entry. Nested groups join the outer one. */
  group(label: string, fn: () => void): void {
    if (this.open || this.replaying) {
      fn();
      return;
    }
    const items: UndoEntry[] = [];
    this.open = items;
    try {
      fn();
    } finally {
      this.open = null;
    }
    if (items.length === 0) return;
    this.push({
      label,
      undo: () => {
        for (let i = items.length - 1; i >= 0; i--) items[i].undo();
      },
      redo: () => {
        for (const it of items) it.redo();
      },
      drop: () => this.leave(items),
    });
  }

  undo(): void {
    this.replay(this.past, this.future, 'undo');
  }

  redo(): void {
    this.replay(this.future, this.past, 'redo');
  }

  clear(): void {
    this.leave([...this.past.splice(0), ...this.future.splice(0)]);
    this.events.emit('changed', undefined);
  }

  private replay(from: UndoEntry[], to: UndoEntry[], dir: 'undo' | 'redo'): void {
    const e = from.pop();
    if (!e) return;
    this.replaying = true;
    try {
      e[dir]();
    } finally {
      this.replaying = false;
    }
    to.push(e);
    this.lastPush = 0;
    this.events.emit('changed', undefined);
  }
}
