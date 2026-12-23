import { lineBreak as transform, type LineBreakOptions } from '../transforms/line-break';
import { optionsOf, projectionSpec } from './box-options';
import { candleHandle } from './candles';
import type { ChartTypeDef } from './registry';

export const lineBreak: ChartTypeDef = {
  id: 'linebreak',
  title: 'type.linebreak',
  icon: 'type-linebreak',
  group: 4,
  defaults: { lines: 3, projection: true } satisfies LineBreakOptions,
  options: [{ kind: 'int', key: 'lines', label: 'type.opt.lines', min: 1, max: 100 }, projectionSpec],
  transform: (o) => transform(optionsOf<LineBreakOptions>(o)),
  candles: true,
  create: candleHandle,
};
