import type { ChartController } from '../../../chart/controller';
import { commands } from '../../../core/commands';
import { t } from '../../../core/i18n';
import type { TileObject } from '../../../net/types';
import type { Rgba } from '../../../ui/color';
import { menuTarget } from '../../../ui/contextmenu';
import { h, setText } from '../../../ui/dom';
import { icon } from '../../../ui/icons';
import { openMenu } from '../../../ui/menu';
import type { Sort } from '../model';
import { ChartTile } from './chart';
import type { TileHandle } from './handle';
import { keepColumns, keptColumns } from './kept';
import type { TileStyle } from './model';
import { TableTile } from './table';
import './tiles.css';

interface Tile {
  kind: string;
  el: HTMLElement;
  title: HTMLElement;
  words: HTMLElement;
  columns: HTMLElement;
  reset: HTMLElement;
  shown: TileHandle;
}

/** The tiles of one script beside each other, in the order it declares them in. */
export class TilesView {
  readonly el = h('div', { class: 'tiles' });
  private tiles: Tile[] = [];
  private readonly sorts = new Map<number, Sort | null>();

  constructor(
    private readonly c: ChartController,
    /** The indicator on the chart, and what it is: the columns are remembered for every chart */
    private readonly script: { key: string; id: string; title: string },
  ) {}

  get marked(): boolean {
    return this.tiles.some((x) => x.shown.marked);
  }
  get handles(): TileHandle[] {
    return this.tiles.map((x) => x.shown);
  }

  update(list: readonly TileObject[], panel: Rgba): void {
    const style: TileStyle = { decimals: this.c.decimals(), time: this.c.timeStyle() };
    const kinds = list.map((o) => `${o.table ? 'table' : 'chart'} ${o.title}`);
    if (kinds.join('\n') !== this.tiles.map((x) => x.kind).join('\n')) {
      const was = this.tiles;
      this.tiles = list.map((o, i) => (was[i]?.kind === kinds[i] ? was[i] : this.make(o, i, kinds[i])));
      was.forEach((x) => !this.tiles.includes(x) && x.shown.destroy());
      this.el.replaceChildren(...this.tiles.map((x) => x.el));
    }
    list.forEach((o, i) => {
      const x = this.tiles[i];
      setText(x.title, o.title);
      setText(x.words, o.description ?? '');
      x.shown.update(o, style, panel);
      this.tools(x);
    });
  }

  destroy(): void {
    this.tiles.forEach((x) => x.shown.destroy());
    this.tiles = [];
  }

  private make(o: TileObject, at: number, kind: string): Tile {
    const place = `${this.script.id}|${o.title}`;
    const tile: Partial<Tile> = { kind };
    const shown: TileHandle = o.table
      ? new TableTile(this.sorts.get(at) ?? null, keptColumns(place), (sort, own) => {
          this.sorts.set(at, sort);
          keepColumns(place, own);
        })
      : new ChartTile(o, () => this.tools(tile as Tile));
    const button = (id: string, icn: string, tip: string, run: (el: HTMLElement) => void): HTMLElement => {
      const el: HTMLElement = h('button', { type: 'button', class: 'icon-btn sm', hidden: true, tip: t(tip), data: { act: id }, on: { click: () => run(el) } }, icon(icn));
      return el;
    };
    Object.assign(tile, {
      shown,
      title: h('h3', { class: 'tile-title' }),
      words: h('span', { class: 'tile-words' }),
      columns: button('columns', 'cols', 'output.tiles.columns', (el) => this.chooseColumns(el, shown)),
      reset: button('reset', 'maximize', 'output.tiles.reset', () => shown.reset?.()),
    });
    const { title, words, columns, reset } = tile as Tile;
    tile.el = h('section', { class: 'tile', data: { tile: String(at), kind: shown.kind } }, h('header', { class: 'tile-head' }, title, words, h('span', { class: 'spacer' }), columns, reset), shown.el);
    menuTarget(tile.el, (p) => ({
      target: 'script.tile',
      chart: this.c,
      ids: [this.script.key],
      title: o.title,
      data: { shown, ...(shown instanceof TableTile ? shown.cellAt(p.el) : { col: null, text: '', el: shown.el }) },
    }));
    return tile as Tile;
  }

  private tools(x: Tile): void {
    x.columns.hidden = (x.shown.columns?.().length ?? 0) < 2;
    x.reset.hidden = !x.shown.zoomed;
  }

  private chooseColumns(el: HTMLElement, shown: TileHandle): void {
    openMenu(
      el,
      (shown.columns?.() ?? []).map(({ col, title }) => ({
        label: title || String(col + 1),
        toggle: true,
        keepOpen: true,
        now: () => shown.columns?.()[col]?.shown,
        checked: shown.columns?.()[col]?.shown,
        run: () => commands.run('output.tile.column', { shown: [shown], col }),
      })),
      { align: 'end', sheet: true, title: t('output.tiles.columns') },
    );
  }
}
