import type { Distance } from './exits';
import { prefs } from '../../core/store';
import { isLow, isPhone } from '../../ui/dom';
import type { QtyUnit, ExitUnit } from './math';
import { DEFAULT_QTY } from './math';
import type { AssetClass, OrderRequest } from './types';

/** How a profit is written on the lines and in the table. */
export type PnlUnit = 'money' | 'ticks' | 'percent';

/** What a new order looks like when it was saved under a name. */
export interface Preset {
  name: string;
  type: OrderRequest['type'];
  qtyUnit: QtyUnit;
  qty: number;
  tif: OrderRequest['tif'] | 'week' | 'month';
  exitUnit: ExitUnit;
  tp?: number;
  sl?: number;
  /** Several of them, or one that trails; an older page takes the first pair and leaves these alone */
  levels?: Distance[];
}

const FLAGS = {
  /** Ask before orders placed with one click */
  confirm: true,
  /** Shift+B and the like */
  hotkeys: false,
  /** Buy and sell buttons on the chart; on a phone they would cover it, so only when asked for */
  buttons: true,
  /** Labels of lines move apart */
  spread: true,
  /** Lines and arrows of positions, orders and fills are off all charts */
  hide: false,
  toast: true,
  sound: false,
  system: false,
} as const;
export type PaperFlag = keyof typeof FLAGS;

const key = (k: string): string => `paper.${k}`;

/** What the user prefers in paper trading; the same on every device. */
export const options = {
  flag: (f: PaperFlag): boolean => prefs.get<boolean>(key(f), FLAGS[f] && !(f === 'buttons' && (isPhone() || isLow()))),
  setFlag: (f: PaperFlag, on: boolean): void => prefs.set(key(f), on),
  onFlag: (f: PaperFlag, fn: () => void): (() => void) => prefs.on(key(f), fn),

  unit: (): PnlUnit => prefs.get<PnlUnit>(key('unit'), 'money'),
  setUnit: (u: PnlUnit): void => prefs.set(key('unit'), u),
  onUnit: (fn: () => void): (() => void) => prefs.on(key('unit'), fn),

  qty: (cls: AssetClass): number => prefs.get<number>(key(`qty.${cls}`), DEFAULT_QTY[cls]),
  setQty: (cls: AssetClass, n: number): void => prefs.set(key(`qty.${cls}`), n),
  onQty: (cls: AssetClass, fn: () => void): (() => void) => prefs.on(key(`qty.${cls}`), fn),

  hidden: (table: string): string[] => prefs.get<string[]>(key(`hidden.${table}`), []),
  setHidden: (table: string, ids: string[]): void => prefs.set(key(`hidden.${table}`), ids),
  onHidden: (table: string, fn: () => void): (() => void) => prefs.on(key(`hidden.${table}`), fn),

  presets: (): Preset[] => prefs.get<Preset[]>(key('presets'), []),
  setPresets: (p: Preset[]): void => prefs.set(key('presets'), p),
};
