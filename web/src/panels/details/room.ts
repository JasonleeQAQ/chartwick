import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { quotes } from '../../net/market';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { Kinds } from './api';
import { blockTitle, itemMenu, type Block, type BlockMenu, type Ctx, type Drawn, type Item } from './block';
import { book } from './book';
import { showPrice } from './price';
import { detailSettings, type BlockId } from './settings';

export interface Place {
  symbol(): string;
  width(): number;
  /** The block is alone and shows all it has. */
  large?: boolean;
  /** The block shown before or after one */
  beside?(id: Block['id'], by: -1 | 1): BlockId | undefined;
}

/** One block on screen. */
export class Room {
  readonly el: HTMLElement;
  /** What of the book it has looked at */
  readonly kinds = new Set<keyof Kinds>();
  /** The same questions, to be put again */
  private readonly asked = new Map<string, () => unknown>();
  tick: Drawn['tick'];
  private items: Array<() => Item> = [];

  constructor(
    readonly block: Block,
    private readonly at: Place,
  ) {
    this.el = h('section', { class: 'dt-block', data: { block: block.id } });
    menuTarget(this.el, () => ({ target: 'details.block', title: this.title, data: this.menu() }));
  }

  private get title(): string {
    return this.block.id === 'price' ? this.at.symbol() : blockTitle(this.block.id);
  }

  private menu(): Omit<BlockMenu, 'item'> {
    return { symbol: this.at.symbol(), block: this.block.id, large: this.at.large, above: this.at.beside?.(this.block.id, -1), below: this.at.beside?.(this.block.id, 1), all: () => this.items.map((f) => f()).filter((it) => it.value !== '') };
  }

  openMenu(from: HTMLElement): void {
    const r = from.getBoundingClientRect();
    contextMenus.open({ target: 'details.block', title: this.title, data: this.menu(), x: r.left, y: r.bottom, origin: 'mouse' });
  }

  private context(): Ctx {
    const symbol = this.at.symbol();
    const look: Ctx['get'] = (kind, arg) => {
      this.kinds.add(kind);
      this.asked.set(`${kind} ${arg ?? ''}`, () => book.get(kind, symbol, arg));
      return book.get(kind, symbol, arg);
    };
    const info = look('info') ?? null;
    return {
      symbol,
      info,
      width: this.at.width(),
      large: this.at.large === true,
      quote: () => quotes.get(symbol),
      get: look,
      price: (v) => showPrice(v, info?.decimals),
      item: (el, of) => {
        this.items.push(of);
        itemMenu(el, () => this.menu(), of);
        return el;
      },
    };
  }

  private head(): HTMLElement {
    const { id } = this.block;
    const enlarge = (): void => void commands.run('details.enlarge', { symbol: this.at.symbol(), block: id });
    const more: HTMLElement = h('button', { type: 'button', class: 'icon-btn sm dt-menu', tip: t('det.menu'), 'aria-haspopup': 'menu', on: { click: () => this.openMenu(more) } }, icon('ellipsis'));
    return h(
      'div',
      { class: 'dt-head', on: id === 'price' ? {} : { dblclick: (ev) => !(ev.target as Element).closest('button') && enlarge() } },
      id !== 'price' && h('h3', { class: 'dt-title' }, blockTitle(id)),
      h('span', { class: 'spacer' }),
      id !== 'price' && h('button', { type: 'button', class: 'icon-btn sm dt-large-btn', tip: t('det.enlarge'), 'aria-haspopup': 'dialog', on: { click: enlarge } }, icon('maximize')),
      more,
    );
  }

  /** Has the book ask again for what has grown old; what is new then draws the block. */
  renew(): void {
    for (const ask of this.asked.values()) ask();
  }

  /** Draws it anew; false when there is nothing of the kind for the symbol. */
  draw(): boolean {
    const { block, el } = this;
    this.items = [];
    this.kinds.clear();
    this.asked.clear();
    this.tick = undefined;
    const off = !this.at.large && block.id !== 'price' && detailSettings.get().hidden.includes(block.id);
    const got = off ? null : block.draw(this.context());
    el.hidden = got === null;
    if (got === null) {
      el.replaceChildren();
      return false;
    }
    const text = got === 'wait' ? t('det.wait') : got === 'failed' ? t('det.failed') : null;
    const drawn = typeof got === 'string' ? null : got;
    this.tick = drawn?.tick;
    el.replaceChildren(
      ...(this.at.large ? [] : [this.head()]),
      h('div', { class: 'dt-body' }, text === null ? (drawn?.body ?? null) : h('div', { class: 'dt-wait' }, text)),
      ...(drawn?.source ? [h('div', { class: 'dt-source' }, [drawn.source, drawn.date].filter(Boolean).join(' · '))] : []),
    );
    return true;
  }
}
