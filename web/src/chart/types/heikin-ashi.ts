import { heikinAshi as transform } from '../transforms/heikin-ashi';
import { candleHandle } from './candles';
import type { ChartTypeDef } from './registry';

export const heikinAshi: ChartTypeDef = {
  id: 'heikin',
  title: 'type.heikin',
  icon: 'type-heikin',
  group: 3,
  defaults: { real: false },
  options: [{ kind: 'bool', key: 'real', label: 'type.opt.real' }],
  transform: () => transform,
  candles: true,
  create: candleHandle,
};
