import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { symbolLogo } from '../../ui/symbol-logo';
import { toast } from '../../ui/toast';
import { facts } from '../watchlist/facts';
import './messages';
import './notes.css';
import { notes, type Note } from './service';

/** `data` of a menu context of the target `note.item` */
export interface NoteMenu {
  symbol: string;
  text: string;
  /** Shows the chart: the dialog goes. */
  open(): void;
}

const day = (s: number): string => new Date(s * 1000).toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'medium' });

/** All notes, the one changed last first: to search in them, to read, to go on writing. */
export function openAllNotes(): void {
  const input = h('input', { type: 'text', class: 'search-input', placeholder: t('note.all.search'), autocomplete: 'off', spellcheck: false, data: { autofocus: '' }, 'aria-label': t('note.all.search') });
  const list = h('div', { class: 'note-list', role: 'listbox', 'aria-label': t('note.all.title') });
  let shown: Array<Note & { updatedAt: number }> = [];
  let at = 0;

  const edit = (symbol: string): void => void commands.run('note.edit', { symbol });
  const mark = (i: number): void => {
    list.querySelector('.selected')?.classList.remove('selected');
    at = Math.max(0, Math.min(i, shown.length - 1));
    const el = list.querySelectorAll('.note-item')[at];
    el?.classList.add('selected');
    el?.scrollIntoView({ block: 'nearest' });
  };
  const row = ({ symbol, text, pictures = [], updatedAt }: (typeof shown)[number]): HTMLElement => {
    const name = facts.get(symbol)?.name;
    const code = shortSymbol(symbol);
    const logo = symbolLogo();
    logo.set(symbol, code, name);
    const el = h(
      'div',
      { class: 'note-item', role: 'option', data: { symbol }, on: { click: () => edit(symbol) } },
      logo.el,
      h(
        'div',
        { class: 'note-item-body' },
        h('div', { class: 'note-item-head' }, h('b', null, code), h('span', { class: 'note-item-name muted' }, name === code ? '' : (name ?? '')), h('span', { class: 'muted' }, day(updatedAt))),
        text && h('div', { class: 'note-item-text' }, text),
        pictures.length > 0 && h('div', { class: 'muted' }, t(pictures.length === 1 ? 'note.all.picture' : 'note.all.pictures', { n: pictures.length })),
      ),
    );
    const open = (): void => {
      dlg.close();
      commands.run('watchlist.open', { symbol });
    };
    menuTarget(el, () => ({ target: 'note.item', ids: [symbol], title: code, data: { symbol, text, open } satisfies NoteMenu }));
    return el;
  };
  const draw = (): void => {
    const words = input.value.trim().toLowerCase().split(/\s+/);
    const all = notes.all();
    shown = all.filter((n) => {
      const text = `${n.symbol} ${facts.get(n.symbol)?.name ?? ''} ${n.text}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    list.replaceChildren(...shown.map(row), ...(shown.length === 0 ? [h('div', { class: 'empty' }, t(!notes.loaded ? 'common.loading' : all.length === 0 ? 'note.all.none' : 'note.all.nothing'))] : []));
    mark(at);
  };
  input.addEventListener('input', () => {
    at = 0;
    draw();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') mark(at + 1);
    else if (ev.key === 'ArrowUp') mark(at - 1);
    else if (ev.key === 'Enter' && shown[at]) edit(shown[at].symbol);
    else return;
    ev.preventDefault();
  });
  const off = [notes.events.on('changed', draw), facts.events.on('changed', draw)];
  const dlg = openDialog({
    title: t('note.all.title'),
    className: 'note-all',
    body: h('div', { class: 'note-all-body' }, h('div', { class: 'search-head' }, icon('search'), input), list),
    footer: [button(t('common.close'), () => dlg.close())],
    onClose: () => off.forEach((f) => f()),
  });
  draw();
  notes.load().catch((err: Error) => toast({ title: t('note.all.unread', { error: err.message }), kind: 'error' }));
}
