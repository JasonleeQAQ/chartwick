import type { LazyView } from '../chart/profile/lazy';
import { MAIN } from '../chart/panes';
import type { IndicatorInstance, IndicatorScale } from '../chart/state';
import type { Unsub } from '../core/events';
import type { IndicatorRunRequest, IndicatorRunResult, IndicatorSubMsg, ScriptError, WSIndicatorErrorMsg, WSIndicatorUpdateMsg } from '../net/types';
import type { NativeView } from './native/registry';
import type { IndicatorView } from './render';

export interface IndicatorApi {
  /** An update only when the request has a `rev` */
  run(req: IndicatorRunRequest, signal?: AbortSignal): Promise<IndicatorRunResult | WSIndicatorUpdateMsg>;
  subscribe(chart: string, list: IndicatorSubMsg[]): void;
  onUpdate(fn: (m: WSIndicatorUpdateMsg) => void): Unsub;
  onError(fn: (m: WSIndicatorErrorMsg) => void): Unsub;
  /** The connection is back after a break */
  onResumed(fn: () => void): Unsub;
}

/** One indicator of a chart, with its values and what stands on the chart for it */
export interface Entry {
  inst: IndicatorInstance;
  name: string;
  /** Unsaved source instead of a catalogue id */
  source?: string;
  /** As the server sent it, and as the user wants it to look */
  raw?: IndicatorRunResult;
  result?: IndicatorRunResult;
  /** Visible times it was worked out for, of scripts that ask for them */
  range?: { from: number; to: number };
  view?: IndicatorView;
  /** Instead of a result and a view: it computes and draws itself */
  native?: LazyView<NativeView>;
  pane: string;
  loading: boolean;
  error?: string;
  /** The same with its place in the source and among the bars, where the server says so */
  failure?: ScriptError;
  /** Nobody answered, which says nothing of the script */
  lost?: boolean;
  abort?: AbortController;
  row: { refresh(): void; remove: Unsub };
}

/** The scale a script asks for on the bars; one that names the other side gets the second scale. */
export function declaredScale(pane: string, r: IndicatorRunResult | undefined, side: 'left' | 'right'): IndicatorScale {
  if (pane !== MAIN || r?.pane !== 'overlay' || r.scale === undefined || r.scale === side) return 'pane';
  return r.scale === 'none' ? 'none' : 'second';
}

/** Fields of an indicator that change its values */
export const RUN_FIELDS = ['inputs', 'strategy', 'calcTf', 'waitClose', 'sources'] as const;

/** What the chart objects are made from; while it stays, new values go into the present ones. */
export const shapeOf = (r: IndicatorRunResult): unknown[] => [
  r.pane,
  r.explicitOrder,
  r.aboveChart,
  r.scale,
  r.plots.map((p) => [p.index, p.style, p.color, p.width, p.hidden, p.forceOverlay, p.histbase, p.order]),
  r.candles?.map((c) => [c.index, c.style, c.color, c.wickColor, c.borderColor, c.hidden, c.forceOverlay, c.order, c.format, c.precision]),
];
