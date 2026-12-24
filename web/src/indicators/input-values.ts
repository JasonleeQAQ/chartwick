import type { InputSpec } from '../net/types';
import type { IndicatorManager } from './manager';

/** Input values as they are used now: the script's defaults with the user's on top. */
export function inputValues(m: IndicatorManager, key: string): { specs: InputSpec[]; values: Record<string, unknown> } {
  const specs = m.raw(key)?.inputs ?? [];
  const own = m.get(key)?.inputs;
  return { specs, values: Object.fromEntries(specs.map((s) => [s.id, own?.[s.id] ?? s.value ?? s.default])) };
}
