import { commands, type CommandCategory } from '../core/commands';
import { formatChord } from '../core/chord-text';
import { t } from '../core/i18n';
import { h } from '../ui/dom';
import { openDialog } from '../ui/dialog';
import './later-messages';
import './messages';

/** All shortcuts, straight from the registry; what is typed narrows them by name or key. */
export function openShortcuts(): void {
  const groups = new Map<CommandCategory, HTMLElement[]>();
  const texts = new Map<HTMLElement, string>();
  for (const c of commands.list()) {
    if (!c.keys?.length) continue;
    const row = h(
      'div',
      { class: 'key-row' },
      h('span', null, t(c.title).replace('…', '')),
      h('span', { class: 'key-list' }, c.keys.map((k) => h('kbd', null, formatChord(k)))),
    );
    texts.set(row, `${row.firstElementChild?.textContent} ${t(`cat.${c.category}`)} ${c.keys.map((k) => formatChord(k)).join(' ')}`.toLowerCase());
    groups.set(c.category, [...(groups.get(c.category) ?? []), row]);
  }
  const sections = Array.from(groups, ([cat, rows]) => h('section', { class: 'key-group' }, h('h3', null, t(`cat.${cat}`)), rows));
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
      sections,
      h('p', { class: 'muted' }, 'TradingView Lightweight Charts™ Copyright (c) 2025 TradingView, Inc. ', h('a', { href: 'https://www.tradingview.com/', target: '_blank', rel: 'noopener noreferrer' }, 'https://www.tradingview.com/')),
      h('p', { class: 'muted' }, 'TradingView Lightweight Charts™ Copyright (c) 2025 TradingView, Inc. ', h('a', { href: 'https://www.tradingview.com/', target: '_blank', rel: 'noopener noreferrer' }, 'https://www.tradingview.com/')),
    ),
  });
  input.focus();
}
