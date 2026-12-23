import { clockOf, countdownText } from '../../chart/sessions';
import { Disposer, type Unsub } from '../../core/events';
import { formatPct, formatPrice, formatSigned, formatVolume, guessDecimals } from '../../core/format';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { extOf } from '../../net/quotes';
import { h, isTouch } from '../../ui/dom';
import { isOverlayOpen } from '../../ui/overlay';
import { symbolLogo } from '../../ui/symbol-logo';
import { notes } from '../notes/service';
import './display-messages';
import { facts } from './facts';
import { signClass, type WatchView } from './view';

const WAIT_MS = 500;

function status(f: Parameters<typeof clockOf>[0]): HTMLElement | null {
  const clock = clockOf(f);
  if (!clock.known) return null;
  const now = Date.now() / 1000;
  const phase = clock.phase(now);
  const next = phase === 'regular' ? clock.barEnd(now, '1D') : clock.nextOpen(now);
  const time = next === null ? null : countdownText(next, now);
  const rest = time ? `, ${t(phase === 'regular' ? 'market.closes' : 'market.opens', { time })}` : '';
  return h('div', { class: 'wl-card-line' }, h('span', { class: 'market-dot', data: { phase } }), t(`market.${phase}`) + rest);
}

/** What is known of a symbol, beside its row while the pointer rests on its name. */
function card(symbol: string, code: string): HTMLElement {
  const f = facts.get(symbol);
  const q = quotes.get(symbol);
  const ext = extOf(q);
  const note = notes.get(symbol)?.text;
  const kind = f?.kind ? t(`kind.${f.kind}`) : '';
  const logo = symbolLogo();
  logo.set(symbol, code, f?.name);
  const line = (...x: Array<Node | string | null | false>): HTMLElement => h('div', { class: 'wl-card-line' }, ...x);
  return h(
    'div',
    { class: 'wl-card', role: 'tooltip' },
    h('div', { class: 'wl-card-title' }, logo.el, h('span', null, f?.name || code)),
    h('div', { class: 'wl-card-line muted' }, [f?.ticker ?? symbol, f?.exchange, kind, f?.currency].filter(Boolean).join(' · ')),
    f && status(f),
    typeof f?.delay === 'number' && line(h('span', { class: 'wl-late' }, t('watch.late')), t('watch.late.tip', { n: f.delay })),
    f?.delay === 'unknown' && h('div', { class: 'wl-card-line muted' }, t('watch.late.unknown')),
    q && line(h('strong', null, formatPrice(q.last)), h('span', { class: signClass(q.chg) }, `${formatSigned(q.last - q.open, guessDecimals(q.last))} (${formatPct(q.chg)})`)),
    ext && line(t(`market.${ext.session}`), h('strong', null, formatPrice(ext.price)), h('span', { class: signClass(ext.chg) }, formatPct(ext.chg))),
    q?.vol !== undefined && line(`${t('watch.col.vol')}: ${formatVolume(q.vol)}`),
    note && h('div', { class: 'wl-card-note' }, note.length > 200 ? `${note.slice(0, 200)}…` : note),
  );
}

export function hovering(v: WatchView): Unsub {
  if (isTouch()) return () => undefined;
  const off = new Disposer();
  let timer = 0;
  let over: Element | null = null;
  let shown: HTMLElement | null = null;
  const hide = (): void => {
    window.clearTimeout(timer);
    shown?.remove();
    shown = over = null;
  };
  const show = (sym: Element): void => {
    const row = sym.closest<HTMLElement>('.wl-row');
    if (!row?.isConnected || isOverlayOpen() || document.documentElement.classList.contains('wl-dragging')) return;
    const symbol = row.dataset.symbol ?? '';
    shown?.remove();
    shown = card(symbol, sym.querySelector('.wl-code')?.textContent ?? symbol);
    document.body.append(shown);
    const [r, own] = [row.getBoundingClientRect(), shown.getBoundingClientRect()];
    const beside = r.left - own.width - 8;
    const top = beside >= 4 ? r.top : r.bottom + 4;
    shown.style.left = `${Math.max(4, beside >= 4 ? beside : r.left)}px`;
    shown.style.top = `${Math.max(4, Math.min(top, window.innerHeight - own.height - 4))}px`;
  };
  off.listen(v.rows.el, 'pointerover', (ev) => {
    const sym = (ev.target as Element).closest('.wl-sym');
    if (sym === over) return;
    const quick = shown !== null;
    hide();
    over = sym;
    if (!sym || ev.pointerType !== 'mouse' || ev.buttons) return;
    timer = window.setTimeout(() => show(sym), quick ? 60 : WAIT_MS);
  });
  off.listen(v.rows.el, 'pointerleave', hide);
  off.listen(v.rows.el, 'scroll', hide);
  off.listen(window, 'pointerdown', hide, { capture: true });
  off.listen(window, 'keydown', hide, { capture: true });
  off.listen(window, 'contextmenu', hide, { capture: true });
  off.add(hide);
  return () => off.dispose();
}
