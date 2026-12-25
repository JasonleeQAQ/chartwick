import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { watchlists } from '../../panels/watchlist/service';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText, setTip } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu, type MenuItem } from '../../ui/menu';
import { openAddColumn, openAddCondition } from './add-list';
import { countryItems, countryName } from './countries';
import { openCondition } from './condition-form';
import type { FilterData } from './filters';
import { groupName, sectorName } from './format';
import { INDUSTRIES_ZH } from './industries';
import { isAbroad, isTableOnly } from './tabs';
import { colName, market, mt } from './market';
import { isFiltered, keyOf, presetIds, withoutCondition, type Screen } from './model';
import { createPins, pinAction } from './pins';
import { openedAs, recent, screens } from './screens';
import { condName, display, DISPLAY_PARTS, rateText } from './display';
import { look, screen } from './state';
import { CURRENCIES } from '../../chart/convert/model';
import { FUNDAMENTAL_SETS, isFundamental } from './fundamental';
import { isTechnical } from './technical';
import { conditionText } from './technical-view';

/** Only what is computed from daily bars has them; reports are of companies alone. */
export const hasGroups = (): boolean => market.now.numbers.some(isTechnical);
export const hasReports = (): boolean => market.now.numbers.some(isFundamental);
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
      ...market.now.indexIds.map((i) =>
        choice(`mkt.index.${i}`, () => screen.get().index.includes(i), () => {
          const { index } = screen.get();
          screen.set({ index: market.now.indexIds.filter((x) => (x === i ? !index.includes(x) : index.includes(x))) });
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
  const all = quotes.length > 0 ? quotes.map((id) => ({ id, name: groupName({ id }) })) : Object.keys(INDUSTRIES_ZH).map((id) => ({ id, name: groupName({ id }) })).sort((a, b) => a.name.localeCompare(b.name));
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

const openCountries = (anchor: HTMLElement): void => void openMenu(anchor, countryItems(choice), { sheet: true, title: t('mkt.country') });

function openLists(anchor: HTMLElement): void {
  const now = screen.get().list;
  const entry = (id: string, name: string): MenuItem => ({ label: name || 'watch.unnamed', checked: id === now, run: () => screen.set({ list: id }) });
  openMenu(
    anchor,
    compactItems([entry('', 'mkt.list.all'), 'separator', ...watchlists.all().map((w) => entry(w.id, w.name)), 'separator', ...watchlists.flagged().map((w) => entry(w.id, w.name))]),
    { sheet: true, title: t('mkt.list') },
  );
}

export function openAdd(anchor: HTMLElement): void {
  const { venues, countries, columns } = market.now;
  openAddCondition(anchor, [
    ...(venues.length > 0 ? [{ id: 'venue' as const, label: t('mkt.venue'), checked: () => screen.get().venues.length > 0, open: openVenues }] : []),
    ...(columns.includes('industry') ? [{ id: 'industry' as const, label: colName('industry'), checked: () => screen.get().industries.length > 0, open: openIndustries }] : []),
    ...(countries.length > 0 ? [{ id: 'country' as const, label: t('mkt.country'), checked: () => screen.get().countries.length > 0, open: openCountries }] : []),
  ]);
}

/** What can be done with the open screen, for the menu of its name; the right click has the same. */
export const screenCommandIds = (): string[] => [
  'markets.save',
  'markets.saveScreen',
  ...(openedAs().own ? ['markets.copyScreen', 'markets.renameScreen'] : []),
  'markets.newScreen',
  'markets.alertScreen',
  ...(openedAs().own || openedAs().preset ? ['markets.pin'] : []),
  'markets.autoSave',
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
        commandItem('markets.screen', { arg: { id: d.id }, label: d.data.name, icon: undefined, actions: [pinAction({ id: d.id }), { icon: 'copy', title: 'mkt.screen.copy', run: () => commands.run('markets.copyScreen', { id: d.id }) }, { icon: 'pencil', title: 'mkt.screen.rename', run: () => commands.run('markets.renameScreen', { id: d.id }) }, { icon: 'trash', title: 'mkt.screen.delete', danger: true, run: () => commands.run('markets.deleteScreen', { id: d.id }) }] }),
      ),
      { header: 'mkt.screens.preset' },
      ...presetIds(market.now).map((preset) => commandItem('markets.screen', { arg: { preset }, label: mt(`mkt.preset.${preset}`), icon: undefined, actions: [pinAction({ preset })] })),
    ]),
    { sheet: true, title: t('mkt.screens') },
  );
}

export const openColumns = openAddColumn;

/** What is shown of a row, and the currency of the amounts */
function openDisplay(anchor: HTMLElement): void {
  const parts = DISPLAY_PARTS.map((part) => commandItem('markets.display', { arg: { part }, label: `mkt.display.${part}`, icon: undefined, keepOpen: true, now: () => display.get()[part] }));
  const money = CURRENCIES.map((id) => commandItem('markets.money', { arg: { money: id }, label: `mkt.money.${id}`, icon: undefined }) as MenuItem);
  openMenu(anchor, compactItems([...parts, 'separator', !isAbroad(market.id) && { label: 'mkt.money', submenu: money }]), { sheet: true, title: t('mkt.display'), align: 'end' });
}

/** Search, conditions as small buttons, and what can be done with the result. */
export function createBar(): { el: HTMLElement; draw(): void; unknown(n: number): void; destroy(): void } {
  const type = debounce((q: string) => screen.set({ q }), 250);
  const search = h('input', { class: 'field mk-search', type: 'search', placeholder: mt('mkt.search'), 'aria-label': mt('mkt.search'), autocomplete: 'off', spellcheck: false, on: { input: () => type(search.value) } });
  const pill = (name: string, open: (el: HTMLElement) => void): { el: HTMLElement; set(value: string): void } => {
    const text = h('span', { class: 'mk-pill-text' });
    const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: name }, on: { click: () => open(el) } }, text, icon('chevron-down'));
    menuTarget(el, () => ({ target: 'markets.filter', title: text.textContent ?? '', data: { name } satisfies FilterData }));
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
  const buttons = createPins();
  const add: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'add' }, on: { click: () => openAdd(add) } }, icon('plus'), t('mkt.condition'));
  const where = h('span', { class: 'mk-where' });
  const reset = h('button', { type: 'button', class: 'mk-pill', data: { command: 'markets.reset' }, on: { click: () => commands.run('markets.reset') } }, icon('x'), t('mkt.reset'));
  const cols: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'columns' }, on: { click: () => openColumns(cols) } }, icon('cols'), t('mkt.columns'));
  // Beside the conditions, as they are why these are not there.
  const left = h('span', { class: 'mk-unknown', hidden: true });
  const small = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.charts'), data: { command: 'markets.charts' }, on: { click: () => commands.run('markets.charts') } }, icon('tiles'));
  const shows: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill', 'aria-haspopup': 'true', data: { pill: 'display' }, on: { click: () => openDisplay(shows) } }, icon('eye'), t('mkt.display'));
  const rate = h('span', { class: 'mk-rate', tip: t('mkt.money.tip'), data: { part: 'rate' }, hidden: true });
  const map = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.asHeatmap'), data: { command: 'markets.asHeatmap' }, on: { click: () => commands.run('markets.asHeatmap') } }, icon('treemap'));
  const beside = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.beside'), data: { command: 'markets.beside' }, on: { click: () => commands.run('markets.beside') } }, icon('panes'));
  const file = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.export').replace('…', ''), data: { command: 'markets.export' }, on: { click: () => commands.run('markets.export') } }, icon('download'));

  const draw = (): void => {
    const s = screen.get();
    buttons.draw();
    if (document.activeElement !== search && search.value !== s.q) search.value = s.q;
    sectors.set(s.sectors.length > 2 ? String(s.sectors.length) : s.sectors.map(sectorName).join(', '));
    index.set(s.index.map((i) => t(`mkt.index.${i}`)).join(', '));
    const as = openedAs();
    setText(named, as.preset ? mt(`mkt.preset.${as.preset}`) : (as.own?.data.name ?? t('mkt.screens')));
    saved.classList.toggle('on', as.own !== undefined || as.preset !== undefined);
    saved.classList.toggle('changed', as.changed);
    saved.dataset.tip = as.changed ? t('mkt.screen.changed') : t('mkt.screens');
    list.set(s.list ? t(watchlists.get(s.list)?.name || 'watch.unnamed') : '');
    const used = (name: string, title: string, el: HTMLElement): HTMLElement => {
      menuTarget(el, () => ({ target: 'markets.filter', title, data: { name } satisfies FilterData }));
      return el;
    };
    const words = (name: string, text: string, open: (el: HTMLElement) => void, none: Partial<Screen>): HTMLElement => {
      const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill-main', on: { click: () => open(el) } }, text);
      return used(name, text, h('span', { class: 'mk-pill on', data: { cond: name } }, el, h('button', { type: 'button', class: 'mk-pill-x', tip: t('mkt.condition.remove'), on: { click: () => screen.set(none) } }, icon('x'))));
    };
    const some = (list: string[]): string => (list.length > 2 ? String(list.length) : list.join(', '));
    where.replaceChildren(
      ...(s.venues.length > 0 ? [words('venue', `${t('mkt.venue')}: ${some(s.venues.map((v) => t(`mkt.venue.${v}`)))}`, openVenues, { venues: [] })] : []),
      ...(s.industries.length > 0 ? [words('industry', `${colName('industry')}: ${some(s.industries.map((id) => groupName({ id })))}`, openIndustries, { industries: [] })] : []),
      ...(s.countries.length > 0 ? [words('country', `${t('mkt.country')}: ${some(s.countries.map(countryName))}`, openCountries, { countries: [] })] : []),
      ...s.where.map((w) => {
        const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pill-main', on: { click: () => openCondition(el, w.col, w) } }, `${condName(w.col)} ${conditionText(w)}`);
        const remove = h('button', { type: 'button', class: 'mk-pill-x', tip: t('mkt.condition.remove'), on: { click: () => screen.set(withoutCondition(screen.get(), keyOf(w))) } }, icon('x'));
        return used(keyOf(w), el.textContent ?? '', h('span', { class: 'mk-pill on', data: { cond: keyOf(w) } }, el, remove));
      }),
    );
    reset.hidden = !isFiltered(s);
    if (s.where.length === 0) left.hidden = true;
    const { on } = look.get();
    const at = rateText();
    setText(rate, at);
    rate.hidden = at === '';
    small.classList.toggle('active', on);
    small.setAttribute('aria-pressed', String(on));
  };
  draw();
  screens.list();
  return {
    el: h('div', { class: 'mk-bar', role: 'toolbar' }, search, saved, buttons.el, market.now.kinds.length > 0 && sectors.el, market.now.indexIds.length > 0 && index.el, (market.now.indices || isAbroad(market.id) || market.id === 'funds' || market.id === 'pairs') && list.el, where, left, add, reset, h('div', { class: 'mk-tools' }, market.id !== 'pools' && small, !isTableOnly(market.id) && map, rate, shows, cols, beside, file)),
    draw: () => {
      if (screen.get().q === '' && search.value !== '' && document.activeElement !== search) type.cancel();
      draw();
    },
    unknown: (n) => {
      left.hidden = n === 0;
      setText(left, t('mkt.unknown.short', { n: n.toLocaleString('en-US') }));
      setTip(left, t('mkt.unknown', { n: n.toLocaleString('en-US') }));
    },
    destroy: () => {
      type.cancel();
      buttons.destroy();
    },
  };
}
