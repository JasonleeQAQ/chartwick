import type { LineStyleName, OptionSpec, Values } from '../ui/options';

/** Building blocks for the tools' defaults and settings, all with the common keys. */

export const BLUE = '#2962ff';
export const GREEN = '#089981';
export const RED = '#f23645';
export const ORANGE = '#ff9800';
export const PURPLE = '#9c27b0';

export const lineDefaults = (color = BLUE, width = 2, dash: LineStyleName = 'solid'): Values => ({ color, width, dash });
export const lineProps: OptionSpec[] = [
  { key: 'color', label: 'dr.line', kind: 'color', opacity: true },
  { key: 'width', label: 'dr.width', kind: 'lineWidth', inline: true },
  { key: 'dash', label: 'dr.dash', kind: 'lineStyle', inline: true },
];

export const fillDefaults = (fillColor: string, fill = true): Values => ({ fill, fillColor });
export const fillProps: OptionSpec[] = [
  { key: 'fill', label: 'dr.background', kind: 'bool' },
  { key: 'fillColor', label: 'dr.fill', kind: 'color', opacity: true, inline: true },
];

export const extendDefaults = { extendL: false, extendR: false };
export const extendProps: OptionSpec[] = [
  { key: 'extendL', label: 'dr.extendL', kind: 'bool' },
  { key: 'extendR', label: 'dr.extendR', kind: 'bool' },
];

const caps = [
  { value: 'none', label: 'dr.cap.none' },
  { value: 'arrow', label: 'dr.cap.arrow' },
  { value: 'circle', label: 'dr.cap.circle' },
  { value: 'square', label: 'dr.cap.square' },
];
export const capDefaults = { capA: 'none', capB: 'none' };
export const capProps: OptionSpec[] = [
  { key: 'capA', label: 'dr.capA', kind: 'select', choices: caps },
  { key: 'capB', label: 'dr.capB', kind: 'select', choices: caps },
];

/** Settings of the text page. '' as the colour follows the theme. */
export const textDefaults = (over: Values = {}): Values => ({
  textColor: '',
  fontSize: 14,
  bold: false,
  italic: false,
  alignH: 'center',
  alignV: 'middle',
  ...over,
});

export const fontProps: OptionSpec[] = [
  { key: 'textColor', label: 'dr.text', kind: 'color', opacity: true, allowEmpty: true },
  { key: 'fontSize', label: 'dr.fontSize', kind: 'fontSize', inline: true },
  { key: 'bold', label: 'dr.bold', kind: 'bool' },
  { key: 'italic', label: 'dr.italic', kind: 'bool' },
];
export const alignHProp: OptionSpec = {
  key: 'alignH',
  label: 'dr.alignH',
  kind: 'select',
  choices: ['left', 'center', 'right'].map((v) => ({ value: v, label: `dr.align.${v}` })),
};
export const alignVProp: OptionSpec = {
  key: 'alignV',
  label: 'dr.alignV',
  kind: 'select',
  choices: ['top', 'middle', 'bottom'].map((v) => ({ value: v, label: `dr.align.${v}` })),
};
export const alignProps: OptionSpec[] = [alignVProp, alignHProp];

/** Options that belong on the text page of the settings dialog. */
export const TEXT_KEYS = new Set(['textColor', 'fontSize', 'bold', 'italic', 'alignH', 'alignV', 'wrap', 'wrapWidth', 'textDir']);
