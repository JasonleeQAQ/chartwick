// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as api from '../net/api-auth';
import { ApiError } from '../net/api-first';
import { changePassword, refusal, showAuth } from './auth';

const root = document.createElement('div');
document.body.append(root);
const inputs = (): HTMLInputElement[] => [...root.querySelectorAll<HTMLInputElement>('.auth-label:not([hidden]) input')];
const press = (): void => root.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
const error = (): string => root.querySelector<HTMLElement>('.form-error:not([hidden])')?.textContent ?? '';
const said = (status: number, need?: string): ApiError => new ApiError(status, 'english', undefined, { error: 'english', need });

describe('signing in', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks for the password alone, as long as the server wants no more', async () => {
    const login = vi.spyOn(api, 'postLogin').mockRejectedValueOnce(said(401)).mockResolvedValue({ ok: true });
    const done = vi.fn();
    showAuth(root, 'login', done);
    expect(inputs()).toHaveLength(1);
    inputs()[0].value = 'pass';
    press();
    await vi.waitFor(() => expect(error()).toBe('Wrong password.'));
    expect(inputs()).toHaveLength(1);
    press();
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
    expect(login).toHaveBeenLastCalledWith('pass', undefined);
  });

  it('asks for the code after the right password', async () => {
    const login = vi.spyOn(api, 'postLogin').mockRejectedValueOnce(said(401, 'code')).mockRejectedValueOnce(said(401, 'code')).mockRejectedValueOnce(said(429, 'code')).mockResolvedValue({ ok: true });
    const done = vi.fn();
    showAuth(root, 'login', done);
    inputs()[0].value = 'pass';
    press();
    await vi.waitFor(() => expect(inputs()).toHaveLength(2));
    expect(error()).toBe('');
    expect(document.activeElement).toBe(inputs()[1]);
    inputs()[1].value = ' 123 456 ';
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false));
    press();
    await vi.waitFor(() => expect(error()).toContain('Wrong code, or one'));
    expect(login).toHaveBeenLastCalledWith('pass', '123 456');
    press();
    await vi.waitFor(() => expect(error()).toContain('Too many wrong codes'));
    press();
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
  });
});

describe('a disk that takes nothing', () => {
  afterEach(() => vi.restoreAllMocks());
  const no = (body: object): ApiError => new ApiError(500, 'login failed', undefined, { error: 'login failed', ...body });

  it('is named by the sign-in', async () => {
    vi.spyOn(api, 'postLogin').mockRejectedValueOnce(no({ disk: 'full' })).mockRejectedValueOnce(no({ disk: 'readonly' })).mockRejectedValueOnce(no({}));
    showAuth(root, 'login', () => undefined);
    inputs()[0].value = 'pass';
    for (const words of ['disk of the server is full', 'cannot write to its disk', 'login failed']) {
      await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false));
      press();
      await vi.waitFor(() => expect(error()).toContain(words));
    }
  });

  it('is named beside the new password that counts already', () => {
    expect(refusal(no({ changed: true, disk: 'full' }))).toMatch(/Sign in with the new password\. The disk of the server is full/);
    showAuth(root, 'login', () => undefined);
  });
});

describe('changing the password', () => {
  afterEach(() => vi.restoreAllMocks());
  const dialog = (): HTMLElement => document.querySelector<HTMLElement>('.dialog') as HTMLElement;
  const fields = (): HTMLInputElement[] => [...dialog().querySelectorAll<HTMLInputElement>('.auth-label:not([hidden]) input')];
  const go = async (): Promise<void> => {
    const submit = dialog().querySelector<HTMLButtonElement>('button[type="submit"]');
    await vi.waitFor(() => expect(submit?.disabled).toBe(false));
    submit?.click();
  };
  const told = (): string => dialog().querySelector<HTMLElement>('.form-error:not([hidden])')?.textContent ?? '';

  it('asks for a code only when the server wants one', async () => {
    const change = vi
      .spyOn(api, 'postChangePassword')
      .mockRejectedValueOnce(said(401))
      .mockRejectedValueOnce(said(429))
      .mockRejectedValueOnce(said(401, 'code'))
      .mockRejectedValueOnce(said(401, 'code'))
      .mockResolvedValue({ ok: true });
    const changed = changePassword();
    expect(fields()).toHaveLength(3);
    fields().forEach((f, i) => (f.value = i ? 'another-Horse-9' : 'pass'));
    await go();
    await vi.waitFor(() => expect(told()).toBe('Wrong password.'));
    await go();
    await vi.waitFor(() => expect(told()).toContain('Too many attempts'));
    expect(fields()).toHaveLength(3);
    await go();
    await vi.waitFor(() => expect(fields()).toHaveLength(4));
    expect([told(), document.activeElement === fields()[3]]).toEqual(['', true]);
    expect(change).toHaveBeenLastCalledWith('pass', 'another-Horse-9', undefined);
    fields()[3].value = '123456 ';
    await go();
    await vi.waitFor(() => expect(told()).toContain('Wrong code, or one'));
    await go();
    expect(await changed).toBe(true);
    expect(change).toHaveBeenLastCalledWith('pass', 'another-Horse-9', '123456');
  });

  it('says that the new one counts when the server could not store the session', async () => {
    vi.spyOn(api, 'postChangePassword').mockRejectedValueOnce(new ApiError(500, 'english', undefined, { error: 'english', changed: true }));
    void changePassword();
    fields().forEach((f, i) => (f.value = i ? 'another-Horse-9' : 'pass'));
    await go();
    await vi.waitFor(() => expect(told()).toContain('Your password is the new one now'));
    // The sessions are over, so the sign-in takes the place of the dialog.
    showAuth(root, 'login', () => undefined);
    expect(error()).toContain('Sign in with the new password');
    showAuth(root, 'login', () => undefined);
    expect(error()).toBe('');
    dialog().remove();
  });
});
