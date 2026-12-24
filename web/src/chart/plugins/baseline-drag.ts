import { t } from '../../core/i18n';
import type { ChartController } from '../controller';
import { editValue } from '../edit';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import type { PointerInfo } from '../pointer';

const TOLERANCE = 5;

/** The base of a baseline chart follows the pointer; it stays a share of the pane's height. */
export class BaselineDragPlugin implements ChartPlugin {
  readonly id = 'baseline-drag';

  attach(c: ChartController): () => void {
    const height = (): number => c.panes.rect(MAIN)?.height ?? 0;
    const near = (p: PointerInfo): boolean => {
      if (c.type !== 'baseline' || p.area !== 'pane' || p.pane !== MAIN) return false;
      const y = height() * (1 - (c.typeOptions().level as number) / 100);
      return Math.abs(p.paneY - y) <= (p.touch ? 14 : TOLERANCE);
    };
    let before: number | null = null;
    const put = (level: number): void => c.setType('baseline', { level });
    const end = (): void => {
      const was = before;
      before = null;
      if (was === null) return;
      const now = c.typeOptions().level as number;
      put(was);
      editValue(c, t('type.opt.level'), () => c.typeOptions().level as number, put, () => put(now));
    };
    return c.pointer.use(
      {
        clicks: true,
        escape: true,
        hover: (p) => (p && near(p) ? 'ns-resize' : null),
        down: (p) => {
          if (p.button !== 0 || !near(p)) return false;
          before = c.typeOptions().level as number;
          return true;
        },
        move: (p) => {
          const top = c.panes.rect(MAIN)?.top ?? 0;
          put(Math.max(0, Math.min(100, Math.round(100 * (1 - (p.y - top) / Math.max(1, height()))))));
        },
        up: end,
        cancel: () => {
          if (before !== null) put(before);
          before = null;
        },
      },
      { order: 45 },
    );
  }
}
