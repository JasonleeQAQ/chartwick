import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { watchlists } from '../../panels/watchlist/service';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu, type MenuItem } from '../../ui/menu';
import { openPopover } from '../../ui/popover';
import { openCandles } from './candle-menu';
import { groupName, sectorName } from './format';
import { INDUSTRIES_ZH } from './industries';
import { isTableOnly } from './tabs';
import { colName, market, mt } from './market';
import { INDICES, isFiltered, NUMBERS, parseNumber, presetIds, RANGES, setIds, shortNumber, withCondition, type Condition, type NumberId, type Screen } from './model';
import { openedAs, recent, screens } from './screens';
import { screen } from './state';
import { FUNDAMENTAL_SET_IDS, FUNDAMENTAL_SETS, isFundamental, type FundamentalId } from './fundamental';
import { fundamentalAbout, familyName, periodChoices, periodName, reportEntries } from './fundamental-view';
import { isTechnical } from './technical';
import { conditionText, groupEntries } from './technical-view';

/** Only what is computed from daily bars has them */
export const hasGroups = (): boolean => market.now.numbers.some(isTechnical);
/** Those of the table itself, which have no part of the menu */
export const isPlain = (id: string): boolean => !isTechnical(id) && !isFundamental(id);
export const isReportSet = (set: string): boolean => set in FUNDAMENTAL_SETS;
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

function openVenues(anchor: HTMLElement): void {
  openMenu(
    anchor,
    [
      { label: 'mkt.venue.all', checked: screen.get().venues.length === 0, run: () => screen.set({ venues: [] }) },
      'separator',
      ...market.now.venues.map((v) =>
        choice(`mkt.venue.${v}`, () => screen.get().venues.includes(v), () => {
          const { venues } = screen.get();
          screen.set({ venues: market.now.venues.filter((x) => (x === v ? !venues.includes(x) : venues.includes(x))) });
        }),
      ),
    ],
    { sheet: true, title: t('mkt.venue') },
  );
}

function openIndustries(anchor: HTMLElement): void {
  const { quotes } = market.now;
  const all = quotes.length > 0 ? quotes.map((id) => ({ id, name: id })) : Object.keys(INDUSTRIES_ZH).map((id) => ({ id, name: groupName({ id }) })).sort((a, b) => a.name.localeCompare(b.name));
  openMenu(
    anchor,
    [
      { label: mt('mkt.industry.all'), checked: screen.get().industries.length === 0, run: () => screen.set({ industries: [] }) },
      'separator',
      ...all.map(({ id, name }) =>
        choice(name, () => screen.get().industries.includes(id), () => {
          const { industries } = screen.get();
          screen.set({ industries: industries.includes(id) ? industries.filter((x) => x !== id) : [...industries, id] });
        }),
      ),
    ],
    { sheet: true, title: colName('industry') },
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
export function openCondition(anchor: HTMLElement, column: NumberId): void {
  if (NUMBERS[column] === 'candles') return openCandles(anchor, column);
  let col = column;
  const now: Condition = screen.get().where.find((w) => w.col === col) ?? { col };
  const put = (c: Condition): void => {
    pop?.close();
    // Of another period: it takes the place of the one that was opened.
    const s = screen.get();
    screen.set(withCondition(c.col === column ? s : { ...s, where: s.where.filter((w) => w.col !== c.col).map((w) => (w.col === column ? c : w)) }, c));
  };
  const periods = periodChoices(column);
  const about = h('div', { class: 'mk-hint' }, isFundamental(column) && fundamentalAbout(column));
  const chips = periods.map(({ period, id }) =>
    h('button', { type: 'button', class: `btn sm${id === col ? ' primary' : ''}`, 'aria-pressed': String(id === col), data: { period }, on: { click: () => {
      col = id;
      setText(about, fundamentalAbout(id));
      chips.forEach((el) => {
        const on = el.dataset.period === period;
        el.classList.toggle('primary', on);
        el.setAttribute('aria-pressed', String(on));
      });
    } } }, periodName(period)),
  );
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
    h('div', { class: 'mk-cond-title' }, periods.length > 0 ? familyName(col) : colName(col)),
    chips.length > 1 && h('div', { class: 'mk-choices mk-periods', role: 'group', 'aria-label': t('mkt.period') }, chips),
    isFundamental(col) && about,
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
  // One entry for all periods: which one is chosen with the range.
  const figure = (col: FundamentalId): MenuItem => {
    const all = [col, ...periodChoices(col).map((p) => p.id)];
    return { label: familyName(col), checked: all.some((c) => has.includes(c)), run: () => openCondition(anchor, all.find((c) => has.includes(c)) ?? col) };
  };
  openMenu(
    anchor,
    [
      ...(market.now.venues.length > 0 ? [{ label: 'mkt.venue', checked: screen.get().venues.length > 0, run: () => openVenues(anchor) }] : []),
      ...(market.now.columns.includes('industry') ? [{ label: colName('industry'), checked: screen.get().industries.length > 0, run: () => openIndustries(anchor) }] : []),
      ...market.now.numbers.filter(isPlain).map(entry),
      ...(hasGroups() ? [...reportEntries(figure), ...groupEntries(entry)] : []),
    ],
    { sheet: true, title: t('mkt.condition') },
  );
}

/** What can be done with the open screen, for the menu of its name; the right click has the same. */
export const screenCommandIds = (): string[] => [
  'markets.save',
  'markets.saveScreen',
  ...(openedAs().own ? ['markets.copyScreen', 'markets.renameScreen'] : []),
  'markets.newScreen',
  ...(screen.canUndo ? ['markets.undo'] : []),
  ...(screen.canRedo ? ['markets.redo'] : []),
  'markets.export',
];

export function openScreens(anchor: HTMLElement): void {
  const own = screens.list();
  const last = recent.list();
  openMenu(
    anchor,
    compactItems([
      ...screenCommandIds().map((id) => commandItem(id)),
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
  const setEntry = (set: string): ReturnType<typeof commandItem> => commandItem('markets.columnSet', { arg: { set }, label: `mkt.set.${set}` });
  openMenu(
    anchor,
    compactItems([
      ...setIds(market.now).filter((set) => !isReportSet(set)).map(setEntry),
      hasGroups() && { label: 'mkt.set.reports', submenu: FUNDAMENTAL_SET_IDS.map((set) => setEntry(set) as MenuItem) },
      'separator',
      ...market.now.columns.filter(isPlain).map(entry),
      ...(hasGroups() ? [...reportEntries(entry), ...groupEntries(entry)] : []),
    ]),
    { sheet: true, title: t('mkt.columns'), align: 'end' },
  );
}

/** Search, conditions as small buttons, and what can be done with the result. */
export function createBar(): { el: HTMLElement; draw(): void; destroy(): void } {
  const type = debounce((q: string) => screen.set({ q }), 250);
  const search = h('input', { class: 'field mk-search', type: 'search', placeholder: mt('mkt.search'), 'aria-label': mt('mkt.search'), autocomplete: 'off', spellcheck: false, on: { input: () => type(search.value) } });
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
  const named = h('span', { class: 'mk-pill-text' });
  const saved: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'screens' }, on: { click: () => openScreens(saved) } }, icon('folder'), named, icon('chevron-down'));
  menuTarget(saved, () => ({ target: 'markets.screen', title: named.textContent ?? '' }));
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
    const as = openedAs();
    setText(named, as.preset ? mt(`mkt.preset.${as.preset}`) : (as.own?.data.name ?? t('mkt.screens')));
    saved.classList.toggle('on', as.own !== undefined || as.preset !== undefined);
    saved.classList.toggle('changed', as.changed);
    saved.dataset.tip = as.changed ? t('mkt.screen.changed') : t('mkt.screens');
    list.set(s.list ? t(watchlists.get(s.list)?.name || 'watch.unnamed') : '');
    const words = (name: string, text: string, open: (el: HTMLElement) => void, none: Partial<Screen>): HTMLElement => {
      const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill-main', on: { click: () => open(el) } }, text);
      return h('span', { class: 'mk-pill on', data: { cond: name } }, el, h('button', { type: 'button', class: 'mk-pill-x', tip: t('mkt.condition.remove'), on: { click: () => screen.set(none) } }, icon('x')));
    };
    const some = (list: string[]): string => (list.length > 2 ? String(list.length) : list.join(', '));
    where.replaceChildren(
      ...(s.venues.length > 0 ? [words('venue', `${t('mkt.venue')}: ${some(s.venues.map((v) => t(`mkt.venue.${v}`)))}`, openVenues, { venues: [] })] : []),
      ...(s.industries.length > 0 ? [words('industry', `${colName('industry')}: ${some(s.industries.map((id) => groupName({ id })))}`, openIndustries, { industries: [] })] : []),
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
    el: h('div', { class: 'mk-bar', role: 'toolbar' }, search, saved, sectors.el, market.now.indices && index.el, (market.now.indices || market.id === 'funds' || market.id === 'pairs') && list.el, where, add, reset, h('span', { class: 'spacer' }), !isTableOnly(market.id) && map, cols, file),
    draw: () => {
      if (screen.get().q === '' && search.value !== '' && document.activeElement !== search) type.cancel();
      draw();
    },
    destroy: () => type.cancel(),
  };
}
