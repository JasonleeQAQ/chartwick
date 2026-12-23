import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';

/** The words titles must have and must not have; null when it was given up. */
export const askWords = (words: string, not: string, most: number): Promise<{ words: string; not: string } | null> =>
  new Promise((resolve) => {
    let result: { words: string; not: string } | null = null;
    const input = (name: string, value: string, hint: string): HTMLInputElement => h('input', { type: 'text', class: 'field text', value, maxLength: most, placeholder: hint, autocomplete: 'off', spellcheck: false, data: { f: name } });
    const yes = input('words', words, t('news.words.example'));
    yes.dataset.autofocus = '';
    const no = input('not', not, t('news.not.example'));
    const form = h(
      'form',
      {
        class: 'dialog-form',
        on: {
          submit: (ev) => {
            ev.preventDefault();
            result = { words: yes.value.trim(), not: no.value.trim() };
            dlg.close();
          },
        },
      },
      h('div', { class: 'dialog-body' }, h('label', { class: 'stack-field' }, t('news.words'), yes), h('label', { class: 'stack-field' }, t('news.not'), no), h('p', { class: 'muted nw-hint' }, t('news.words.hint'))),
      h('div', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), h('button', { type: 'submit', class: 'btn primary' }, t('common.apply'))),
    );
    const dlg = openDialog({ title: t('news.words.edit').replace('…', ''), body: form, className: 'dialog-small', onClose: () => resolve(result) });
  });
