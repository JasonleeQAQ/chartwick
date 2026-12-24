import { commands } from '../core/commands';
import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { workspace } from '../layout/workspace';
import { menuTarget } from '../ui/contextmenu';
import { h } from '../ui/dom';
import type { DrawPlace } from './bar-menus';
import { barButton, floatingBar } from './floating';
import { tool } from './registry';
import { session } from './session';

/** The favourite tools in a bar of their own. */
export function createFavbar(): Unsub {
  const bar = floatingBar({ key: 'drawing.favbarPos', className: 'favbar', label: 'dr.favbar', start: { x: 0.5, y: 0.86 }, container: () => workspace.el.getBoundingClientRect() });
  document.body.append(bar.el);
  menuTarget(bar.el, (p) => {
    const id = p.el.closest<HTMLElement>('[data-bar]')?.dataset.bar;
    const data: DrawPlace = { favorites: true, tool: id };
    return { target: 'draw.bar', data, title: t(tool(id ?? '')?.title ?? 'dr.favbar') };
  });
  const update = (): void => {
    const list = session.favorites();
    bar.el.hidden = list.length === 0 || !prefs.get('drawing.favbar', true);
    if (bar.el.hidden) return;
    bar.fill(
      ...list.map((id) => {
        const d = tool(id);
        return barButton(d?.icon ?? '', d?.title ?? id, () => commands.run(`drawing.tool.${id}`), { keys: d?.keys?.[0], on: session.tool === id, id });
      }),
    );
    bar.place();
  };
  update();
  const off = [session.events.on('tool', update), session.events.on('modes', update), prefs.on('drawing.favbar', update), prefs.on('drawing.favbarPos', update)];
  const watch = new ResizeObserver(update);
  watch.observe(workspace.el);
  return () => {
    off.forEach((f) => f());
    watch.disconnect();
    bar.el.remove();
  };
}

/** With a finger: what to do, and buttons for what a mouse does with a double or right click. */
export function createAimbar(): Unsub {
  const done = h('button', { type: 'button', class: 'btn', on: { click: () => commands.run('drawing.finish') } }, t('dr.touch.done'));
  const el = h(
    'div',
    { class: 'aimbar', hidden: true, data: { overChart: '' } },
    h('span', null, t('dr.touch.hint')),
    done,
    h('button', { type: 'button', class: 'btn', on: { click: () => session.setTool(null) } }, t('common.cancel')),
  );
  document.body.append(el);
  const update = (): void => {
    const def = tool(session.tool ?? '');
    el.hidden = !def || def.points === 'freehand' || !window.matchMedia('(hover: none)').matches;
    done.hidden = def?.points !== 'path';
    const r = workspace.el.getBoundingClientRect();
    el.style.left = `${r.left + r.width / 2}px`;
    el.style.top = `${r.top + 8}px`;
  };
  const off = session.events.on('tool', update);
  return () => {
    off();
    el.remove();
  };
}
