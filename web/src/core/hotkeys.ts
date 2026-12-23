import type { Command, CommandRegistry } from './commands';
import type { Unsub } from './events';

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '');

const ALIASES: Record<string, string> = {
  esc: 'escape',
  del: 'delete',
  ins: 'insert',
  space: ' ',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  plus: '+',
};

interface Chord {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

/** Parses 'Mod+Shift+Z'. A trailing '+' ('Alt++') means the plus key itself. */
export function parseChord(text: string): Chord {
  const parts = text.endsWith('++') ? [...text.slice(0, -2).split('+'), '+'] : text === '+' ? ['+'] : text.split('+');
  const out: Chord = { mod: false, ctrl: false, alt: false, shift: false, key: '' };
  for (const raw of parts) {
    const p = raw.toLowerCase();
    if (p === 'mod') out.mod = true;
    else if (p === 'ctrl' || p === 'control') out.ctrl = true;
    else if (p === 'alt' || p === 'option') out.alt = true;
    else if (p === 'shift') out.shift = true;
    else out.key = ALIASES[p] ?? p;
  }
  return out;
}

/** The physical key as a letter or digit, so Alt combinations work where Alt types a symbol. */
function physicalKey(code: string | undefined): string {
  if (!code) return '';
  const m = /^(?:Key([A-Z])|Digit([0-9])|Numpad([0-9]))$/.exec(code);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').toLowerCase() : '';
}

export function chordMatches(text: string, ev: KeyLike, mac = isMac): boolean {
  const c = parseChord(text);
  const wantCtrl = c.ctrl || (c.mod && !mac);
  const wantMeta = c.mod && mac;
  if (Boolean(ev.ctrlKey) !== wantCtrl || Boolean(ev.metaKey) !== wantMeta) return false;
  if (Boolean(ev.altKey) !== c.alt) return false;
  const key = ev.key.toLowerCase();
  const isLetterOrNamed = c.key.length > 1 || /[a-z0-9 ]/.test(c.key);
  // Shift is part of how symbols such as '?' are typed, so it only counts for letters, digits and named keys.
  if (isLetterOrNamed && Boolean(ev.shiftKey) !== c.shift) return false;
  if (key === c.key) return true;
  return (c.alt || c.shift || c.mod || c.ctrl) && physicalKey(ev.code) === c.key;
}

/** 'Mod+Z' → 'Ctrl+Z' or '⌘Z'. */
export function formatChord(text: string, mac = isMac): string {
  const c = parseChord(text);
  const names: Record<string, string> = {
    escape: 'Esc',
    ' ': 'Space',
    arrowup: '↑',
    arrowdown: '↓',
    arrowleft: '←',
    arrowright: '→',
    delete: 'Del',
    enter: 'Enter',
  };
  const key = names[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key[0].toUpperCase() + c.key.slice(1));
  if (mac) {
    return `${c.ctrl ? '⌃' : ''}${c.alt ? '⌥' : ''}${c.shift ? '⇧' : ''}${c.mod ? '⌘' : ''}${key}`;
  }
  return [c.ctrl || c.mod ? 'Ctrl' : '', c.alt ? 'Alt' : '', c.shift ? 'Shift' : '', key].filter(Boolean).join('+');
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  const field = el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  if (!field) return false;
  if (field.tagName !== 'INPUT') return true;
  const type = (field as HTMLInputElement).type;
  return !['checkbox', 'radio', 'button', 'range', 'color', 'submit', 'reset'].includes(type);
}

/**
 * Takes over when a plain character is typed on the chart: digits open the
 * interval box, letters open the symbol search, both starting with that character.
 */
export interface TypeAhead {
  id: string;
  match(key: string): boolean;
  start(key: string): void;
}

export class HotkeyDispatcher {
  private typeAheads: TypeAhead[] = [];
  private blockers: Array<() => boolean> = [];

  constructor(private readonly registry: CommandRegistry) {}

  /** While any blocker returns true (an open dialog, menu …) no shortcut runs. */
  addBlocker(fn: () => boolean): Unsub {
    this.blockers.push(fn);
    return () => {
      this.blockers = this.blockers.filter((b) => b !== fn);
    };
  }

  addTypeAhead(t: TypeAhead): Unsub {
    this.typeAheads.push(t);
    return () => {
      this.typeAheads = this.typeAheads.filter((x) => x !== t);
    };
  }

  find(ev: KeyLike): Command | undefined {
    const fits = this.registry.list().filter((c) => c.keys?.some((k) => chordMatches(k, ev)) && (!c.when || c.when()) && (!c.keysWhen || c.keysWhen()));
    return fits.find((c) => c.keysFirst) ?? fits[0];
  }

  /** Returns true when the key was used. */
  handle(ev: KeyboardEvent): boolean {
    if (ev.defaultPrevented || ev.isComposing) return false;
    if (isTypingTarget(ev.target) || this.blockers.some((b) => b())) return false;
    const cmd = this.find(ev);
    if (cmd) {
      ev.preventDefault();
      this.registry.run(cmd.id, cmd.keysArg?.());
      return true;
    }
    const plain = !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key.length === 1 && ev.key !== ' ';
    const ahead = plain ? this.typeAheads.find((t) => t.match(ev.key)) : undefined;
    if (!ahead) {
      // Its command may still be on its way.
      void this.registry.more?.then(() => this.handle(ev));
      return false;
    }
    ev.preventDefault();
    ahead.start(ev.key);
    return true;
  }

  attach(target: Window): Unsub {
    const fn = (ev: KeyboardEvent): void => void this.handle(ev);
    target.addEventListener('keydown', fn);
    return () => target.removeEventListener('keydown', fn);
  }
}
