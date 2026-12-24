import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { dateField } from '../../ui/date-field';
import { h, setText, setTip } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { Leg, World } from './model';
import { legVol, premiumText } from './model';

/** One leg to be changed in place: a line that is made anew would take the focus with it. */
export interface LegRow {
  el: HTMLElement;
  set(l: Leg, w: World): void;
}

const typing = new WeakSet<Element>();
/** What is being typed in the field stays when the page is drawn again, until it is entered or left. */
export function keepTyped(el: HTMLInputElement): HTMLInputElement {
  const done = (): void => void typing.delete(el);
  el.addEventListener('input', () => typing.add(el));
  el.addEventListener('change', done, { capture: true });
  el.addEventListener('blur', done);
  return el;
}
export const isTyped = (el: Element): boolean => typing.has(el);

export function legRow(i: number, change: (i: number, patch: Partial<Leg>) => void): LegRow {
  let now: Leg | null = null;
  const number = (field: 'count' | 'strike' | 'premium', least: number, set: (v: number) => void): HTMLInputElement => {
    const el = h('input', {
      type: 'text',
      inputMode: 'decimal',
      class: 'field',
      'aria-label': t(`opt.leg.${field}`),
      data: { field },
      on: {
        change: () => {
          const v = Number(el.value.replaceAll(',', ''));
          if (el.value.trim() !== '' && Number.isFinite(v) && v >= least && v <= 1e9) set(v);
          else if (now) el.value = field === 'premium' ? premiumText(now) : String(now[field]);
        },
      },
    });
    return keepTyped(el);
  };
  const side = h('button', { type: 'button', class: 'opt-side', data: { field: 'side' }, on: { click: () => commands.run('options.leg.flip', { i }) } });
  const count = number('count', 0.001, (v) => change(i, { count: v }));
  const kind = h('select', { class: 'field', 'aria-label': t('opt.type'), data: { field: 'kind' }, on: { change: () => change(i, { kind: kind.value as Leg['kind'] }) } }, (['call', 'put', 'asset'] as const).map((k) => h('option', { value: k }, t(`opt.${k}`))));
  const strike = number('strike', 1e-9, (v) => change(i, { strike: v }));
  // An expiry is ahead: '15/3' typed in December is that of next year.
  const until = dateField('', { time: false, today: new Date().toISOString().slice(0, 10), ahead: true });
  const expiry = keepTyped(until.input);
  expiry.setAttribute('aria-label', t('opt.expiry'));
  expiry.dataset.field = 'expiry';
  expiry.addEventListener('change', () => {
    const day = until.value();
    expiry.value = day ?? now?.expiry ?? '';
    expiry.classList.remove('bad');
    if (day && day !== now?.expiry) change(i, { expiry: day });
  });
  const premium = number('premium', 0, (v) => change(i, { premium: v, from: 'typed' }));
  const from = h('small', { class: 'opt-from' });
  const vol = h('small', { class: 'opt-muted' });
  const again = h('button', { type: 'button', class: 'icon-btn sm', tip: t('opt.leg.suggest'), data: { act: 'suggest' }, on: { click: () => commands.run('options.leg.suggest', { i }) } }, icon('undo'));
  const el = h(
    'div',
    { class: 'opt-leg', role: 'group', 'aria-label': t('opt.leg', { n: i + 1 }), data: { leg: String(i) } },
    side,
    count,
    kind,
    strike,
    h('div', { class: 'opt-until' }, until.el),
    h('div', { class: 'opt-premium' }, premium, again),
    h('div', { class: 'opt-leg-more' }, from, vol),
    h('button', { type: 'button', class: 'icon-btn sm', tip: t('opt.leg.remove'), data: { act: 'remove' }, on: { click: () => commands.run('options.leg.remove', { i }) } }, icon('x')),
  );
  menuTarget(el, (p) => (p.el instanceof HTMLInputElement ? 'none' : { target: 'options.leg', data: { i }, title: t('opt.leg', { n: i + 1 }) }));

  const put = (input: HTMLInputElement | HTMLSelectElement, text: string): void => {
    if (input.value !== text && !isTyped(input)) input.value = text;
  };
  return {
    el,
    set(l, w) {
      now = l;
      const asset = l.kind === 'asset';
      setText(side, t(l.side === 1 ? 'opt.buy' : 'opt.sell'));
      side.classList.toggle('sell', l.side === -1);
      put(count, String(l.count));
      put(kind, l.kind);
      put(strike, asset ? '' : String(l.strike));
      put(expiry, asset ? '' : l.expiry);
      strike.disabled = expiry.disabled = asset;
      put(premium, premiumText(l));
      again.hidden = l.from !== 'typed';
      const over = !asset && w.endOf(l.expiry) <= w.now;
      from.dataset.from = l.from;
      setText(from, over ? t('opt.leg.over') : t(asset && l.from === 'quote' ? 'opt.from.price' : `opt.from.${l.from}`));
      const iv = asset || over ? 0 : legVol(l, w);
      setText(vol, iv > 0 ? t('opt.leg.vol', { iv: `${(iv * 100).toFixed(1)}%` }) : '');
      setTip(vol, iv > 0 ? t('opt.leg.vol.tip') : '');
    },
  };
}
