import { t } from '../core/i18n';
import { ApiError } from '../net/api-first';
import { postChangePassword, postLogin, postSetup } from '../net/api-auth';
import { button, openDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import { card } from './cards';
import './auth-messages';

export const field = (label: string, props: Record<string, unknown>): { el: HTMLElement; input: HTMLInputElement } => {
  const input = h('input', { type: 'password', class: 'field text', required: true, ...props });
  return { el: h('label', { class: 'auth-label' }, t(label), input), input };
};

export const errorBox = (): HTMLElement => h('div', { class: 'form-error', role: 'alert', hidden: true });

const checkNew = (pass: string, again: string): string | null =>
  pass.length < 12 ? t('auth.err.short') : pass !== again ? t('auth.err.match') : null;

/** Said once more above the sign-in, which takes the place of the dialog */
let changed = '';

/** What is wrong with the disk of the server, when that is why it could not do it */
function disk(err: unknown): string | null {
  const why = ((err as Partial<ApiError>).body as { disk?: string } | null | undefined)?.disk;
  return why === 'full' ? t('auth.err.full') : why === 'readonly' ? t('auth.err.readonly') : null;
}

const plain = (err: unknown): string => disk(err) ?? (err as Error).message;

/** What the server says no with, about the password or, with `need`, about the code after it. */
export function refusal(err: unknown): string {
  const { status, body } = err as Partial<ApiError>;
  const more = body as { need?: string; changed?: boolean } | null | undefined;
  if (more?.changed) return (changed = [t('auth.changed'), disk(err)].filter(Boolean).join(' '));
  const code = more?.need === 'code';
  if (status === 401) return t(code ? 'auth.err.code' : 'auth.err.password');
  if (status === 429) return t(code ? 'auth.err.codes' : 'auth.err.many');
  return plain(err);
}

/** Runs `job` for a form: errors go into `error` in the words of `words`, the button is off meanwhile. */
export async function send(
  error: HTMLElement,
  submit: HTMLButtonElement,
  check: () => string | null,
  job: () => Promise<unknown>,
  words: (err: unknown) => string | null = plain,
): Promise<boolean> {
  const say = (text: string | null): void => {
    error.textContent = text;
    error.hidden = !text;
  };
  const bad = check();
  say(bad);
  if (bad) return false;
  submit.disabled = true;
  try {
    await job();
    return true;
  } catch (err) {
    say(words(err));
    submit.disabled = false;
    return false;
  }
}

/** The field for the code after the password. It is there only once the server wants one: with the two-step sign-in on. */
function secondStep(): { el: HTMLElement; code(): string | undefined; words(err: unknown): string | null } {
  const { el, input } = field('auth.second', { type: 'text', placeholder: t('auth.second.hint'), autocomplete: 'one-time-code', autocapitalize: 'none', spellcheck: false });
  el.hidden = true;
  return {
    el,
    code: () => input.value.trim() || undefined,
    words: (err) => {
      const need = err instanceof ApiError && (err.body as { need?: string } | null)?.need === 'code';
      const first = need && el.hidden;
      if (need) {
        el.hidden = false;
        input.focus();
        input.select();
      }
      return first && err.status === 401 ? null : refusal(err);
    },
  };
}

export function showAuth(root: HTMLElement, mode: 'setup' | 'login', done: () => void): void {
  const setup = mode === 'setup';
  const code = setup ? field('auth.code', { type: 'text', placeholder: t('auth.code.hint'), autocomplete: 'one-time-code' }) : null;
  const pass = field(setup ? 'auth.password.new' : 'auth.password', { autocomplete: setup ? 'new-password' : 'current-password' });
  const again = setup ? field('auth.password.confirm', { autocomplete: 'new-password' }) : null;
  const second = setup ? null : secondStep();
  const error = errorBox();
  const submit = h('button', { type: 'submit', class: 'btn primary auth-btn' }, t(setup ? 'auth.setup.go' : 'auth.login.go'));
  const form = h('form', { class: 'auth-form', noValidate: true }, code?.el, pass.el, again?.el, second?.el, error, submit);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const check = (): string | null => (again ? checkNew(pass.input.value, again.input.value) : null);
    const job = (): Promise<unknown> => (code ? postSetup(code.input.value.trim(), pass.input.value) : postLogin(pass.input.value, second?.code()));
    void send(error, submit, check, job, second?.words).then((ok) => ok && done());
  });
  root.replaceChildren(
    card(setup ? t('auth.setup.title') : 'Chartwick', h('p', { class: 'muted' }, t(setup ? 'auth.setup.text' : 'auth.login.text')), form),
  );
  (code ?? pass).input.focus();
  error.textContent = changed;
  error.hidden = !changed;
  changed = '';
}

/** Resolves to true when the password was changed; the server ends all other sessions then. */
export function changePassword(): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const now = field('auth.password.current', { autocomplete: 'current-password' });
    const next = field('auth.password.new', { autocomplete: 'new-password' });
    const again = field('auth.password.confirm', { autocomplete: 'new-password' });
    const second = secondStep();
    const error = errorBox();
    const submit = h('button', { type: 'submit', class: 'btn primary' }, t('account.password.go'));
    const form = h(
      'form',
      { class: 'dialog-form', noValidate: true },
      h('div', { class: 'dialog-body auth-form' }, now.el, next.el, again.el, second.el, error),
      h('div', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), submit),
    );
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const check = (): string | null => checkNew(next.input.value, again.input.value);
      void send(error, submit, check, () => postChangePassword(now.input.value, next.input.value, second.code()), second.words).then((ok) => {
        if (!ok) return;
        done = true;
        dlg.close();
      });
    });
    const dlg = openDialog({ title: t('account.password').replace('…', ''), className: 'small', body: form, onClose: () => resolve(done) });
    now.input.focus();
  });
}
