import { getPath, setPath } from '../core/equal';

export type Values = Record<string, unknown>;

interface Base {
  /** Where the value lives; may be a dotted path ('canvas.grid.color'). */
  key: string;
  /** i18n key or plain text */
  label: string;
  /** Starts a titled group when it differs from the previous option's. */
  group?: string;
  tooltip?: string;
  /** Put on the row of the option before it (a colour next to its checkbox). */
  inline?: boolean;
  /** With `inline`: its label stands before it, not in a tooltip */
  named?: boolean;
  /** Shown only while this holds. */
  when?: (v: Values) => boolean;
  /** Greyed out while this holds. */
  disabled?: (v: Values) => boolean;
}

/** One field of a form. */
export interface FormControl {
  el: HTMLElement;
  set(v: unknown): void;
}

export type LineStyleName = 'solid' | 'dashed' | 'dotted';
export interface SelectChoice {
  value: string | number;
  label: string;
}

/**
 * Describes one option. The same list drives settings dialogs, quick toolbars and
 * templates, so a chart type, indicator or drawing tool never writes form code.
 */
export type OptionSpec =
  | (Base & { kind: 'bool' })
  | (Base & { kind: 'number' | 'int'; min?: number; max?: number; step?: number; unit?: string })
  | (Base & { kind: 'range'; min: number; max: number; step?: number })
  | (Base & { kind: 'text'; placeholder?: string; maxLength?: number })
  | (Base & { kind: 'textarea'; placeholder?: string; rows?: number })
  | (Base & { kind: 'select'; choices: SelectChoice[] | (() => SelectChoice[]) })
  | (Base & { kind: 'color'; opacity?: boolean; allowEmpty?: boolean })
  | (Base & { kind: 'lineWidth'; max?: number })
  | (Base & { kind: 'lineStyle' })
  | (Base & { kind: 'fontSize' })
  | (Base & { kind: 'source'; choices?: string[] })
  | (Base & { kind: 'datetime' })
  | (Base & { kind: 'custom'; make(value: unknown, emit: (v: unknown) => void): FormControl });

export const SOURCES = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'] as const;
export type SourceName = (typeof SOURCES)[number];

export function sourceValue(
  b: { open: number; high: number; low: number; close: number },
  src: string,
): number {
  switch (src) {
    case 'open':
      return b.open;
    case 'high':
      return b.high;
    case 'low':
      return b.low;
    case 'hl2':
      return (b.high + b.low) / 2;
    case 'hlc3':
      return (b.high + b.low + b.close) / 3;
    case 'ohlc4':
      return (b.open + b.high + b.low + b.close) / 4;
    case 'hlcc4':
      return (b.high + b.low + 2 * b.close) / 4;
    default:
      return b.close;
  }
}

/** Only the values these options describe. */
export function pickValues(specs: readonly OptionSpec[], from: Values): Values {
  let out: Values = {};
  for (const s of specs) {
    const v = getPath(from, s.key);
    if (v !== undefined) out = setPath(out, s.key, v);
  }
  return out;
}
