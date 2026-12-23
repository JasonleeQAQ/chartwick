import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { button, openDialog } from '../../ui/dialog';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { desk } from './current';
import { newId, nextSeq, type Op } from './model';
import { portfolios } from './store';
import { exact } from './text';
import type { Offer, Tx } from './types';

/** An offer as the entry it would become */
export const txOf = (o: Offer, seq: number): Tx => ({
  id: newId('t'),
  type: o.kind,
  date: o.date,
  seq,
  symbol: o.symbol,
  ...(o.kind === 'split' ? { ratio: o.ratio } : { amount: o.amount, ...(o.currency ? { currency: o.currency } : {}) }),
});

/** Those that can be taken now. What comes after a split that is not entered is worked out from a wrong number of shares. */
export const ready = (list: readonly Offer[]): Offer[] => {
  const split = new Map<string, string>();
  for (const o of list) if (o.kind === 'split' && !split.has(o.symbol)) split.set(o.symbol, o.date);
  return list.filter((o) => {
    const at = split.get(o.symbol);
    return at === undefined || (o.kind === 'split' ? o.date === at : o.date < at);
  });
};

export const offerText = (o: Offer): string =>
  o.kind === 'split'
    ? t('pf.offer.split', { symbol: shortSymbol(o.symbol), ratio: o.ratio ?? '', held: exact(o.held) })
    : t(o.short ? 'pf.offer.dividend.short' : 'pf.offer.dividend', { symbol: shortSymbol(o.symbol), each: o.each ?? '', held: exact(o.held), amount: exact(o.amount), currency: o.currency ?? '' });

/** Enters what is known: one step to undo, however many there are. */
export function takeOffers(portfolio: string, offers: readonly Offer[]): void {
  const p = portfolios.get(portfolio);
  const list = ready(offers);
  if (!p || list.length === 0) return;
  const from = nextSeq(p);
  const undo = portfolios.change(portfolio, list.map((o, i): Op => ({ op: 'put', tx: txOf(o, from + i) })), t('pf.undo.offers', { n: list.length }));
  if (undo) toast({ title: t('pf.offers.taken', { n: list.length }), action: { label: t('cmd.undo'), run: undo } });
}

export function skipOffers(portfolio: string, offers: readonly Offer[]): void {
  const undo = portfolios.change(portfolio, [{ op: 'skip', keys: offers.map((o) => o.key), on: true }], t('pf.undo.skip'));
  if (undo) toast({ title: t('pf.offers.skipped', { n: offers.length }), action: { label: t('cmd.undo'), run: undo } });
}

/** Splits and dividends that are known and not entered, one by one or all at once */
export function openOffers(): void {
  const d = desk();
  if (!d) return;
  const { id } = d;
  const list = h('ul', { class: 'pf-offers' });
  const all = button('', () => takeOffers(id, d.report?.offers ?? []), 'primary');
  all.dataset.act = 'take-all';
  const draw = (): void => {
    const offers = d.id === id && d.report ? d.report.offers : [];
    if (d.id !== id || (offers.length === 0 && d.fresh)) return dlg.close();
    const can = new Set(d.fresh ? ready(offers) : []);
    list.replaceChildren(
      ...offers.map((o) => {
        const take = button(t('pf.offer.take'), () => takeOffers(id, [o]));
        take.disabled = !can.has(o);
        if (d.fresh && !can.has(o)) take.dataset.tip = t('pf.offer.later');
        const el = h('li', { data: { offer: o.key } }, h('span', { class: 'pf-offer-date' }, o.date), h('span', { class: 'pf-offer-text' }, offerText(o)), h('span', { class: 'pf-offer-do' }, take, button(t('pf.offer.skip'), () => skipOffers(id, [o]))));
        menuTarget(el, () => ({ target: 'portfolio.offer', title: `${o.date} ${offerText(o)}`, data: { portfolio: id, offer: o, ready: can.has(o) } }));
        return el;
      }),
    );
    all.textContent = t('pf.offers.all', { n: can.size });
    all.disabled = can.size === 0;
  };
  const dlg = openDialog({ title: t('pf.offers.title'), className: 'pf-dialog wide', body: h('div', { class: 'dialog-body' }, h('p', { class: 'muted' }, t('pf.offers.what')), list), footer: [h('span', { class: 'spacer' }), button(t('common.close'), () => dlg.close()), all], onClose: () => off() });
  const off = d.events.on('changed', draw);
  draw();
}
