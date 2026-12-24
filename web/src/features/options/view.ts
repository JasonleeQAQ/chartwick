import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { writeText } from '../../ui/clipboard';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { Again } from '../calendar/parts';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { createChain, press, type QuoteArg } from './chain';
import { COINS, coinOf, deribit, type CoinId } from './coins';
import { chains, dayOf } from './data';
import { MOST_LEGS, type Leg, type Side } from './model';
import './options.css';
import './page-messages';
import type { Part } from './part';
import { createPayoff } from './payoff';
import { createSmile } from './smile';
import { emptyDraft, look, VIEWS, type ViewId } from './state';

const MAKE: Record<ViewId, () => Part> = { chain: createChain, smile: createSmile, payoff: createPayoff };
const whichOf = (raw: unknown): string => (raw as { which?: string } | undefined)?.which ?? 'chain';

/** Options on bitcoin and ether as they are traded, and what options on anything would bring, on paper. */
export function createOptions(status: Status): View {
  let part: Part | null = null;
  let view: ViewId | 'off' | null = null;
  let failed = '';
  const notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  const views = VIEWS.map((v) => h('button', { type: 'button', class: 'mk-pill', role: 'tab', data: { view: v }, on: { click: () => commands.run('options.view', v) } }, t(`opt.view.${v}`)));
  const coins = COINS.map((c) => h('button', { type: 'button', class: 'mk-pill', data: { coin: c }, on: { click: () => commands.run('options.coin', c) } }, c));
  const coinBox = h('div', { class: 'opt-coins', role: 'group', 'aria-label': t('opt.coin') }, coins);
  const body = h('div', { class: 'opt-scroll', tabIndex: -1 });
  const source = h('button', { type: 'button', class: 'mk-pill', data: { act: 'deribit-off' }, on: { click: () => commands.run('options.deribit', false) } }, t('opt.off.turn'));

  /** The coin whose chain the page needs; null for a plan on something else */
  const wanted = (): CoinId | null => (!deribit.on() ? null : look.get().view === 'payoff' ? coinOf(look.get().draft.symbol) : look.get().coin);

  const say = (): void => {
    const coin = wanted();
    const r = coin && chains.get(coin);
    const time = (sec: number): string => new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const silent = r?.state === 'unavailable';
    const text = !coin ? '' : failed || (silent ? t(r.expiries.length ? 'opt.unavailable' : 'opt.unavailable.empty', { time: time(r.asOf), next: r.next ? time(r.next) : '—' }) : '');
    notice.hidden = text === '';
    setText(notice, text);
    status.plain(!coin ? '' : r && r.expiries.length ? t('opt.source', { time: time(r.asOf) }) : r || failed ? '' : t('opt.loading'));
  };
  const draw = (): void => {
    const l = look.get();
    const on = deribit.on();
    // The payoff goes without the exchange.
    const next = on || l.view === 'payoff' ? l.view : 'off';
    if (next !== view) {
      part?.destroy();
      view = next;
      part = next === 'off' ? null : MAKE[next]();
      body.replaceChildren(part ? part.el : offered());
      body.scrollTop = 0;
    }
    views.forEach((b) => {
      press(b, b.dataset.view === l.view);
      b.setAttribute('aria-selected', String(b.dataset.view === l.view));
    });
    coins.forEach((b) => press(b, b.dataset.coin === l.coin));
    coinBox.hidden = l.view === 'payoff' || !on;
    source.hidden = l.view === 'payoff' || !on;
    say();
    part?.draw();
  };
  const load = (): void => {
    const coin = wanted();
    if (!coin) return again.in(60_000);
    chains.load(coin).then(
      (r) => {
        failed = '';
        if (coin === wanted()) say();
        if (!r) return again.in(1_500);
        again.in(r.state === 'unavailable' ? Math.max(15_000, (r.next ?? 0) * 1000 - Date.now() + 1_000) : 60_000);
      },
      (err: Error) => {
        failed = t('opt.failed', { error: err.message });
        say();
        again.in(60_000);
      },
    );
  };
  const again = new Again(load);
  const show = (): void => {
    failed = '';
    const coin = wanted();
    draw();
    const known = coin && chains.get(coin);
    if (coin && (!known || Date.now() / 1000 - known.asOf > 60)) load();
  };

  const take = (raw: unknown): void => {
    const a = raw as QuoteArg & { side: Side };
    const { coin, draft } = look.get();
    const e = chains.get(coin)?.expiries.find((x) => x.code === a.code);
    const q = e?.rows.find((r) => r.strike === a.strike)?.[a.kind];
    if (!e || !q) return;
    // Legs on something else cannot be added up with it.
    const base = coinOf(draft.symbol) === coin ? draft : { ...emptyDraft(COIN_SYMBOL[coin]), size: 1 };
    if (base.legs.length >= MOST_LEGS) {
      toast({ title: t('opt.legs.most', { n: MOST_LEGS }), timeout: 3000 });
      return;
    }
    const leg: Leg = { kind: a.kind, side: a.side, count: 1, strike: a.strike, expiry: dayOf(e.at), premium: q.mark * e.forward, from: 'quote' };
    look.set({ draft: { ...base, legs: [...base.legs, leg] } });
    toast({ title: t('opt.taken'), action: { label: t('opt.taken.show'), run: () => void commands.run('options.view', 'payoff') }, timeout: 5000 });
  };

  const hidden = { category: 'view', hidden: true } as const;
  const list: Command[] = [
    { ...hidden, id: 'options.view', title: 'mkt.options', checked: (raw) => look.get().view === raw, run: (raw) => look.set({ view: VIEWS.find((v) => v === raw) ?? 'chain' }) },
    { ...hidden, id: 'options.coin', title: 'opt.coin', checked: (raw) => look.get().coin === raw, run: (raw) => look.set({ coin: COINS.find((c) => c === raw) ?? 'BTC' }) },
    { ...hidden, id: 'options.deribit', title: 'opt.off.turn', icon: 'x', when: (raw) => deribit.on() !== raw, run: async (raw) => {
      await deribit.set(raw === true);
      show();
    } },
    { ...hidden, id: 'options.take', title: 'opt.take.buy', run: take },
    { ...hidden, id: 'options.copy', title: 'opt.copy', icon: 'copy', when: (raw) => part?.has(whichOf(raw)) ?? false, run: async (raw) => {
      await writeText(part?.copy(whichOf(raw)) ?? '');
      toast({ title: t('opt.copied'), timeout: 2000 });
    } },
    { ...hidden, id: 'options.export', title: 'opt.export', icon: 'download', when: (raw) => part?.has(whichOf(raw)) ?? false, run: (raw) => part?.export(whichOf(raw)) },
    { ...hidden, id: 'options.picture', title: 'opt.picture', icon: 'camera', when: (raw) => part?.has(whichOf(raw)) ?? false, run: async (raw) => {
      const p = part?.picture?.(whichOf(raw));
      const blob = p && (await new Promise<Blob | null>((ok) => p.canvas.toBlob(ok, 'image/png')));
      if (p && blob) saveFile(`${p.name}.png`, blob);
    } },
  ];
  const off = [
    commands.register(list),
    contextMenus.register('options.chart', (x) => {
      const { which } = x.data as { which: string };
      return [
        { id: 'edit', order: 50, items: [which === 'payoff' && { command: 'options.chart' }, { command: 'options.copy', arg: { which } }] },
        { id: 'file', order: 80, items: [{ command: 'options.export', arg: { which } }, which !== 'chain' && { command: 'options.picture', arg: { which } }, { command: 'markets.refresh' }] },
        which !== 'payoff' && { id: 'source', order: 95, items: [{ command: 'options.deribit', arg: false }] },
      ].filter((x) => x !== false);
    }),
    deribit.changed(show),
    look.events.on('changed', show),
    chains.events.on('changed', ({ coin }) => coin === wanted() && draw()),
  ];
  show();

  const el = h('div', { class: 'mk-view opt' }, notice, h('div', { class: 'opt-top' }, h('div', { class: 'opt-views', role: 'tablist' }, views), h('span', { class: 'spacer' }), coinBox, source), body);
  menuTarget(el, () => (view === 'payoff' ? { target: 'options.chart', data: { which: 'payoff' }, title: t('opt.payoff') } : null));
  return {
    el,
    refresh: () => {
      load();
      part?.refresh?.();
    },
    destroy: () => {
      again.destroy();
      off.forEach((f) => f());
      part?.destroy();
    },
  };
}

/** Says what is asked of whom, before anything is asked. */
function offered(): HTMLElement {
  const link = (href: string, text: string): HTMLElement => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
  return h(
    'section',
    { class: 'opt-off', data: { part: 'off' }, 'aria-label': t('opt.off.title') },
    h('h2', { class: 'opt-title' }, t('opt.off.title')),
    h('p', null, t('opt.off.text')),
    h('p', null, t('opt.off.asked')),
    h('p', null, link(TERMS.help, t('opt.off.terms')), ' · ', link(TERMS.pdf, t('opt.off.pdf'))),
    h('div', { class: 'opt-bar' }, h('button', { type: 'button', class: 'btn primary', data: { act: 'deribit-on' }, on: { click: () => commands.run('options.deribit', true) } }, t('opt.off.on')), h('button', { type: 'button', class: 'btn', data: { act: 'payoff' }, on: { click: () => commands.run('options.view', 'payoff') } }, t('opt.off.payoff'))),
  );
}
const TERMS = { help: 'https://support.deribit.com/hc/en-us/articles/25944471089437-Terms-of-Service-DRB-Panama-Inc', pdf: 'https://statics.deribit.com/files/TermsofServiceDeribit.pdf' };

/** What a plan from the chain is on: the coin against dollars where the chart has it */
const COIN_SYMBOL: Record<CoinId, string> = { BTC: 'BITSTAMP:BTCUSD', ETH: 'BITSTAMP:ETHUSD' };
