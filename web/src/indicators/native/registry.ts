import type { ChartController } from '../../chart/controller';
import type { ChartView } from '../../chart/profile/lazy';
import type { ViewHost } from '../../chart/profile/view';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import type { IndicatorInfo } from '../../net/types';
import type { SettingsTab } from '../../ui/dialog';
import type { Values } from '../../ui/options';

/** Catalogue ids of indicators that are computed in the browser. The server never sees them. */
export const NATIVE = 'native:';
export const isNative = (id: string | undefined): boolean => id?.startsWith(NATIVE) ?? false;

export interface NativeHost extends ViewHost {
  /** Changes options as one undoable step */
  change(patch: Values): void;
}

export type NativeView = ChartView;

export interface NativeDef {
  id: string;
  /** i18n key */
  name: string;
  /** Further words the search finds it by */
  alias: string;
  defaults: Values;
  tabs: SettingsTab[];
  /** Options that depend on where it is added, stored with the instance */
  initial?(c: ChartController): Values;
  /** Short form of the main options, for the legend */
  detail(v: Values): string;
  /** Fetches the code that draws it, when the first one comes onto a chart */
  load(): Promise<(c: ChartController, host: NativeHost) => NativeView>;
}

const defs = new Map<string, NativeDef>();

export function registerNative(...list: NativeDef[]): void {
  for (const d of list) defs.set(d.id, d);
}

export const nativeDef = (id: string): NativeDef | undefined => defs.get(id);

/** Values in use: the defaults with what the user changed on top. */
export const nativeValues = (id: string, inputs: Record<string, unknown> | undefined): Values => ({
  ...defs.get(id)?.defaults,
  ...inputs,
});

/** Only what differs from the defaults is stored. */
export function changedValues(id: string, v: Values): Record<string, unknown> | undefined {
  const d = defs.get(id)?.defaults ?? {};
  const out = Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== undefined && !deepEqual(x, d[k])));
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Entries for the list of indicators, in the current language. */
export const nativeInfos = (): IndicatorInfo[] =>
  Array.from(defs.values()).map((d) => ({
    id: d.id,
    name: t(d.name),
    short: t(d.name),
    category: 'Volume',
    kind: 'native',
    alias: d.alias,
    pane: 'overlay',
    inputs: [],
  }));
