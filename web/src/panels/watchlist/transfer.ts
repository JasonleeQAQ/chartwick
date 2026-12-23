import type { SymbolInfo, WatchSection } from '../../net/types';
import { LIMITS } from './moves';

/** A list of 1,000 symbols takes some 20 KB. */
export const MOST_BYTES = 256 * 1024;
/** More names than any list can hold are not even looked up. */
const MOST_NAMES = 3000;

export interface ReadSection {
  name: string;
  /** As they are written in the file */
  names: string[];
}

/** Names separated by commas, semicolons or lines; `###Name` begins a section. */
export function readList(text: string): ReadSection[] {
  const out: ReadSection[] = [];
  let left = MOST_NAMES;
  for (const raw of text.replace(/^\uFEFF/, '').split(/[,\n\r;\t]+/)) {
    const part = raw.trim();
    if (!part) continue;
    if (part.startsWith('###')) out.push({ name: part.slice(3).trim().slice(0, 80), names: [] });
    else if (left-- > 0) {
      if (out.length === 0) out.push({ name: '', names: [] });
      out[out.length - 1].names.push(part.slice(0, 60));
    }
  }
  return out;
}

export interface Imported {
  sections: WatchSection[];
  count: number;
  /** Written in the file, but no symbol of any exchange known here */
  unknown: string[];
  /** Taken along although the lists of the US exchanges do not have them: delisted or renamed */
  unlisted: string[];
  repeated: number;
  /** More than a list holds */
  over: number;
}

/** What of a file can be a list; `info` tells what the server makes of a name. */
export function resolveList(read: readonly ReadSection[], info: (name: string) => SymbolInfo | null | undefined): Imported {
  const out: Imported = { sections: [], count: 0, unknown: [], unlisted: [], repeated: 0, over: 0 };
  const seen = new Set<string>();
  for (const s of read) {
    // Sections beyond the limit become part of the last one.
    let to = out.sections[out.sections.length - 1];
    if (!to || out.sections.length < LIMITS.sections) out.sections.push((to = { name: s.name, symbols: [] }));
    for (const name of s.names) {
      const f = info(name);
      // Without an exchange only a pair of coins is a symbol; any word would do otherwise.
      const known = f && (f.kind !== 'crypto' || (!f.unlisted && (name.includes(':') || Boolean(f.currency))));
      if (!known) out.unknown.push(name);
      else if (seen.has(f.symbol)) out.repeated++;
      else if (out.count >= LIMITS.symbols) out.over++;
      else {
        seen.add(f.symbol);
        if (f.unlisted) out.unlisted.push(name);
        to.symbols.push({ symbol: f.symbol });
        out.count++;
      }
    }
  }
  return out;
}

/** One line, as other programs read it; `name` gives a symbol the prefix of its exchange. */
export const writeList = (sections: readonly WatchSection[], name: (symbol: string) => string): string =>
  sections.flatMap((s) => [...(s.name ? [`###${s.name.replace(/[,\n\r;\t]/g, ' ')}`] : []), ...s.symbols.map((x) => name(x.symbol))]).join(',');
