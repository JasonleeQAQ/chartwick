import { plainText } from '../core/typed';
import { h, type Child } from '../ui/dom';

/**
 * What a search is for. While a word is being put together with a Chinese keyboard the field has it as
 * "ten'xun", and the text is looked for as it will be typed without one.
 */
export function wanted(text: string, composing = false): string {
  const plain = plainText(text);
  return (composing ? plain.replace(/['’]/g, '') : plain).trim();
}

/** A text with the first place marked that fits what was typed. */
export function marked(text: string, q: string): Child[] {
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  // Lower case of some letters has another length: then the place would be a wrong one.
  if (at < 0 || text.toLowerCase().length !== text.length) return [text];
  const end = at + q.length;
  return [text.slice(0, at), h('mark', null, text.slice(at, end)), text.slice(end)].filter((x) => x !== '');
}

/** How well a name fits words that must all be in `text`: smaller is better, null is not at all. */
export function fit(name: string, text: string, words: readonly string[]): number | null {
  if (!words.every((w) => text.includes(w))) return null;
  const low = name.toLowerCase();
  const all = words.join(' ');
  if (low === all) return 0;
  if (low.startsWith(all)) return 1;
  if (low.includes(all)) return 2;
  return words.some((w) => low.includes(w)) ? 3 : 4;
}
