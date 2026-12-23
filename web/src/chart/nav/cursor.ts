import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import type { ChartSettings } from '../settings';
import './nav.css';

export type CursorKind = ChartSettings['canvas']['cursor'];
export const CURSORS: readonly CursorKind[] = ['cross', 'dot', 'arrow', 'demo'];

const picture = (size: number, body: string): string =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${body}</svg>`)}") ${size / 2} ${size / 2}, crosshair`;

const LOOK: Record<CursorKind, string> = {
  cross: 'crosshair',
  dot: picture(12, '<circle cx="6" cy="6" r="3.5" fill="#2962ff" stroke="#fff"/>'),
  arrow: 'default',
  demo: picture(36, '<circle cx="18" cy="18" r="16" fill="#f23645" fill-opacity=".28" stroke="#f23645" stroke-opacity=".6"/>'),
};

/** What the pointer looks like where nothing under it has a cursor of its own. Writing with Alt held belongs to the drawings (drawing/ink.ts). */
export class CursorPlugin implements ChartPlugin {
  readonly id = 'cursor';

  attach(c: ChartController): () => void {
    return c.pointer.use({ hover: (p) => (p?.area === 'pane' ? LOOK[c.settings.get().canvas.cursor] : null) }, { order: 2000 });
  }
}
