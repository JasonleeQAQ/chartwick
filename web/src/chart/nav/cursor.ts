import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import type { ChartSettings } from '../settings';
import './nav.css';
import type { Sparks } from './sparks';

export type CursorKind = ChartSettings['canvas']['cursor'];
export const CURSORS: readonly CursorKind[] = ['cross', 'dot', 'arrow', 'demo', 'magic'];

const picture = (size: number, body: string, tip = size / 2): string =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${body}</svg>`)}") ${tip} ${tip}, crosshair`;

const LOOK: Record<CursorKind, string> = {
  cross: 'crosshair',
  dot: picture(12, '<circle cx="6" cy="6" r="3.5" fill="#2962ff" stroke="#fff"/>'),
  arrow: 'default',
  demo: picture(36, '<circle cx="18" cy="18" r="16" fill="#f23645" fill-opacity=".28" stroke="#f23645" stroke-opacity=".6"/>'),
  magic: picture(28, '<path d="M7 7 24 24" stroke="#fff" stroke-width="5" stroke-linecap="round"/><path d="M7 7 24 24" stroke="#673ab7" stroke-width="3" stroke-linecap="round"/><path d="M5 0 6.4 3.6 10 5 6.4 6.4 5 10 3.6 6.4 0 5 3.6 3.6Z" fill="#ffb300" stroke="#fff" stroke-width=".6"/>', 5),
};

/** What the pointer looks like where nothing under it has a cursor of its own. Writing with Alt held belongs to the drawings (drawing/ink.ts). */
export class CursorPlugin implements ChartPlugin {
  readonly id = 'cursor';

  attach(c: ChartController): () => void {
    let sparks: Sparks | null = null;
    let asked = false;
    let gone = false;
    const off = c.pointer.use(
      {
        hover: (p) => {
          if (p?.area !== 'pane') return null;
          const { cursor } = c.settings.get().canvas;
          if (cursor === 'magic' && !p.touch) {
            sparks?.at(p.x, p.y);
            // Only who wants it loads it.
            if (!asked) void import('./sparks').then((m) => (sparks = gone ? null : new m.Sparks(c.root)));
            asked = true;
          }
          return LOOK[cursor];
        },
      },
      { order: 2000 },
    );
    return () => {
      off();
      gone = true;
      sparks?.destroy();
    };
  }
}
