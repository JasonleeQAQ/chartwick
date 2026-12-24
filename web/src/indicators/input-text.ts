import type { IndicatorInstance } from '../chart/state';
import type { InputSpec } from '../net/types';
import { settingNames } from './option-names';
import { optionName } from './variants';
import { isPoint } from './sources';

/** As many numbers as tell one from another; a script may have dozens. */
const MOST = 5;

/**
 * "20 2": the numbers an indicator is known by, which are those of its first group, and of all others what the user changed.
 * `feeds`: what to call the indicator an input takes its values from.
 */
export function inputText(inst: IndicatorInstance, specs: readonly InputSpec[], feeds: (key: string) => string | undefined): string {
  if (settingNames.has(inst.id)) return '';
  const lead = specs.find((s) => !s.quiet)?.group ?? '';
  const out = specs.flatMap((s): string[] => {
    if (s.quiet || s.inactive || s.kind === 'color' || s.kind === 'bool' || s.type === 'text_area' || isPoint(s)) return [];
    const from = inst.sources?.[s.id];
    if (from) return [feeds(from.key) ?? ''];
    // Not `s.value`: that is what the last run took, which is over once this changes.
    const value = inst.inputs?.[s.id] ?? inst.inputs?.[s.title] ?? s.default ?? '';
    const changed = String(value) !== String(s.default);
    const number = s.kind === 'int' || s.kind === 'float';
    // An offset of 0 says nothing.
    if (!changed && (!number || (s.group ?? '') !== lead || value === 0)) return [];
    return [optionName(inst.id, String(value))];
  });
  const said = out.filter(Boolean);
  return [...said.slice(0, MOST), said.length > MOST ? '…' : '', inst.calcTf && inst.calcTf !== 'chart' ? inst.calcTf : ''].filter(Boolean).join(' ');
}
