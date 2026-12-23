/** What is entered here and the server does not have yet lies in the browser under these names. */
const NAMES = ['chartwick.unsaved.', 'chartwick.portfolio.unsent.'] as const;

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
  /** After signing out nobody else is to read it. */
  forget(): void {
    try {
      for (const k of keys()) localStorage.removeItem(k);
    } catch {
      // Then nothing was kept either.
    }
  },
};
