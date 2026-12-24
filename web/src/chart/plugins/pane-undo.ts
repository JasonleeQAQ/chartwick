import { t } from '../../core/i18n';
import type { ChartController } from '../controller';
import '../menu-messages';
import type { ChartPlugin } from '../plugins';
import type { PaneState } from '../state';

/** Dragging the line between two panes is a step that can be undone. */
export class PaneUndoPlugin implements ChartPlugin {
  readonly id = 'pane-undo';

  attach(c: ChartController): () => void {
    const put = (heights: PaneState[] | undefined): void => {
      c.panes.restore(heights);
      c.panes.events.emit('changed', undefined);
    };
    return c.panes.events.on('sized', (was) => {
      const now = c.panes.snapshot();
      c.undo.push({ label: t('cmd.pane.size'), undo: () => put(was), redo: () => put(now) });
    });
  }
}
