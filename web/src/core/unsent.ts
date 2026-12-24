import { tooOld } from './too-old';

/** What is entered here and the server does not have yet lies in the browser under these names. */
const PORTFOLIOS = 'chartwick.portfolio.unsent.';
const NAMES = ['chartwick.unsaved.', 'chartwick.unsent.doc.', 'chartwick.unsent.text.', PORTFOLIOS] as const;

/** How this browser shows the page. Everything else says something about whoever was signed in. */
const LOOK = [
  'chartwick.theme',
  'chartwick.lang',
  'chartwick.panels',
  'chartwick.details',
  'chartwick.indicatorSettings',
  'chartwick.pine.look',
  'chartwick.calendar.tab',
  'chartwick.markets.tab',
  'chartwick.markets.market',
  'chartwick.markets.every',
  'chartwick.tabColor',
];

/** A part that sends what it has before the user signs out; it gives up after a while. False, or an error, when something may be left. */
type Sender = () => Promise<unknown>;
const senders = new Set<Sender>();

const keys = (): string[] => {
  try {
    return Object.keys(localStorage).filter((k) => NAMES.some((n) => k.startsWith(n)));
  } catch {
    return [];
  }
};

export const unsent = {
  /** Gives what takes it out again */
  register(send: Sender): () => void {
    senders.add(send);
    return () => senders.delete(send);
  },
  /** Whether something is left, of this page, another one, or one that was closed */
  any: (): boolean => keys().length > 0,
  /** Sends everything; false when a part of the program still has some, or cannot say */
  async send(): Promise<boolean> {
    const sent = await Promise.all(Array.from(senders, (f) => f().then((ok) => ok !== false, () => false)));
    return sent.every(Boolean);
  },
  /** Forgets what nobody has come back to. Without a time, as versions before have kept it, it stays. */
  sweep(): void {
    for (const k of keys()) {
      try {
        const { at, since } = JSON.parse(localStorage.getItem(k) ?? '{}') as { at?: number; since?: number };
        // Portfolios use `at` for something else.
        if (tooOld(k.startsWith(PORTFOLIOS) ? since : at)) localStorage.removeItem(k);
      } catch {
        // Whoever reads it decides.
      }
    }
  },
  /** After signing out nobody else is to read it. */
  forget(): void {
    try {
      for (const kept of [localStorage, sessionStorage]) {
        for (const k of Object.keys(kept)) if (k.startsWith('chartwick.') && !LOOK.includes(k)) kept.removeItem(k);
      }
    } catch {
      // Then nothing was kept either.
    }
  },
};
