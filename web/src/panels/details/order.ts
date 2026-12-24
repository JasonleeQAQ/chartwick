import { commands } from '../../core/commands';
import { h } from '../../ui/dom';
import type { BlockId } from './settings';

/** Pixels before a press is a drag */
const SLOP = 5;
const EDGE = 40;

/** The block that comes before or after one, of those that are shown. */
export function beside(shown: readonly (BlockId | 'price')[], id: BlockId | 'price', by: -1 | 1): BlockId | undefined {
  const i = shown.indexOf(id);
  const to = i < 0 ? undefined : shown[i + by];
  return to === 'price' ? undefined : to;
}

/** The title of a block is dragged to where the block shall stand. Not with a finger: there it scrolls, and the menu has it. */
export function dragBlocks(scroll: HTMLElement): void {
  scroll.addEventListener('pointerdown', (down) => {
    const title = (down.target as Element).closest('.dt-title');
    const block = title?.closest<HTMLElement>('.dt-block');
    if (!block || down.button !== 0 || down.pointerType === 'touch') return;
    const others = (): HTMLElement[] => Array.from(scroll.querySelectorAll<HTMLElement>(':scope > .dt-block:not([hidden]):not([data-block="price"])'));
    const line = h('div', { class: 'dt-drop' });
    let to: HTMLElement | null = null;
    let dragged = false;
    let y = down.clientY;
    let frame = 0;
    const place = (): void => {
      const list = others();
      const from = list.indexOf(block);
      const box = scroll.getBoundingClientRect();
      const i = list.filter((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 < y; }).length;
      // It stands before the i-th now; the place of the one it takes.
      to = list[i > from ? i - 1 : i] ?? null;
      const edge = i < list.length ? list[i].getBoundingClientRect().top : list[list.length - 1].getBoundingClientRect().bottom;
      line.style.top = `${edge - box.top + scroll.scrollTop}px`;
      line.hidden = to === block;
    };
    const roll = (): void => {
      const { top, bottom } = scroll.getBoundingClientRect();
      const by = y < top + EDGE ? -10 : y > bottom - EDGE ? 10 : 0;
      if (by) {
        scroll.scrollTop += by;
        place();
      }
      frame = requestAnimationFrame(roll);
    };
    const move = (ev: PointerEvent): void => {
      y = ev.clientY;
      if (!dragged) {
        if (Math.abs(y - down.clientY) < SLOP) return;
        dragged = true;
        block.classList.add('dragged');
        scroll.append(line);
        frame = requestAnimationFrame(roll);
      }
      place();
    };
    const end = (keep: boolean): void => {
      cancelAnimationFrame(frame);
      off.abort();
      line.remove();
      block.classList.remove('dragged');
      const [id, other] = [block, to].map((el) => el?.dataset.block as BlockId | undefined);
      if (keep && dragged && id && other && other !== id) commands.run('details.move', { block: id, to: other });
    };
    const off = new AbortController();
    const { signal } = off;
    window.addEventListener('pointermove', move, { signal });
    window.addEventListener('pointerup', () => end(true), { signal });
    window.addEventListener('pointercancel', () => end(false), { signal });
    window.addEventListener('blur', () => end(false), { signal });
    window.addEventListener(
      'keydown',
      (ev) => {
        if (ev.key !== 'Escape' || !dragged) return;
        ev.preventDefault();
        ev.stopPropagation();
        end(false);
      },
      { signal, capture: true },
    );
  });
}
