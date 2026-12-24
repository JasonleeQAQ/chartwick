import { commands } from '../core/commands';
import { contextMenus } from '../core/contextmenu';
import { deepEqual } from '../core/equal';
import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { perFrame } from '../core/scheduler';
import { findDrawing } from '../panels/alerts/drawings';
import { createColorField } from '../ui/colorpicker';
import { menuTarget } from '../ui/contextmenu';
import { h, isTouch } from '../ui/dom';
import { linePreview } from '../ui/form';
import { icon } from '../ui/icons';
import { compactItems, commandItem, openMenu, type MenuItem } from '../ui/menu';
import type { LineStyleName, OptionSpec, Values } from '../ui/options';
import { barButton, floatingBar } from './floating';
import type { DrawingManager } from './manager';
import { selectionTarget } from './menus';
import type { Drawing } from './model';
import { NudgePad } from './nudge';
import { styleOf, tool } from './registry';
import { session } from './session';
import { templates } from './templates';

const COLORS: Array<[key: string, icon: string]> = [
  ['color', 'pencil'],
  ['targetColor', 'pencil'],
  ['stopColor', 'pencil'],
  ['fillColor', 'fill'],
  ['textColor', 'text-color'],
];
const WIDTHS = [1, 2, 3, 4];
const SIZES = [10, 12, 14, 16, 20, 24, 28, 32, 40];

const spec = (list: Drawing[], key: string): OptionSpec | undefined => {
  const all = list.map((d) => tool(d.tool)?.props.find((p) => p.key === key));
  return all.every(Boolean) ? all[0] : undefined;
};

/** The bar for what is selected: its most used settings and actions. */
export function createQuickbar(): Unsub {
  const bar = floatingBar({
    key: 'drawing.quickbar',
    className: 'quickbar',
    label: 'dr.tab.style',
    // On a phone the legend takes the whole top of the chart.
    start: () => (window.matchMedia('(max-width: 600px)').matches ? { x: 0.5, y: 0.82 } : { x: 0.5, y: 0.05 }),
    container: () => session.selection.owner?.c.root.getBoundingClientRect() ?? null,
  });
  document.body.append(bar.el);
  bar.el.hidden = true;
  // The whole bar is about what is selected, and so is its menu.
  menuTarget(bar.el, () => selectionTarget(session.selection.owner ?? undefined));
  // Messages stand above it, not on it.
  bar.el.dataset.lift = '';

  /** Instead of the settings: buttons that move it step by step */
  let pad: { of: NudgePad; id: string } | null = null;
  const closePad = (): void => {
    pad?.of.destroy();
    pad = null;
  };
  const openPad = (m: DrawingManager, id: string): void => {
    closePad();
    pad = { id, of: new NudgePad(m, id, m.interact.touched?.id === id ? m.interact.touched.grip : null, () => {
      closePad();
      drawn = null;
      update();
    }) };
    bar.fill(...pad.of.items);
    bar.place();
  };

  const items = (m: DrawingManager, list: Drawing[]): HTMLElement[] => {
    const ids = list.map((d) => d.id);
    const arg = { chart: m.c, ids };
    const s = styleOf<Values>(list[0]);
    const set = (patch: Values): void => m.setStyle(ids, patch);
    const run = (id: string, more: object = {}): void => commands.run(`drawing.${id}`, { ...arg, ...more });
    const out: HTMLElement[] = [];
    const same = list.every((d) => d.tool === list[0].tool);

    if (same) {
      out.push(
        barButton('template', 'dr.template', (el) => {
          const own = templates.of(list[0].tool).map((d): MenuItem => ({ label: d.data.name, run: () => run('template.apply', { template: d.id }) }));
          openMenu(el, compactItems([...own, 'separator', commandItem('drawing.template.reset', { arg }), commandItem('drawing.template.saveDefault', { arg }), commandItem('drawing.template.save', { arg })]));
        }),
      );
    }
    for (const [key, name] of COLORS) {
      const p = spec(list, key);
      if (p?.kind !== 'color') continue;
      const field = createColorField({
        value: String(s[key] ?? ''),
        opacity: p.opacity,
        allowEmpty: p.allowEmpty,
        label: t(p.label),
        // Picking a colour for a filling that is off switches it on.
        onChange: (css) => set({ [key]: css, ...(key === 'fillColor' && 'fill' in s ? { fill: true } : {}) }),
      });
      const ico = icon(name);
      field.el.classList.add('quick-color');
      field.el.dataset.tip = t(p.label);
      field.el.dataset.bar = key;
      field.el.append(ico);
      out.push(field.el);
    }
    if (spec(list, 'width')) {
      const el = h('button', { type: 'button', class: 'icon-btn quick-line', tip: t('dr.width'), data: { bar: 'width' } }, linePreview(Number(s.width), 'solid'), h('span', null, String(s.width)));
      el.addEventListener('click', () => openMenu(el, WIDTHS.map((w): MenuItem => ({ label: `${w} px`, id: `width.${w}`, checked: s.width === w, run: () => set({ width: w }) }))));
      out.push(el);
    }
    if (spec(list, 'dash')) {
      const el = h('button', { type: 'button', class: 'icon-btn quick-line', tip: t('dr.lineStyle'), data: { bar: 'dash' } }, linePreview(2, s.dash as LineStyleName));
      el.addEventListener('click', () => openMenu(el, compactItems((['solid', 'dashed', 'dotted'] as const).map((dash) => commandItem('drawing.dash', { arg: { ...arg, dash }, label: `dr.dash.${dash}` })))));
      out.push(el);
    }
    if (spec(list, 'fontSize') && list.every((d) => tool(d.tool)?.text === 'body')) {
      const el = h('button', { type: 'button', class: 'icon-btn quick-size', tip: t('dr.fontSizes'), data: { bar: 'fontSize' } }, String(s.fontSize));
      el.addEventListener('click', () => openMenu(el, compactItems(SIZES.map((size) => commandItem('drawing.fontSize', { arg: { ...arg, size }, label: String(size) })))));
      out.push(el);
    }
    if (out.length > 0) out.push(h('span', { class: 'float-sep' }));
    const locked = list.every((d) => d.locked);
    if (commands.enabled('drawing.text', arg)) out.push(barButton('text-color', list[0].text ? 'dr.text.edit' : 'dr.text.add', () => run('text'), { id: 'text' }));
    if (list.length === 1 && findDrawing(m.c, ids[0])) out.push(barButton('alarm', 'alert.new.drawing', () => commands.run('alert.create', { chart: m.c, drawingId: ids[0] }), { keys: 'Alt+A', id: 'alert' }));
    if (list.length === 1 && isTouch() && !locked && !session.lockAll) out.push(barButton('move', 'dr.nudge', () => openPad(m, ids[0])));
    out.push(
      barButton('settings', 'dr.settings', () => run('settings')),
      barButton(locked ? 'lock' : 'unlock', locked ? 'dr.unlock' : 'dr.lock', () => run('lock'), { on: locked, id: 'lock' }),
      barButton('trash', 'dr.remove', () => run('remove'), { keys: 'Delete' }),
      barButton('ellipsis', 'common.more', (el) => {
        const r = el.getBoundingClientRect();
        const x = selectionTarget(m);
        if (x) contextMenus.open({ ...x, x: r.left, y: r.bottom + 2, origin: 'mouse' });
      }, { id: 'more' }),
    );
    return out;
  };

  let drawn: { ids: string; styles: unknown[] } | null = null;
  const update = perFrame(() => {
    const { owner: m, ids } = session.selection;
    const list = m?.many(ids) ?? [];
    const busy = !m || list.length === 0 || session.tool !== null || m.interact.dragging;
    bar.el.hidden = busy;
    if (pad && (!m || ids.length !== 1 || ids[0] !== pad.id || session.tool !== null || !m.get(pad.id))) {
      closePad();
      drawn = null;
    }
    if (pad) return busy ? pad.of.rest() : pad.of.mark();
    if (busy) {
      if (!m || list.length === 0) drawn = null;
      return;
    }
    // Rebuilding it on every change would close an open colour picker's anchor.
    const now = { ids: ids.join(), styles: list.map((d) => [d.style, d.locked, d.text === '' || !d.text, d.tool]) };
    if (!deepEqual(drawn, now)) {
      const open = drawn?.ids === now.ids && bar.el.querySelector('.open');
      drawn = now;
      if (!open) bar.fill(items(m, list));
      else drawn = null;
    }
    bar.place();
  });

  let stop: Unsub | null = null;
  let followed: DrawingManager | null = null;
  const follow = (): void => {
    const { owner } = session.selection;
    if (owner !== followed) {
      stop?.();
      const seen = owner?.c.events.on('range', () => pad && update());
      const changed = owner?.events.on('changed', update);
      stop = () => {
        seen?.();
        changed?.();
      };
      followed = owner;
    }
    update();
  };
  const off = [session.events.on('selection', follow), session.events.on('tool', update), templates.events.on('changed', update)];
  window.addEventListener('resize', update);
  const watch = new ResizeObserver(update);
  watch.observe(document.getElementById('app') ?? document.body);
  return () => {
    off.forEach((f) => f());
    stop?.();
    closePad();
    watch.disconnect();
    window.removeEventListener('resize', update);
    bar.el.remove();
  };
}
