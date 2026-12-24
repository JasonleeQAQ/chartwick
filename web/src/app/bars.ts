import { prefs } from '../core/store';
import { menuTarget, type MenuPoint } from '../ui/contextmenu';

/** The bar at the top of the page and the one at its bottom edge */
export type BarId = 'top' | 'status';

/** What a menu of a bar is about: `part` is missing on its empty places. */
export interface BarPlace {
  bar: BarId;
  part?: string;
  /** The interval or the chart type whose own button was pressed */
  tf?: string;
  type?: string;
}

const key = (bar: BarId): string => `bars.${bar}`;

/** The parts that were taken out of a bar; a phone's bar has only what is needed, so it shows them all the same. */
export const hiddenParts = {
  get: (bar: BarId): string[] => prefs.get<string[]>(key(bar), []),
  set: (bar: BarId, parts: string[]): void => prefs.set(key(bar), parts),
  on: (bar: BarId, fn: () => void): (() => void) => prefs.on(key(bar), fn),
};

/**
 * Gives every element with `data-part` in a bar the menu of that part, the rest the menu of the bar,
 * and takes away the parts that are not wanted.
 */
export function barParts(bar: BarId, el: HTMLElement): () => void {
  const parts = (): HTMLElement[] => Array.from(el.querySelectorAll<HTMLElement>('[data-part]'));
  // A button that cannot be used gets no events: then the place tells which it is.
  const under = (p: MenuPoint): HTMLElement | undefined => {
    const hit = p.el.closest<HTMLElement>('[data-part]');
    if (hit || p.origin === 'keyboard') return hit ?? undefined;
    return parts().find((x) => {
      const r = x.getBoundingClientRect();
      return r.width > 0 && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
    });
  };
  const offMenu = menuTarget(el, (p) => {
    const at = under(p);
    const own = p.el.closest<HTMLElement>('[data-tf], [data-command^="chart.type."]')?.dataset;
    const data: BarPlace = { bar, part: at?.dataset.part, tf: own?.tf, type: own?.command?.replace('chart.type.', '') };
    return { target: at ? 'bar.part' : 'bar', data, title: at?.dataset.tip ?? undefined };
  });
  const draw = (): void => {
    const gone = hiddenParts.get(bar);
    for (const x of parts()) x.classList.toggle('bar-off', gone.includes(x.dataset.part ?? ''));
    // No line at an end, and no two beside each other.
    let last: Element | null = null;
    let seen = false;
    for (const x of Array.from(el.children)) {
      if (x.classList.contains('bar-sep')) {
        x.classList.toggle('bar-off', !seen);
        if (seen) last = x;
        seen = false;
      } else if (x.classList.contains('spacer')) {
        if (!seen) last?.classList.add('bar-off');
        seen = false;
        last = null;
      } else if (!x.classList.contains('bar-off') && !x.classList.contains('only-phone')) seen = true;
    }
  };
  draw();
  const offPrefs = hiddenParts.on(bar, draw);
  return () => {
    offMenu();
    offPrefs();
  };
}
