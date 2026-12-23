import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { edits } from './edits';
import { facts } from './facts';
import './import-messages';
import { isHotList, watchlists } from './service';
import { MOST_BYTES, readList, resolveList, type Imported } from './transfer';

const failed = (title: string): void => void toast({ title, kind: 'error' });

/** Shows what of a file can be imported and what not, and asks where it is to go. */
export async function openImport(file: File): Promise<void> {
  if (file.size > MOST_BYTES) return failed(t('watch.import.big'));
  const read = readList(await file.text());
  const names = [...new Set(read.flatMap((s) => s.names))];
  if (names.length === 0) return failed(t('watch.import.none'));

  const name = h('input', { type: 'text', class: 'field wl-import-name', maxLength: 80, value: file.name.replace(/\.\w+$/, '').slice(0, 80), 'aria-label': t('watch.name') });
  const choice = (value: string, label: string, checked: boolean): [HTMLInputElement, HTMLElement] => {
    const radio = h('input', { type: 'radio', name: 'wl-import-to', value, checked });
    return [radio, h('label', { class: 'wl-import-to' }, radio, label)];
  };
  const [, asNew] = choice('new', t('watch.import.new'), true);
  const [join, asPart] = choice('join', t('watch.import.join', { name: watchlists.active()?.name || t('watch.unnamed') }), false);
  join.disabled = isHotList(watchlists.active()?.id);
  const result = h('div', { class: 'wl-import-result', role: 'status' }, h('p', { class: 'muted' }, t('watch.import.checking')));
  const body = h('div', { class: 'dialog-body wl-import' }, result, h('fieldset', null, h('legend', null, t('watch.import.to')), asNew, name, asPart));
  body.addEventListener('change', () => (name.disabled = join.checked));

  let found: Imported | null = null;
  const go = button(t('watch.import.do'), () => {
    if (!found) return;
    const title = join.checked ? (watchlists.active()?.name ?? '') : name.value.trim() || t('watch.unnamed');
    const n = join.checked ? edits.join(found.sections) : edits.make(title, found.sections) ? found.count : -1;
    // Too many: that has been said, and the other choice is still there.
    if (n < 0) return;
    dlg.close();
    toast({ title: t('watch.import.done', { n, name: title }) });
  }, 'primary');
  go.disabled = true;
  let open = true;
  const dlg = openDialog({
    title: t('watch.import.title', { file: file.name }),
    className: 'dialog-small',
    body,
    footer: [button(t('common.cancel'), () => dlg.close()), go],
    onClose: () => (open = false),
  });

  try {
    const known = await facts.of(names);
    if (!open) return;
    const by = new Map(names.map((x, i) => [x, known[i]]));
    found = resolveList(read, (x) => by.get(x));
  } catch (err) {
    result.replaceChildren(h('p', { class: 'error' }, t('watch.import.failed', { error: (err as Error).message })));
    return;
  }
  const those = (key: string, list: string[]): HTMLElement | false =>
    list.length > 0 && h('div', null, h('p', null, t(key, { n: list.length })), h('div', { class: 'wl-import-names', tabIndex: 0, data: { nativeMenu: '', names: key } }, list.join(', ')));
  result.replaceChildren(
    ...[
      h('p', null, h('strong', null, found.count > 0 ? t('watch.import.count', { n: found.count, m: found.sections.length }) : t('watch.import.none'))),
      those('watch.import.unknown', found.unknown),
      those('watch.import.unlisted', found.unlisted),
      found.repeated > 0 && h('p', { class: 'muted' }, t('watch.import.repeated', { n: found.repeated })),
      found.over > 0 && h('p', { class: 'muted' }, t('watch.import.over', { n: found.over })),
    ].filter((x) => x !== false),
  );
  go.disabled = found.count === 0;
}
