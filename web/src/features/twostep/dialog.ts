import { errorBox, field, send } from '../../app/auth';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { ApiError } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { button, confirmDialog, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { endOthers, getSessions } from '../sessions/api';
import { confirmTwoStep, getTwoStep, renewRecovery, startTwoStep, stopTwoStep, type TwoStep } from './api';
import type { TwoStepMenu } from './commands';
import { copy, saveCodes } from './keep';
import './messages';
import { qrPicture } from './qr';
import './twostep.css';

const FEW = 3;

const about = (el: HTMLElement, title: string, data: TwoStepMenu): HTMLElement => {
  menuTarget(el, () => ({ target: 'twostep', title: t(title), data }));
  return el;
};

/** Turning the two-step sign-in on and off, and its recovery codes. */
export async function openTwoStep(): Promise<void> {
  let state: TwoStep;
  try {
    state = await getTwoStep();
  } catch (err) {
    toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });
    return;
  }

  const body = h('div', { class: 'dialog-body twostep' });
  /** Recovery codes on screen that were neither copied nor saved */
  let unsaved = false;
  const dlg = openDialog({
    title: t('twostep.title'),
    className: 'dialog-small twostep-dialog',
    body,
    onClose: () => {
      if (unsaved) toast({ title: t('twostep.codes.unsaved'), body: t('twostep.codes.unsaved.text'), kind: 'error', onClick: () => void openTwoStep() });
    },
  });

  /** A form that takes the place of what the dialog showed. */
  const show = (go: { title: string; job(by: HTMLElement | null): Promise<unknown>; done(by: HTMLElement | null): void; words(err: unknown): string }, content: Array<HTMLElement | false | undefined>, others: HTMLElement[] = []): void => {
    const error = errorBox();
    const submit = h('button', { type: 'submit', class: 'btn primary' }, t(go.title));
    const form = h('form', { class: 'auth-form', noValidate: true }, ...content, error, h('div', { class: 'twostep-foot' }, ...others, h('span', { class: 'spacer' }), submit));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const by = ev.submitter;
      const pressed = by instanceof HTMLButtonElement ? by : submit;
      void send(error, pressed, () => null, () => go.job(by), go.words).then((ok) => {
        if (ok) go.done(by);
        else pressed.disabled = false;
      });
    });
    body.replaceChildren(form);
    (form.querySelector('input') ?? submit).focus();
  };
  const refused =
    (code: string) =>
    (err: unknown): string => {
      const { status, message } = err as Partial<ApiError>;
      if (status === 429) return t('twostep.err.many');
      if (status !== 403) return message ?? '';
      return t(message === 'invalid password' ? 'twostep.err.password' : code);
    };
  const codeField = (label: string): ReturnType<typeof field> => field(label, { type: 'text', autocomplete: 'one-time-code', autocapitalize: 'none', spellcheck: false });

  const setUp = (): void => {
    const pass = field('auth.password.current', { autocomplete: 'current-password' });
    let made: Awaited<ReturnType<typeof startTwoStep>>;
    show(
      { title: 'twostep.begin', job: async () => (made = await startTwoStep(pass.input.value)), done: () => scan(made), words: refused('twostep.err.password') },
      [h('p', null, t('twostep.off.text')), pass.el],
    );
  };

  const scan = ({ secret, uri }: { secret: string; uri: string }): void => {
    const code = codeField('twostep.code');
    code.input.inputMode = 'numeric';
    code.input.maxLength = 7;
    let codes: string[] = [];
    // Asked for now, so that it is there with the codes and nothing moves under the pointer then.
    let others: number | undefined;
    void getSessions().then((l) => (others = l.filter((s) => !s.current).length), () => undefined);
    const words = (err: unknown): string => ((err as Partial<ApiError>).status === 409 ? t('twostep.err.over') : refused('twostep.err.clock')(err));
    show(
      {
        title: 'twostep.on',
        job: async () => (codes = (await confirmTwoStep(code.input.value)).recovery),
        done: () => {
          toast({ title: t('twostep.on.done') });
          keep(codes, others !== 0 && signedIn(others));
        },
        words,
      },
      [
        h('p', null, t('twostep.scan')),
        about(h('div', { class: 'twostep-qr' }, qrPicture(uri, t('twostep.qr'))), 'twostep.qr', { key: secret }),
        h('div', { class: 'auth-label' }, t('twostep.secret'), about(h('div', { class: 'twostep-secret' }, h('code', null, secret.replace(/(.{4})(?=.)/g, '$1 ')), copyButton(secret, 'twostep.secret.copy')), 'twostep.secret', { key: secret }), h('a', { href: uri }, t('twostep.secret.app'))),
        code.el,
      ],
    );
  };

  const copyButton = (text: string, tip: string): HTMLElement =>
    h('button', { type: 'button', class: 'icon-btn', tip: t(tip), 'aria-label': t(tip), on: { click: () => void copy(text) } }, icon('copy'));

  /** Who was signed in before stays so without a code; somebody who should not be may be among them. */
  const signedIn = (n: number | undefined): HTMLElement => {
    const text = h('span', null, n === undefined ? t('twostep.others.some') : t('twostep.others', { n }));
    const box = h('div', { class: 'twostep-others' }, text);
    const go = button(t('twostep.others.go'), () => {
      void (async () => {
        if (!(await confirmDialog({ title: t('twostep.others.go'), message: t('twostep.others.ask'), confirm: t('twostep.others.go'), danger: true }))) return;
        go.disabled = true;
        try {
          text.textContent = t('twostep.others.done', { n: await endOthers() });
          go.remove();
        } catch (err) {
          go.disabled = false;
          toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });
        }
      })();
    });
    box.append(go);
    return box;
  };

  const keep = (codes: string[], more?: HTMLElement | false): void => {
    unsaved = true;
    const kept = (): void => void (unsaved = false);
    const row = (code: string): HTMLElement => about(h('li', null, h('code', null, code)), 'twostep.codes', { code, codes, kept });
    body.replaceChildren(
      h('strong', null, t('twostep.codes')),
      h('p', null, t('twostep.codes.text')),
      h('ol', { class: 'twostep-codes' }, ...codes.map(row)),
      ...(more ? [more] : []),
      h(
        'div',
        { class: 'twostep-foot' },
        button(t('twostep.codes.copy'), () => void copy(codes.join('\n')).then(kept)),
        button(t('twostep.codes.save'), () => { kept(); saveCodes(codes); }),
        h('span', { class: 'spacer' }),
        button(t('twostep.codes.done'), () => { kept(); dlg.close(); }, 'primary'),
      ),
    );
  };

  const manage = (): void => {
    const pass = field('auth.password.current', { autocomplete: 'current-password' });
    const code = codeField('twostep.code.or');
    let codes: string[] | null = null;
    const off = h('button', { type: 'submit', class: 'btn danger', data: { off: '' } }, t('twostep.stop'));
    show(
      {
        title: 'twostep.renew',
        job: async (by) => {
          if (by === off) await stopTwoStep(pass.input.value, code.input.value);
          else codes = (await renewRecovery(pass.input.value, code.input.value)).recovery;
        },
        done: () => {
          if (codes) return keep(codes);
          toast({ title: t('twostep.stop.done') });
          dlg.close();
        },
        words: refused('twostep.err.code'),
      },
      [
        h('p', null, t('twostep.on.text', { time: state.since ? formatLocal(state.since, false) : '—', n: state.recovery })),
        state.recovery < FEW && h('p', { class: 'form-error' }, t('twostep.few')),
        pass.el,
        code.el,
        h('p', { class: 'muted' }, t('twostep.lost')),
      ],
      [off],
    );
  };

  if (state.enabled) manage();
  else setUp();
}
