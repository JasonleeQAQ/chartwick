import { docOf } from './own';
import { definitions, type Defined } from './scan';

/** A saved script of the user that others can import. */
export interface Library {
  /** As `library("…")` declares it, by which it is imported */
  name: string;
  version: number;
  source: string;
}

export interface Exported extends Defined {
  text: string;
}

const IMPORT = /^\s*import\s+\w+\/(\w+)\/(\d+)(?:\s+as\s+([A-Za-z_]\w*))?/gm;

/** The name in the declaration of a library. */
export const libraryName = (source: string): string | undefined => /^\s*library\s*\(\s*(?:title\s*=\s*)?(["'])(\w+)\1/m.exec(source)?.[2];

/** What a library gives to those that import it, with what the comments above say. */
export function exportsOf(source: string): Exported[] {
  const lines = source.split('\n');
  return definitions(source)
    .filter((d) => /^\s*export\s/.test(lines[d.line - 1]) && (d.kind === 'function' || d.kind === 'type' || lines[d.line - 1].trimStart().startsWith('export const')))
    .map((d) => ({ ...d, text: docOf(lines, d.line).text }));
}

/** The library a script calls by this name; the version it asks for may be an older one. */
export function importedAs(source: string, alias: string, all: readonly Library[]): Library | undefined {
  for (const m of source.matchAll(IMPORT)) if ((m[3] ?? m[1]) === alias) return all.find((l) => l.name === m[1]);
  return undefined;
}
