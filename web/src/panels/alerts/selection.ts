/** Rows picked with click, Ctrl+click, Shift+click, Ctrl+A and the arrow keys. */
export class Selection {
  ids = new Set<string>();
  private anchor = '';

  constructor(
    private readonly order: () => readonly string[],
    private readonly changed: () => void,
  ) {}

  /** Drops what is no longer listed. */
  prune(): void {
    const there = new Set(this.order());
    for (const id of this.ids) if (!there.has(id)) this.ids.delete(id);
  }

  click(id: string, o: { ctrl?: boolean; shift?: boolean } = {}): void {
    const order = this.order();
    const from = order.indexOf(this.anchor);
    const to = order.indexOf(id);
    if (o.shift && from >= 0 && to >= 0) {
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
      this.ids = new Set(o.ctrl ? [...this.ids, ...range] : range);
    } else {
      this.anchor = id;
      if (!o.ctrl) this.ids = new Set([id]);
      else if (!this.ids.delete(id)) this.ids.add(id);
    }
    this.changed();
  }

  all(): void {
    this.ids = new Set(this.order());
    this.changed();
  }

  clear(): void {
    if (this.ids.size === 0) return;
    this.ids.clear();
    this.changed();
  }

  /** The row that Up and Down lead to from `id`. */
  step(id: string, dir: 1 | -1, shift: boolean): string | undefined {
    const order = this.order();
    const next = order[Math.max(0, Math.min(order.length - 1, order.indexOf(id) + dir))];
    if (next !== undefined) this.click(next, { shift });
    return next;
  }

  /** What a menu opened on a row is about: the whole selection if the row is part of it. */
  about(id: string): string[] {
    if (!this.ids.has(id)) this.click(id);
    return this.order().filter((x) => this.ids.has(x));
  }
}

/** Mouse and keys of a list whose rows carry `data-row`. */
export function bindRows(
  el: HTMLElement,
  sel: Selection,
  on: { open(id: string): void; edit?(id: string): void; remove(ids: string[], force: boolean): void },
): void {
  const idOf = (ev: Event): string | undefined => {
    if ((ev.target as Element).closest('button')) return undefined;
    return (ev.target as Element).closest<HTMLElement>('[data-row]')?.dataset.row;
  };
  const focus = (id: string): void => {
    const row = el.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  };
  // Shift+click would mark text.
  el.addEventListener('mousedown', (ev) => {
    if (ev.shiftKey && idOf(ev) !== undefined) ev.preventDefault();
  });
  el.addEventListener('click', (ev) => {
    const id = idOf(ev);
    if (id === undefined) return;
    const ctrl = ev.ctrlKey || ev.metaKey;
    sel.click(id, { ctrl, shift: ev.shiftKey });
    if (!ctrl && !ev.shiftKey && ev.detail < 2) on.open(id);
  });
  el.addEventListener('dblclick', (ev) => {
    const id = idOf(ev);
    if (id !== undefined) on.edit?.(id);
  });
  el.addEventListener('keydown', (ev) => {
    const row = idOf(ev);
    if (row === undefined) return;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === 'a') sel.all();
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      const next = sel.step(row, ev.key === 'ArrowDown' ? 1 : -1, ev.shiftKey);
      if (next !== undefined) focus(next);
    } else if (ev.key === ' ') {
      // Like the arrows, but Shift turns it round.
      const next = sel.step(row, ev.shiftKey ? -1 : 1, false);
      if (next !== undefined) focus(next);
    } else if (ev.key === 'Enter') (on.edit ?? on.open)(row);
    else if (ev.key === 'Delete' || ev.key === 'Backspace') on.remove(sel.about(row), ev.shiftKey);
    else if (ev.key === 'Escape' && sel.ids.size > 1) sel.clear();
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  });
}
