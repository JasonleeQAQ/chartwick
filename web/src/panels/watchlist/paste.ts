import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { searchSymbols } from '../../net/api';
import type { SymbolInfo } from '../../net/types';
import { toast } from '../../ui/toast';
import { edits } from './edits';
import { facts } from './facts';
import './later-messages';
import { holds, watchlists } from './service';
import { MOST_BYTES, readList, resolveList, type Imported, type ReadSection } from './transfer';

/** Names of unknown ones a message has room for */
const NAMED = 8;

/** The symbols a text may name: those between commas or on lines of their own. Prose, a drawing or a table is none. */
export function namesIn(text: string): ReadSection[] {
  if (text.length > MOST_BYTES) return [];
  const read = readList(text);
  const names = read.flatMap((s) => s.names);
  return names.length > 0 && names.every((x) => /^[\w.^:!=/&-]{1,40}$/.test(x)) ? read : [];
}

/** Codes without an exchange that are looked up, and how many at a time */
const LOOKED_UP = 100;
const AT_ONCE = 4;

/** What the search finds first under exactly this code, as if it were typed there. */
async function codes(names: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const rest = names.slice(0, LOOKED_UP);
  const next = async (): Promise<void> => {
    for (let name = rest.shift(); name !== undefined; name = rest.shift()) {
      const code = name.toUpperCase();
      const hit = (await searchSymbols(name)).find((x) => x.code.toUpperCase() === code);
      if (hit) out.set(name, hit.symbol);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
  return out;
}

/** What the names of a list are; a bare code is known too. */
async function lookUp(names: readonly string[]): Promise<Map<string, SymbolInfo | null>> {
  const known = await facts.of([...names]);
  const by = new Map(names.map((x, i) => [x, known[i]]));
  const bare = await codes(names.filter((x) => !x.includes(':') && resolveList([{ name: '', names: [x] }], () => by.get(x)).count === 0));
  const more = await facts.of([...bare.values()]);
  Array.from(bare.keys()).forEach((x, i) => by.set(x, more[i]));
  return by;
}

export interface To {
  section?: number;
  after?: string;
}

/** Adds what a text names to the open list, as one step with a button that takes it back; says what is not known. */
export async function addText(text: string, to: To = {}): Promise<void> {
  const read = namesIn(text);
  if (read.length === 0) return void toast({ title: t('watch.paste.none') });
  const id = watchlists.active()?.id;
  let found: Imported;
  try {
    const by = await lookUp([...new Set(read.flatMap((s) => s.names))]);
    found = resolveList(read, (x) => by.get(x));
  } catch (err) {
    return void toast({ title: t('watch.paste.failed', { error: (err as Error).message }), kind: 'error' });
  }
  // Another list was opened while the server was asked.
  if (watchlists.active()?.id !== id) return;
  const { unknown } = found;
  const rest = unknown.length > 0 ? t('watch.paste.unknown', { list: unknown.slice(0, NAMED).join(', ') + (unknown.length > NAMED ? ' …' : '') }) : '';
  const all = found.sections.flatMap((s) => s.symbols);
  const fresh = all.filter((x) => !holds(watchlists.active(), x.symbol));
  if (fresh.length === 0) return void toast({ title: all.length > 0 ? t('watch.paste.there') : rest });
  // Sections in the text are sections of the list too.
  if (found.sections.some((s) => s.name)) {
    const n = edits.join(found.sections);
    if (n > 0) toast({ title: [t('watch.paste.done', { n }), rest].filter(Boolean).join(' · ') });
    return;
  }
  edits.add(all, { ...to, offer: (n) => [n === 1 ? t('watch.paste.one', { symbol: shortSymbol(fresh[0].symbol) }) : t('watch.paste.done', { n }), rest].filter(Boolean).join(' · ') });
}
