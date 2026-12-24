import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import '../graphs/graphs.css';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { hasYields } from '../yields/countries';
import { countries } from './data';
import { BANKS, cellText, changeText, nameOf, periodText, titleOf, unitOf, valueText } from './look';
import { changeOf, type CountryRow, type Indicator } from './model';
import { pickCountry } from './pick';
import type { Part, Room, Sheet } from './room';
import { spark } from './spark';
import { wordsOf } from './words';

const COLUMNS = ['figure', 'value', 'period', 'before', 'change', 'rank', 'line', 'source'] as const;
/** What the menu on a figure of a country is about */
export interface FigureData {
  code: string;
  id: string;
  value?: string;
  line?: string;
}

/** Everything that is known of one country: the newest value of each indicator with the one before */
export function createCountryPart(room: Room): Part {
  const head = h('div', { class: 'ec-country-head' });
  const state = h('p', { class: 'ec-muted', role: 'status', hidden: true });
  const table = h('div', { class: 'gr-table ec-table ec-figures' });
  const words = h('div', { class: 'ec-words', hidden: true });
  const el = h('div', { class: 'ec-scroll', tabIndex: -1 }, head, state, table, words);
  let code = '';

  const rankText = (r: CountryRow): string => (r.rank === undefined ? '' : `${r.rank} / ${r.of}`);
  const silent = (r: CountryRow): boolean => r.value === undefined && r.state === 'unavailable';
  const drawHead = (): void => {
    if (code === room.view().code) return;
    code = room.view().code;
    const name = nameOf(code);
    const button = (act: string, label: string, sign: string, command: string): HTMLElement => h('button', { type: 'button', class: 'mk-pill', data: { act }, on: { click: () => commands.run(command, code) } }, icon(sign), label);
    head.replaceChildren(
      h('h2', null, name),
      pickCountry({ label: t('ec.country.pick'), chosen: code, pick: (x) => commands.run('economy.country', x) }),
      hasYields(code) ? button('yields', t('ec.yields', { name }), 'percent', 'yields.country') : '',
    );
  };
  const row = (x: Indicator, r: CountryRow): HTMLElement => {
    const value = r.value ?? null;
    const text = value === null ? undefined : valueText(x.unit, value);
    const change = changeOf(x.unit, value, r.prev ?? null);
    const open = (): void => void commands.run('economy.open', { view: 'table', id: x.id, add: code });
    const tr = h(
      'tr',
      { tabIndex: 0, class: value === null ? 'off' : '', data: { id: x.id }, on: { click: open, keydown: (ev) => ev.key === 'Enter' && open() } },
      h('th', { scope: 'row' }, titleOf(x.id), h('small', null, unitOf(x.unit))),
      h('td', { data: { col: 'value' } }, value === null ? t(silent(r) ? 'ec.silent' : r.asOf ? 'ec.country.none' : 'ec.country.reading') : cellText(x.unit, value)),
      h('td', { data: { col: 'period' } }, r.date ? periodText(r.date) : ''),
      h('td', { data: { col: 'before' }, ...(r.prevDate ? { tip: periodText(r.prevDate) } : {}) }, r.prev === undefined ? '' : cellText(x.unit, r.prev)),
      h('td', { data: { col: 'change' } }, change === null ? '' : changeText(x.unit, change)),
      h('td', { data: { col: 'rank' } }, rankText(r)),
      h('td', { data: { col: 'line' } }, spark((r.line ?? []).filter((v): v is number => v !== null))),
      h('td', { data: { col: 'source' } }, r.from),
    );
    const line = text && [nameOf(code), titleOf(x.id), r.date && periodText(r.date), text, r.rank !== undefined && t('ec.rank', { rank: r.rank, of: r.of ?? 0 }), r.from].filter(Boolean).join(' · ');
    menuTarget(tr, () => ({ target: 'economy.figure', title: titleOf(x.id), data: { code, id: x.id, value: text, line: line || undefined } satisfies FigureData }));
    return tr;
  };
  const known = (): Array<{ x: Indicator; r: CountryRow }> => {
    const rows = new Map(countries.get(room.view().code).value?.rows.map((r) => [r.id, r]));
    return room.list().flatMap((x) => {
      const r = rows.get(x.id);
      return r ? [{ x, r }] : [];
    });
  };

  return {
    el,
    draw: () => {
      drawHead();
      const got = countries.get(room.view().code);
      const rows = known();
      const left = got.value?.left ?? 0;
      setText(state, got.error ? t('ec.failed', { error: got.error }) : got.waits ? t('ec.loading') : left > 0 ? t('ec.country.left', { n: left }) : '');
      state.hidden = state.textContent === '';
      const back = document.activeElement instanceof HTMLElement && table.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
      const topics = [...new Set(rows.map(({ x }) => x.topic))];
      table.hidden = rows.length === 0;
      table.replaceChildren(
        h(
          'table',
          null,
          h('thead', null, h('tr', null, COLUMNS.map((c) => h('th', { scope: 'col', data: { col: c } }, t(`ec.col.${c}`))))),
          topics.map((topic) => h('tbody', null, h('tr', { class: 'ec-topic' }, h('th', { scope: 'rowgroup', colSpan: COLUMNS.length }, t(`ec.topic.${topic}`))), rows.filter(({ x }) => x.topic === topic).map(({ x, r }) => row(x, r)))),
        ),
      );
      const said = wordsOf(rows.filter(({ x, r }) => x.source === BANKS && r.value !== undefined).map(({ r }) => r.from));
      words.replaceChildren(...said);
      words.hidden = said.length === 0;
      if (back) table.querySelector<HTMLElement>(`[data-id="${CSS.escape(back)}"]`)?.focus({ preventScroll: true });
    },
    sheet: (): Sheet | null => {
      const rows = known().filter(({ r }) => r.value !== undefined);
      if (rows.length === 0) return null;
      return {
        name: `economy-${room.view().code}`,
        head: [t('ec.col.figure'), t('ec.unit'), t('ec.col.period'), t('ec.col.value'), t('ec.col.before'), t('ec.col.rank'), t('ec.rank.of'), t('ec.col.source')],
        rows: rows.map(({ x, r }) => [titleOf(x.id), unitOf(x.unit), r.date ?? null, r.value ?? null, r.prev ?? null, r.rank ?? null, r.of ?? null, r.from]),
      };
    },
    image: () => null,
    destroy: () => undefined,
  };
}
