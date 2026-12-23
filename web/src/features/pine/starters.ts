import { t } from '../../core/i18n';

export type Starter = 'indicator' | 'strategy' | 'library';

const text = (title: string): Record<Starter, string> => ({
  indicator: `//@version=6
indicator("${title}", overlay = true)
len = input.int(21, "Length", minval = 1)
src = input.source(close, "Source")
avg = ta.ema(src, len)
plot(avg, "EMA", color = #f0b90b, linewidth = 2)
`,
  strategy: `//@version=6
strategy("${title}", overlay = true, default_qty_type = strategy.percent_of_equity, default_qty_value = 10)
fastLen = input.int(10, "Fast length", minval = 1)
slowLen = input.int(30, "Slow length", minval = 1)
fast = ta.sma(close, fastLen)
slow = ta.sma(close, slowLen)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
plot(fast, "Fast", color = color.aqua)
plot(slow, "Slow", color = color.orange)
`,
  library: `//@version=6
// @description Functions for other scripts.
library("${title.replace(/\W+/g, '')}")

// @function Average of the high and the low over some bars.
// @param length How many bars
// @returns The average
export middle(int length) =>
    (ta.highest(high, length) + ta.lowest(low, length)) / 2

plot(middle(20))
`,
});

export const starter = (kind: Starter): { name: string; source: string } => {
  const name = t(`pine.starter.${kind}`);
  return { name, source: text(kind === 'library' ? 'MyLibrary' : name)[kind] };
};
