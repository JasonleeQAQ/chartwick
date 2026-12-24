import { Disposer } from '../../core/events';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { quotes } from '../../net/market';
import { openDialog } from '../../ui/dialog';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { blockTitle } from './block';
import { makeBlocks } from './blocks';
import { book } from './book';
import './company-messages';
import './company.css';
import './details.css';
import './large.css';
import './messages';
import './statement-messages';
import { segmentsOffer } from './offer';
import { Room } from './room';
import { detailSettings, type BlockId } from './settings';

/** One block of a symbol's details by itself, with all it has; the others are a step away. */
export function openLarge(symbol: string, first: BlockId): void {
  const off = new Disposer();
  const body = h('div', { class: 'dt-large', tabIndex: -1 });
  let width = 0;
  const rooms = makeBlocks((id) => () => id === room.block.id && draw())
    .filter((b) => b.id !== 'price')
    .map((b) => new Room(b, { symbol: () => symbol, width: () => width, large: true }));
  const { order } = detailSettings.get();
  rooms.sort((a, b) => order.indexOf(a.block.id as BlockId) - order.indexOf(b.block.id as BlockId));
  let room = rooms.find((r) => r.block.id === first) ?? rooms[0];
  const none = h('div', { class: 'empty', hidden: true }, t('det.nothing'));
  body.append(none);

  const step = (by: number): void => {
    let i = rooms.indexOf(room);
    // Those that have nothing to say of this symbol are passed by.
    for (let n = 0; n < rooms.length; n++) {
      i = (i + by + rooms.length) % rooms.length;
      if (rooms[i].draw()) break;
    }
    show(rooms[i]);
  };
  const arrow = (by: number, name: string, title: string, keys: string): HTMLElement => h('button', { type: 'button', class: 'icon-btn', tip: t(title), tipKeys: keys, data: { step: String(by) }, on: { click: () => step(by) } }, icon(name));
  const more: HTMLElement = h('button', { type: 'button', class: 'icon-btn', tip: t('det.menu'), 'aria-haspopup': 'menu', on: { click: () => room.openMenu(more) } }, icon('ellipsis'));
  const dialog = openDialog({
    title: ' ',
    className: 'dt-dialog',
    headActions: [arrow(-1, 'chevron-left', 'det.previous', 'ArrowLeft'), arrow(1, 'chevron-right', 'det.following', 'ArrowRight'), more],
    body,
    onClose: () => off.dispose(),
  });
  const title = dialog.el.querySelector<HTMLElement>('.dialog-title');

  const tick = perFrame(() => room.tick?.(quotes.get(symbol)));
  const draw = perFrame(() => {
    if (width === 0) return;
    none.hidden = room.draw();
    tick();
  });
  function show(next: Room): void {
    room.el.remove();
    room = next;
    body.prepend(room.el);
    body.scrollTop = 0;
    if (title) setText(title, `${shortSymbol(symbol)} · ${blockTitle(room.block.id)}`);
    dialog.el.setAttribute('aria-label', title?.textContent ?? '');
    draw();
  }
  dialog.el.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return;
    ev.preventDefault();
    step(ev.key === 'ArrowLeft' ? -1 : 1);
  });
  const size = new ResizeObserver(() => {
    const now = body.clientWidth - (isPhone() ? 0 : 16);
    if (now === width) return;
    width = now;
    draw();
  });
  size.observe(body);
  off.add(
    book.events.on('changed', (x) => {
      if (x.symbol === symbol && room.kinds.has(x.kind)) draw();
    }),
    detailSettings.on(() => draw()),
    segmentsOffer.changed(() => draw()),
    quotes.subscribe([symbol], () => tick()),
    () => size.disconnect(),
    () => draw.cancel(),
    () => tick.cancel(),
  );
  show(room);
}
