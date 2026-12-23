export type Unsub = () => void;

/**
 * Typed event emitter. Listeners added or removed while an event is being
 * delivered take effect from the next emit; one failing listener does not stop the others.
 */
export class Emitter<M extends object> {
  private map = new Map<keyof M, Set<(v: never) => void>>();

  on<K extends keyof M>(k: K, fn: (v: M[K]) => void): Unsub {
    let set = this.map.get(k);
    if (!set) {
      set = new Set();
      this.map.set(k, set);
    }
    set.add(fn as (v: never) => void);
    return () => {
      set.delete(fn as (v: never) => void);
    };
  }

  emit<K extends keyof M>(k: K, v: M[K]): void {
    const set = this.map.get(k);
    if (!set || set.size === 0) return;
    for (const fn of Array.from(set)) {
      try {
        (fn as (v: M[K]) => void)(v);
      } catch (err) {
        console.error(`listener for "${String(k)}" failed`, err);
      }
    }
  }

  clear(): void {
    this.map.clear();
  }
}

/** Collects unsubscribe functions so an owner can release everything at once. */
export class Disposer {
  private fns: Unsub[] = [];
  private done = false;

  add(...fns: Array<Unsub | void | undefined>): void {
    for (const fn of fns) {
      if (!fn) continue;
      if (this.done) fn();
      else this.fns.push(fn);
    }
  }

  listen<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    fn: (ev: WindowEventMap[K]) => void,
    opts?: AddEventListenerOptions,
  ): void;
  listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement | Document,
    type: K,
    fn: (ev: HTMLElementEventMap[K]) => void,
    opts?: AddEventListenerOptions,
  ): void;
  listen(
    target: EventTarget,
    type: string,
    fn: (ev: never) => void,
    opts?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, fn as EventListener, opts);
    this.add(() => target.removeEventListener(type, fn as EventListener, opts));
  }

  dispose(): void {
    this.done = true;
    for (const fn of this.fns.splice(0).reverse()) fn();
  }
}
