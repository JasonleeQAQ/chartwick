/**
 * What a keyboard set to Chinese makes of codes and signs, as it was meant: full-width letters, digits
 * and signs, "。" for the point and "、" for the slash.
 */
export function plainText(text: string): string {
  return text.replace(/[\uff01-\uff5e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/。/g, '.').replace(/[、÷]/g, '/').replace(/×/g, '*').replace(/[–−]/g, '-').replace(/\u3000/g, ' ');
}

const SIGNS: Record<string, readonly [string, string]> = { Slash: ['/', '?'], Period: ['.', '>'], Comma: [',', '<'] };

/** The character of a key; with a layout of other letters (Russian, Greek, Chinese) the one an English layout has there. */
export function plainKey(ev: { key: string; code?: string; shiftKey?: boolean }): string {
  const { key, code = '' } = ev;
  if (key.length > 1 ? key !== 'Process' : key < '\u0250') return key;
  const m = /^(?:Key([A-Z])|(?:Digit|Numpad)([0-9]))$/.exec(code);
  if (m?.[1]) return ev.shiftKey ? m[1] : m[1].toLowerCase();
  if (m?.[2] && !ev.shiftKey) return m[2];
  return SIGNS[code]?.[ev.shiftKey ? 1 : 0] ?? (key.length === 1 ? plainText(key) : key);
}
