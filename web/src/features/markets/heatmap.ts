import { charts } from '../../chart/host';
import { FONT } from '../../chart/theme';
import { commands } from '../../core/commands';
import { isAbort } from '../../net/api';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { currentTheme, onTheme } from '../../core/theme';
import { workspace } from '../../layout/workspace';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import { askRows, Poll } from './data';
import { numberText, rowCode, sectorName } from './format';
import { createCard } from './heat-card';
import { createLegend, hiddenSteps, seenBy } from './heat-legend';
import { LogoLayer, picture } from './heatmap-picture';
import { market, mt } from './market';
import type { View } from './page';
import { colorOf, css, textOn } from './scale';
import { heat, HEAT_PART_IDS, heatParts, heatQuery, spanOf, type Heat } from './state';
import { waiting, type Status } from './status';
import { fillsSoon } from './technical-view';
import { layoutGroups, within, type Box, type Group, type Tile } from './treemap';
import type { NumberId } from './model';
import type { StockRow } from './types';

const sizeOf = (h: Heat) => (r: StockRow): number => r[h.size] ?? 0;

export function createHeatmap(status: Status): View {
  let set = heat.get();
  let rows: StockRow[] = [];
  let groups: Group<StockRow>[] = [];
  let active = charts.active()?.symbol ?? '';
  let over: Tile<StockRow> | null = null;
  /** The card was opened by a tap: it has a button, so no pointer passing by takes it away. */
  let held = false;
  let asking: AbortController | null = null;
  /** The question that what is drawn answers */
  let answered = '';
  const wait = waiting();

  const canvas = h('canvas', { class: 'heat-canvas', role: 'img', tabIndex: 0 });
  const none = h('div', { class: 'mk-none', hidden: true }, h('p', null, mt('mkt.none')));
  const logos = new LogoLayer();
  const area = h('div', { class: 'heat-area' }, canvas, logos.el, none, wait);
  const card = createCard(area);
  picture.canvas = canvas;
  picture.logos = logos;

  const pills = HEAT_PART_IDS.filter((p) => p !== 'palette' && p !== 'title' && p !== 'value' && p !== 'logo').map((part) => {
    const text = h('span', { class: 'mk-pill-text' });
    const el: HTMLButtonElement = h(
      'button',
      {
        type: 'button',
        class: 'mk-pill',
        'aria-haspopup': 'true',
        data: { pill: part },
        on: {
          click: () =>
            void openMenu(
              el,
              compactItems([...heatParts()[part]].map((value) => commandItem('markets.heat', { arg: { [part]: value }, label: mt(`heat.${part}.${value}`), icon: undefined }))),
              { sheet: true, title: mt(`heat.${part}`) },
            ),
        },
      },
      text,
      icon('chevron-down'),
    );
    return { part, el, text };
  });
  const partItems = (part: 'palette' | 'title' | 'value' | 'logo'): Parameters<typeof compactItems>[0] => [
    { header: `heat.${part}` },
    ...heatParts()[part].map((value) => commandItem('markets.heat', { arg: { [part]: value }, label: `heat.${part}.${value}`, icon: undefined, keepOpen: true, now: () => heat.get()[part] === value })),
  ];
  const tiles: HTMLButtonElement = h(
    'button',
    { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'tiles' }, on: { click: () => void openMenu(tiles, compactItems([...partItems('palette'), ...partItems('title'), ...partItems('value'), ...partItems('logo')]), { sheet: true, title: t('heat.tiles') }) } },
    t('heat.tiles'),
    icon('chevron-down'),
  );
  const back = h('button', { type: 'button', class: 'mk-pill on heat-back', on: { click: () => commands.run('markets.heat', { only: '' }) } }, icon('chevron-left'), h('span'));
  const legend = createLegend();

  const drawBar = (): void => {
    for (const p of pills) setText(p.text, `${mt(`heat.${p.part}`)}: ${mt(`heat.${p.part}.${set[p.part]}`)}`);
    back.hidden = set.only === '';
    setText(back.lastChild as Node, mt('heat.back'));
    legend.draw();
  };

  const draw = perFrame(() => {
    const w = area.clientWidth;
    const tall = area.clientHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx || w === 0 || tall === 0) return;
    const k = Math.max(1, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(tall * k)) {
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(tall * k);
    }
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const look = getComputedStyle(area);
    const [bg, headText, strong] = ['--bg', '--text', '--text-strong'].map((n) => look.getPropertyValue(n).trim());
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, tall);
    const seen = seenBy(set);
    const shown = rows.filter((r) => (!set.only || (r.sector ?? 'other') === set.only) && seen(r));
    groups = layoutGroups(shown, sizeOf(set), set.group === 'sector' || set.only ? (r) => r.sector ?? 'other' : null, { x: 0, y: 0, w, h: tall }, set.layout === 'equal');
    const drawn = groups.reduce((n, g) => n + g.tiles.length, 0);
    none.hidden = drawn > 0 || rows.length === 0;
    canvas.setAttribute('aria-label', mt('heat.label', { n: drawn, size: mt(`heat.size.${set.size}`), color: mt(`heat.color.${set.color}`) }));
    const theme = currentTheme();
    logos.begin();
    for (const g of groups) {
      if (g.head) {
        ctx.fillStyle = headText;
        ctx.font = `600 11px ${FONT}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(fit(ctx, headingsOf(g), g.box.w - 8), g.box.x + 4, g.box.y + g.head / 2 + 1);
      }
      for (const tile of g.tiles) paint(ctx, tile, theme);
    }
    logos.end();
    const mark = (tile: Tile<StockRow> | undefined, color: string, width: number): void => {
      if (!tile) return;
      const { x, y, w: a, h: b } = tile.box;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.strokeRect(x + width / 2, y + width / 2, Math.max(1, a - width), Math.max(1, b - width));
    };
    mark(find(active), strong, 2);
    if (over) mark((over = find(over.item.symbol) ?? null) ?? undefined, strong, 1.5);
  });

  /** With and without the number */
  const headingsOf = (g: Group<StockRow>): string[] => {
    const name = sectorName(g.id);
    // The average change of a sector, by market value: what its area and colours say together
    if (set.color !== 'pct' || set.size !== 'cap') return [name];
    let sum = 0;
    let of = 0;
    for (const { item } of g.tiles) {
      if (item.pct === undefined) continue;
      sum += item.pct * (item.cap ?? 0);
      of += item.cap ?? 0;
    }
    return of > 0 ? [`${name}  ${numberText('pct', sum / of)}`, name] : [name];
  };

  const paint = (ctx: CanvasRenderingContext2D, { item, box }: Tile<StockRow>, theme: ReturnType<typeof currentTheme>): void => {
    const x = box.x + 0.5;
    const y = box.y + 0.5;
    const w = box.w - 1;
    const tall = box.h - 1;
    if (w <= 0 || tall <= 0) return;
    const c = colorOf(item[set.color], spanOf(set), set.palette, theme);
    ctx.fillStyle = c ? css(c) : theme === 'dark' ? '#23262f' : '#eceef3';
    ctx.fillRect(x, y, w, tall);
    // The words stand in what the logo leaves.
    const logo = set.logo === 'show' ? LogoLayer.sizeIn(box) : 0;
    const words = logo ? logo + 6 : 0;
    const by: NumberId | null = set.value === 'none' ? null : set.value === 'price' ? 'price' : set.value === 'color' ? set.color : set.size;
    const title = set.title === 'none' ? '' : set.title === 'name' ? item.name : rowCode(item);
    const number = by ? numberText(by, item[by]) : '';
    const [main, below] = title ? [title, number] : [number, ''];
    if (!main) {
      if (logo) logos.put(item, Math.round(x + (w - logo) / 2), Math.round(y + (tall - logo) / 2), logo);
      return;
    }
    // A name may be cut off, but its first word has to fit.
    const least = set.title === 'name' && title ? title.split(' ')[0] : main;
    ctx.font = `600 20px ${FONT}`;
    const size = Math.min(least === main ? 26 : 15, Math.floor(Math.min((tall - words) / 2.4, ((w - 6) * 20) / Math.max(30, ctx.measureText(least).width))));
    if (size < 8) {
      if (logo) logos.put(item, Math.round(x + (w - logo) / 2), Math.round(y + (tall - logo) / 2), logo);
      return;
    }
    ctx.fillStyle = c ? textOn(c) : theme === 'dark' ? '#d1d4dc' : '#131722';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `10px ${FONT}`;
    const small = below ? Math.min(Math.round(size * (least === main ? 0.6 : 0.85)), Math.floor(((w - 6) * 10) / ctx.measureText(below).width)) : 0;
    ctx.font = `${small}px ${FONT}`;
    const two = small >= 8 && tall - words > size + small + 8;
    // The logo and the words together stand in the middle.
    const top = y + (tall - (words + size * 1.15 + (two ? small * 1.1 : 0))) / 2;
    const middle = logo ? top + words + size * 0.55 + (two ? small * 0.55 : 0) : y + tall / 2;
    if (logo) logos.put(item, Math.round(x + (w - logo) / 2), Math.round(top), logo);
    if (two) ctx.fillText(below, x + w / 2, middle + size * 0.62);
    ctx.font = `600 ${size}px ${FONT}`;
    ctx.fillText(fit(ctx, [main], w - 4), x + w / 2, middle - (two ? small * 0.55 : 0));
  };

  const find = (symbol: string): Tile<StockRow> | undefined => {
    for (const g of groups) for (const tile of g.tiles) if (tile.item.symbol === symbol) return tile;
    return undefined;
  };
  const point = (ev: { clientX: number; clientY: number }): { tile?: Tile<StockRow>; group?: Group<StockRow> } => {
    const r = canvas.getBoundingClientRect();
    const [x, y] = [ev.clientX - r.left, ev.clientY - r.top];
    const group = groups.find((g) => within(g.box, x, y));
    return { group, tile: group?.tiles.find((b) => within(b.box, x, y)) };
  };
  const hover = (tile: Tile<StockRow> | null, pinned = false): void => {
    if (over?.item === tile?.item && !pinned) return;
    held = false;
    over = tile;
    if (tile) card.show(tile.item, tile.box, pinned, [set.color, set.size]);
    else card.hide();
    draw();
  };

  canvas.addEventListener('pointermove', (ev) => {
    if (ev.pointerType !== 'mouse' || held) return;
    const { tile, group } = point(ev);
    canvas.classList.toggle('on-group', !tile && Boolean(group) && set.only === '');
    hover(tile ?? null);
  });
  canvas.addEventListener('pointerleave', (ev) => ev.pointerType === 'mouse' && !held && hover(null));
  canvas.addEventListener('click', (ev) => {
    const { tile, group } = point(ev);
    if (!tile) {
      if (group?.id) commands.run('markets.heat', { only: set.only ? '' : group.id });
      return;
    }
    // Tiles are small under a finger: the first tap says which one it is.
    if (isPhone()) {
      const again = held && over?.item === tile.item;
      hover(again ? null : tile, !again);
      held = !again;
    } else commands.run('markets.show', { symbol: tile.item.symbol });
  });
  canvas.addEventListener('dblclick', (ev) => {
    const { tile } = point(ev);
    if (tile && !isPhone()) commands.run('markets.chart', { symbol: tile.item.symbol });
  });
  canvas.addEventListener('keydown', (ev) => {
    const dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[ev.key];
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (dir) hover(neighbour(groups, over?.box ?? null, dir) ?? over, true);
    else if (ev.key === 'Enter' && over) commands.run('markets.chart', { symbol: over.item.symbol });
    else return;
    ev.preventDefault();
    ev.stopPropagation();
  });
  menuTarget(canvas, (p) => {
    const at = p.origin === 'keyboard' ? { tile: over ?? undefined, group: undefined } : point({ clientX: p.x, clientY: p.y });
    const r = at.tile?.item;
    if (r) return { target: 'markets.stock', ids: [r.symbol], data: { row: r, from: 'heatmap' }, title: `${rowCode(r)} · ${r.name}` };
    return { target: 'markets.heat', data: { sector: at.group?.id }, title: at.group?.id ? sectorName(at.group.id) : t('mkt.heatmap') };
  });

  const load = (): void => {
    asking?.abort();
    const own = new AbortController();
    asking = own;
    const query = heatQuery(set);
    area.classList.add('busy');
    askRows(query, own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        area.classList.remove('busy');
        wait.hidden = true;
        answered = query;
        rows = r.rows;
        poll.answered(fillsSoon(r) ? 'reading' : r.state);
        const out = set.layout === 'equal' ? 0 : rows.filter((x) => !(sizeOf(set)(x) > 0)).length;
        status.answered(r, mt(out > 0 ? 'heat.count.missing' : 'heat.count', { n: (rows.length - out).toLocaleString('en-US'), out }));
        draw();
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        // Of what was chosen before: it stays pale.
        area.classList.toggle('busy', answered !== query);
        wait.hidden = true;
        poll.failed();
        status.failed(err);
      },
    );
  };
  const poll = new Poll(load);

  const size = new ResizeObserver(draw);
  size.observe(area);
  const off = [
    heat.on(() => {
      const before = set;
      set = heat.get();
      hover(null);
      drawBar();
      if (heatQuery(before) !== heatQuery(set) || before.size !== set.size || before.layout !== set.layout) load();
      draw();
    }),
    hiddenSteps.on(() => {
      hover(null);
      draw();
    }),
    onTheme(() => {
      drawBar();
      draw();
    }),
    workspace.events.on('active', (c) => {
      active = c?.symbol ?? '';
      draw();
    }),
  ];
  drawBar();
  load();
  const el = h('div', { class: 'mk-view' }, h('div', { class: 'mk-bar', role: 'toolbar' }, back, pills.map((p) => p.el), tiles, h('span', { class: 'spacer' }), h('span', { class: 'heat-tools' }, legend.el, saveButton())), area);
  menuTarget(el, () => ({ target: 'markets.heat', data: {}, title: t('mkt.heatmap') }));
  return {
    el,
    refresh: load,
    destroy: () => {
      off.forEach((f) => f());
      size.disconnect();
      draw.cancel();
      poll.destroy();
      asking?.abort();
      card.destroy();
      legend.destroy();
      if (picture.canvas === canvas) picture.canvas = picture.logos = null;
    },
  };
}

const saveButton = (): HTMLElement =>
  h('button', { type: 'button', class: 'icon-btn sm', tip: t('heat.save').replace('…', ''), data: { command: 'markets.heatSave' }, on: { click: () => commands.run('markets.heatSave') } }, icon('camera'));

/** The nearest tile in a direction; the largest one to begin with */
function neighbour(groups: Group<StockRow>[], from: Box | null, [dx, dy]: [number, number]): Tile<StockRow> | null {
  if (!from) return groups[0]?.tiles[0] ?? null;
  const mid = (b: Box): [number, number] => [b.x + b.w / 2, b.y + b.h / 2];
  const [x, y] = mid(from);
  let best: Tile<StockRow> | null = null;
  let least = Infinity;
  for (const g of groups) {
    for (const tile of g.tiles) {
      const [a, b] = mid(tile.box);
      const along = (a - x) * dx + (b - y) * dy;
      const aside = Math.abs((a - x) * dy) + Math.abs((b - y) * dx);
      if (along > 1 && along + aside * 2 < least) {
        least = along + aside * 2;
        best = tile;
      }
    }
  }
  return best;
}

/** As much of a text as there is room for */
function fit(ctx: CanvasRenderingContext2D, texts: string[], room: number): string {
  const whole = texts.find((x) => ctx.measureText(x).width <= room);
  if (whole !== undefined) return whole;
  const text = texts[texts.length - 1];
  let n = text.length;
  while (n > 1 && ctx.measureText(`${text.slice(0, n)}…`).width > room) n--;
  return n > 1 ? `${text.slice(0, n)}…` : '';
}

