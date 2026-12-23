import type { Unsub } from '../core/events';
import { isTouch } from './dom';

interface Place {
  /** Closed before those with a smaller one */
  order: number;
  /** How many steps back it takes to be rid of it: 0 while it is closed */
  depth(): number;
  /** One step */
  close(): void;
}

const depthOf = (state: unknown): number => {
  const n = (state as { back?: unknown } | null)?.back;
  return typeof n === 'number' && n > 0 ? n : 0;
};

/**
 * On a phone the Back button and the swipe from the edge close what is open, as in an app, instead of leaving the page.
 * Every open thing has an entry in the browser's history; one that is closed otherwise takes its entry with it.
 */
export class BackSteps {
  private places: Place[] = [];
  /** Entries of ours up to where the browser is */
  private at: number;
  /** We are on our way back ourselves */
  private moving: ReturnType<typeof setTimeout> | null = null;
  private soon: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly history: Pick<History, 'state' | 'pushState' | 'go'>,
    private readonly on: () => boolean,
  ) {
    this.at = depthOf(history.state);
  }

  add(p: Place): Unsub {
    this.places = [...this.places, p].sort((a, b) => b.order - a.order);
    this.changed();
    return () => {
      this.places = this.places.filter((x) => x !== p);
      this.changed();
    };
  }

  /** Something has opened or closed. A menu that opens a dialog closes in the same moment: that is one change. */
  changed = (): void => {
    if (this.soon === null) this.soon = setTimeout(this.settle, 0);
  };

  private settle = (): void => {
    if (this.soon !== null) clearTimeout(this.soon);
    this.soon = null;
    if (this.moving !== null || !this.on()) return;
    const want = this.places.reduce((n, p) => n + p.depth(), 0);
    while (this.at < want) this.history.pushState({ back: ++this.at }, '');
    if (this.at === want) return;
    // A browser that does not move must not keep us waiting.
    this.moving = setTimeout(this.arrived, 1000);
    this.history.go(want - this.at);
  };

  private arrived = (): void => {
    if (this.moving !== null) clearTimeout(this.moving);
    this.moving = null;
    this.at = depthOf(this.history.state);
    this.changed();
  };

  /** The browser is at another entry. */
  popped = (): void => {
    if (this.moving !== null) return this.arrived();
    const steps = this.at - depthOf(this.history.state);
    this.at -= steps;
    for (let i = 0; i < steps; i++) this.places.find((p) => p.depth() > 0)?.close();
    this.changed();
  };
}

export const backSteps = new BackSteps(window.history, isTouch);
