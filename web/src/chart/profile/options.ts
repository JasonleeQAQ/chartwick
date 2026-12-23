import type { OptionSpec, Values } from '../../ui/options';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import type { LevelStyle, ProfileStyle, VolumeMode } from './draw';
import type { TpoStyle } from './draw-tpo';
import type { ProfileOptions } from './engine';
import './messages';
import { niceStep } from './step';
import type { Extend, LayerLook } from './layer';
import type { Hours, PeriodConfig } from './periods';
import type { Period } from './sessions';

export { periodDefaults, tpoDefaults, volumeDefaults } from './defaults';

const choices = (prefix: string, values: string[]) => values.map((value) => ({ value, label: `${prefix}.${value}` }));

// --- Rows -------------------------------------------------------------------------------------

export const rowSpecs: OptionSpec[] = [
  { kind: 'select', key: 'rowLayout', label: 'profile.opt.rowLayout', choices: choices('profile.rows', ['rows', 'ticks']) },
  { kind: 'int', key: 'rows', label: 'profile.opt.rows', min: 1, max: 1000, when: (v) => v.rowLayout === 'rows' },
  { kind: 'int', key: 'ticks', label: 'profile.opt.ticks', min: 1, max: 1_000_000, when: (v) => v.rowLayout === 'ticks' },
];

export const areaSpec: OptionSpec = { kind: 'range', key: 'valueArea', label: 'profile.opt.valueArea', min: 5, max: 100 };

/** Rows of a profile from the options. 'auto': a round size that gives about 30 rows. */
export function rowsFrom(v: Values, tick: number): (low: number, high: number) => ProfileOptions {
  if (v.rowLayout === 'ticks') return () => ({ rowSize: Math.max(1, Number(v.ticks) || 1) * tick });
  if (v.rowLayout === 'auto') return (low, high) => ({ rowSize: niceStep((high - low) / 30, tick) });
  return () => ({ rows: Math.max(1, Number(v.rows) || 24) });
}

/** Rows about four pixels high at the present zoom. */
export function rowsForZoom(c: ChartController): (low: number, high: number) => ProfileOptions {
  const a = c.panes.yToPrice(MAIN, 0);
  const b = c.panes.yToPrice(MAIN, 100);
  return (low, high) => {
    const px = a === null || b === null ? (high - low) / 200 : Math.abs(a - b) / 100;
    return { rowSize: niceStep(px * 4, c.tick()) };
  };
}

// --- Periods ------------------------------------------------------------------------------------

export const PERIODS: Period[] = ['day', 'week', 'month', 'quarter', 'year'];

export const periodSpecs: OptionSpec[] = [
  { kind: 'select', key: 'period', label: 'profile.opt.period', choices: choices('profile.period', ['auto', ...PERIODS]) },
  { kind: 'int', key: 'every', label: 'profile.opt.every', min: 1, max: 100, when: (v) => v.period !== 'auto' },
];

export const hourSpecs: OptionSpec[] = [
  { kind: 'select', key: 'hours', label: 'profile.opt.hours', choices: choices('profile.hours', ['all', 'regular', 'pre', 'post', 'custom']) },
  { kind: 'text', key: 'start', label: 'profile.opt.start', placeholder: '09:30', maxLength: 5, when: (v) => v.hours === 'custom' },
  { kind: 'text', key: 'end', label: 'profile.opt.end', placeholder: '16:00', maxLength: 5, when: (v) => v.hours === 'custom', inline: true },
];

export function readClock(text: unknown, other: number): number {
  const m = /^(\d{1,2}):?(\d{2})$/.exec(String(text ?? '').trim());
  if (!m || Number(m[1]) > 24 || Number(m[2]) > 59) return other;
  return Number(m[1]) * 60 + Number(m[2]);
}

// --- Placement ------------------------------------------------------------------------------------

export const placeSpecs: OptionSpec[] = [
  { kind: 'range', key: 'width', label: 'profile.opt.width', min: 5, max: 100, group: 'profile.group.look' },
  { kind: 'select', key: 'side', label: 'profile.opt.side', choices: choices('profile.side', ['left', 'right']) },
];

// --- Look -------------------------------------------------------------------------------------------

export const levelSpecs: OptionSpec[] = [
  { kind: 'bool', key: 'pocShow', label: 'profile.opt.poc', group: 'profile.group.levels' },
  { kind: 'color', key: 'pocColor', label: 'profile.opt.color', inline: true },
  { kind: 'lineWidth', key: 'pocWidth', label: 'profile.opt.lineWidth', inline: true },
  { kind: 'lineStyle', key: 'pocStyle', label: 'profile.opt.lineStyle', inline: true },
  { kind: 'select', key: 'extendPoc', label: 'profile.opt.extendPoc', choices: choices('profile.extend', ['none', 'touch', 'right']) },
  { kind: 'bool', key: 'vaShow', label: 'profile.opt.va' },
  { kind: 'color', key: 'vaColor', label: 'profile.opt.color', inline: true },
  { kind: 'lineWidth', key: 'vaWidth', label: 'profile.opt.lineWidth', inline: true },
  { kind: 'lineStyle', key: 'vaStyle', label: 'profile.opt.lineStyle', inline: true },
  { kind: 'select', key: 'extendVa', label: 'profile.opt.extendVa', choices: choices('profile.extend', ['none', 'touch', 'right']) },
];

const poc = (v: Values, show = v.pocShow === true): LevelStyle => ({
  show,
  color: String(v.pocColor),
  width: Number(v.pocWidth) || 1,
  style: String(v.pocStyle),
});
const va = (v: Values, show = v.vaShow === true): LevelStyle => ({
  show,
  color: String(v.vaColor),
  width: Number(v.vaWidth) || 1,
  style: String(v.vaStyle),
});

export const modeSpec: OptionSpec = {
  kind: 'select',
  key: 'mode',
  label: 'profile.opt.mode',
  choices: choices('profile.mode', ['updown', 'total', 'delta']),
};

const twoSided = (v: Values): boolean => v.mode !== 'total';

export const volumeLookSpecs: OptionSpec[] = [
  { kind: 'color', key: 'up', label: 'profile.opt.up', opacity: true, when: twoSided },
  { kind: 'color', key: 'upOut', label: 'profile.opt.outside', opacity: true, inline: true, when: twoSided },
  { kind: 'color', key: 'down', label: 'profile.opt.down', opacity: true, when: twoSided },
  { kind: 'color', key: 'downOut', label: 'profile.opt.outside', opacity: true, inline: true, when: twoSided },
  { kind: 'color', key: 'color', label: 'profile.opt.rowsColor', opacity: true, when: (v) => v.mode === 'total' },
  { kind: 'color', key: 'colorOut', label: 'profile.opt.outside', opacity: true, inline: true, when: (v) => v.mode === 'total' },
  { kind: 'color', key: 'background', label: 'profile.opt.background', opacity: true, allowEmpty: true },
  { kind: 'bool', key: 'numbers', label: 'profile.opt.numbers' },
];

export const developingSpecs: OptionSpec[] = [
  { kind: 'bool', key: 'devPoc', label: 'profile.opt.devPoc', group: 'profile.group.levels' },
  { kind: 'bool', key: 'devVa', label: 'profile.opt.devVa' },
];

export function volumeLook(v: Values, c: { palette(): { text: string } }): LayerLook {
  const s = (k: string): string => String(v[k] ?? '');
  const volume: ProfileStyle = {
    mode: v.mode as VolumeMode,
    up: s('up'),
    down: s('down'),
    upOut: s('upOut'),
    downOut: s('downOut'),
    color: s('color'),
    colorOut: s('colorOut'),
    background: s('background'),
    numbers: v.numbers === true,
    textColor: c.palette().text,
    poc: poc(v),
    vah: va(v),
    val: va(v),
  };
  const area = va(v, v.devVa === true);
  return {
    volume,
    developing: { poc: poc(v, v.devPoc === true), vah: area, val: area },
    extendPoc: v.pocShow === true ? (v.extendPoc as Extend) : 'none',
    extendVa: v.vaShow === true ? (v.extendVa as Extend) : 'none',
  };
}

const minutes = (list: number[]) => list.map((value) => ({ value, label: value < 60 ? `${value}m` : `${value / 60}h` }));

export const tpoSpecs: OptionSpec[] = [
  ...periodSpecs,
  { kind: 'select', key: 'block', label: 'profile.opt.block', choices: minutes([5, 10, 15, 30, 60, 120, 240]) },
  { kind: 'select', key: 'rowLayout', label: 'profile.opt.rowLayout', choices: choices('profile.rows', ['auto', 'rows', 'ticks']) },
  ...rowSpecs.slice(1),
  areaSpec,
  { kind: 'select', key: 'balanceMinutes', label: 'profile.opt.balance', choices: minutes([30, 60, 90, 120]) },
];

export const tpoLookSpecs: OptionSpec[] = [
  { kind: 'select', key: 'show', label: 'profile.opt.show', choices: choices('profile.show', ['auto', 'letters', 'blocks']), group: 'profile.group.look' },
  { kind: 'bool', key: 'split', label: 'profile.opt.split' },
  { kind: 'color', key: 'color', label: 'profile.opt.inside', when: (v) => v.gradient !== true },
  { kind: 'color', key: 'colorOut', label: 'profile.opt.outside', inline: true, when: (v) => v.gradient !== true },
  { kind: 'bool', key: 'gradient', label: 'profile.opt.gradient' },
  { kind: 'color', key: 'gradientFrom', label: 'profile.opt.color', inline: true },
  { kind: 'color', key: 'gradientTo', label: 'profile.opt.color', inline: true },
  { kind: 'bool', key: 'singles', label: 'profile.opt.singles' },
  { kind: 'color', key: 'single', label: 'profile.opt.color', inline: true },
  { kind: 'bool', key: 'balance', label: 'profile.opt.showBalance' },
  { kind: 'color', key: 'balanceColor', label: 'profile.opt.color', inline: true },
  { kind: 'bool', key: 'openClose', label: 'profile.opt.openClose' },
];

export function tpoLook(v: Values): LayerLook {
  const tpo: TpoStyle = {
    show: v.show as TpoStyle['show'],
    color: String(v.color),
    colorOut: String(v.colorOut),
    single: String(v.single),
    singles: v.singles === true,
    balance: v.balance === true ? String(v.balanceColor) : '',
    gradient: v.gradient === true,
    gradientFrom: String(v.gradientFrom),
    gradientTo: String(v.gradientTo),
    openClose: v.openClose === true,
    poc: poc(v),
    vah: va(v),
    val: va(v),
  };
  return {
    tpo,
    extendPoc: v.pocShow === true ? (v.extendPoc as Extend) : 'none',
    extendVa: v.vaShow === true ? (v.extendVa as Extend) : 'none',
  };
}

export function periodConfig(kind: 'volume' | 'tpo', v: Values, rows: PeriodConfig['rows']): PeriodConfig {
  const block = Math.max(1, Number(v.block) || 30);
  return {
    kind,
    period: (v.period as Period | 'auto') ?? 'auto',
    every: v.period === 'auto' ? 1 : Math.max(1, Number(v.every) || 1),
    hours: (v.hours as Hours) ?? 'all',
    start: readClock(v.start, 570),
    end: readClock(v.end, 960),
    rows,
    valueArea: Number(v.valueArea) || 70,
    developing: v.devPoc === true || v.devVa === true,
    block,
    balance: Math.max(1, Math.round((Number(v.balanceMinutes) || 60) / block)),
    split: v.split === true,
    merged: Array.isArray(v.merged) ? (v.merged as number[]) : [],
    width: kind === 'tpo' ? 1 : Math.max(0.05, Math.min(1, (Number(v.width) || 70) / 100)),
    side: v.side === 'right' ? 'right' : 'left',
  };
}
