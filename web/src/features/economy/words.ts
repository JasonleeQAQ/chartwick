import { h } from '../../ui/dom';
import { areasOf, WORDS } from './bank-words';
import type { Figures } from './model';

/** The banks the figures of these countries are from, of all where none are given, by name */
export function banksOf(f: Figures, codes: readonly string[] = f.codes): string[] {
  return codes.flatMap((code) => f.of.areas[code]?.from ?? []);
}

/** What these banks ask for, those with a sentence of their own on lines of their own */
export function wordsOf(banks: Iterable<string>): HTMLElement[] {
  const areas = areasOf(banks);
  const plain = areas.filter((a) => WORDS[a].text === WORDS[a].text.split('. ')[0] && WORDS[a].text.startsWith('Source: '));
  const line = (area: string): HTMLElement => {
    const { text, link } = WORDS[area];
    return h('p', { lang: 'en', data: { words: area } }, text, link ? ' ' : '', link ? h('a', { href: link[1], target: '_blank', rel: 'noopener noreferrer' }, link[0]) : '');
  };
  return [...areas.filter((a) => !plain.includes(a)).map(line), ...(plain.length ? [h('p', { lang: 'en', data: { words: 'sources' } }, plain.map((a) => WORDS[a].text).join(' '))] : [])];
}
