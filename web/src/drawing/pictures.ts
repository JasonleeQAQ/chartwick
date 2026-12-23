import { docs } from '../core/docs';
import { Emitter } from '../core/events';
import { shrink } from '../ui/picture';

/**
 * Pictures put on a chart. Each is a document of its own (kind `misc`, named by its content),
 * so that moving a drawing does not send the picture again and copies share it.
 */
interface Picture {
  type: 'picture';
  url: string;
}

export const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

type Entry = HTMLImageElement | 'loading' | 'missing';
const known = new Map<string, Entry>();

class Pictures {
  readonly events = new Emitter<{ loaded: void }>();

  /** The picture if it is here; otherwise it is fetched and `loaded` follows. */
  get(id: string): Entry {
    const have = known.get(id);
    if (have) return have;
    known.set(id, 'loading');
    void docs
      .get<Picture>('misc', id)
      .then((d) => (d?.data?.type === 'picture' && /^data:image\/(png|jpeg|webp);base64,/.test(d.data.url) ? show(d.data.url) : null))
      .catch(() => null)
      .then((img) => {
        known.set(id, img ?? 'missing');
        this.events.emit('loaded', undefined);
      });
    return 'loading';
  }

  /** Scales a file down, stores it and gives its id and the ratio height : width. Null when it is no picture. */
  async add(file: Blob): Promise<{ id: string; ratio: number } | null> {
    if (!TYPES.includes(file.type)) return null;
    const small = await shrink(file);
    if (!small) return null;
    const { url, ratio } = small;
    const id = `img-${await digest(url)}`;
    await docs.put<Picture>('misc', id, { type: 'picture', url });
    known.set(id, await show(url));
    return { id, ratio };
  }
}

function show(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  return img.decode().then(() => img);
}

async function digest(text: string): Promise<string> {
  // Plain http on a home network has no crypto.subtle; the name only has to be unlikely to repeat.
  if (!crypto.subtle) return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Lets the person choose a file. Null when nothing was chosen. */
export function chooseFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = TYPES.join(',');
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

export const pictures = new Pictures();
