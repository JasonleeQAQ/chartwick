import { docs } from '../../core/docs';
import { Emitter } from '../../core/events';
import { t } from '../../core/i18n';
import './messages';

/** The chart as it was, a document of kind `misc` like the pictures in drawings, so that a backup has it. */
export interface NotePicture {
  id: string;
  /** Unix seconds */
  at: number;
  /** Interval and price of then */
  tf: string;
  price?: string;
}

/** Text about a symbol, and pictures of its chart: a document of kind `note`. */
export interface Note {
  symbol: string;
  text: string;
  pictures?: NotePicture[];
}

/** The store has room for 200 pictures of all kinds. */
export const MOST_PICTURES = 8;
const PICTURE = /^img-note-[a-z0-9-]{1,40}$/;
const isPicture = (v: unknown): v is NotePicture => {
  const p = v as NotePicture | null;
  return typeof p?.id === 'string' && PICTURE.test(p.id) && Number.isFinite(p.at) && typeof p.tf === 'string';
};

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

/** What is stored may come from another version. */
const clean = (n: Note): Note => ({ symbol: n.symbol, text: n.text, pictures: Array.isArray(n.pictures) ? n.pictures.filter(isPicture).slice(0, MOST_PICTURES) : [] });
const same = (a: readonly NotePicture[], b: readonly NotePicture[]): boolean => a.map((p) => p.id).join() === b.map((p) => p.id).join();

const isNote = (v: unknown): v is Note => typeof (v as Note | null)?.text === 'string' && typeof (v as Note).symbol === 'string';

class Notes {
  readonly events = new Emitter<{ changed: void }>();
  private map = new Map<string, Note & { updatedAt: number }>();
  private reading: Promise<void> | null = null;
  /** Whether the server's notes are here: before that nobody can say that a symbol has none. */
  loaded = false;

  /** Reads all notes and keeps them current. */
  start(): () => void {
    const read = async (id: string): Promise<void> => {
      const d = await docs.get<Note>('note', id);
      if (d && isNote(d.data)) this.map.set(id, { ...clean(d.data), updatedAt: d.updatedAt });
      else this.map.delete(id);
      this.events.emit('changed', undefined);
    };
    this.reading = null;
    this.loaded = false;
    void this.load().catch(() => undefined);
    return docs.onChange('note', (id, rev, remote) => {
      if (!remote) return;
      if (rev > 0) return void read(id).catch(() => undefined);
      this.map.delete(id);
      this.events.emit('changed', undefined);
    });
  }

  /** Reads them once; again after a failure */
  load(): Promise<void> {
    if (this.reading) return this.reading;
    const reading: Promise<void> = docs.list<Note>('note').then(
      (l) => {
        if (this.reading !== reading) return this.load(); // begun anew meanwhile
        this.map = new Map(l.filter((d) => isNote(d.data)).map((d) => [d.id, { ...clean(d.data), updatedAt: d.updatedAt }]));
        this.loaded = true;
        this.events.emit('changed', undefined);
      },
      (err: unknown) => {
        if (this.reading === reading) this.reading = null;
        throw err;
      },
    );
    return (this.reading = reading);
  }

  get = (symbol: string): (Note & { updatedAt: number }) | undefined => this.map.get(noteId(symbol));

  /** The one changed last first */
  all = (): Array<Note & { updatedAt: number }> => Array.from(this.map.values()).sort((a, b) => b.updatedAt - a.updatedAt);

  /** Stores a picture (a data address) for a note and gives its id. */
  async keep(url: string): Promise<string> {
    const id = `img-note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    await docs.put('misc', id, { type: 'picture', url });
    return id;
  }

  /** The data address of a picture, null when it is gone. */
  async picture(id: string): Promise<string | null> {
    const url = (await docs.get<{ url?: unknown }>('misc', id).catch(() => null))?.data.url;
    return typeof url === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(url) ? url : null;
  }

  /**
   * Without text and pictures the note goes. `seen` is what the writer had before them, null for no note: when another
   * one is stored by now, nothing is written over it.
   */
  async write(symbol: string, text: string, pictures?: readonly NotePicture[], seen?: Note | null): Promise<void> {
    await this.load();
    const id = noteId(symbol);
    const old = this.map.get(id);
    const other = (): Error => new Error(t('note.changed'));
    if (seen !== undefined && (seen?.text !== old?.text || !same(seen?.pictures ?? [], old?.pictures ?? []))) throw other();
    const had = old?.pictures ?? [];
    const now = [...(pictures ?? had)];
    const trimmed = text.trim();
    if (trimmed === (old?.text ?? '') && same(now, had)) return;
    if (trimmed || now.length > 0) {
      const note: Note = { symbol, text: trimmed, ...(now.length > 0 ? { pictures: now } : {}) };
      const d = await docs.put<Note>('note', id, note, {
        merge: (server) => {
          // Only the answer to one's own was lost.
          if (isNote(server) && server.text === note.text && same(clean(server).pictures ?? [], now)) return note;
          // Somebody else's came unseen: what is here is old.
          this.reading = null;
          this.loaded = false;
          throw other();
        },
      });
      this.map.set(id, { ...note, updatedAt: d.updatedAt });
    } else {
      await docs.del('note', id);
      this.map.delete(id);
    }
    this.events.emit('changed', undefined);
    // Nothing else shows them. One that stays behind does no harm.
    for (const p of had) if (!now.some((x) => x.id === p.id)) void docs.del('misc', p.id).catch(() => undefined);
  }
}

export const notes = new Notes();
