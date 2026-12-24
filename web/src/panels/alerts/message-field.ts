import { t } from '../../core/i18n';
import { plotName } from '../../indicators/plot-names';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu, type MenuItem } from '../../ui/menu';
import { companyOf } from './company';
import { field } from './controls';
import { insertAt, type Draft, type ScriptFacts } from './draft';
import { planOf } from './format';

const PRICE = ['ticker', 'exchange', 'close', 'open', 'high', 'low', 'volume', 'interval', 'time', 'timenow'];
const INFO = ['syminfo.currency', 'syminfo.basecurrency', 'alert.name'];
const ORDER = ['strategy.order.action', 'strategy.order.contracts', 'strategy.order.price', 'strategy.order.id', 'strategy.order.comment', 'strategy.order.alert_message', 'strategy.position_size', 'strategy.market_position', 'strategy.market_position_size', 'strategy.prev_market_position', 'strategy.prev_market_position_size'];
const EVENT = ['event.title', 'event.paper', 'event.url', 'event.date', 'event.text'];
const FIGURE = ['figure.name', 'figure.value', 'figure.level', 'figure.forecast', 'figure.surprise', 'figure.period', 'figure.source', 'figure.text'];
const MOST = 4000;

/** The message, with a menu of the placeholders that mean something for this alert. */
export function messageField(o: { value(): string; change(v: string): void; draft(): Draft; facts(): ScriptFacts | null }): { el(): HTMLElement } {
  // The editor draws itself anew when something it waits for arrives, also while the menu is open: the last one drawn counts.
  let now: HTMLTextAreaElement;
  let caret: [number, number] | null = null;
  return {
    el: () => {
      const area = (now = h('textarea', { class: 'field area', rows: 3, 'aria-label': t('alert.f.message'), data: { f: 'message' } }));
      area.maxLength = MOST;
      area.value = o.value();
      area.addEventListener('input', () => o.change(area.value));
      area.addEventListener('blur', () => area === now && (caret = [area.selectionStart, area.selectionEnd]));
      const put = (what: string): void => {
        const [from, to] = caret ?? [now.value.length, now.value.length];
        const next = insertAt(now.value, from, to, `{{${what}}}`);
        now.value = next.text;
        o.change(next.text);
        now.focus();
        now.setSelectionRange(next.caret, next.caret);
        caret = [next.caret, next.caret];
      };
      const item = (what: string, label = t(`alert.ph.${what}`)): MenuItem => ({ id: what, label, hint: `{{${what}}}`, run: () => put(what) });
      const open = (): void => {
        const facts = o.facts();
        const of = o.draft().conditions.find((x) => x.left.indicatorId)?.left.indicatorId;
        const items: MenuItem[] = [...PRICE.map((x) => item(x)), 'separator', ...INFO.map((x) => item(x))];
        // A title with a quote in it could not be told from its end.
        if (facts?.plots.length) items.push('separator', { header: facts.title }, ...facts.plots.slice(0, 20).map((p) => item(p.title.includes('"') ? `plot_${p.index}` : `plot("${p.title}")`, plotName(of, p.title))));
        const rights = o.draft().conditions.map((x) => x.right);
        const reached = [...(planOf(rights[0]) ? ['position.level'] : []), ...(rights.some((r) => r?.drawing?.shape === 'levels') ? ['level.text'] : [])];
        if (reached.length) items.push('separator', ...reached.map((x) => item(x)));
        if (o.draft().conditions[0].left.type === 'order') items.push('separator', ...ORDER.map((x) => item(x)));
        if (o.draft().conditions[0].left.type === 'event') items.push('separator', ...EVENT.map((x) => item(x)));
        if (companyOf(o.draft())) items.push('separator', ...FIGURE.map((x) => item(x)));
        openMenu(add, items, { className: 'alert-placeholders', align: 'end' });
      };
      const add = h('button', { type: 'button', class: 'btn sm', data: { f: 'placeholder' }, on: { click: open } }, icon('code'), t('alert.ph.add'));
      return field(t('alert.f.message'), area, add);
    },
  };
}
