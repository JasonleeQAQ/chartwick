import type { OptionSpec } from '../../ui/options';
import { anglePath } from '../constrain';
import { toPt } from '../context';
import { defineTools, strokeOf, styleOf, type Style, type ToolAction, type ToolDef } from '../registry';
import { line, type Shape } from '../shapes';
import { GREEN, lineDefaults, lineProps } from '../style';
import { cornerLabels } from './patterns';

/**
 * The degrees of trend from Elliott's nomenclature, largest first. Every three degrees
 * the numerals and letters change; circles and parentheses tell neighbouring degrees apart.
 */
export const DEGREES = ['supermillennium', 'millennium', 'submillennium', 'grandsupercycle', 'supercycle', 'cycle', 'primary', 'intermediate', 'minor', 'minute', 'minuette', 'subminuette', 'micro', 'submicro', 'miniscule'] as const;
export type Degree = (typeof DEGREES)[number];

type Mark = 'plain' | 'paren' | 'circle';
const MARKS: readonly Mark[] = ['circle', 'paren', 'plain'];
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];

/** Circled digits and letters exist as characters; circled Roman numerals do not and get brackets instead. */
function circled(s: string): string {
  const [from, first] = /\d/.test(s) ? [0x2460, '1'] : /[A-Z]/.test(s) ? [0x24b6, 'A'] : [0x24d0, 'a'];
  return String.fromCodePoint(from + s.charCodeAt(0) - first.charCodeAt(0));
}

/** The label of a wave ('1'–'5' or a letter) at a degree. */
export function waveLabel(wave: string, degree: Degree): string {
  const i = Math.max(0, DEGREES.indexOf(degree));
  // Three degrees share a script. From the largest: 1 A, I a, 1 A, i a, 1 A.
  const script = Math.floor(i / 3);
  const roman = script % 2 === 1;
  const digit = /^[1-5]$/.test(wave);
  let s = wave;
  if (roman) s = digit ? ROMAN[Number(wave)] : wave.toLowerCase();
  if (script === 3) s = s.toLowerCase();
  const mark = MARKS[i % 3];
  return mark === 'circle' ? (roman && digit ? `[${s}]` : circled(s)) : mark === 'paren' ? `(${s})` : s;
}

interface WaveStyle extends Style {
  degree: Degree;
  wave: boolean;
}

const props: OptionSpec[] = [
  ...lineProps,
  { key: 'wave', label: 'dr.showWave', kind: 'bool' },
  { key: 'degree', label: 'dr.degree', kind: 'select', choices: DEGREES.map((v) => ({ value: v, label: `dr.degree.${v}` })) },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize' },
  { key: 'bold', label: 'dr.bold', kind: 'bool' },
];

const degreeMenu: NonNullable<ToolDef['menu']> = (d) => {
  const s = styleOf<WaveStyle>(d);
  const set = (id: string, label: string, checked: boolean, change: Partial<WaveStyle>): ToolAction => ({ id, label, checked, apply: (x) => ({ style: { ...x.style, ...change } }) });
  return [
    { id: 'degree', label: 'dr.degree', submenu: DEGREES.map((g) => set(`degree.${g}`, `dr.degree.${g}`, s.degree === g, { degree: g })) },
    set('wave', 'dr.showWave', s.wave, { wave: !s.wave }),
  ];
};

const waves = (id: string, color: string, names: readonly string[]): ToolDef => ({
  id,
  title: `tool.${id}`,
  icon: `draw-${id}`,
  group: 'patterns',
  section: 'dr.section.elliott',
  points: names.length + 1,
  defaults: { ...lineDefaults(color, 1), degree: 'minor', wave: true, fontSize: 16, bold: true },
  props,
  constrain: anglePath,
  reach: () => 60,
  menu: degreeMenu,
  geometry: (d, ctx) => {
    const s = styleOf<WaveStyle>(d);
    const pts = d.points.map((p) => toPt(ctx, p));
    // Without its line the wave can still be grabbed by its labels; while it is made or selected the line helps.
    const legs: Shape[] = s.wave || ctx.active ? pts.slice(1).map((p, i) => line(pts[i], p, s.wave ? strokeOf(s) : { ...strokeOf(s), dash: 'dotted' }, { part: `leg:${i}` })) : [];
    return [...legs, ...cornerLabels(pts, ['', ...names.map((n) => waveLabel(n, s.degree))], s, ctx, false)];
  },
});

defineTools(
  waves('elliott5', '#3d85c6', ['1', '2', '3', '4', '5']),
  waves('elliott3', '#3d85c6', ['A', 'B', 'C']),
  waves('elliotttri', '#ff9800', ['A', 'B', 'C', 'D', 'E']),
  waves('elliottwxy', GREEN, ['W', 'X', 'Y']),
  waves('elliottwxyxz', GREEN, ['W', 'X', 'Y', 'X', 'Z']),
);
