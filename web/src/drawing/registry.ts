import type { LineStyleName, OptionSpec, Values } from '../ui/options';
import { deepDiff, deepMerge } from '../core/equal';
import { Emitter } from '../core/events';
import { usable } from '../chart/vet';
import type { GeoCtx } from './context';
import type { Pt } from './geometry';
import type { Anchor, Drawing } from './model';
import type { Shape, Stroke } from './shapes';

export const GROUPS = ['lines', 'fib', 'patterns', 'forecast', 'shapes', 'text', 'icons'] as const;
export type ToolGroupId = (typeof GROUPS)[number];

export interface Handle extends Pt {
  id: string;
  cursor?: string;
  /** Square ones move one side only */
  square?: boolean;
}

export interface ToolDef {
  id: string;
  /** i18n key */
  title: string;
  icon: string;
  group: ToolGroupId;
  /** Heading inside the group's flyout */
  section: string;
  keys?: string[];
  /** Clicks needed. 'path' ends on a double click or Enter, 'freehand' on release. */
  points: number | 'path' | 'freehand';
  defaults: Values;
  props: OptionSpec[];
  /** 'body': the text is the tool, 'label': it may carry one */
  text?: 'body' | 'label';
  /** Made only by changing another drawing, so no menu offers it */
  hidden?: boolean;
  /** Fixed to the screen: anchors are fractions of the pane */
  screen?: boolean;
  /** Anchors keep their place between two bars */
  exact?: boolean;
  /** Its anchor can be set again with a click */
  reanchor?: boolean;
  /** About the bars and their prices: not for the panes of indicators */
  mainOnly?: boolean;
  /** Also drawn in the other panes (upright lines) */
  allPanes?: boolean;
  /**
   * Nothing of it lies outside the box around its anchors plus this many pixels, so it can be skipped off screen.
   * 'own': plus the size of that box; `sides`: to the left and right only, any height.
   */
  reach?(d: Drawing): Reach | null;
  /** Shift while placing or dragging point i */
  constrain?(pts: Anchor[], i: number, ctx: GeoCtx, shift: boolean): Anchor[];
  /** Completes the anchors after the last click (a position gets its target and stop). */
  complete?(pts: Anchor[], ctx: GeoCtx): Anchor[];
  /** Data a drawing takes along when it is made (copied bars) */
  capture?(d: Drawing, ctx: GeoCtx): Record<string, unknown> | undefined;
  geometry(d: Drawing, ctx: GeoCtx): Shape[];
  /** Grips other than one per anchor */
  handles?(d: Drawing, ctx: GeoCtx): Handle[];
  /** What changes when such a grip is dragged */
  moveHandle?(d: Drawing, handle: string, to: Pt, ctx: GeoCtx, shift: boolean): Partial<Drawing>;
  /** After it was moved as a whole: puts right what only stands on certain days or prices. */
  settle?(d: Drawing, ctx: GeoCtx, upright: boolean): Drawing;
  /** Its anchors say nothing on the price axis; what counts is in `axisPrices`. */
  quietAxis?: boolean;
  /** Prices to mark on the price axis */
  axisPrices?(d: Drawing, ctx?: GeoCtx): Array<{ price: number; color: string }>;
  /** Its prices by name (i18n key), each for an alert of its own and to be copied */
  levels?(d: Drawing, ctx: GeoCtx): Array<{ name: string; price: number }>;
  axisTimes?(d: Drawing): Array<{ time: number; color: string }>;
  stats?(d: Drawing, ctx: GeoCtx): string[];
  /** What it says of the place the pointer is at, over everything else */
  readout?(d: Drawing, ctx: GeoCtx, at: Pt): Shape[];
  /** Settings that belong to this one drawing and to no template: legs, a typed volatility */
  inputs?(d: Drawing, ctx: GeoCtx): ToolInputs;
  /** Own menu entries: commands about this drawing, or about the part of it that was clicked */
  menu?(d: Drawing, part?: string): ToolAction[];
  /** What of it besides its points is a price or a number of shares, when f shares were made of one */
  divide?(d: Drawing, f: number): Partial<Drawing>;
  /** Text in a part of the drawing (a table's cell) that is edited where it stands */
  editPart?(d: Drawing, part: string | undefined): PartText | null;
  /** Asks for what the tool needs before it can start; false when that was refused */
  prepare?(): Promise<boolean>;
  /** Another way to begin a drawing of this tool: its drawings are stored as such, and versions that do not know this one show them */
  makes?: string;
  /** What a drawing is called by what it holds: 'Long put 480' */
  called?(d: Drawing): string;
}

export interface PartText {
  part: string;
  value: string;
  /** What the menu calls editing it (i18n key) */
  label?: string;
  apply(d: Drawing, value: string): Partial<Drawing>;
  /** Parts that Tab and Shift+Tab go to */
  next: string | null;
  previous: string | null;
}

export interface ToolInputs {
  specs: OptionSpec[];
  values: Values;
  /** They stand among the settings of its text */
  tab?: 'text';
  /** A line under them */
  note?: string;
  /** What changes when the first values have become the second */
  apply(d: Drawing, was: Values, now: Values, ctx: GeoCtx): Partial<Drawing>;
}

export type Reach = number | 'own' | { sides: number };

export interface ToolAction {
  id: string;
  /** i18n key */
  label: string;
  icon?: string;
  checked?: boolean;
  submenu?: ToolAction[];
  /** The changed drawing, or null when nothing changes */
  apply?(d: Drawing, ctx: GeoCtx): Partial<Drawing> | null;
}

const tools = new Map<string, ToolDef>();

export function defineTools(...defs: ToolDef[]): void {
  for (const d of defs) {
    if (tools.has(d.id)) throw new Error(`tool "${d.id}" is defined twice`);
    tools.set(d.id, d);
  }
}

// --- Tools whose code comes when they are used -------------------------------------

export type LightTool = Omit<ToolDef, 'geometry'>;
export const toolEvents = new Emitter<{ loaded: void }>();
const late = new Map<string, () => Promise<void>>();

/** Tools with a name and a look; `load` brings what draws them, by their ids. */
export function defineLate(load: () => Promise<Record<string, Partial<ToolDef>>>, ...light: LightTool[]): void {
  let going: Promise<void> | null = null;
  let parts: Record<string, Partial<ToolDef>> | null = null;
  const defs = light.map((d): ToolDef => ({ ...d, geometry: () => [], prepare: () => fetch().then(() => parts?.[d.id]?.prepare?.() ?? true) }));
  const fetch = (): Promise<void> =>
    (going ??= load().then(
      (got) => {
        parts = got;
        for (const d of defs) {
          late.delete(d.id);
          delete d.prepare;
          Object.assign(d, got[d.id]);
        }
        toolEvents.emit('loaded', undefined);
      },
      (err: unknown) => {
        // Asked again the next time it is needed.
        going = null;
        throw err;
      },
    ));
  defineTools(...defs);
  for (const d of defs) late.set(d.id, fetch);
}

/** Brings the code of these tools; null when it is all there. */
export function toolsReady(ids: Iterable<string>): Promise<unknown> | null {
  const asked = new Set(Array.from(ids, (id) => late.get(id)).filter((f) => f !== undefined));
  return asked.size > 0 ? Promise.all(Array.from(asked, (f) => f())) : null;
}

export const tool = (id: string): ToolDef | undefined => tools.get(id);
export const allTools = (): ToolDef[] => Array.from(tools.values());
export const toolsOf = (group: ToolGroupId): ToolDef[] => allTools().filter((d) => d.group === group && !d.hidden);

// --- Styles ----------------------------------------------------------------------

const styles = new WeakMap<object, Values>();

/** The complete style: the tool's defaults with the drawing's own values on top. */
export function styleOf<T extends object = Style>(d: Drawing): T {
  let s = styles.get(d.style);
  if (!s) {
    const def = tools.get(d.tool);
    s = def ? deepMerge(def.defaults, usable(def.props, def.defaults, d.style)) : d.style;
    styles.set(d.style, s);
  }
  return s as T;
}

/** What has to be stored of a complete style. */
export const styleDiff = (toolId: string, full: Values): Values =>
  (deepDiff(tools.get(toolId)?.defaults ?? {}, full) as Values | undefined) ?? {};

/** Keys every tool uses for the same thing, so that the quick toolbar and multi-edit work for all. */
export interface Style {
  color: string;
  width: number;
  dash: LineStyleName;
  fill: boolean;
  fillColor: string;
  textColor: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  alignH: 'left' | 'center' | 'right';
  alignV: 'top' | 'middle' | 'bottom';
  extendL: boolean;
  extendR: boolean;
}

export const strokeOf = (s: Pick<Style, 'color' | 'width' | 'dash'>): Stroke => ({ color: s.color, width: s.width, dash: s.dash });
