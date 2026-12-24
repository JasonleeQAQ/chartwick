import { commands, type CommandCategory } from '../core/commands';
import { formatChord } from '../core/chord-text';
import { t } from '../core/i18n';
import { h } from '../ui/dom';
import { openDialog } from '../ui/dialog';
import { moreKeys } from './more-keys';
import './later-messages';
import './messages';

/** All shortcuts from the registry, and below them what is done with the mouse, in lists and in scripts; what is typed narrows them by name or key. */
export function openShortcuts(): void {
  const texts = new Map<HTMLElement, string>();
  const section = (title: string, rows: ReadonlyArray<{ name: string; keys: string[] }>): HTMLElement =>
    h(
      'section',
      { class: 'key-group' },
      h('h3', null, title),
      rows.map(({ name, keys }) => {
        const row = h('div', { class: 'key-row' }, h('span', null, name), h('span', { class: 'key-list' }, keys.map((k) => h('kbd', null, k))));
        texts.set(row, `${name} ${title} ${keys.join(' ')}`.toLowerCase());
        return row;
      }),
    );
  // Several commands of one name, such as the four ways to move a drawing, are one row.
  const groups = new Map<CommandCategory, Map<string, string[]>>();
  for (const c of commands.list()) {
    if (!c.keys?.length) continue;
    const rows = groups.get(c.category) ?? new Map<string, string[]>();
    const name = t(c.title).replace('…', '');
    rows.set(name, [...new Set([...(rows.get(name) ?? []), ...c.keys.map((k) => formatChord(k))])]);
    groups.set(c.category, rows);
  }
  const sections = [
    ...Array.from(groups, ([cat, rows]) => section(t(`cat.${cat}`), Array.from(rows, ([name, keys]) => ({ name, keys })))),
    ...moreKeys().map((s) => section(s.title, s.rows)),
  ];
  const none = h('p', { class: 'muted', hidden: true }, t('app.keys.none'));
  const input = h('input', { type: 'search', class: 'field text keys-search', placeholder: t('app.keys.search'), 'aria-label': t('app.keys.search'), autocomplete: 'off', spellcheck: false });
  input.addEventListener('input', () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    for (const [row, text] of texts) row.hidden = !words.every((w) => text.includes(w));
    for (const s of sections) s.hidden = Array.from(s.querySelectorAll<HTMLElement>('.key-row')).every((r) => r.hidden);
    none.hidden = sections.some((s) => !s.hidden);
  });
  openDialog({
    title: t('app.keys'),
    className: 'keys-dialog',
    body: h(
      'div',
      { class: 'dialog-body' },
      h('div', { class: 'keys-head' }, input, h('p', { class: 'muted' }, t('app.keys.typing')), none),
      h('div', { class: 'keys-columns' }, sections),
      h('p', { class: 'muted' }, 'TradingView Lightweight Charts™ Copyright (c) 2025 TradingView, Inc. ', h('a', { href: 'https://www.tradingview.com/', target: '_blank', rel: 'noopener noreferrer' }, 'https://www.tradingview.com/')),
    ),
  });
  input.focus();
}
