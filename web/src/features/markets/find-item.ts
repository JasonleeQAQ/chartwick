import { scoreOf } from './find-words';

/** One line of the list */
export interface FindItem {
  id: string;
  label: string;
  /** The part of the list it stands in, shown beside it where the parts are mixed */
  group: string;
  names: readonly string[];
  /** What it is, for when no name has the words */
  about?: readonly string[];
  /** Only there when it is searched for */
  asked?: boolean;
  checked?(): boolean;
  /** The list stays open. */
  stays?: boolean;
  icon?: string;
  run(): void;
}

const MOST = 40;
/** What answers the text, the best first; among equals those used last */
export function find(items: readonly FindItem[], text: string, recent: readonly string[]): FindItem[] {
  const rank = (scored: Array<readonly [FindItem, number]>): FindItem[] =>
    scored
      .filter(([, n]) => n > 0)
      .map(([x, n]) => [x, n + (recent.includes(x.id) ? 5 : 0)] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MOST)
      .map(([x]) => x);
  const named = rank(items.map((x) => [x, scoreOf(text, x.names)] as const));
  return named.length > 0 ? named : rank(items.map((x) => [x, scoreOf(text, [...(x.about ?? []), x.group])] as const));
}
