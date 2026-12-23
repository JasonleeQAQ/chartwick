import { describe, expect, it } from 'vitest';
import { TRADE_COLUMNS } from './columns';
import { PERFORMANCE, RATIOS, TRADE_FIGURES } from './figures';
import figures from './figures-messages';
import base from './messages';
import panel from './panel-messages';
import { propertySpecs } from './properties';
import properties from './properties-messages';
import { RANGE_IDS } from './range';
import { CONFIG } from './sample.test-data';
import { TRADE_FILTERS } from './trades';
import { ANALYSIS_PARTS } from './view';

const known = new Set([base, figures, panel, properties].flatMap((m) => Object.keys(m.en)));
const missing = (keys: string[]): string[] => keys.filter((k) => !known.has(k));

describe('texts whose keys are put together', () => {
  it('names figures, columns, properties and choices', () => {
    const groups = [...PERFORMANCE, ...TRADE_FIGURES, ...RATIOS];
    expect(missing(groups.flatMap((g) => [g.title, ...g.rows.map((r) => `strategy.fig.${r.key}`)]))).toEqual([]);
    expect(missing(TRADE_COLUMNS.map((c) => `strategy.col.${c.id}`))).toEqual([]);
    expect(missing(TRADE_FILTERS.map((f) => `strategy.filter.${f}`))).toEqual([]);
    expect(missing(ANALYSIS_PARTS.map((p) => `strategy.analysis.${p}`))).toEqual([]);
    expect(missing(RANGE_IDS.map((r) => `strategy.range.${r}`))).toEqual([]);
    const specs = propertySpecs(CONFIG);
    expect(missing(specs.flatMap((s) => ('label' in s && s.label ? [s.label] : [])))).toEqual([]);
    expect(missing(specs.flatMap((s) => (s.kind === 'select' && !('key' in s && s.key === 'currency') ? (Array.isArray(s.choices) ? s.choices : []).map((c) => c.label) : [])))).toEqual([]);
  });
});
