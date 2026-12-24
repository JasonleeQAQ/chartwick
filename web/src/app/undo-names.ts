import { t } from '../core/i18n';
import { workspace } from '../layout/workspace';
import { setTip } from '../ui/dom';
import { complete } from './complete';

/** Undo and redo in the top bar say which step they would take back or do again. */
export function registerUndoNames(): () => void {
  const draw = (): void => {
    for (const [id, what] of [['undo', workspace.undo.undoLabel], ['redo', workspace.undo.redoLabel]] as const) {
      const name = t(`cmd.${id}`);
      const b = document.querySelector<HTMLElement>(`.topbar [data-command="edit.${id}"]`);
      if (b) setTip(b, what ? t('cmd.step', { name, what }) : name);
    }
  };
  // The bar draws its buttons once more when all commands are there.
  void complete.then(draw);
  return workspace.undo.events.on('changed', draw);
}
