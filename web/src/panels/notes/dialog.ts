import { shortSymbol } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { toast } from '../../ui/toast';
import './messages';
import { MOST_CHARS, notes } from './service';

/** `price`: what the symbol costs now, for the line with the date. */
export function openNote(symbol: string, price?: string): void {
  const old = notes.get(symbol);
  const text = h('textarea', { class: 'field text', rows: 9, maxLength: MOST_CHARS, placeholder: t('note.hint'), 'aria-label': t('note.title', { symbol }) });
  text.value = old?.text ?? '';
  const time = (s: number): string => new Date(s * 1000).toLocaleString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const stamp = (): void => {
    const line = `${time(Date.now() / 1000)}${price ? ` · ${price}` : ''}: `;
    const before = text.value.slice(0, text.selectionStart);
    text.setRangeText(`${before && !before.endsWith('\n') ? '\n' : ''}${line}`, text.selectionStart, text.selectionEnd, 'end');
    text.focus();
  };
  // Closed only when it is stored: until then the text is nowhere else.
  const save = (value: string): void =>
    void notes.write(symbol, value).then(
      () => dlg.close(),
      (err: Error) => toast({ title: t('note.failed', { error: err.message }), kind: 'error' }),
    );
  const dlg = openDialog({
    title: t('note.title', { symbol: shortSymbol(symbol) }),
    className: 'note-dialog',
    body: h('div', { class: 'dialog-body' }, text, old && h('p', { class: 'muted' }, t('note.when', { time: time(old.updatedAt) }))),
    footer: [
      button(t('note.date'), stamp),
      h('span', { class: 'spacer' }),
      old && button(t('common.delete'), () => save(''), 'danger'),
      button(t('common.save'), () => save(text.value), 'primary'),
    ],
  });
  dlg.el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) save(text.value);
  });
  text.focus();
  text.setSelectionRange(text.value.length, text.value.length);
}
