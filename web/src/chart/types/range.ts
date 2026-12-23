import { range as transform, type RangeOptions } from '../transforms/range';
import { optionsOf } from './box-options';
import { candleHandle } from './candles';
import type { ChartTypeDef } from './registry';

/** Usual sizes, offered in the menus; any other goes into the settings. */
export const RANGE_PRESETS = [1, 10, 100, 1000] as const;

export const rangeBars: ChartTypeDef = {
  id: 'range',
  title: 'type.range',
  icon: 'type-range',
  group: 4,
  defaults: { method: 'atr', length: 14, ticks: 100, phantom: false } satisfies RangeOptions,
  options: [
    {
      kind: 'select',
      key: 'method',
      label: 'type.opt.rangeMethod',
      choices: [
        { value: 'atr', label: 'type.opt.atr' },
        { value: 'ticks', label: 'type.opt.inTicks' },
      ],
    },
    { kind: 'int', key: 'length', label: 'type.opt.atrLength', min: 1, max: 500, when: (v) => v.method === 'atr' },
    { kind: 'int', key: 'ticks', label: 'type.opt.ticks', min: 1, max: 1_000_000, when: (v) => v.method === 'ticks' },
    { kind: 'bool', key: 'phantom', label: 'type.opt.phantom', tooltip: 'type.opt.phantom.tip' },
  ],
  transform: (o) => transform(optionsOf<RangeOptions>(o)),
  candles: true,
  create: candleHandle,
};
