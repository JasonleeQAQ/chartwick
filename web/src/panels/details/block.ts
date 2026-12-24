import type { ContextEntry, MenuContext } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import type { QuoteItem, SymbolInfo } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h, type Child } from '../../ui/dom';
import type { Kinds } from './api';
import type { BlockId } from './settings';
import type { Table } from './tables';

/** An indicator of the library with inputs of its own, and what it draws. */
export interface Plot {
  id: string;
  name: string;
  inputs?: Record<string, string>;
}

/** One value on screen, for the menu on it and for copying the block. */
export interface Item {
  label: string;
  value: string;
  /** Lets an alert be set there */
  price?: number;
  /** The chart can go there */
  date?: string;
  tf?: string;
  /** A page of the web */
  url?: string;
  /** Scripts that draw it on the chart */
  plots?: Plot[];
  /** What of its reports a company can be compared by, where there is nothing to draw */
  compare?: Plot[];
  /** The column of the screener that has it, where no script draws it */
  column?: string;
  /** The report it is from */
  filing?: { form: string; filed: string; url: string };
  /** The table it stands in */
  table?: Table;
  /** More that can be done with it, on top of the menu */
  first?: ContextEntry[];
}

/** `data` of a menu context of the target `details.block`. */
export interface BlockMenu {
  symbol: string;
  block: BlockId | 'price';
  /** In the large view of the block */
  large?: boolean;
  /** The blocks shown before and after it */
  above?: BlockId;
  below?: BlockId;
  item?: Item;
  all(): Item[];
}

export interface Drawn {
  body: Child;
  source?: string;
  /** What the figures are of: a date, or a time */
  date?: string;
  /** Shows the price of now; runs with every quote. */
  tick?(q: QuoteItem | undefined): void;
}

/** What a block draws with. */
export interface Ctx {
  symbol: string;
  info: SymbolInfo | null;
  width: number;
  /** The block is alone and shows all it has. */
  large: boolean;
  quote(): QuoteItem | undefined;
  /** Undefined until it is known, null when the source refused */
  get<K extends keyof Kinds>(kind: K, arg?: string): Kinds[K] | null | undefined;
  price(v: number): string;
  /** Makes an element one of the values of the block. */
  item<E extends Element>(el: E, of: () => Item): E;
}

export interface Block {
  id: BlockId | 'price';
  /** 'wait': not known yet; 'failed': the source refused; null: there is nothing of this kind for the symbol */
  draw(c: Ctx): Drawn | 'wait' | 'failed' | null;
}

/** `data` is read when the menu opens: by then other blocks may stand beside this one. */
export const itemMenu = (el: Element, data: () => Omit<BlockMenu, 'item'>, of: () => Item): void => {
  menuTarget(el, (): Omit<MenuContext, 'x' | 'y' | 'origin'> => {
    const item = of();
    return { target: 'details.block', title: `${item.label} ${item.value}`, data: { ...data(), item } satisfies BlockMenu };
  });
};

/** One line: what it is, and the value. */
export function line(c: Ctx, it: Item, tip = ''): HTMLElement {
  return c.item(h('div', { class: 'dt-line', ...(tip ? { tip } : {}) }, h('span', null, it.label), h('b', null, it.value)), () => it);
}

/** Whether the newest of the figures, of `date`, is older than 15 months: a yearly report, and the time to file the next. */
export function isOld(date: string, now = Date.now()): boolean {
  const d = new Date(now);
  return Date.parse(date) < Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 15, d.getUTCDate());
}
/** Says so, above such figures. */
export const oldNote = (date: string | undefined): HTMLElement | false => date !== undefined && isOld(date) && h('div', { class: 'dt-note dt-old' }, t('det.old', { date }));

export const blockTitle = (id: BlockId | 'price'): string => t(`det.${id}`);
/** 3.456 → '+3.46%' */
export const percent = (v: number, digits = 2): string => `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`;
export const signOf = (v: number): string => (v > 0 ? 'up' : v < 0 ? 'down' : '');
