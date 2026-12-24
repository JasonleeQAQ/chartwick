import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { MAIN } from '../../chart/panes';
import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { shortSymbol } from '../../core/format';
import { chordMatches } from '../../core/hotkeys';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { indicatorsOf } from '../../indicators/manager';
import { workspace } from '../../layout/workspace';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { PanelInstance } from '../registry';
import './objecttree.css';
import { arrangeTree, objectTree, type TreeItem, type TreeSource } from './tree';

objectTree.addSource({
  id: 'series',
  order: 0,
  items: (c) => {
    const visible = c.mainSeries().options().visible;
    return [
      {
        id: 'main',
        title: `${shortSymbol(c.symbol)}, ${c.tf}`,
        icon: 'chart',
        pane: MAIN,
        visible,
        menu: { target: 'legend.symbol', chart: c, pane: MAIN },
        arg: { chart: c },
        hide: 'chart.series.hide',
        open: 'chart.settings',
      },
    ];
  },
  watch: (c, changed) => {
    const off = (['symbol', 'tf', 'type', 'settings', 'panes', 'state'] as const).map((k) => c.events.on(k, changed));
    return () => off.forEach((f) => f());
  },
});

objectTree.addSource({
  id: 'indicators',
  order: 10,
  items: (c) => {
    const m = indicatorsOf(c);
    return (m?.list() ?? []).map((i): TreeItem => ({
      id: i.key,
      title: m?.label(i.key) ?? i.id,
      icon: 'indicators',
      pane: m?.paneOf(i.key) ?? MAIN,
      visible: i.visible,
      selected: m?.selection === i.key,
      menu: { target: 'legend.indicator', chart: c, pane: m?.paneOf(i.key), ids: [i.key] },
      arg: { chart: c, ids: [i.key] },
      hide: 'indicator.visible',
      remove: 'indicator.remove',
      open: 'indicator.settings',
      select: () => m?.select(i.key),
    }));
  },
  watch: (c, changed) => {
    const m = indicatorsOf(c);
    const off = m ? (['changed', 'selected'] as const).map((k) => m.events.on(k, changed)) : [];
    return () => off.forEach((f) => f());
  },
});

const CLIPBOARD = { copy: 'Mod+C', cut: 'Mod+X', paste: 'Mod+V' };

type Row = TreeItem & { source: TreeSource; depth: number };

/** What is on the active chart, pane by pane. */
export function createObjectTree(host: HTMLElement): PanelInstance {
  const list = h('div', { class: 'tree', role: 'tree' });
  const search = h('input', { type: 'search', class: 'field text', placeholder: t('tree.search'), 'aria-label': t('tree.search') });
  const folded = new Set<string>();
  let chart: ChartController | null = null;
  let shown: Row[] = [];
  /** Where a Shift+click starts from */
  let anchor: string | null = null;
  let editing: string | null = null;

  const foldAll = h('button', { type: 'button', class: 'icon-btn', data: { tree: 'fold' } });
  host.append(
    h(
      'div',
      { class: 'panel-head' },
      h('span', { class: 'panel-title' }, t('panel.objects')),
      h('span', { class: 'spacer' }),
      foldAll,
      h('button', { type: 'button', class: 'icon-btn', tip: t('ind.add').replace('…', ''), on: { click: () => commands.run('indicator.add') } }, icon('plus')),
    ),
    h('div', { class: 'tree-search' }, search),
    list,
  );

  const press = (i: Row, ev: MouseEvent): void => {
    const c = chart;
    const many = i.source.selectMany;
    if (c && many && (ev.ctrlKey || ev.metaKey || ev.shiftKey)) {
      const mine = shown.filter((r) => r.source === i.source);
      const leaves = (r: Row): string[] => (r.isGroup ? (r.menu.ids ?? []) : [r.id]);
      const now = new Set(mine.filter((r) => r.selected && !r.isGroup).map((r) => r.id));
      if (ev.shiftKey && anchor !== null) {
        const [a, b] = [mine.findIndex((r) => r.id === anchor), mine.indexOf(i)].sort((x, y) => x - y);
        for (const r of mine.slice(Math.max(0, a), b + 1)) leaves(r).forEach((id) => now.add(id));
      } else {
        const add = !i.selected;
        for (const id of leaves(i)) add ? now.add(id) : now.delete(id);
        anchor = i.id;
      }
      many(c, [...now]);
      return;
    }
    anchor = i.id;
    i.select?.();
  };

  /** The title becomes a field; Enter and leaving it keep the name, Escape does not. */
  const rename = (i: Row): void => {
    const el = list.querySelector<HTMLElement>(`[data-object="${CSS.escape(i.id)}"] .tree-title`);
    if (!el || !i.rename) return;
    editing = i.id;
    const field = h('input', { type: 'text', class: 'field text tree-name', value: i.title, maxLength: 80, 'aria-label': t('common.rename') });
    let done = false;
    const end = (keep: boolean): void => {
      if (done) return;
      done = true;
      editing = null;
      if (keep && field.value.trim() !== i.title) i.rename?.(field.value.trim());
      draw();
    };
    field.addEventListener('blur', () => end(true));
    field.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter' && !ev.isComposing) end(true);
      if (ev.key === 'Escape') end(false);
    });
    for (const type of ['click', 'dblclick'] as const) field.addEventListener(type, (ev) => ev.stopPropagation());
    el.replaceWith(field);
    field.focus();
    field.select();
  };

  const row = (i: Row): HTMLElement => {
    const act = (cmd: string | undefined, name: string, tip: string, keep = false): HTMLElement | null =>
      cmd
        ? h(
            'button',
            {
              type: 'button',
              class: `icon-btn sm${keep ? ' keep' : ''}`,
              tip: t(tip),
              data: { command: cmd },
              on: {
                click: (ev) => {
                  ev.stopPropagation();
                  commands.run(cmd, i.arg);
                },
              },
            },
            icon(name),
          )
        : null;
    const open = !folded.has(i.id);
    const el = h(
      'div',
      {
        class: `tree-row${i.visible ? '' : ' off'}${i.selected ? ' selected' : ''}${i.isGroup ? ' group' : ''}`,
        role: 'treeitem',
        tabIndex: 0,
        'aria-selected': String(Boolean(i.selected)),
        data: { object: i.id },
        style: { paddingLeft: `${12 + i.depth * 16}px` },
      },
      i.isGroup
        ? h('button', { type: 'button', class: 'tree-fold', 'aria-expanded': String(open), 'aria-label': i.title, on: { click: (ev) => (ev.stopPropagation(), fold(i.id)) } }, icon(open ? 'chevron-down' : 'chevron-right'))
        : null,
      icon(i.icon),
      h('span', { class: 'tree-title' }, i.title),
      h(
        'span',
        { class: 'tree-acts' },
        act(i.lock, i.locked ? 'lock' : 'unlock', i.locked ? 'dr.unlock' : 'dr.lock', i.locked),
        act(i.hide, i.visible ? 'eye' : 'eye-off', i.visible ? 'common.hide' : 'common.show', !i.visible),
        act(i.remove, 'trash', 'common.remove'),
      ),
    );
    let slow = 0;
    el.addEventListener('click', (ev) => {
      const again = i.selected && i.rename && (ev.target as Element).closest('.tree-title') && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey;
      press(i, ev);
      window.clearTimeout(slow);
      // A second, slow click on the name renames; a fast one is a double click.
      if (again && ev.detail === 1) slow = window.setTimeout(() => rename(i), 400);
    });
    el.addEventListener('dblclick', () => {
      window.clearTimeout(slow);
      if (i.isGroup) rename(i);
      else if (i.open) commands.run(i.open, i.arg);
    });
    el.addEventListener('keydown', (ev) => {
      if (ev.target !== el) return;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        const all = Array.from(list.querySelectorAll<HTMLElement>('.tree-row'));
        all[all.indexOf(el) + (ev.key === 'ArrowDown' ? 1 : -1)]?.focus();
      } else if (ev.key === 'F2') rename(i);
      else {
        const key = (['copy', 'cut', 'paste'] as const).find((k) => chordMatches(CLIPBOARD[k], ev));
        const cmd = key ? i[key] : ev.key === 'Enter' ? i.open : ev.key === 'Delete' || ev.key === 'Backspace' ? i.remove : undefined;
        if (!cmd) return;
        const { group } = (i.menu.data ?? {}) as { group?: string };
        commands.run(cmd, i.selected && i.menu.ids ? { ...(i.arg as object), ids: i.menu.ids, group } : i.isGroup ? { ...(i.arg as object), group } : i.arg);
      }
      ev.preventDefault();
      ev.stopPropagation();
    });
    menuTarget(el, () => ({ ...i.menu, target: 'objectTree.item', data: i.menu, title: i.menu.target === 'drawings' && !i.menu.data ? undefined : i.title }));
    if (i.source.drop) dragging(el, i);
    return el;
  };

  let dragged: { source: TreeSource; ids: string[] } | null = null;
  // Rows stay as they are while one is pressed or carried: a new element would lose the click or the drag.
  let pressed = false;
  let late = false;
  const catchUp = (): void => {
    if (late) draw();
  };
  const release = (): void => {
    pressed = false;
    catchUp();
  };
  list.addEventListener('pointerdown', (ev) => (pressed = ev.button === 0));
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, release, true);
  const dragging = (el: HTMLElement, i: Row): void => {
    el.draggable = true;
    el.addEventListener('dragstart', (ev) => {
      const several = i.selected && !i.isGroup ? shown.filter((r) => r.source === i.source && r.selected && !r.isGroup).map((r) => r.id) : [i.id];
      dragged = { source: i.source, ids: several };
      ev.dataTransfer?.setData('text/plain', i.title);
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', () => {
      dragged = null;
      clear();
      catchUp();
    });
    const zone = (ev: DragEvent): 'before' | 'after' | 'into' => {
      const r = el.getBoundingClientRect();
      const y = (ev.clientY - r.top) / r.height;
      if (i.isGroup && y > 0.3 && (y < 0.7 || !folded.has(i.id))) return 'into';
      return y < 0.5 ? 'before' : 'after';
    };
    el.addEventListener('dragover', (ev) => {
      if (dragged?.source !== i.source || dragged.ids.includes(i.id)) return;
      ev.preventDefault();
      clear();
      el.classList.add(`drop-${zone(ev)}`);
    });
    el.addEventListener('drop', (ev) => {
      const from = dragged;
      if (!from || !chart || from.source !== i.source) return;
      ev.preventDefault();
      clear();
      i.source.drop?.(chart, from.ids, { [zone(ev)]: i.id, pane: i.pane });
    });
  };
  const clear = (): void => list.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((e) => e.classList.remove('drop-before', 'drop-after', 'drop-into'));

  const fold = (id: string): void => {
    if (!folded.delete(id)) folded.add(id);
    draw();
  };

  /** Groups with what is in them below; while searching everything that matches, flat groups open. */
  const arrange = (source: TreeSource, all: TreeItem[], want: string): Row[] => {
    return arrangeTree(all, want, folded).map((i) => ({ ...i, source }));
  };

  const draw = perFrame(() => {
    const c = chart;
    if (editing !== null) return;
    late = pressed || dragged !== null;
    if (late) return;
    if (!c) return list.replaceChildren();
    const focus = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.tree-row')?.dataset.object;
    const want = search.value.trim().toLowerCase();
    const groups = objectTree.sources().flatMap((s) => s.items(c).filter((i) => i.isGroup).map((i) => i.id));
    shown = objectTree.sources().flatMap((s) => arrange(s, s.items(c), want));
    list.replaceChildren(
      ...c.panes.ids().map((pane, n) =>
        h('div', { class: 'tree-pane', data: { pane } }, n > 0 ? h('div', { class: 'tree-sep' }) : null, shown.filter((i) => i.pane === pane).map(row)),
      ),
    );
    // What was drawn over an indicator that has gone is still there; from here it can be put on the chart or removed.
    const left = shown.filter((i) => !c.panes.has(i.pane) && !c.panes.claimed(i.pane));
    if (left.length > 0) list.append(h('div', { class: 'tree-pane closed' }, h('div', { class: 'tree-sep' }), h('div', { class: 'tree-note' }, t('tree.closedPane')), left.map(row)));
    if (shown.length === 0) list.append(h('div', { class: 'empty' }, t('tree.empty')));
    foldAll.hidden = groups.length === 0;
    const closed = groups.length > 0 && groups.every((g) => folded.has(g));
    foldAll.replaceChildren(icon(closed ? 'expand' : 'collapse'));
    foldAll.dataset.tip = t(closed ? 'tree.expand' : 'tree.collapse');
    foldAll.onclick = () => {
      groups.forEach((g) => (closed ? folded.delete(g) : folded.add(g)));
      draw();
    };
    if (focus) list.querySelector<HTMLElement>(`[data-object="${CSS.escape(focus)}"]`)?.focus();
  });
  search.addEventListener('input', () => draw());

  let stop: Array<() => void> = [];
  const follow = (c: ChartController | null): void => {
    stop.forEach((f) => f());
    chart = c;
    stop = c ? objectTree.sources().map((s) => s.watch(c, draw)) : [];
    draw();
  };
  follow(charts.active());
  objectTree.rename = (id) => {
    const i = shown.find((r) => r.id === id);
    if (!i?.rename || host.offsetParent === null) return false;
    rename(i);
    return true;
  };
  menuTarget(host, () => {
    const c = chart;
    return c ? { target: 'objectTree.item', chart: c, data: null, title: t('panel.objects') } : null;
  });
  const off = [
    workspace.events.on('active', follow),
    objectTree.events.on('changed', () => follow(chart)),
    // A row stands for the thing itself: its menu is the one of the thing.
    contextMenus.register('objectTree.item', (x) => (x.data ? contextMenus.sections({ ...x, origin: x.origin, ...(x.data as TreeItem['menu']), fromTree: true }) : [])),
  ];
  return {
    destroy: () => {
      objectTree.rename = null;
      for (const type of ['pointerup', 'pointercancel'] as const) window.removeEventListener(type, release, true);
      stop.forEach((f) => f());
      off.forEach((f) => f());
    },
  };
}
