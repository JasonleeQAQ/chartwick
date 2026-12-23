import { t } from '../core/i18n';
import { button, openDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import './menu-messages';
import { workspace } from './workspace';

/** Before another layout is shown: what happens to changes that wait for "Save"? False: stay here. */
export function leaveLayout(): Promise<boolean> {
  if (!workspace.unsaved) return Promise.resolve(true);
  return new Promise((resolve) => {
    let go = false;
    const leave = (): void => {
      go = true;
      dlg.close();
    };
    const save = button(
      t('layout.unsaved.save'),
      () => {
        save.disabled = true;
        // Not stored: the changes are only here, so the question stays.
        void workspace.store().then((ok) => (ok ? leave() : (save.disabled = false)));
      },
      'primary',
    );
    save.dataset.autofocus = '';
    const dlg = openDialog({
      title: t('layout.unsaved'),
      className: 'dialog-small',
      body: h('div', { class: 'dialog-body' }, t('layout.unsaved.ask', { name: workspace.name })),
      footer: [button(t('layout.unsaved.drop'), leave), h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), save],
      onClose: () => resolve(go),
    });
  });
}
