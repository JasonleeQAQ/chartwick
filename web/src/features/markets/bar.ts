import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { watchlists } from '../../panels/watchlist/service';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu, type MenuItem } from '../../ui/menu';
import { openPopover } from '../../ui/popover';
import { openCandles } from './candle-menu';
import { sectorName } from './format';
import { colName, market, mt } from './market';
import { INDICES, isFiltered, NUMBERS, parseNumber, presetIds, RANGES, setIds, shortNumber, withCondition, type Condition, type NumberId } from './model';
import { recent, screens } from './screens';
import { screen } from './state';
import { isTechnical } from './technical';
import { conditionText, groupEntries } from './technical-view';

/** Only what is computed from daily bars has them */
const hasGroups = (): boolean => market.now.numbers.some(isTechnical);
/** A choice in a menu that stays open */
const choice = (label: string, checked: () => boolean, run: () => void): MenuItem => ({ label, checked: checked(), keepOpen: true, now: checked, run });

function openSectors(anchor: HTMLElement): void {
  openMenu(
    anchor,
    compactItems([
      commandItem('markets.sector', { arg: { sector: '' }, label: mt('mkt.sector.all') }),
      'separator',
      ...market.now.kinds.map((s) =>
        choice(`mkt.sector.${s}`, () => screen.get().sectors.includes(s), () => {
          const { sectors } = screen.get();
          screen.set({ sectors: market.now.kinds.filter((x) => (x === s ? !sectors.includes(x) : sectors.includes(x))) });
        }),
      ),
    ]),
    { sheet: true, title: mt('mkt.sector') },
  );
}

function openIndices(anchor: HTMLElement): void {
  openMenu(
    anchor,
    [
      { label: 'mkt.index.all', checked: screen.get().index.length === 0, run: () => screen.set({ index: [] }) },
      'separator',
      ...INDICES.map((i) =>
        choice(`mkt.index.${i}`, () => screen.get().index.includes(i), () => {
          const { index } = screen.get();
          screen.set({ index: INDICES.filter((x) => (x === i ? !index.includes(x) : index.includes(x))) });
        }),
      ),
    ],
    { sheet: true, title: t('mkt.index') },
  );
}

function openLists(anchor: HTMLElement): void {
  const now = screen.get().list;
  const entry = (id: string, name: string): MenuItem => ({ label: name || 'watch.unnamed', checked: id === now, run: () => screen.set({ list: id }) });
  openMenu(
    anchor,
    compactItems([entry('', 'mkt.list.all'), 'separator', ...watchlists.all().map((w) => entry(w.id, w.name)), 'separator', ...watchlists.flagged().map((w) => entry(w.id, w.name))]),
    { sheet: true, title: t('mkt.list') },
  );
}

/** Ready-made choices and two fields for one number. */
export function openCondition(anchor: HTMLElement, col: NumberId): void {
  if (NUMBERS[col] === 'candles') return openCandles(anchor, col);
  const now: Condition = screen.get().where.find((w) => w.col === col) ?? { col };
  const put = (c: Condition): void => {
    pop?.close();
    screen.set(withCondition(screen.get(), c));
  };
  const field = (label: string, v: number | undefined): HTMLInputElement =>
    h('input', { class: 'field', type: 'text', inputMode: 'text', autocomplete: 'off', 'aria-label': t(label), placeholder: t(label), value: v === undefined ? '' : shortNumber(v) });
  const from = field('mkt.from', now.from);
  const to = field('mkt.to', now.to);
  const wrong = h('div', { class: 'mk-wrong', role: 'alert' });
  const form = h(
    'form',
    {
      class: 'mk-cond',
      on: {
        input: () => {
          setText(wrong, '');
          [from, to].forEach((x) => x.classList.remove('invalid'));
        },
        submit: (ev) => {
          ev.preventDefault();
          const a = parseNumber(from.value);
          const b = parseNumber(to.value);
          from.classList.toggle('invalid', a === null);
          to.classList.toggle('invalid', b === null);
          if (a === null || b === null) return setText(wrong, t('mkt.number.bad'));
          put(a !== undefined && b !== undefined && a > b ? { col, from: b, to: a } : { col, from: a, to: b });
        },
      },
    },
    h('div', { class: 'mk-cond-title' }, colName(col)),
    h(
      'div',
      { class: 'mk-choices' },
      (RANGES[col] ?? []).map(([a, b]) =>
        h('button', { type: 'button', class: `btn sm${now.from === a && now.to === b ? ' primary' : ''}`, on: { click: () => put({ col, from: a, to: b }) } }, conditionText({ col, from: a, to: b })),
      ),
    ),
    h('div', { class: 'mk-fields' }, from, h('span', null, '–'), to),
    h('div', { class: 'mk-hint' }, t('mkt.number.hint')),
    wrong,
    h(
      'div',
      { class: 'mk-cond-foot' },
      screen.get().where.some((w) => w.col === col) ? h('button', { type: 'button', class: 'btn sm', on: { click: () => put({ col }) } }, t('common.remove')) : null,
      h('button', { type: 'submit', class: 'btn sm primary' }, t('common.apply')),
    ),
  );
  const pop = openPopover(anchor, form, { label: colName(col), className: 'mk-pop' });
  if (pop) from.focus();
}

export function openAdd(anchor: HTMLElement): void {
  const has = screen.get().where.map((w) => w.col);
  const entry = (col: NumberId): MenuItem => ({ label: colName(col), checked: has.includes(col), run: () => openCondition(anchor, col) });
  openMenu(
    anchor,
    [...market.now.numbers.filter((c) => !isTechnical(c)).map(entry), ...(hasGroups() ? groupEntries(entry) : [])],
    { sheet: true, title: t('mkt.condition') },
  );
}

export function openScreens(anchor: HTMLElement): void {
  const own = screens.list();
  const last = recent.list();
  openMenu(
    anchor,
    compactItems([
      commandItem('markets.newScreen'),
      commandItem('markets.saveScreen'),
      'separator',
      last.length > 0 && { header: 'mkt.screens.recent' },
      ...last.map((x) => commandItem('markets.screen', { arg: x, label: 'preset' in x ? mt(`mkt.preset.${x.preset}`) : x.name, icon: 'clock' })),
      last.length > 0 && commandItem('markets.forgetRecent'),
      own.length > 0 && { header: 'mkt.screens.own' },
      ...own.map((d) =>
        commandItem('markets.screen', { arg: { id: d.id }, label: d.data.name, icon: undefined, actions: [{ icon: 'copy', title: 'mkt.screen.copy', run: () => commands.run('markets.copyScreen', { id: d.id }) }, { icon: 'pencil', title: 'mkt.screen.rename', run: () => commands.run('markets.renameScreen', { id: d.id }) }, { icon: 'trash', title: 'mkt.screen.delete', danger: true, run: () => commands.run('markets.deleteScreen', { id: d.id }) }] }),
      ),
      { header: 'mkt.screens.preset' },
      ...presetIds(market.now).map((preset) => commandItem('markets.screen', { arg: { preset }, label: mt(`mkt.preset.${preset}`), icon: undefined })),
    ]),
    { sheet: true, title: t('mkt.screens') },
  );
}

export function openColumns(anchor: HTMLElement): void {
  const entry = (column: string): MenuItem => {
    const arg = { column };
    return commandItem('markets.column', { arg, label: colName(column), icon: undefined, keepOpen: true, now: () => commands.get('markets.column')?.checked?.(arg) }) as MenuItem;
  };
  openMenu(
    anchor,
    compactItems([
      ...setIds(market.now).map((set) => commandItem('markets.columnSet', { arg: { set }, label: `mkt.set.${set}` })),
      'separator',
      ...market.now.columns.filter((c) => !isTechnical(c)).map(entry),
      ...(hasGroups() ? groupEntries(entry) : []),
    ]),
    { sheet: true, title: t('mkt.columns'), align: 'end' },
  );
}

/** Search, conditions as small buttons, and what can be done with the result. */
export function createBar(): { el: HTMLElement; draw(): void; destroy(): void } {
  const type = debounce((q: string) => screen.set({ q }), 250);
  const search = h('input', { class: 'field mk-search', type: 'search', placeholder: t('mkt.search'), 'aria-label': t('mkt.search'), autocomplete: 'off', spellcheck: false, on: { input: () => type(search.value) } });
  const pill = (name: string, open: (el: HTMLElement) => void): { el: HTMLElement; set(value: string): void } => {
    const text = h('span', { class: 'mk-pill-text' });
    const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: name }, on: { click: () => open(el) } }, text, icon('chevron-down'));
    return {
      el,
      set: (value) => {
        setText(text, value ? `${mt(`mkt.${name}`)}: ${value}` : mt(`mkt.${name}`));
        el.classList.toggle('on', value !== '');
      },
    };
  };
  const sectors = pill('sector', openSectors);
  const index = pill('index', openIndices);
  const list = pill('list', openLists);
  const saved: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'screens' }, on: { click: () => openScreens(saved) } }, icon('folder'), t('mkt.screens'), icon('chevron-down'));
  const add: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'add' }, on: { click: () => openAdd(add) } }, icon('plus'), t('mkt.condition'));
  const where = h('span', { class: 'mk-where' });
  const reset = h('button', { type: 'button', class: 'mk-pill', data: { command: 'markets.reset' }, on: { click: () => commands.run('markets.reset') } }, icon('x'), t('mkt.reset'));
  const cols: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'columns' }, on: { click: () => openColumns(cols) } }, icon('cols'), t('mkt.columns'));
  const map = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.asHeatmap'), data: { command: 'markets.asHeatmap' }, on: { click: () => commands.run('markets.asHeatmap') } }, icon('treemap'));
  const file = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.export').replace('…', ''), data: { command: 'markets.export' }, on: { click: () => commands.run('markets.export') } }, icon('download'));

  const draw = (): void => {
    const s = screen.get();
    if (document.activeElement !== search && search.value !== s.q) search.value = s.q;
    sectors.set(s.sectors.length > 2 ? String(s.sectors.length) : s.sectors.map(sectorName).join(', '));
    index.set(s.index.map((i) => t(`mkt.index.${i}`)).join(', '));
    list.set(s.list ? t(watchlists.get(s.list)?.name || 'watch.unnamed') : '');
    where.replaceChildren(
      ...s.where.map((w) => {
        const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill-main', on: { click: () => openCondition(el, w.col) } }, `${colName(w.col)} ${conditionText(w)}`);
        return h(
          'span',
          { class: 'mk-pill on', data: { cond: w.col } },
          el,
          h('button', { type: 'button', class: 'mk-pill-x', tip: t('mkt.condition.remove'), on: { click: () => screen.set(withCondition(screen.get(), { col: w.col })) } }, icon('x')),
        );
      }),
    );
    reset.hidden = !isFiltered(s);
  };
  draw();
  screens.list();
  return {
    el: h('div', { class: 'mk-bar', role: 'toolbar' }, search, saved, sectors.el, market.now.indices && index.el, market.id !== 'coins' && list.el, where, add, reset, h('span', { class: 'spacer' }), map, cols, file),
    draw: () => {
      if (screen.get().q === '' && search.value !== '' && document.activeElement !== search) type.cancel();
      draw();
    },
    destroy: () => type.cancel(),
  };
}
