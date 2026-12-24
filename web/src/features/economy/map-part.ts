import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { cellText, nameOf, officeName, periodText, stepText, titleOf, unitOf, valueText } from './look';
import { createMap } from './map';
import { continentOf, inkOf, isGroup, rowsOf, sorted, stepOf, type Figures } from './model';
import { framed } from './picture';
import type { Part, PlaceData, Room, Sheet } from './room';
import { askShapes } from './shapes';
import { sheetOf } from './sheet';
import { wordsText } from './bank-words';
import { banksOf } from './words';

/** The map with its legend, and beside it the countries from the highest value to the lowest */
export function createMapPart(room: Room): Part {
  let gone = false;
  let region: string | null = null;
  const tip = h('div', { class: 'ec-tip', hidden: true });
  const inside = (code: string): boolean => {
    const only = room.view().region;
    return only === '' || continentOf(code) === only;
  };
  const stepNow = (f: Figures, code: string): number | null => {
    const v = f.value(code, room.at());
    return v === null ? null : stepOf(f.scale(), v);
  };

  /** What is said of a country under the pointer and in its menu */
  const about = (code: string): { value: string; rank: string; data: PlaceData } => {
    const f = room.got().value;
    if (!f) return { value: '', rank: '', data: { code } };
    const [i, unit] = [room.at(), f.of.unit];
    const v = f.value(code, i);
    const order = f.order(i);
    const rank = order.get(code);
    const value = valueText(unit, v);
    const said = rank === undefined ? '' : t('ec.rank', { rank, of: order.size });
    if (v === null) return { value: t('ec.none', { period: periodText(f.name(i)) }), rank: '', data: { code } };
    return { value, rank: said, data: { code, value, line: [nameOf(code), titleOf(f.of.id), periodText(f.name(i)), value, said].filter(Boolean).join(' · ') } };
  };
  const over = (code: string | null, x: number, y: number): void => {
    tip.hidden = code === null;
    if (code === null) return;
    const { value, rank } = about(code);
    tip.replaceChildren(h('b', null, nameOf(code)), h('span', null, value), rank ? h('small', null, rank) : '');
    const r = map.el.getBoundingClientRect();
    const [w, hgt] = [tip.offsetWidth, tip.offsetHeight];
    tip.style.left = `${Math.max(4, Math.min(r.width - w - 4, x - r.left + 14))}px`;
    tip.style.top = `${Math.max(4, y - r.top + 16 + hgt > r.height ? y - r.top - hgt - 10 : y - r.top + 16)}px`;
  };
  const mark = (code: string, look = false): void => {
    room.marked = code;
    map.mark(code);
    list.querySelector('.on')?.classList.remove('on');
    const row = list.querySelector<HTMLElement>(`[data-code="${CSS.escape(code)}"]`);
    row?.classList.add('on');
    // On a phone the list is below the map in the same page, which must not go out of sight.
    if (look && list.scrollHeight > list.clientHeight + 1) row?.scrollIntoView({ block: 'nearest' });
  };
  const open = (code: string): void => {
    if (!code.startsWith('x-')) commands.run('economy.country', code);
  };
  const map = createMap({ label: t('ec.map'), over, pick: (code) => mark(code ?? '', true), open });
  const placeMenu = (code: string): { target: 'economy.country'; title: string; data: PlaceData } => ({ target: 'economy.country', title: nameOf(code), data: about(code).data });
  menuTarget(map.el, (p) => {
    const code = p.origin === 'keyboard' ? room.marked : map.at(p.x, p.y);
    tip.hidden = true;
    return code && !code.startsWith('x-') ? placeMenu(code) : { target: 'economy.map', title: t('ec.map') };
  });

  const act = (id: string, command: string, sign: string, arg?: unknown): HTMLButtonElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(`ec.zoom.${id}`), data: { zoom: id }, on: { click: () => commands.run(command, arg) } }, icon(sign));
  const tools = h('div', { class: 'ec-zoom' }, act('in', 'economy.zoom', 'plus', 1.6), act('out', 'economy.zoom', 'minus', 1 / 1.6), act('all', 'economy.whole', 'globe'));
  const broken = h('p', { class: 'ec-broken', hidden: true }, t('ec.map.failed'));
  const legend = h('div', { class: 'ec-legend', role: 'group', 'aria-label': t('ec.legend') });
  const count = h('span', { class: 'ec-muted' });
  const list = h('div', { class: 'ec-list', role: 'list', 'aria-label': t('ec.list'), tabIndex: -1 });
  const el = h(
    'div',
    { class: 'ec-map-part' },
    h('div', { class: 'ec-map-side' }, h('div', { class: 'ec-map-box' }, map.el, tools, tip, broken), legend, h('p', { class: 'ec-muted ec-borders' }, t('ec.map.borders'))),
    h('section', { class: 'ec-list-side', 'aria-label': t('ec.list') }, count, list),
  );
  menuTarget(legend, () => ({ target: 'economy.map', title: t('ec.legend') }));
  menuTarget(list, () => ({ target: 'economy.map', title: t('ec.list') }));

  askShapes().then(
    (s) => {
      if (gone) return;
      map.fill(s);
      region = null;
      follow();
    },
    () => (broken.hidden = gone),
  );
  /** Goes to the region when another one was chosen */
  function follow(): void {
    const { region: now } = room.view();
    if (region === now) return;
    region = now;
    map.goTo(now || null);
  }

  const drawLegend = (f: Figures): void => {
    const s = f.scale();
    const order = f.order(room.at());
    const counts = new Array<number>(s.breaks.length + 1).fill(0);
    for (const code of order.keys()) if (inside(code)) counts[stepNow(f, code) ?? 0]++;
    const step = (i: number): HTMLElement => {
      const text = stepText(f.of.unit, s.breaks, i);
      const b = h(
        'button',
        { type: 'button', class: `ec-step${room.step === i ? ' on' : ''}`, 'aria-pressed': String(room.step === i), tip: t(counts[i] === 1 ? 'ec.count.one' : 'ec.count', { n: counts[i] }), data: { step: String(i) }, on: { click: () => commands.run('economy.step', i) } },
        h('i', { style: { background: `var(${inkOf(s, i)})` } }),
        h('span', null, text),
      );
      menuTarget(b, () => ({ target: 'economy.step', title: `${titleOf(f.of.id)}: ${text}`, data: { step: i, names: [...order.keys()].filter((c) => inside(c) && stepNow(f, c) === i).map((c) => `${nameOf(c)}\t${valueText(f.of.unit, f.value(c, room.at()))}`) } }));
      return b;
    };
    legend.replaceChildren(...(order.size ? s.breaks.concat(0).map((_, i) => step(i)) : []), h('span', { class: 'ec-step none' }, h('i'), h('span', null, t('ec.legend.none'))));
  };

  const drawList = (f: Figures): void => {
    const rows = sorted(rowsOf(f, room.at(), nameOf, (code) => (isGroup(code) ? room.view().region === '' && room.step === null : inside(code) && (room.step === null || stepNow(f, code) === room.step))), 'value', false);
    const n = rows.filter((r) => r.rank !== null).length;
    setText(count, `${t(n === 1 ? 'ec.count.one' : 'ec.count', { n })} · ${unitOf(f.of.unit)}`);
    const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset.code : undefined;
    list.replaceChildren(
      ...rows.map((r) => {
        const row = h(
          'div',
          {
            class: `ec-row${r.rank === null ? ' group' : ''}${r.code === room.marked ? ' on' : ''}`,
            role: 'listitem',
            tabIndex: 0,
            data: { code: r.code },
            on: {
              click: () => mark(r.code),
              dblclick: () => open(r.code),
              keydown: (ev) => {
                const to = ev.key === 'ArrowDown' ? row.nextElementSibling : ev.key === 'ArrowUp' ? row.previousElementSibling : null;
                if (ev.key === 'Enter') open(r.code);
                else if (!to) return;
                ev.preventDefault();
                if (!to) return;
                (to as HTMLElement).focus();
                mark((to as HTMLElement).dataset.code ?? '');
              },
            },
          },
          h('span', { class: 'ec-rank' }, r.rank === null ? '' : String(r.rank)),
          h('i', { style: r.rank === null ? {} : { background: `var(${inkOf(f.scale(), stepOf(f.scale(), r.value))})` } }),
          h('span', { class: 'ec-name' }, r.name),
          h('span', { class: 'ec-value' }, cellText(f.of.unit, r.value)),
        );
        menuTarget(row, () => placeMenu(r.code));
        return row;
      }),
    );
    if (had) list.querySelector<HTMLElement>(`[data-code="${CSS.escape(had)}"]`)?.focus({ preventScroll: true });
  };

  return {
    el,
    draw: () => {
      const f = room.got().value;
      tip.hidden = true;
      map.paint({
        ink: (code) => {
          const step = f ? stepNow(f, code) : null;
          return f && step !== null ? inkOf(f.scale(), step) : null;
        },
        weak: (code) => !inside(code) || (room.step !== null && f !== undefined && stepNow(f, code) !== room.step),
      });
      follow();
      if (f) {
        drawLegend(f);
        drawList(f);
      } else [legend, list].forEach((x) => x.replaceChildren());
    },
    sheet: (): Sheet | null => sheetOf(room, inside),
    image: () => {
      const f = room.got().value;
      if (!f) return null;
      const s = f.scale();
      return framed(map.image(), map.el, {
        title: `${titleOf(f.of.id)} · ${periodText(f.name(room.at()))}`,
        items: [...s.breaks.concat(0).map((_, i) => ({ text: stepText(f.of.unit, s.breaks, i), color: inkOf(s, i) })), { text: t('ec.legend.none'), color: '--ec-none' }],
        note: [`${unitOf(f.of.unit)} · ${officeName(f.of.source)} · ${t('ec.map.borders')}`, wordsText(banksOf(f, f.codes.filter((code) => f.value(code, room.at()) !== null)))].filter(Boolean).join(' · '),
      });
    },
    goTo: (what) => {
      if (what) mark(what, true);
      map.goTo(what);
      if (what) map.el.scrollIntoView({ block: 'nearest' });
    },
    zoom: map.zoom,
    zoomed: map.zoomed,
    destroy: () => {
      gone = true;
      map.destroy();
    },
  };
}
