import { t } from '../../core/i18n';
import '../../indicators/figure-messages';
import { figureOf, type FigurePeriod } from '../../indicators/figures';
import { FINANCIALS } from '../../indicators/option-names';
import type { Plot } from './block';

/** Figures of the reports as lines on the chart, for the menu on them */
export const plotsOf = (period: FigurePeriod, ...ids: string[]): Plot[] =>
  ids.flatMap((id) => {
    const f = figureOf(id);
    return f ? [{ id: FINANCIALS, name: t(`fin.${id}`), inputs: { Item: f.option, Period: period } }] : [];
  });
