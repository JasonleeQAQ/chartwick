import type { ChartController } from '../chart/controller';
import { commands as defaultCommands, type CommandRegistry } from './commands';
import type { Unsub } from './events';
import { t } from './i18n';

export type MenuTarget =
  | 'chart.empty'
  | 'chart.series'
  | 'chart.priceAxis'
  | 'chart.timeAxis'
  | 'chart.pane'
  /** The "+" at the price scale */
  | 'chart.plus'
  | 'chart.event'
  /** Several marks in one place; `data` gives them */
  | 'chart.marks'
  | 'indicator'
  | 'legend.symbol'
  | 'legend.indicator'
  | 'compare'
  | 'drawing'
  | 'drawings'
  | 'alertLine'
  | 'orderLine'
  /** Fill mark on a bar */
  | 'execution'
  | 'paper.account'
  | 'paper.row'
  | 'paper.header'
  | 'replay.bar'
  | 'positionLine'
  | 'strategy'
  /** The tester while there is no strategy */
  | 'strategy.none'
  /** Arrow of a simulated order on the chart */
  | 'strategy.mark'
  | 'strategy.trade'
  | 'strategy.header'
  | 'strategy.chart'
  | 'strategy.trial'
  | 'watchlist.row'
  /** Several rows chosen together */
  | 'watchlist.rows'
  | 'watchlist.section'
  /** A heading of the groups by type, industry … */
  | 'watchlist.group'
  | 'watchlist.header'
  /** The lists alone, for the symbol of the chart */
  | 'watchlist.pick'
  /** A list in the dialog of all lists */
  | 'watchlist.item'
  /** A row of the hot lists in the bar at the right */
  | 'hot.row'
  /** A value or a whole block of the symbol's details */
  | 'details.block'
  | 'objectTree.item'
  | 'layout.cell'
  | 'layout.group'
  | 'layout.tab'
  | 'layout.item'
  | 'pine.editor'
  | 'pine.script'
  | 'pine.console'
  | 'pine.problem'
  /** A table of a script: over the bars, and in the panel for what scripts write */
  | 'script.table'
  | 'script.output'
  /** A tile of a script there: a table or a chart of its own */
  | 'script.tile'
  /** A script in that panel */
  | 'script.tab'
  | 'alert.item'
  | 'alert.logRow'
  | 'alert.list'
  /** The bell of the alerts: until when they are quiet; one of the times in the settings */
  | 'alert.quiet'
  | 'alert.span'
  /** A saved set of what an alert does */
  | 'alert.preset'
  /** A file on the server from before a restore */
  | 'backup.kept'
  /** A message under the bell */
  | 'notice'
  /** What lies around them */
  | 'notice.list'
  /** A signed-in device */
  | 'session'
  /** The key or the recovery codes of the two-step sign-in */
  | 'twostep'
  /** A note in the list of all */
  | 'note.item'
  /** A picture of the chart in a note */
  | 'note.picture'
  /** A device that gets alerts without an open page */
  | 'push.device'
  | 'panel.tab'
  /** The edge of the panels, and what lies around their buttons */
  | 'panel.area'
  /** The bar with the drawing tools, and the one with the favourite tools */
  | 'draw.bar'
  /** A button of the top or the status bar, and the empty places of one */
  | 'bar.part'
  | 'bar'
  /** A symbol found in the search */
  | 'search.hit'
  /** A stored set of indicators, in the menu of them */
  | 'indicator.template'
  /** Sell and Buy on the chart, and the quantity between them */
  | 'paper.quick'
  /** The columns of the volume */
  | 'volume'
  /** What lies around the rows of the tables of paper trading */
  | 'paper.table'
  /** A line between two charts */
  | 'layout.divider'
  /** A price of the depth ladder, and what lies above its rows */
  | 'depth.row'
  | 'depth.head'
  /** A stock in the screener or the heatmap */
  | 'markets.stock'
  | 'markets.header'
  /** A condition or a filter above the table */
  | 'markets.filter'
  /** A column of the Pine screener */
  | 'scan.header'
  /** Its rows beside the chart, one or several */
  | 'scan.row'
  /** The heading of a sector, and what lies between the tiles */
  | 'markets.heat'
  /** Above the small charts of the screener */
  | 'markets.charts'
  | 'markets.stocks'
  | 'markets.refresh'
  /** A page of the markets where nothing else answers, and its name in the bar */
  | 'markets.page'
  | 'markets.screen'
  /** A screen as a button in the bar */
  | 'markets.pin'
  | 'markets.list'
  | 'markets.group'
  /** An index, a future or a currency of the overview, and the head of its table */
  | 'world.row'
  | 'world.header'
  /** A row, a column and a part of the pictures of the watchlist's table */
  | 'watchTable.row'
  | 'watchTable.header'
  | 'watchTable.share'
  /** A figure about the economy, a company with a date, and the list of them */
  | 'calendar.event'
  | 'calendar.company'
  | 'calendar.list'
  /** A headline, a saved set of filters, one filter, and the list of them */
  | 'news.story'
  | 'news.flow'
  | 'news.filter'
  | 'news.list'
  /** A country, a figure of a country, a step of the colours, the map or the table, and the picture over time */
  | 'economy.country'
  | 'economy.figure'
  | 'economy.step'
  | 'economy.map'
  | 'economy.lines'
  /** The pictures of the yields */
  | 'yields.chart'
  /** An option of the chain, a picture about options, and a leg of the plan on paper */
  | 'options.quote'
  | 'options.chart'
  | 'options.leg'
  /** The picture of the companies' figures; a company, a figure or a line of it */
  | 'graphs.chart'
  | 'graphs.item'
  /** A portfolio, a holding and a transaction of it, and its trade on a chart */
  | 'portfolio.item'
  | 'portfolio.holding'
  | 'portfolio.holdings'
  | 'portfolio.tx'
  | 'portfolio.mark'
  /** The pictures and the tables of returns, and a part of the breakdown */
  | 'portfolio.chart'
  | 'portfolio.share'
  /** A split or a dividend that can be taken over */
  | 'portfolio.offer';

export interface MenuContext {
  target: MenuTarget;
  chart?: ChartController;
  pane?: string;
  /** Exact price at the pointer, rounded to the tick */
  price?: number;
  time?: number;
  ids?: string[];
  data?: unknown;
  /** What the menu is about; heading of the sheet on phones */
  title?: string;
  /** Opened on the object's line in the object tree, not on the chart */
  fromTree?: boolean;
  x: number;
  y: number;
  origin: 'mouse' | 'touch' | 'keyboard';
}

interface ItemLook {
  /** i18n key or text; the command's own title when missing */
  label?: string;
  vars?: Record<string, string | number>;
  icon?: string;
  hint?: string;
  /** Colour of the icon */
  color?: string;
  /** Without it the command says it; `undefined` written down means no tick, whatever the command says. */
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** One of several entries of the same command: its shortcut means none of them. */
  variant?: boolean;
  /** For lists of choices: the menu stays open after a click. */
  keepOpen?: boolean;
  /** Drawn as a switch at the right */
  toggle?: boolean;
}

/** An entry runs a registered command. There is no other way to add behaviour. */
export interface CommandEntry extends ItemLook {
  command: string;
  /** Carries the context, e.g. `{symbol, price}` */
  arg?: unknown;
}

export interface SubmenuEntry extends ItemLook {
  label: string;
  submenu: Array<ContextEntry | 'separator'>;
}

/** A heading over the entries that follow */
export interface HeaderEntry {
  header: string;
  vars?: Record<string, string | number>;
}

/** Colours side by side in one line; the label of each is its tooltip. */
export interface SwatchesEntry {
  swatches: CommandEntry[];
}

export type ContextEntry = CommandEntry | SubmenuEntry | HeaderEntry | SwatchesEntry;

export interface MenuSection {
  /** Sections with the same id, from any provider, become one. */
  id: string;
  order: number;
  items: Array<ContextEntry | null | false | undefined>;
}

export type MenuProvider = (ctx: MenuContext) => MenuSection[];

/** What a renderer gets: only entries that work, with final texts. */
export interface ResolvedItem {
  id: string;
  label: string;
  icon?: string;
  keys?: string;
  hint?: string;
  color?: string;
  checked?: boolean;
  disabled: boolean;
  danger: boolean;
  keepOpen?: boolean;
  toggle?: boolean;
  /** Whether it is checked at this moment, for menus that stay open */
  now?(): boolean | undefined;
  submenu?: ResolvedMenu;
  /** A promise when it takes its time */
  run(): unknown;
}

export type ResolvedMenu = Array<ResolvedItem | 'separator' | { header: string } | { swatches: ResolvedItem[] }>;

export type MenuRenderer = (ctx: MenuContext, items: ResolvedMenu) => void;

/** Something that can be clicked, or a submenu */
export const isItem = (x: ResolvedMenu[number]): x is ResolvedItem => typeof x === 'object' && 'run' in x;

export class ContextMenus {
  private providers: Array<{ targets: MenuTarget[]; fn: MenuProvider; order: number }> = [];
  private renderer: MenuRenderer | null = null;
  private readonly shapes = new Map<MenuTarget, (list: MenuSection[]) => MenuSection[]>();

  constructor(private readonly registry: CommandRegistry = defaultCommands) {}

  /** `order` decides whose items come first inside a shared section. */
  register(
    target: MenuTarget | MenuTarget[],
    provider: MenuProvider,
    opts: { order?: number } = {},
  ): Unsub {
    const entry = {
      targets: Array.isArray(target) ? target : [target],
      fn: provider,
      order: opts.order ?? 0,
    };
    this.providers.push(entry);
    this.providers.sort((a, b) => a.order - b.order);
    return () => {
      this.providers = this.providers.filter((p) => p !== entry);
    };
  }

  /** What the features offer for a target is put in order by `fn`, for menus that would be too long. */
  shape(target: MenuTarget, fn: (list: MenuSection[]) => MenuSection[]): Unsub {
    this.shapes.set(target, fn);
    return () => void this.shapes.delete(target);
  }

  setRenderer(fn: MenuRenderer | null): void {
    this.renderer = fn;
  }

  /** Merged sections with separators between them; nothing in the result is a dead entry. */
  build(ctx: MenuContext): ResolvedMenu {
    const out: ResolvedMenu = [];
    for (const s of this.sections(ctx)) {
      const items = this.resolve(s.items);
      if (items.length === 0) continue;
      if (out.length > 0) out.push('separator');
      out.push(...items);
    }
    return out;
  }

  /** What the providers of a target offer, merged by id and in order. */
  sections(ctx: MenuContext): MenuSection[] {
    const sections = new Map<string, MenuSection>();
    for (const p of this.providers) {
      if (!p.targets.includes(ctx.target)) continue;
      let list: MenuSection[];
      try {
        list = p.fn(ctx);
      } catch (err) {
        // One broken feature must not take the whole menu away.
        console.error(`menu provider for "${ctx.target}" failed`, err);
        continue;
      }
      for (const s of list) {
        const known = sections.get(s.id);
        if (known) known.items = [...known.items, ...s.items];
        else sections.set(s.id, { ...s });
      }
    }
    const all = Array.from(sections.values()).sort((a, b) => a.order - b.order);
    return this.shapes.get(ctx.target)?.(all) ?? all;
  }

  /** Set while providers are still being loaded: a menu asked for by then opens once it has all its entries. */
  more: Promise<unknown> | null = null;
  private asked: MenuContext | null = null;

  /** Shows the menu; false when there is nothing to show. */
  open(ctx: MenuContext): boolean {
    if (this.more) {
      if (!this.asked) void this.more.then(() => this.asked && this.open(this.asked)).finally(() => (this.asked = null));
      this.asked = ctx;
      return true;
    }
    const items = this.build(ctx);
    if (items.length === 0 || !this.renderer) return false;
    this.renderer(ctx, items);
    return true;
  }

  private resolve(items: Array<ContextEntry | 'separator' | null | false | undefined>): ResolvedMenu {
    const out: ResolvedMenu = [];
    /** A heading waits for something to stand over. */
    let header: { header: string } | null = null;
    for (const it of items) {
      if (!it) continue;
      if (it === 'separator') {
        if (out.length > 0 && out.at(-1) !== 'separator') out.push(it);
        header = null;
        continue;
      }
      if ('header' in it) {
        header = { header: t(it.header, it.vars) };
        continue;
      }
      if ('swatches' in it) {
        const swatches = it.swatches.map((x) => this.resolveCommand(x)).filter((x) => x !== null);
        if (swatches.length === 0) continue;
        if (header) out.push(header);
        header = null;
        out.push({ swatches });
        continue;
      }
      const r = 'submenu' in it ? this.resolveSub(it) : this.resolveCommand(it);
      if (!r) continue;
      if (header) out.push(header);
      header = null;
      out.push(r);
    }
    while (out.at(-1) === 'separator') out.pop();
    return out;
  }

  private resolveSub(it: SubmenuEntry): ResolvedItem | null {
    const submenu = this.resolve(it.submenu);
    // One where nothing can be chosen is as dead as an empty one.
    if (!submenu.some((x) => (isItem(x) ? !x.disabled : typeof x === 'object' && 'swatches' in x))) return null;
    return {
      id: it.label,
      label: t(it.label, it.vars),
      icon: it.icon,
      hint: it.hint,
      color: it.color,
      checked: it.checked,
      disabled: it.disabled ?? false,
      danger: it.danger ?? false,
      submenu,
      run: () => undefined,
    };
  }

  private resolveCommand(it: CommandEntry): ResolvedItem | null {
    const c = this.registry.get(it.command);
    if (!c) return null;
    const checked = (): boolean | undefined => ('checked' in it ? it.checked : c.checked?.(it.arg));
    try {
      return {
        id: it.command,
        label: t(it.label ?? c.title, it.vars),
        icon: it.icon ?? c.icon,
        keys: it.variant || c.keysFor?.(it.arg) === false ? undefined : c.keys?.[0],
        hint: it.hint,
        color: it.color,
        checked: checked(),
        disabled: it.disabled ?? !this.registry.enabled(it.command, it.arg),
        danger: it.danger ?? false,
        ...(it.keepOpen || it.toggle ? { keepOpen: true, toggle: it.toggle, now: checked } : {}),
        run: () => this.registry.start(it.command, it.arg),
      };
    } catch (err) {
      // One broken entry must not take the whole menu away.
      console.error(`menu entry "${it.command}" failed`, err);
      return null;
    }
  }
}

export const contextMenus = new ContextMenus();
