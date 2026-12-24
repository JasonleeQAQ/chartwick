import { t } from '../core/i18n';
import { backSteps } from '../ui/back';
import { h } from '../ui/dom';
import { books } from './book';
import './drawing.css';
import type { DrawingManager } from './manager';
import type { Drawing } from './model';
import { styleOf, tool } from './registry';
import { FONT_FAMILY, layoutText, lineHeight, type TextShape } from './shapes';

let open: { close(): void; focus(): void } | null = null;
export const closeTextEditor = (): void => open?.close();
export const isEditingText = (): boolean => open !== null;

/**
 * Edits the text of a drawing where it stands. `fresh`: the drawing was just made and is
 * stored only when something was written.
 */
export function editText(m: DrawingManager, d: Drawing, fresh = false, part?: string): void {
  closeTextEditor();
  const def = tool(d.tool);
  const ctx = m.context(d.pane);
  const pane = m.c.panes.rect(d.pane);
  if (!def || !ctx || !pane) return;
  const cell = def.editPart?.(d, part) ?? null;
  const wanted = cell?.part ?? 'text';
  // Laid out with something in it, so that an empty text has a place too.
  const find = (x: Drawing): TextShape | undefined =>
    def
      .geometry(x, { ...ctx, active: true })
      .filter((s): s is TextShape => s.k === 'text' && s.part === wanted)
      .at(-1);
  const shape = find({ ...d, text: d.text || t('dr.text.hint') }) ?? (cell ? find({ ...d, ...cell.apply(d, t('dr.text.hint')) }) : undefined);
  const box = shape ? layoutText(shape, ctx.measure) : { x: ctx.w / 2 - 60, y: ctx.h / 2 - 12, w: 120, h: 24 };
  const s = styleOf(d);
  const size = Math.max(12, Math.min(40, s.fontSize || 14));
  const area = h('textarea', {
    class: 'draw-text-editor',
    rows: 1,
    value: cell ? cell.value : (d.text ?? ''),
    placeholder: t('dr.text.hint'),
    'aria-label': t('dr.text.edit'),
    maxLength: 4000,
    data: { overChart: '' },
    style: { fontFamily: FONT_FAMILY, fontSize: `${size}px`, lineHeight: `${lineHeight(size)}px`, fontWeight: s.bold ? '600' : '400', fontStyle: s.italic ? 'italic' : 'normal' },
  });
  const fit = (): void => {
    area.style.width = '0';
    area.style.height = '0';
    const w = Math.max(120, Math.min(pane.width - 16, area.scrollWidth + 6));
    area.style.width = `${w}px`;
    area.style.height = `${area.scrollHeight + 2}px`;
    const x = shape?.h === 'center' ? box.x + box.w / 2 - w / 2 : shape?.h === 'right' ? box.x + box.w - w : box.x - 7;
    area.style.left = `${pane.left + Math.max(4, Math.min(pane.width - w - 4, x))}px`;
    area.style.top = `${pane.top + Math.max(4, Math.min(pane.height - area.offsetHeight - 4, box.y - 5))}px`;
  };
  let done = false;
  const close = (): void => {
    if (done) return;
    done = true;
    open = null;
    backSteps.changed();
    removeEventListener('keydown', early, true);
    const text = area.value.replace(/\s+$/, '');
    area.remove();
    if (cell) {
      if (text !== cell.value) m.update([d.id], 'dr.do.text', (x) => ({ ...x, ...cell.apply(x, text) }));
      return;
    }
    if (!fresh) {
      if (m.get(d.id)) m.setText(d.id, text);
      return;
    }
    books.drop(m.docOf(d));
    if (!text) return;
    m.add([{ ...d, text }]);
    m.select([d.id]);
  };
  area.addEventListener('input', fit);
  area.addEventListener('blur', close);
  area.addEventListener('keydown', (ev) => {
    // Hotkeys of the chart must not hear what is typed here.
    ev.stopPropagation();
    if (ev.isComposing) return;
    if (cell && ev.key === 'Tab') {
      ev.preventDefault();
      close();
      const to = ev.shiftKey ? cell.previous : cell.next;
      const now = m.get(d.id);
      if (to && now) editText(m, now, false, to);
      // At once: a letter typed right after Tab belongs to the next cell.
      open?.focus();
      return;
    }
    if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))) {
      ev.preventDefault();
      close();
      m.c.root.focus({ preventScroll: true });
    }
  });
  const focus = (): void => {
    if (done || document.activeElement === area) return;
    area.focus({ preventScroll: true });
    area.setSelectionRange(area.value.length, area.value.length);
  };
  // A letter that comes before the focus belongs to the text, not to the search of the chart.
  const early = (ev: KeyboardEvent): void => {
    if (document.activeElement === area || ev.key.length !== 1 || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    ev.stopPropagation();
    focus();
  };
  addEventListener('keydown', early, true);
  m.c.root.append(area);
  open = { close, focus };
  backSteps.changed();
  fit();
  // The press that made the drawing is still on its way; focus after it, or it would blur at once.
  setTimeout(focus, 0);
}
