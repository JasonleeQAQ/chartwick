import files from 'virtual:texts';
import { addMessages, getLang, type Lang } from './i18n';

/** What the build keeps apart from the code, a file for each language: the texts of the first screen, and those of app/later.ts. */
export type TextPart = 'first' | 'later';

const asked = new Map<string, Promise<void>>();
const under = new Set<Promise<unknown>>();

async function read(url: string): Promise<Record<string, string>> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Record<string, string>;
}

/** Fulfilled once the texts of a part are there: `t()` gives the keys before. At once where they are in the code, as in tests. */
export function texts(part: TextPart, lang: Lang = getLang()): Promise<void> {
  const url = files[part]?.[lang];
  if (!url) return Promise.resolve();
  let p = asked.get(url);
  if (!p) {
    // A device that changes its network drops what is under way.
    p = read(url)
      .catch(() => new Promise((ok) => setTimeout(ok, 400)).then(() => read(url)))
      .then((got) => addMessages({ en: {}, zh: {}, [lang]: got }));
    asked.set(url, p);
    const done = p.catch(() => void asked.delete(url)).finally(() => under.delete(done));
    under.add(done);
  }
  return p;
}

/** For import() (vite.config.ts): code that leans on app/later.ts may be here before the texts are. */
export const textsUnderWay = (): Promise<unknown> => Promise.all(under);
