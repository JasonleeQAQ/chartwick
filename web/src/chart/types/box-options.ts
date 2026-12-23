import type { OptionSpec, Values } from '../../ui/options';
import type { SizeOptions } from '../transforms/box';

export const boxDefaults: SizeOptions = { method: 'atr', length: 14, size: 1, percent: 1 };

/** Options for the size of a box, brick or reversal. */
export const boxSpecs = (method = 'type.opt.boxMethod', size = 'type.opt.boxSize'): OptionSpec[] => [
  {
    kind: 'select',
    key: 'method',
    label: method,
    choices: [
      { value: 'atr', label: 'type.opt.atr' },
      { value: 'fixed', label: 'type.opt.fixed' },
      { value: 'percent', label: 'type.opt.percent' },
    ],
  },
  { kind: 'int', key: 'length', label: 'type.opt.atrLength', min: 1, max: 500, when: (v) => v.method === 'atr' },
  { kind: 'number', key: 'size', label: size, min: 0, when: (v) => v.method === 'fixed' },
  { kind: 'number', key: 'percent', label: 'type.opt.percentSize', min: 0.001, max: 50, unit: '%', when: (v) => v.method === 'percent' },
];

export const projectionSpec: OptionSpec = {
  kind: 'bool',
  key: 'projection',
  label: 'type.opt.projection',
  tooltip: 'type.opt.projection.tip',
};

/** Options go straight into the pure transforms, which know the same names. */
export const optionsOf = <T>(v: Values): T => v as unknown as T;
