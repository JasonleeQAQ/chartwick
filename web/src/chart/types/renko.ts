import { renko as transform, type RenkoOptions } from '../transforms/renko';
import { boxDefaults, boxSpecs, optionsOf, projectionSpec } from './box-options';
import { candleHandle } from './candles';
import type { ChartTypeDef } from './registry';

export const renko: ChartTypeDef = {
  id: 'renko',
  title: 'type.renko',
  icon: 'type-renko',
  group: 4,
  defaults: { ...boxDefaults, source: 'close', wicks: true, projection: true } satisfies RenkoOptions,
  options: [
    ...boxSpecs(),
    {
      kind: 'select',
      key: 'source',
      label: 'type.opt.source',
      choices: [
        { value: 'close', label: 'type.opt.byClose' },
        { value: 'ohlc', label: 'type.opt.byOhlc' },
      ],
    },
    { kind: 'bool', key: 'wicks', label: 'type.opt.wicks' },
    projectionSpec,
  ],
  transform: (o) => transform(optionsOf<RenkoOptions>(o)),
  candles: true,
  create: candleHandle,
};
