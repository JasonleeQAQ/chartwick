import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu, type MenuItem } from '../../ui/menu';
import { field } from './controls';
import { insertAt, type Draft, type ScriptFacts } from './draft';
import { planOf } from './format';

const PRICE = ['ticker', 'exchange', 'close', 'open', 'high', 'low', 'volume', 'interval', 'time', 'timenow'];
const INFO = ['syminfo.currency', 'syminfo.basecurrency', 'alert.name'];
const ORDER = ['strategy.order.action', 'strategy.order.contracts', 'strategy.order.price', 'strategy.order.id', 'strategy.order.comment', 'strategy.position_size', 'strategy.market_position', 'strategy.market_position_size', 'strategy.prev_market_position', 'strategy.prev_market_position_size'];
const MOST = 4000;

/** The message, with a menu of the placeholders that mean something for this alert. */
export function messageField(o: { value(): string; change(v: string): void; draft(): Draft; facts(): ScriptFacts | null }): { el(): HTMLElement } {
  return {
    el: () => {
      const area = h('textarea', { class: 'field area', rows: 3, 'aria-label': t('alert.f.message'), data: { f: 'message' } });
      area.maxLength = MOST;
      area.value = o.value();
      area.addEventListener('input', () => o.change(area.value));
      let caret: [number, number] = [area.value.length, area.value.length];
      area.addEventListener('blur', () => (caret = [area.selectionStart, area.selectionEnd]));
      const put = (what: string): void => {
        const next = insertAt(area.value, caret[0], caret[1], `{{${what}}}`);
        area.value = next.text;
        o.change(next.text);
        area.focus();
        area.setSelectionRange(next.caret, next.caret);
        caret = [next.caret, next.caret];
      };
      const item = (what: string, label = t(`alert.ph.${what}`)): MenuItem => ({ id: what, label, hint: `{{${what}}}`, run: () => put(what) });
      const open = (): void => {
        const facts = o.facts();
        const items: MenuItem[] = [...PRICE.map((x) => item(x)), 'separator', ...INFO.map((x) => item(x))];
        // A title with a quote in it could not be told from its end.
        if (facts?.plots.length) items.push('separator', { header: facts.title }, ...facts.plots.slice(0, 20).map((p) => item(p.title.includes('"') ? `plot_${p.index}` : `plot("${p.title}")`, p.title)));
        if (planOf(o.draft().conditions[0].right)) items.push('separator', item('position.level'));
        if (o.draft().conditions[0].left.type === 'order') items.push('separator', ...ORDER.map((x) => item(x)));
        openMenu(add, items, { className: 'alert-placeholders', align: 'end' });
      };
      const add = h('button', { type: 'button', class: 'btn sm', data: { f: 'placeholder' }, on: { click: open } }, icon('code'), t('alert.ph.add'));
      return field(t('alert.f.message'), area, add);
    },
  };
}
