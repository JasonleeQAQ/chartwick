import { commands, type Command } from '../../core/commands';
import { Emitter } from '../../core/events';
import { t } from '../../core/i18n';
import { currentTheme } from '../../core/theme';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import { colorOf, css, legendSteps, stepOf, textOn } from './scale';
import { heat, isDepth, isRise, spanOf, SPANS, type Heat } from './state';
import type { StockRow } from './types';

/** The steps of the legend whose tiles are left out, until the colours tell something else or the page is left */
let hidden = new Set<number>();
let of = '';
const events = new Emitter<{ change: void }>();
const steps = (set: Heat): number[] => legendSteps(spanOf(set), set.color);
/** What the steps stand for: another scale has other ones. */
const nameOf = (set: Heat): string => `${set.color} ${spanOf(set)}`;
const now = (): Set<number> => {
  const name = nameOf(heat.get());
  if (name !== of) hidden = new Set();
  of = name;
  return hidden;
};
export const hiddenSteps = {
  any: (): boolean => now().size > 0,
  has: (step: number): boolean => now().has(step),
  put: (next: Iterable<number>): void => {
    now();
    hidden = new Set(next);
    events.emit('change', undefined);
  },
  on: (fn: () => void) => events.on('change', fn),
};
/** Whether a row is to be seen; one without a value always is. */
export function seenBy(set: Heat): (r: StockRow) => boolean {
  if (!hiddenSteps.any()) return () => true;
  const all = steps(set);
  return (r) => !hidden.has(stepOf(r[set.color], all));
}

export const stepText = (v: number, set: Heat): string => (set.color === 'relVolume' ? `${Number(v.toFixed(1))}×` : `${v > 0 && !isRise(set.color) ? '+' : ''}${Number(v.toFixed(1))}%`);
const spanText = (v: number, set: Heat): string => (set.color === 'relVolume' ? `${v}×` : isRise(set.color) ? `${v}%` : isDepth(set.color) ? `−${v}%` : `±${v}%`);

/** The steps of the colours: a click hides the tiles of one or shows them again. The end of the scale is beside them. */
export function createLegend(): { el: HTMLElement; draw: () => void; destroy: () => void } {
  const row = h('span', { class: 'heat-legend', role: 'group', 'aria-label': t('heat.legend') });
  const span: HTMLButtonElement = h(
    'button',
    {
      type: 'button',
      class: 'icon-btn sm heat-span',
      'aria-haspopup': 'true',
      tip: t('heat.span'),
      on: {
        click: () => {
          const set = heat.get();
          void openMenu(span, compactItems([...SPANS[set.color]].sort((a, b) => a - b).map((x) => commandItem('markets.heat', { arg: { span: x }, label: spanText(x, set), icon: undefined }))), { sheet: true, title: t('heat.span'), align: 'end' });
        },
      },
    },
    icon('chevron-down'),
  );
  const draw = (): void => {
    const set = heat.get();
    const theme = currentTheme();
    const focused = row.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.step : undefined;
    row.replaceChildren(
      ...steps(set).map((v, i) => {
        const c = colorOf(v, spanOf(set), set.palette, theme);
        const on = !hiddenSteps.has(i);
        const el = h('button', { type: 'button', 'aria-pressed': String(on), tip: t(on ? 'heat.step.hide' : 'heat.step.show'), data: { step: String(i) }, style: c && on ? { background: css(c), color: textOn(c) } : {}, on: { click: () => commands.run('markets.heatStep', { step: i }) } }, stepText(v, set));
        menuTarget(el, () => ({ target: 'markets.heat', data: { step: i }, title: stepText(v, set) }));
        return el;
      }),
    );
    if (focused !== undefined) row.querySelector<HTMLElement>(`[data-step="${focused}"]`)?.focus();
  };
  const off = hiddenSteps.on(draw);
  return {
    el: h('span', { class: 'heat-scale' }, row, span),
    draw,
    destroy: () => {
      off();
      hidden = new Set();
    },
  };
}

const stepIn = (raw: unknown): number => Number((raw as { step?: unknown } | undefined)?.step);
const isStep = (raw: unknown): boolean => stepIn(raw) in steps(heat.get());
export const legendCommands = (onHeatmap: () => boolean): Command[] => [
  {
    id: 'markets.heatStep',
    title: 'heat.step',
    category: 'view',
    hidden: true,
    when: (raw) => onHeatmap() && isStep(raw),
    checked: (raw) => !hiddenSteps.has(stepIn(raw)),
    run: (raw) => {
      const next = new Set(now());
      if (!next.delete(stepIn(raw))) next.add(stepIn(raw));
      hiddenSteps.put(next.size === steps(heat.get()).length ? [] : next);
    },
  },
  { id: 'markets.heatOnly', title: 'heat.step.only', category: 'view', hidden: true, when: (raw) => onHeatmap() && isStep(raw), run: (raw) => hiddenSteps.put([...steps(heat.get()).keys()].filter((i) => i !== stepIn(raw))) },
  { id: 'markets.heatAll', title: 'heat.step.all', category: 'view', when: () => onHeatmap() && hiddenSteps.any(), run: () => hiddenSteps.put([]) },
];
