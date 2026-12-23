import { t } from '../../core/i18n';
import { h, isPhone } from '../../ui/dom';
import { figureOf, figureText, SIDES, type FigureGroup } from './figures';
import { percent, tone } from './format';
import type { Subject } from './service';
import type { StrategyDetail } from './types';

export interface TabContext {
  s: Subject;
  detail: StrategyDetail | null;
}

/** One tab of the tester. It is made once and told of every new report while it is open. */
export interface TabView {
  el: HTMLElement;
  update(ctx: TabContext): void;
  destroy?(): void;
}

/** A few choices side by side, one of them on. */
export function segments<T extends string>(o: { label: string; items: ReadonlyArray<{ id: T; title: string }>; value: T; onPick(id: T): void }): HTMLElement {
  return h(
    'div',
    { class: 'st-segments', role: 'group', 'aria-label': o.label },
    o.items.map((i) =>
      h('button', { type: 'button', class: i.id === o.value ? 'active' : '', 'aria-pressed': String(i.id === o.value), data: { choice: i.id }, on: { click: () => o.onPick(i.id) } }, i.title),
    ),
  );
}

export function checkbox(id: string, label: string, on: boolean, change: (on: boolean) => void): HTMLElement {
  const box = h('input', { type: 'checkbox', class: 'check', checked: on, data: { toggle: id } });
  box.addEventListener('change', () => change(box.checked));
  return h('label', { class: 'st-check' }, box, label);
}

/** A table of figures for both sides, long and short; what has no value says why. */
export function figureTable(d: StrategyDetail, groups: readonly FigureGroup[]): HTMLElement {
  const cur = d.config.currency;
  const cell = (row: FigureGroup['rows'][number], side: (typeof SIDES)[number]): HTMLElement => {
    const f = figureOf(d, row, side);
    if (!f) return h('td');
    const text = figureText(row.kind, f.value, row.signed);
    const unit = row.kind === 'money' && f.value !== null && side === 'all' && !isPhone() ? ` ${cur}` : '';
    return h(
      'td',
      { class: row.signed ? tone(f.value) : '', tip: f.value === null && f.why ? t(`strategy.why.${f.why}`) : undefined, data: { figure: `${side}.${row.key}` } },
      `${text}${unit}`,
      f.pct !== undefined && f.pct !== null ? h('small', null, percent(f.pct, row.signed)) : null,
    );
  };
  return h(
    'table',
    { class: 'st-figures' },
    h('thead', null, h('tr', null, h('th', { scope: 'col' }), SIDES.map((s) => h('th', { scope: 'col' }, t(`strategy.${s}`))))),
    h(
      'tbody',
      null,
      groups.map((g) => [
        h('tr', { class: 'group' }, h('th', { scope: 'colgroup', colSpan: 4 }, t(g.title))),
        ...g.rows.map((row) => {
          const tipKey = `strategy.fig.${row.key}.tip`;
          const tip = t(tipKey);
          return h('tr', null, h('th', { scope: 'row' }, h('span', tip === tipKey ? null : { tip }, t(`strategy.fig.${row.key}`))), SIDES.map((s) => cell(row, s)));
        }),
      ]),
    ),
  );
}

/** A tab that is a table of figures and nothing else. */
export function figuresTab(groups: readonly FigureGroup[]): TabView {
  const el = h('div', { class: 'st-figures-tab' });
  let shown: StrategyDetail | null = null;
  return {
    el,
    update({ detail }) {
      if (!detail || detail === shown) return;
      shown = detail;
      el.replaceChildren(figureTable(detail, groups));
    },
  };
}
