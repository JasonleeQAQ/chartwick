import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { mayLeave } from '../../layout/leave';
import { workspace } from '../../layout/workspace';
import { menuTarget } from '../../ui/contextmenu';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { icon } from '../../ui/icons';
import { backupName, keptEvents, reason } from './actions';
import { browserFile, MOST_BYTES, takeBrowserFile } from './browser';
import { download, kept, PARTS, type Kept } from './api';
import { chooseFile } from './commands';
import './backup.css';
import './dialog-messages';

const size = (bytes: number): string => (bytes < 1 << 20 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1 << 20)).toFixed(1)} MB`);

/** How this browser shows the page, to a file and from one. */
function browserPart(): HTMLElement {
  const status = h('p', { class: 'backup-status', role: 'status' });
  const say = (text: string, bad = false): void => {
    status.textContent = text;
    status.classList.toggle('error', bad);
    status.scrollIntoView({ block: 'nearest' });
  };
  const save = (): void => {
    const file = backupName().replace('backup', 'browser');
    try {
      saveFile(file, browserFile());
      say(t('backup.saved', { file }));
    } catch (err) {
      say(t('common.failed', { error: (err as Error).message }), true);
    }
  };
  const take = async (file: File): Promise<void> => {
    try {
      if (file.size > MOST_BYTES || !takeBrowserFile(await file.text())) return say(t('backup.browser.none'), true);
    } catch (err) {
      return say(t('common.failed', { error: (err as Error).message }), true);
    }
    // Each part has read its own when the page began.
    if (await mayLeave()) location.reload();
    else say(t('backup.browser.later'));
  };
  const load = (): void => {
    const input = h('input', { type: 'file', accept: '.json,application/json' });
    input.addEventListener('change', () => input.files?.[0] && void take(input.files[0]));
    input.click();
  };
  return h(
    'section',
    { class: 'backup-browser' },
    h('h3', null, t('backup.browser')),
    h('p', { class: 'muted' }, t('backup.browser.how')),
    h('div', { class: 'backup-do' }, button(t('backup.save.do'), save), button(t('backup.load.do'), load), status),
  );
}

/** Save everything to a file, put one back, and the files kept on the server. */
export function openBackup(): void {
  const boxes = PARTS.map((part) => h('input', { type: 'checkbox', class: 'check', checked: true, data: { part } }));
  const hooks = h('input', { type: 'checkbox', class: 'check', data: { part: 'webhooks' } });
  const status = h('p', { class: 'backup-status', role: 'status' });
  const chosen = (): Array<(typeof PARTS)[number]> => PARTS.filter((_, i) => boxes[i].checked);
  const update = (): void => {
    save.disabled = chosen().length === 0;
    hooks.disabled = !chosen().includes('alerts');
  };
  const save = button(
    t('backup.save.do'),
    async () => {
      save.disabled = true;
      status.className = 'backup-status';
      status.textContent = t('backup.saving');
      try {
        const file = backupName();
        saveFile(file, await download({ parts: chosen(), webhooks: hooks.checked && !hooks.disabled }));
        status.textContent = t('backup.saved', { file });
      } catch (err) {
        status.classList.add('error');
        status.textContent = t('common.failed', { error: reason((err as Error).message) });
      }
      update();
    },
    'primary',
  );

  const rows = h('div', { class: 'backup-kept', role: 'list' });
  const act = (k: Kept, id: string, name: string): HTMLElement =>
    h('button', { type: 'button', class: `icon-btn sm${id === 'backup.delete' ? ' danger' : ''}`, tip: t(commands.get(id)?.title ?? id), data: { act: id }, on: { click: () => commands.run(id, { kept: k }) } }, icon(name));
  const row = (k: Kept): HTMLElement => {
    const el = h(
      'div',
      { class: 'backup-row', role: 'listitem', tabIndex: 0, data: { kept: k.name } },
      h('span', { class: 'backup-time' }, formatLocal(k.madeAt)),
      h('span', { class: 'muted' }, size(k.size)),
      act(k, 'backup.restore', 'archive'),
      act(k, 'backup.download', 'download'),
      act(k, 'backup.delete', 'trash'),
    );
    menuTarget(el, () => ({ target: 'backup.kept', data: k, title: formatLocal(k.madeAt) }));
    return el;
  };
  const list = async (): Promise<void> => {
    try {
      const all = await kept();
      rows.replaceChildren(...(all.length > 0 ? all.map(row) : [h('p', { class: 'muted' }, t('backup.kept.none'))]));
    } catch (err) {
      rows.replaceChildren(h('p', { class: 'error' }, t('common.failed', { error: (err as Error).message })));
    }
  };

  const body = h(
    'div',
    { class: 'dialog-body backup' },
    h(
      'section',
      null,
      h('h3', null, t('backup.save')),
      h('div', { class: 'backup-parts' }, boxes.map((box, i) => h('label', null, box, t(`backup.part.${PARTS[i]}`)))),
      h('label', { class: 'backup-hooks' }, hooks, h('span', null, t('backup.webhooks'), h('small', null, t('backup.webhooks.why')))),
      h('p', { class: 'muted' }, t('backup.not')),
      workspace.unsaved && h('p', { class: 'backup-warn' }, t('backup.unsaved')),
      h('div', { class: 'backup-do' }, save, status),
    ),
    h('section', null, h('h3', null, t('backup.load')), h('p', { class: 'muted' }, t('backup.load.how')), button(t('backup.load.do'), chooseFile)),
    h('section', null, h('h3', null, t('backup.kept')), h('p', { class: 'muted' }, t('backup.kept.how')), rows),
    browserPart(),
  );
  body.addEventListener('change', update);
  update();
  void list();
  const off = keptEvents.on('changed', () => void list());
  openDialog({ title: t('backup.title'), className: 'dialog-small backup-dialog', body, onClose: off });
}
