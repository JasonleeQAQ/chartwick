import './editor-messages';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { catalog } from '../../indicators/catalog';
import { titleOf } from '../../indicators/catalog-groups';
import { listScripts } from '../../net/api';
import type { UserScript } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { createTabs } from '../../ui/tabs';
import '../../indicators/indicators.css';

interface Row {
  id: string;
  name: string;
  info: string;
  search: string;
  error?: string;
  own: boolean;
}

/** All scripts to open: the user's own, and the included ones to read. */
export function openScriptDialog(): void {
  let mine: Promise<UserScript[]> = Promise.resolve([]);
  let tab = 'mine';
  let rows: Array<{ el: HTMLElement; row: Row }> = [];
  let at = 0;
  const input = h('input', { type: 'text', class: 'field search-input', placeholder: t('pine.open.search'), 'aria-label': t('pine.open.search'), autocomplete: 'off', spellcheck: false, data: { autofocus: '' } });
  const list = h('div', { class: 'ind-list' });
  const open = (r: Row): void => {
    dlg.close();
    commands.run('pine.open', { id: r.id, name: r.name });
  };
  const mark = (i: number): void => {
    rows[at]?.el.classList.remove('selected');
    at = Math.max(0, Math.min(rows.length - 1, i));
    rows[at]?.el.classList.add('selected');
    rows[at]?.el.scrollIntoView({ block: 'nearest' });
  };
  const all = async (): Promise<Row[]> => {
    if (tab === 'mine') {
      return (await mine)
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((s) => ({ id: s.id, name: s.name, info: [s.kind ? t(`pine.kind.${s.kind}`) : '', s.version ? `v${s.version}` : '', formatLocal(s.updatedAt)].filter(Boolean).join(' · '), search: s.name, error: s.compileError?.error, own: true }));
    }
    return (await catalog.load()).filter((i) => i.kind !== 'user').map((i) => ({ id: i.id, name: titleOf(i), info: i.short, search: `${i.name} ${i.nameZh ?? ''} ${i.short} ${i.alias ?? ''}`, own: false }));
  };
  const say = (text: string): void => list.replaceChildren(h('div', { class: 'empty' }, text));
  /** Counts what was asked for: an answer to something older, or after the dialog was closed, is none. */
  let turn = 0;
  /** The list is on its way; and whether Enter was pressed meanwhile: the first one found is meant then. */
  let waiting = false;
  let entered = false;
  const draw = async (): Promise<void> => {
    const now = ++turn;
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    waiting = true;
    rows = [];
    let found: Row[];
    try {
      found = (await all()).filter((r) => words.every((w) => r.search.toLowerCase().includes(w)));
    } catch (err) {
      if (now !== turn) return;
      waiting = entered = false;
      return say(t('common.failed', { error: (err as Error).message }));
    }
    if (now !== turn) return;
    waiting = false;
    rows = found.map((row) => {
      const el = h(
        'div',
        { class: 'ind-row pine-script', role: 'option', data: { id: row.id }, on: { click: () => open(row) } },
        icon('code'),
        h('span', { class: 'ind-row-text' }, h('span', { class: 'ind-row-name' }, row.name), h('span', { class: 'ind-row-desc' }, row.info)),
        row.error ? h('span', { class: 'ind-badge kind-error', tip: row.error }, t('ind.syntaxError')) : null,
      );
      menuTarget(el, () => ({ target: 'pine.script', ids: [row.id], data: { name: row.name, own: row.own }, title: row.name }));
      return { el, row };
    });
    if (rows.length > 0) list.replaceChildren(...rows.map((r) => r.el));
    else say(t(tab === 'mine' && words.length === 0 ? 'pine.noScripts' : 'common.noMatches'));
    mark(0);
    if (entered && rows[at]) open(rows[at].row);
    entered = false;
  };
  const load = (): void => {
    mine = listScripts();
    // Said where it is asked for.
    mine.catch(() => undefined);
    void draw();
  };
  input.addEventListener('input', () => {
    entered = false;
    void draw();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') mark(at + 1);
    else if (ev.key === 'ArrowUp') mark(at - 1);
    else if (ev.key === 'Enter' && rows[at]) open(rows[at].row);
    else if (ev.key === 'Enter' && waiting && input.value.trim()) entered = true;
    else return;
    ev.preventDefault();
  });
  const off = catalog.events.on('changed', load);
  const tabs = createTabs({
    items: [
      { id: 'mine', title: 'pine.open.mine' },
      { id: 'included', title: 'pine.open.included' },
    ],
    active: tab,
    onSelect: (id) => {
      tab = id;
      entered = false;
      void draw();
    },
  });
  const dlg = openDialog({ title: t('pine.open'), className: 'ind-dialog pine-open', body: [h('div', { class: 'search-head' }, icon('search'), input), tabs.el, list], onClose: () => (off(), void turn++) });
  say(t('common.loading'));
  load();
}
