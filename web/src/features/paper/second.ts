import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import { priceText } from './format';
import { opposite, roundTo, sameExits } from './math';
import type { Facts, OrderRequest, Side } from './types';

type Second = NonNullable<OrderRequest['oco']>;

export interface SecondEditor {
  el: HTMLElement;
  /** The second order, null while it is switched off. Its take-profit and stop-loss are as far from it as those of the first. */
  order(first: OrderRequest, entry: number): Second | null;
  /** The first order or the price moved: what was not typed follows. */
  live(first: OrderRequest, entry: number): void;
}

/** The part of the ticket for a second entry, of which one cancels the other. */
export function createSecond(o: { on: boolean; symbol: string; facts: Facts; digits: number; last(): number; onChange(): void }): SecondEditor {
  const typed = new Set<'side' | 'type' | 'price' | 'qty'>();
  const touch = (k: 'side' | 'type' | 'price' | 'qty') => (): void => {
    typed.add(k);
    o.onChange();
  };
  const pick = (k: 'side' | 'type', label: string, list: ReadonlyArray<[string, string]>): HTMLSelectElement =>
    h('select', { class: 'field', 'aria-label': t(label), data: { field: `second.${k}` }, on: { change: touch(k) } }, list.map(([value, text]) => h('option', { value }, t(text))));
  const number = (k: 'price' | 'qty', label: string): HTMLInputElement =>
    h('input', { type: 'number', step: 'any', inputMode: 'decimal', class: 'field number', 'aria-label': t(label), data: { field: `second.${k}` }, on: { input: touch(k) } });
  const on = h('input', { type: 'checkbox', class: 'check', checked: o.on, data: { field: 'second' }, on: { change: () => o.onChange() } });
  const side = pick('side', 'paper.col.side', [['buy', 'paper.buy'], ['sell', 'paper.sell']]);
  const type = pick('type', 'paper.col.type', [['limit', 'paper.type.limit'], ['stop', 'paper.type.stop']]);
  const price = number('price', 'paper.col.price');
  const qty = number('qty', 'paper.quantity');
  const exits = h('div', { class: 'muted paper-qty-note' });
  const row = (label: string, ...parts: Node[]): HTMLElement => h('div', { class: 'paper-row' }, h('span', { class: 'paper-row-label' }, t(label)), h('span', { class: 'paper-row-field' }, parts));
  const fields = h('div', { class: 'paper-second' }, row('paper.oco.other', side, type), row('paper.col.price', price), row('paper.quantity', qty), exits);
  const el = h('div', { class: 'paper-block' }, h('label', { class: 'paper-check' }, on, t('paper.oco.add')), fields);

  const order = (first: OrderRequest, entry: number): Second | null => {
    if (!on.checked) return null;
    const at = price.valueAsNumber || 0;
    const s = side.value as Side;
    const levels = sameExits(first.levels ?? [], { side: first.side, price: entry }, { side: s, price: at }, o.facts.tick);
    return { side: s, type: type.value as 'limit' | 'stop', [type.value]: at, qty: qty.valueAsNumber || 0, tif: first.tif, ...(first.expiresAt ? { expiresAt: first.expiresAt } : {}), ...(levels.length ? { levels } : {}) };
  };
  return {
    el,
    order,
    live: (first, entry) => {
      fields.hidden = !on.checked;
      if (!typed.has('side')) side.value = opposite(first.side);
      if (!typed.has('type')) type.value = first.type === 'limit' ? 'limit' : 'stop';
      if (!typed.has('price')) price.value = Math.max(0, roundTo(2 * o.last() - entry, o.facts.tick)).toFixed(o.digits);
      if (!typed.has('qty')) qty.value = String(first.qty || '');
      const l = order(first, entry)?.levels ?? [];
      const list = (['tp', 'sl'] as const).flatMap((k) => {
        const at = l.flatMap((x) => (x[k] ? [priceText(o.facts, x[k])] : []));
        return at.length ? [`${t(`paper.${k}Short`)} ${at.join(', ')}`] : [];
      });
      setText(exits, list.length ? t('paper.oco.exits', { text: list.join(' · ') }) : '');
      exits.hidden = !list.length;
    },
  };
}
