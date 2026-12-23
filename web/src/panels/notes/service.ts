import { docs } from '../../core/docs';
import { Emitter } from '../../core/events';

/** Text about a symbol, a document of kind `note`. */
export interface Note {
  symbol: string;
  text: string;
}

/** Longest text; a document takes 64 KB. */
export const MOST_CHARS = 15_000;

/** Longest id of a document */
const MOST_ID = 160;

/** FNV-1a, for the end of an id that is cut */
const hash = (s: string, seed: number): string => {
  let n = seed;
  for (let i = 0; i < s.length; i++) n = Math.imul(n ^ s.charCodeAt(i), 0x01000193);
  return (n >>> 0).toString(16).padStart(8, '0');
};

/** The id of a symbol's note. What an id may not contain is written as its code, so that no two symbols share one. */
export function noteId(symbol: string): string {
  const id = symbol.replace(/[^A-Za-z0-9_.:-]/g, (c) => `~${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  // Formulas may be longer than an id; two that begin alike are two symbols.
  return id.length <= MOST_ID ? id : `${id.slice(0, MOST_ID - 18)}~~${hash(symbol, 0x811c9dc5)}${hash(symbol, 0x1234567)}`;
}

const isNote = (v: unknown): v is Note => typeof (v as Note | null)?.text === 'string' && typeof (v as Note).symbol === 'string';

class Notes {
  readonly events = new Emitter<{ changed: void }>();
  private map = new Map<string, Note & { updatedAt: number }>();

  /** Reads all notes and keeps them current. */
  start(): () => void {
    const read = async (id: string): Promise<void> => {
      const d = await docs.get<Note>('note', id);
      if (d && isNote(d.data)) this.map.set(id, { ...d.data, updatedAt: d.updatedAt });
      else this.map.delete(id);
      this.events.emit('changed', undefined);
    };
    docs.list<Note>('note').then(
      (l) => {
        this.map = new Map(l.filter((d) => isNote(d.data)).map((d) => [d.id, { ...d.data, updatedAt: d.updatedAt }]));
        this.events.emit('changed', undefined);
      },
      () => undefined,
    );
    return docs.onChange('note', (id, rev, remote) => {
      if (!remote) return;
      if (rev > 0) return void read(id).catch(() => undefined);
      this.map.delete(id);
      this.events.emit('changed', undefined);
    });
  }

  get = (symbol: string): (Note & { updatedAt: number }) | undefined => this.map.get(noteId(symbol));

  /** An empty text takes the note away. */
  async write(symbol: string, text: string): Promise<void> {
    const id = noteId(symbol);
    const clean = text.trim();
    if (clean === (this.map.get(id)?.text ?? '')) return;
    if (clean) {
      const d = await docs.put<Note>('note', id, { symbol, text: clean });
      this.map.set(id, { symbol, text: clean, updatedAt: d.updatedAt });
    } else {
      await docs.del('note', id);
      this.map.delete(id);
    }
    this.events.emit('changed', undefined);
  }
}

export const notes = new Notes();
