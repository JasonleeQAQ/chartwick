// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from './commands';
import { chordMatches, HotkeyDispatcher } from './hotkeys';
import { formatChord } from './chord-text';
import { registerTyping } from './typing';

let noTyping: () => void;
beforeEach(() => void (noTyping = registerTyping()));
afterEach(() => noTyping());

const ev = (key: string, o: Partial<KeyboardEventInit> = {}): KeyboardEvent =>
  new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true, ...o });

describe('chords', () => {
  it('matches Mod as Ctrl, or as Cmd on a Mac', () => {
    expect(chordMatches('Mod+Z', ev('z', { ctrlKey: true }), false)).toBe(true);
    expect(chordMatches('Mod+Z', ev('z', { metaKey: true }), false)).toBe(false);
    expect(chordMatches('Mod+Z', ev('z', { metaKey: true }), true)).toBe(true);
    expect(chordMatches('Mod+Z', ev('Z', { ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(chordMatches('Mod+Shift+Z', ev('Z', { ctrlKey: true, shiftKey: true }), false)).toBe(true);
  });

  it('ignores Shift for symbols and uses the physical key with Alt', () => {
    expect(chordMatches('?', ev('?', { shiftKey: true }), false)).toBe(true);
    expect(chordMatches('Alt+T', ev('†', { altKey: true, code: 'KeyT' }), false)).toBe(true);
    expect(chordMatches('Alt+T', ev('t', { code: 'KeyT' }), false)).toBe(false);
  });

  it('knows the keys of a Chinese or a Russian layout', () => {
    expect(chordMatches('/', ev('、', { code: 'Slash' }), false)).toBe(true);
    expect(chordMatches('.', ev('。', { code: 'Period' }), false)).toBe(true);
    expect(chordMatches('Shift+F', ev('А', { code: 'KeyF', shiftKey: true }), false)).toBe(true);
  });

  it('formats for display', () => {
    expect(formatChord('Mod+Shift+Z', false)).toBe('Ctrl+Shift+Z');
    expect(formatChord('Mod+Z', true)).toBe('⌘Z');
    expect(formatChord('Escape', false)).toBe('Esc');
  });
});

describe('dispatcher', () => {
  let reg: CommandRegistry;
  let keys: HotkeyDispatcher;
  const run = vi.fn();
  let detach: () => void;

  afterEach(() => detach());
  beforeEach(() => {
    run.mockClear();
    document.body.replaceChildren();
    reg = new CommandRegistry();
    keys = new HotkeyDispatcher(reg);
    detach = keys.attach(window);
    reg.register({ id: 'x', title: 'x', category: 'view', keys: ['Alt+X', '/'], run });
  });

  it('runs a command and swallows the key', () => {
    const e = ev('/');
    window.dispatchEvent(e);
    expect(run).toHaveBeenCalledOnce();
    expect(e.defaultPrevented).toBe(true);
  });

  it('leaves the keys to a word that is put together in a field', () => {
    const field = document.createElement('input');
    // Counted by hand: a failing mock would print the whole window.
    let got = 0;
    field.addEventListener('keydown', () => got++);
    document.body.append(field);
    const composing = ev('Enter');
    Object.defineProperty(composing, 'isComposing', { value: true });
    field.dispatchEvent(composing);
    expect(got).toBe(0);
    field.dispatchEvent(ev('Enter'));
    expect(got).toBe(1);
  });

  it('gives a command what its keys bring along', () => {
    const at = vi.fn();
    reg.register({ id: 'here', title: 'here', category: 'drawing', keys: ['Alt+H'], keysArg: () => ({ x: 3 }), run: at });
    window.dispatchEvent(ev('h', { altKey: true, code: 'KeyH' }));
    reg.run('here');
    expect(at.mock.calls).toEqual([[{ x: 3 }], [undefined]]);
  });

  it('gives a key to the command that comes first, or to one with keysFirst while it wants it', () => {
    const own = vi.fn();
    const late = vi.fn();
    let selected = true;
    reg.register([
      { id: 'a', title: 'a', category: 'chart', keys: ['Delete'], run: own },
      { id: 'b', title: 'b', category: 'drawing', keys: ['Delete'], keysFirst: true, when: () => selected, run: late },
    ]);
    window.dispatchEvent(ev('Delete'));
    expect([own.mock.calls.length, late.mock.calls.length]).toEqual([0, 1]);
    selected = false;
    window.dispatchEvent(ev('Delete'));
    expect([own.mock.calls.length, late.mock.calls.length]).toEqual([1, 1]);
  });

  it('keeps a key until the command it may belong to is loaded', async () => {
    const registry = new CommandRegistry();
    const keys = new HotkeyDispatcher(registry);
    let loaded = (): void => undefined;
    registry.more = new Promise<void>((ok) => (loaded = ok)).then(() => void (registry.more = null));
    const run = vi.fn();
    expect(keys.handle(ev('i', { altKey: true }))).toBe(false);
    registry.register({ id: 'x', title: 'x', category: 'chart', keys: ['Alt+I'], run });
    expect(run).not.toHaveBeenCalled();
    loaded();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  });

  it('leaves typing in fields and editors alone', () => {
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    const box = document.createElement('input');
    box.type = 'checkbox';
    document.body.append(input, area, box);
    input.dispatchEvent(ev('/'));
    area.dispatchEvent(ev('/'));
    expect(run).not.toHaveBeenCalled();
    box.dispatchEvent(ev('/'));
    expect(run).toHaveBeenCalledOnce();
  });

  it('does nothing while a dialog is open', () => {
    let open = true;
    keys.addBlocker(() => open);
    window.dispatchEvent(ev('/'));
    expect(run).not.toHaveBeenCalled();
    open = false;
    window.dispatchEvent(ev('/'));
    expect(run).toHaveBeenCalledOnce();
  });

  it('hands plain characters to the type-ahead that wants them; commands go first', () => {
    const digits = vi.fn();
    const letters = vi.fn();
    keys.addTypeAhead({ id: 'interval', match: (k) => /\d/.test(k), start: digits });
    keys.addTypeAhead({ id: 'symbol', match: (k) => /[a-z]/i.test(k), start: letters });
    window.dispatchEvent(ev('4'));
    window.dispatchEvent(ev('n'));
    window.dispatchEvent(ev('n', { ctrlKey: true }));
    window.dispatchEvent(ev('/'));
    expect(digits).toHaveBeenCalledExactlyOnceWith('4');
    expect(letters).toHaveBeenCalledExactlyOnceWith('n');
    expect(run).toHaveBeenCalledOnce();
  });
});
