import { commands } from '../../core/commands';
import { Emitter } from '../../core/events';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { workspace } from '../../layout/workspace';
import { confirmDialog } from '../../ui/dialog';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { deleteKept, download, downloadKept, type Kept } from './api';
import './dialog-messages';

/** The list of files on the server is another one. */
export const keptEvents = new Emitter<{ changed: void }>();

const day = (sec = Date.now() / 1000): string => {
  const d = new Date(sec * 1000);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

export const backupName = (sec?: number): string => `chartwick-backup-${day(sec)}.json`;

const KNOWN: Record<string, string> = {
  'this is not a backup file of this program': 'backup.err.format',
  'the file was made by a newer version': 'backup.err.version',
  'the file is damaged': 'backup.err.damaged',
  'the file is too large': 'backup.err.large',
  'it is in the file twice': 'backup.err.twice',
  'there is no such file': 'backup.err.gone',
};

/** What the server says about a file, in the user's language where it is known. */
export function reason(message: string): string {
  const known = Object.keys(KNOWN).find((x) => message.startsWith(x));
  return known ? t(KNOWN[known]) : message;
}

const failed = (err: unknown): void => void toast({ title: t('common.failed', { error: reason((err as Error).message) }), kind: 'error' });

export async function saveLayout(id: string): Promise<void> {
  const name = workspace.nameOf(id);
  try {
    if (workspace.unsaved && id === workspace.id && !(await workspace.store())) return;
    const file = `chartwick-${name || id}-${day()}.json`;
    saveFile(file, await download({ layout: id }));
    toast({ title: t('backup.saved', { file }) });
  } catch (err) {
    failed(err);
  }
}

export async function saveKept(k: Kept): Promise<void> {
  try {
    saveFile(backupName(k.madeAt), await downloadKept(k.name));
  } catch (err) {
    failed(err);
  }
}

export async function removeKept(k: Kept): Promise<void> {
  const title = t(commands.get('backup.delete')?.title ?? '').replace('…', '');
  if (!(await confirmDialog({ title, message: t('backup.kept.delete', { time: formatLocal(k.madeAt) }), confirm: title, danger: true }))) return;
  try {
    await deleteKept(k.name);
  } catch (err) {
    failed(err);
  }
  keptEvents.emit('changed', undefined);
}
