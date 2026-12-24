import type { OptionSpec } from '../../ui/options';
import { levelProps, makeLevels } from '../levels';
import { defineLate, type LightTool } from '../registry';
import { BLUE, fillDefaults, GREEN, lineDefaults, lineProps, ORANGE, PURPLE, RED } from '../style';

/** The options and the expected move by name and look. What they reckon and draw is fetched when one is used, or lies on a chart. */

const inputs = { group: 'dr.inputs' };
const optionProps: OptionSpec[] = [
  { key: 'volBars', label: 'dr.vol.bars', tooltip: 'dr.vol.bars.tip', kind: 'int', min: 10, max: 1000, ...inputs },
  // Set among the inputs of the drawing, where it stands beside what the bills yield.
  { key: 'rate', label: 'dr.opt.rate', kind: 'number', min: 0, max: 100, step: 0.1, unit: '%', when: () => false, ...inputs },
  { key: 'paid', label: 'dr.opt.dividend', kind: 'number', min: 0, max: 100, step: 0.1, unit: '%', ...inputs },
  { key: 'size', label: 'dr.opt.size', tooltip: 'dr.opt.size.tip', kind: 'number', min: 0, max: 1e6, ...inputs },
  { key: 'targetColor', label: 'dr.opt.win', kind: 'color' },
  { key: 'stopColor', label: 'dr.opt.lose', kind: 'color' },
  { key: 'opacity', label: 'dr.opacity', kind: 'range', min: 0, max: 100 },
  ...lineProps.map((p) => (p.key === 'color' ? { ...p, label: 'dr.opt.evenLine' } : p)),
  { key: 'reach', label: 'dr.opt.reach', tooltip: 'dr.opt.reach.tip', kind: 'number', min: 0.5, max: 6, step: 0.5 },
  { key: 'labels', label: 'dr.pos.labels', kind: 'select', choices: ['full', 'compact', 'none'].map((v) => ({ value: v, label: `dr.pos.labels.${v}` })) },
  { key: 'showPrices', label: 'dr.showPrice', kind: 'bool' },
  { key: 'textColor', label: 'dr.text', kind: 'color', opacity: true, allowEmpty: true },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
];

/** The four ways to begin; all of them are drawings of the tool `option`, which can turn into one another. */
export const STARTS = { option: ['call', 1], 'option-put': ['put', 1], 'option-short-call': ['call', -1], 'option-short-put': ['put', -1] } as const;

const option = (id: keyof typeof STARTS): LightTool => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'forecast',
  section: 'dr.section.options',
  points: 1,
  mainOnly: true,
  ...(id === 'option' ? {} : { makes: 'option' }),
  defaults: {
    ...lineDefaults(BLUE, 2),
    targetColor: GREEN,
    stopColor: RED,
    opacity: 60,
    volBars: 20,
    rate: 0,
    paid: 0,
    size: 0,
    reach: 2,
    labels: 'full',
    showPrices: false,
    textColor: '',
    fontSize: 12,
  },
  props: optionProps,
  reach: () => ({ sides: 460 }),
});

const levels = makeLevels([
  [1, true, BLUE],
  [2, true, PURPLE],
  [3, true, ORANGE],
]);

const move: LightTool = {
  id: 'expectedmove',
  title: 'tool.expectedmove',
  icon: 'draw-expectedmove',
  group: 'forecast',
  section: 'dr.section.options',
  points: 1,
  mainOnly: true,
  quietAxis: true,
  defaults: {
    ...lineDefaults('#787b86', 1),
    ...fillDefaults(''),
    levels,
    opacity: 10,
    volBars: 20,
    start: 'close',
    labels: true,
    past: true,
    showPrices: false,
    textColor: '',
    fontSize: 12,
  },
  props: [
    { key: 'volBars', label: 'dr.vol.bars', tooltip: 'dr.vol.bars.tip', kind: 'int', min: 10, max: 1000, group: 'dr.inputs' },
    { key: 'start', label: 'dr.em.start', kind: 'select', group: 'dr.inputs', choices: ['close', 'price'].map((v) => ({ value: v, label: `dr.em.start.${v}` })) },
    { key: 'past', label: 'dr.em.showPast', kind: 'bool', group: 'dr.inputs' },
    ...levelProps(levels, { group: 'dr.em.deviations' }),
    ...lineProps.map((p, i) => ({ ...p, ...(i === 0 ? { label: 'dr.em.middle', group: 'dr.look' } : {}) })),
    { key: 'fill', label: 'dr.background', kind: 'bool' },
    { key: 'opacity', label: 'dr.opacity', kind: 'range', min: 0, max: 100, inline: true, when: (v) => v.fill === true },
    { key: 'labels', label: 'dr.pos.labels', kind: 'bool' },
    { key: 'showPrices', label: 'dr.showPrice', kind: 'bool' },
    { key: 'textColor', label: 'dr.text', kind: 'color', opacity: true, allowEmpty: true },
    { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
  ],
  reach: () => ({ sides: 460 }),
};

defineLate(() => import('./option-parts').then((m) => m.default), option('option'), option('option-put'), option('option-short-call'), option('option-short-put'), move);
