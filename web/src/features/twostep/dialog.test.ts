// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextMenus, isItem, type ResolvedItem } from '../../core/contextmenu';
import * as clipboard from '../../ui/clipboard';
import { installContextMenus } from '../../ui/contextmenu';
import * as sessions from '../sessions/api';
import * as api from './api';
import { registerTwoStep } from './commands';
import { openTwoStep } from './dialog';

const one = <T extends HTMLElement>(q: string): T => document.querySelector<T>(q) as T;
const labelled = (text: string): HTMLButtonElement | undefined => [...document.querySelectorAll<HTMLButtonElement>('.dialog button')].filter((b) => b.textContent === text).at(-1);
const session = (id: string, current = false): sessions.SessionInfo => ({ id, createdAt: 0, lastUsedAt: 0, expiresAt: 0, agent: '', address: '', current, online: false });

/** Turns it on, up to where the codes are shown. */
async function turnOn(): Promise<void> {
  await openTwoStep();
  one<HTMLInputElement>('.twostep input').value = 'pass';
  one<HTMLButtonElement>('.twostep button[type="submit"]').click();
  await vi.waitFor(() => expect(one('.twostep-qr')).not.toBeNull());
  one<HTMLButtonElement>('.twostep button[type="submit"]').click();
  await vi.waitFor(() => expect(one('.twostep-codes')).not.toBeNull());
}

describe('the other devices once the two-step sign-in is on', () => {
  beforeEach(() => {
    vi.spyOn(api, 'getTwoStep').mockResolvedValue({ enabled: false, recovery: 0 });
    vi.spyOn(api, 'startTwoStep').mockResolvedValue({ secret: 'ABCDEFGHABCDEFGH', uri: 'otpauth://totp/x?secret=ABCDEFGHABCDEFGH' });
    vi.spyOn(api, 'confirmTwoStep').mockResolvedValue({ recovery: ['aaaa-bbbb-cccc-dddd'] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('are signed out after a question, and the codes stay on screen', async () => {
    vi.spyOn(sessions, 'getSessions').mockResolvedValue([session('me', true), session('b'), session('c')]);
    const end = vi.spyOn(sessions, 'endOthers').mockRejectedValueOnce(new Error('no line')).mockResolvedValue(2);
    await turnOn();
    expect(one('.twostep-others').textContent).toContain('signed in: 2.');
    const press = async (asked: number): Promise<void> => {
      one<HTMLButtonElement>('.twostep-others button').click();
      await vi.waitFor(() => expect(one('.btn.danger')).not.toBeNull());
      expect(end).toHaveBeenCalledTimes(asked - 1);
      one<HTMLButtonElement>('.btn.danger').click();
      await vi.waitFor(() => expect(end).toHaveBeenCalledTimes(asked));
    };
    await press(1);
    await vi.waitFor(() => expect(one<HTMLButtonElement>('.twostep-others button').disabled).toBe(false));
    await press(2);
    await vi.waitFor(() => expect(one('.twostep-others').textContent).toBe('Other devices signed out: 2. This one stays signed in.'));
    expect(one('.twostep-codes').textContent).toContain('aaaa-bbbb-cccc-dddd');
  });

  it('are not mentioned when there are none', async () => {
    vi.spyOn(sessions, 'getSessions').mockResolvedValue([session('me', true)]);
    await turnOn();
    expect(one('.twostep-others')).toBeNull();
  });

  it('can be signed out also when nobody could tell how many there are', async () => {
    vi.spyOn(sessions, 'getSessions').mockRejectedValue(new Error('no line'));
    await turnOn();
    expect(labelled('Sign out the others')).toBeDefined();
  });

  it('has the key and the codes in the menu of the right button', async () => {
    vi.spyOn(sessions, 'getSessions').mockResolvedValue([session('me', true)]);
    const write = vi.spyOn(clipboard, 'writeText').mockResolvedValue(undefined);
    const off = [registerTwoStep(), installContextMenus()];
    let items: ResolvedItem[] = [];
    contextMenus.setRenderer((_, all) => void (items = all.filter(isItem)));
    const press = (q: string): string[] => {
      one(q).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
      return items.map((it) => it.label);
    };
    await openTwoStep();
    one<HTMLInputElement>('.twostep input').value = 'pass';
    one<HTMLButtonElement>('.twostep button[type="submit"]').click();
    await vi.waitFor(() => expect(one('.twostep-qr')).not.toBeNull());
    expect(press('.twostep-qr')).toEqual(['Copy the key']);
    expect(press('.twostep-secret code')).toEqual(['Copy the key']);
    items[0].run();
    expect(write).toHaveBeenLastCalledWith('ABCDEFGHABCDEFGH');
    one<HTMLButtonElement>('.twostep button[type="submit"]').click();
    await vi.waitFor(() => expect(one('.twostep-codes')).not.toBeNull());
    expect(press('.twostep-codes li code')).toEqual(['Copy this code', 'Copy all codes', 'Save as a file']);
    items[0].run();
    expect(write).toHaveBeenLastCalledWith('aaaa-bbbb-cccc-dddd');
    contextMenus.setRenderer(null);
    off.forEach((f) => f());
  });
});
