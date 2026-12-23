import { t } from '../../core/i18n';
import type { StrategyNote } from './types';

/** Things that make a result worth less than it looks */
const WARN = new Set(['magnifier_none', 'magnifier_part', 'bars_cut', 'memory_cut', 'rejected', 'margin_calls', 'ruined', 'no_rate', 'few_trades', 'runs_cut']);
export const isWarning = (n: StrategyNote): boolean => WARN.has(n.code);

/** Scripts count minutes without a unit: "10" and "240" are 10m and 4h here. */
export const intervalText = (tf: string): string => {
  const n = Number(tf);
  if (!/^\d+$/.test(tf)) return tf.endsWith('S') ? tf.toLowerCase() : tf;
  return n % 60 === 0 ? `${n / 60}h` : `${n}m`;
};

export function noteText(n: StrategyNote): string {
  const vars = Object.fromEntries(Object.entries(n.vars ?? {}).map(([k, v]) => [k, typeof v === 'number' ? v.toLocaleString('en-US') : k === 'tf' ? intervalText(String(v)) : v]));
  return t(`strategy.note.${n.code}`, vars);
}
