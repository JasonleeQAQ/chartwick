import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import '../graphs/graphs.css';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { captioned } from '../graphs/picture';
import { sample } from '../graphs/sample';
import { MOST } from '../graphs/state';
import { niceTicks } from '../strategy/format';
import { createPlot } from '../strategy/plot';
import { historyOf, isLonely, linesOf, type Lines } from './lines';
import { axisText, cellText, changeText, nameOf, officeName, periodText, titleOf, unitOf, valueText } from './look';
import { continentOf, isGroup, periodName, rowsOf, sorted, type Figures, type SortBy, type TableRow } from './model';
import { pickCountry } from './pick';
import type { Part, PlaceData, Room, Sheet } from './room';
import { wordsText } from './bank-words';
import { sheetOf } from './sheet';
import { spark } from './spark';
import { RANGES, SCALES } from './state';
import { banksOf } from './words';

const colorOf = (slot: number): string => `--gr-${slot + 1}`;
const COLUMNS = ['rank', 'name', 'value', 'before', 'change', 'line'] as const;

/** One indicator: up to nine countries over time, and below them all countries of a period */
export function createTablePart(room: Room): Part {
  let shown: Lines = { from: 0, n: 0, lines: [], missing: [] };
  const plot = createPlot({ label: t('ec.picture'), onPick: (i) => shown.n > 0 && room.setAt(shown.from + i) });
  const chips = h('div', { class: 'gr-chips', role: 'group', 'aria-label': t('ec.picture') });
  const empty = h('p', { class: 'gr-empty', hidden: true });
  const note = h('p', { class: 'ec-muted', hidden: true });
  const choice = (name: 'years' | 'scale', command: string, all: ReadonlyArray<string | number>): HTMLElement =>
    h('div', { class: 'gr-choice', role: 'group', 'aria-label': t(`ec.${name}`) }, all.map((x) => h('button', { type: 'button', class: 'mk-pill', data: { [name]: String(x) }, on: { click: () => commands.run(command, x) } }, t(`ec.${name}.${x}`))));
  const years = choice('years', 'economy.years', RANGES);
  const scale = choice('scale', 'economy.scale', SCALES);
  const box = h('section', { class: 'gr-box', 'aria-label': t('ec.picture') }, plot.el, empty);
  menuTarget(box, () => ({ target: 'economy.lines', title: t('ec.picture') }));
  const table = h('div', { class: 'gr-table ec-table' });
  menuTarget(table, () => ({ target: 'economy.map', title: t('ec.list') }));
  const el = h('div', { class: 'ec-scroll', tabIndex: -1 }, chips, h('div', { class: 'gr-tools' }, years, scale), box, note, table);
  const inside = (code: string): boolean => {
    const { region } = room.view();
    return region === '' || continentOf(code) === region;
  };

  const drawPicture = (f: Figures): void => {
    const v = room.view();
    shown = linesOf(f, v);
    const { from, n, lines, missing } = shown;
    const unit = f.of.unit;
    chips.replaceChildren(
      ...v.picks.map((p) => {
        const name = nameOf(p.id);
        const chip = h('span', { class: `mk-pill gr-chip${missing.includes(p.id) ? ' ec-missing' : ''}`, data: { pick: p.id } }, sample({ color: colorOf(p.slot), dash: [] }), h('span', { class: 'mk-pill-text' }, name), h('button', { type: 'button', class: 'mk-pill-x', 'aria-label': t('ec.compare.remove', { name }), on: { click: () => commands.run('economy.compare', p.id) } }, icon('x')));
        menuTarget(chip, () => ({ target: 'economy.country', title: name, data: { code: p.id } satisfies PlaceData }));
        return chip;
      }),
      pickCountry({ label: t('ec.compare.add'), disabled: v.picks.length >= MOST, chosen: '', pick: (code) => commands.run('economy.compare', code) }),
    );
    for (const [group, now] of [[years, v.years], [scale, v.scale]] as const) {
      for (const b of group.children as HTMLCollectionOf<HTMLElement>) {
        const on = Object.values(b.dataset)[0] === String(now);
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
    }
    const why = v.picks.length === 0 ? 'empty' : lines.length === 0 ? 'nothing' : '';
    empty.hidden = why === '';
    setText(empty, why && t(`ec.compare.${why}`));
    plot.el.hidden = why !== '';
    note.hidden = missing.length === 0 || why !== '';
    setText(note, note.hidden ? '' : t('ec.compare.missing', { names: missing.map(nameOf).join(', ') }));
    const name = (i: number): string => periodText(periodName(f.first + from + i, f.of.step));
    const indexed = v.scale === 'indexed';
    plot.set({
      n: lines.length ? n : 0,
      panes: [
        {
          share: 1,
          title: `${titleOf(f.of.id)} · ${indexed ? t('ec.scale.indexed') : unitOf(unit)}`,
          format: (x) => (indexed ? String(Number(x.toPrecision(6))) : axisText(unit, x)),
          ticks: niceTicks,
          ...(indexed ? { level: 100 } : {}),
          series: lines.map((l) => ({ label: nameOf(l.code), color: colorOf(l.slot), kind: 'line', y: l.y, dots: isLonely(l.y) || n <= 12 })),
        },
      ],
      label: (i) => (f.of.step === 'year' || n <= 24 ? name(i) : periodName(f.first + from + i, f.of.step).slice(0, 4)),
      tip: (i) => ({
        title: name(i),
        rows: lines
          .filter((l) => l.own[i] !== null)
          .sort((a, b) => (b.y[i] as number) - (a.y[i] as number))
          .map((l) => ({ label: nameOf(l.code), value: valueText(unit, l.own[i]) + (indexed ? ` · ${(l.y[i] as number).toFixed(1)}` : ''), color: colorOf(l.slot) })),
      }),
    });
  };

  const lineOf = (f: Figures, r: TableRow): string => [r.name, titleOf(f.of.id), periodText(f.name(room.at())), valueText(f.of.unit, r.value), r.rank !== null && t('ec.rank', { rank: r.rank, of: f.order(room.at()).size })].filter(Boolean).join(' · ');
  const drawTable = (f: Figures): void => {
    const v = room.view();
    const i = room.at();
    const unit = f.of.unit;
    const rows = sorted(rowsOf(f, i, nameOf, (code) => (isGroup(code) ? v.region === '' : inside(code))), v.sort.by, v.sort.up);
    const had = document.activeElement instanceof HTMLElement && table.contains(document.activeElement) ? document.activeElement : null;
    const back = had?.closest<HTMLElement>('[data-code]')?.dataset.code;
    const sorting = had?.dataset.sort;
    const head = (col: (typeof COLUMNS)[number]): HTMLElement => {
      const by = col as SortBy;
      const text = col === 'value' ? `${periodText(f.name(i))}, ${unitOf(unit)}` : t(`ec.col.${col}`);
      if (col !== 'name' && col !== 'value' && col !== 'change') return h('th', { scope: 'col', data: { col } }, text);
      const on = v.sort.by === by;
      return h('th', { scope: 'col', 'aria-sort': on ? (v.sort.up ? 'ascending' : 'descending') : undefined, data: { col } }, h('button', { type: 'button', class: `mk-sort${on ? ' on' : ''}`, data: { sort: col }, on: { click: () => commands.run('economy.sort', col) } }, text, on ? icon(v.sort.up ? 'arrow-up' : 'arrow-down') : null));
    };
    const line = (r: TableRow): HTMLElement => {
      const before = f.before(r.code, i);
      const pick = v.picks.find((p) => p.id === r.code);
      const change = changeText(unit, r.change);
      const tr = h(
        'tr',
        { tabIndex: 0, class: r.rank === null ? 'group' : '', data: { code: r.code }, on: { click: () => commands.run('economy.compare', r.code), dblclick: () => commands.run('economy.country', r.code), keydown: (ev) => ev.key === 'Enter' && commands.run('economy.country', r.code) } },
        h('td', { data: { col: 'rank' } }, r.rank === null ? '' : String(r.rank)),
        h('th', { scope: 'row' }, h('i', { class: 'st-dot', style: pick ? { background: `var(${colorOf(pick.slot)})` } : { background: 'transparent' } }), r.name),
        h('td', { data: { col: 'value' } }, cellText(unit, r.value)),
        h('td', { data: { col: 'before' }, ...(before ? { tip: periodText(f.name(before.i)) } : {}) }, cellText(unit, before?.v ?? null)),
        h('td', { data: { col: 'change' } }, change),
        h('td', { data: { col: 'line' } }, spark(historyOf(f, r.code, i))),
      );
      menuTarget(tr, () => ({ target: 'economy.country', title: r.name, data: { code: r.code, value: valueText(unit, r.value), line: lineOf(f, r) } satisfies PlaceData }));
      return tr;
    };
    table.replaceChildren(h('table', null, h('thead', null, h('tr', null, COLUMNS.map(head))), h('tbody', null, rows.map(line))));
    if (sorting) table.querySelector<HTMLElement>(`[data-sort="${sorting}"]`)?.focus({ preventScroll: true });
    else if (back) table.querySelector<HTMLElement>(`[data-code="${CSS.escape(back)}"]`)?.focus({ preventScroll: true });
  };

  const linesSheet = (): Sheet | null => {
    const f = room.got().value;
    if (!f || shown.lines.length === 0) return null;
    return {
      name: `${f.of.id}-${shown.lines.map((l) => l.code).join('-')}`,
      head: [t('ec.col.period'), ...shown.lines.map((l) => `${nameOf(l.code)} (${unitOf(f.of.unit)})`)],
      rows: Array.from({ length: shown.n }, (_, i) => [f.name(shown.from + i), ...shown.lines.map((l) => l.own[i])]),
    };
  };
  return {
    el,
    draw: () => {
      const f = room.got().value;
      el.hidden = !f || f.n === 0;
      if (!f || f.n === 0) return;
      drawPicture(f);
      drawTable(f);
    },
    sheet: (which) => (which === 'lines' ? linesSheet() : sheetOf(room, inside)),
    image: () => {
      const f = room.got().value;
      if (!f || shown.lines.length === 0) return null;
      return captioned(plot.image(), { title: titleOf(f.of.id), note: `${unitOf(f.of.unit)} · ${t(`ec.scale.${room.view().scale}`)} · ${officeName(f.of.source)}`, words: wordsText(banksOf(f, shown.lines.map((l) => l.code))), items: shown.lines.map((l) => ({ text: nameOf(l.code), color: colorOf(l.slot), dash: [] })), css: getComputedStyle(plot.el) });
    },
    destroy: () => plot.destroy(),
  };
}
