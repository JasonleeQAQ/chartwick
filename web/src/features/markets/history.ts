/** Steps back and forward over values that are replaced as a whole. */
export class History<T> {
  private past: T[] = [];
  private next: T[] = [];
  /** What the last step was about: more of the same belongs to it. */
  private topic = '';

  constructor(private readonly most = 50) {}

  /** `before`: what is replaced now; with a `topic` that goes on, the first of them is kept. */
  push(before: T, topic = ''): void {
    if (topic === '' || topic !== this.topic || this.next.length > 0) this.past = [...this.past, before].slice(-this.most);
    this.next = [];
    this.topic = topic;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.next.length > 0;
  }

  /** What was there before, for what is there now */
  undo(now: T): T | undefined {
    const v = this.past.pop();
    if (v === undefined) return undefined;
    this.next.push(now);
    this.topic = '';
    return v;
  }

  redo(now: T): T | undefined {
    const v = this.next.pop();
    if (v === undefined) return undefined;
    this.past.push(now);
    this.topic = '';
    return v;
  }
}
