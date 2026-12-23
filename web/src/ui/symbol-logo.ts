import { h, setText } from './dom';
import './symbol-logo.css';

/** A round picture that stands for a symbol: its first letter, until there is a real one. */
export interface SymbolLogo {
  el: HTMLElement;
  /** `code` is what the symbol is called beside it and `name` the company, as far as it is known: for the letter. */
  set(symbol: string, code: string, name?: string): void;
}

type Painter = (el: HTMLElement, symbol: string) => void;
/** Brings the pictures; it loads after the first screen, see logos/painter.ts. */
let painter: Painter | null = null;
const waiting = new Map<HTMLElement, string>();

export function setPainter(p: Painter): void {
  painter = p;
  waiting.forEach((symbol, el) => p(el, symbol));
  waiting.clear();
}

/** Same colour for the same symbol everywhere */
const hue = (s: string): number => Array.from(s).reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);

/** A share whose code is a number (00700) goes by the letter of the company, or else by the end of the number. */
export function letterOf(code: string, name = ''): string {
  if (/^\d+$/.test(code)) return /\p{L}/u.exec(name)?.[0].toUpperCase() ?? code.slice(-2);
  return /[\p{L}\p{N}]/u.exec(code)?.[0].toUpperCase() ?? '';
}

/** The name stands beside it, so screen readers pass it over. */
export function symbolLogo(cls = ''): SymbolLogo {
  const letter = h('span', { class: 'logo-letter' });
  const el = h('span', { class: `logo ${cls}`.trim(), 'aria-hidden': 'true' }, letter);
  let now = '';
  return {
    el,
    set(symbol, code, name) {
      setText(letter, letterOf(code, name));
      if (symbol !== now) {
        now = symbol;
        el.style.setProperty('--hue', String(hue(symbol)));
      }
      if (painter) painter(el, symbol);
      else waiting.set(el, symbol);
    },
  };
}
