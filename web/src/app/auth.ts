import { t } from '../core/i18n';
import { postChangePassword, postLogin, postSetup } from '../net/api';
import { button, openDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import { card } from './cards';
import './auth-messages';

const field = (label: string, props: Record<string, unknown>): { el: HTMLElement; input: HTMLInputElement } => {
  const input = h('input', { type: 'password', class: 'field text', required: true, ...props });
  return { el: h('label', { class: 'auth-label' }, t(label), input), input };
};

const errorBox = (): HTMLElement => h('div', { class: 'form-error', role: 'alert', hidden: true });

const checkNew = (pass: string, again: string): string | null =>
  pass.length < 12 ? t('auth.err.short') : pass !== again ? t('auth.err.match') : null;

/** Runs `job` for a form: errors go into `error`, the button is off meanwhile. */
async function send(
  error: HTMLElement,
  submit: HTMLButtonElement,
  check: () => string | null,
  job: () => Promise<unknown>,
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
    say((err as Error).message);
    submit.disabled = false;
    return false;
  }
}

export function showAuth(root: HTMLElement, mode: 'setup' | 'login', done: () => void): void {
  const setup = mode === 'setup';
  const code = setup ? field('auth.code', { type: 'text', placeholder: t('auth.code.hint'), autocomplete: 'one-time-code' }) : null;
  const pass = field(setup ? 'auth.password.new' : 'auth.password', { autocomplete: setup ? 'new-password' : 'current-password' });
  const again = setup ? field('auth.password.confirm', { autocomplete: 'new-password' }) : null;
  const error = errorBox();
  const submit = h('button', { type: 'submit', class: 'btn primary auth-btn' }, t(setup ? 'auth.setup.go' : 'auth.login.go'));
  const form = h('form', { class: 'auth-form', noValidate: true }, code?.el, pass.el, again?.el, error, submit);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const check = (): string | null => (again ? checkNew(pass.input.value, again.input.value) : null);
    const job = (): Promise<unknown> => (code ? postSetup(code.input.value.trim(), pass.input.value) : postLogin(pass.input.value));
    void send(error, submit, check, job).then((ok) => ok && done());
  });
  root.replaceChildren(
    card(setup ? t('auth.setup.title') : 'Chartwick', h('p', { class: 'muted' }, t(setup ? 'auth.setup.text' : 'auth.login.text')), form),
  );
  (code ?? pass).input.focus();
}

/** Resolves to true when the password was changed; the server ends all other sessions then. */
export function changePassword(): Promise<boolean> {
  return new Promise((resolve) => {
    let changed = false;
    const now = field('auth.password.current', { autocomplete: 'current-password' });
    const next = field('auth.password.new', { autocomplete: 'new-password' });
    const again = field('auth.password.confirm', { autocomplete: 'new-password' });
    const error = errorBox();
    const submit = h('button', { type: 'submit', class: 'btn primary' }, t('account.password.go'));
    const form = h(
      'form',
      { class: 'dialog-form', noValidate: true },
      h('div', { class: 'dialog-body auth-form' }, now.el, next.el, again.el, error),
      h('div', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), submit),
    );
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const check = (): string | null => checkNew(next.input.value, again.input.value);
      void send(error, submit, check, () => postChangePassword(now.input.value, next.input.value)).then((ok) => {
        if (!ok) return;
        changed = true;
        dlg.close();
      });
    });
    const dlg = openDialog({ title: t('account.password').replace('…', ''), className: 'small', body: form, onClose: () => resolve(changed) });
    now.input.focus();
  });
}
