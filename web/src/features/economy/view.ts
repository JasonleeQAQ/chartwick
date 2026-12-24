import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { compactItems, commandItem, openMenu, type MenuItem } from '../../ui/menu';
import { pill } from '../calendar/parts';
import { zoneNow } from '../calendar/state';
import { dateAt, dateText } from '../calendar/week';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { pageSwitch } from '../world/switch';
import { createCountryPart } from './country-part';
import { askList, countries, indicators, news } from './data';
import './economy.css';
import { BANKS, nameOf, officeName, periodText, titleOf, unitOf } from './look';
import { createMapPart } from './map-part';
import { registerEconomyMenus } from './menus';
import { placeOf, REGIONS, type Figures, type Indicator } from './model';
import type { Part, Room } from './room';
import { economy, VIEWS, type ViewId } from './state';
import { createTablePart } from './table-part';
import { createTimeline } from './timeline';
import { banksOf, wordsOf } from './words';

const PARTS: Record<ViewId, (room: Room) => Part> = { map: createMapPart, table: createTablePart, country: createCountryPart };
const LICENCE: Record<string, string> = { 'World Bank': 'CC BY 4.0', Eurostat: 'CC BY 4.0' };
const day = (sec: number): string => dateText(dateAt(sec, zoneNow()), 0);
/** Of an indicator the note is there only where the name does not say it all. */
const noteOf = (id: string): string => (t(`ec.note.${id}`) === `ec.note.${id}` ? '' : t(`ec.note.${id}`));

/** The economies of all countries: a map, a table with a picture over time, and a page for each country. */
export function createEconomy(status: Status): View {
  const off = new Disposer();
  let list: Indicator[] = [];
  let listFailed = '';
  let part: Part | null = null;
  let now: ViewId | null = null;
  /** The name of the period that was chosen, '' for the newest. An indicator by the month goes on where one by the year stood. */
  let chosen = '';
  let id = '';

  const room: Room = {
    view: economy.get,
    list: () => list,
    got: () => indicators.get(economy.get().id),
    at: () => {
      const f = room.got().value;
      return f ? placeOf(f, chosen) : 0;
    },
    setAt: (i) => {
      const f = room.got().value;
      if (!f) return;
      chosen = i === null ? '' : f.name(Math.max(0, Math.min(f.n - 1, i)));
      draw();
    },
    step: null,
    marked: '',
  };

  const views = new Map(VIEWS.map((v) => [v, h('button', { type: 'button', class: 'mk-market', data: { view: v }, on: { click: () => commands.run('economy.view', v) } }, t(`ec.view.${v}`))] as const));
  const what = pill('indicator', 'ec.indicator', (el) => {
    const items = [...new Set(list.map((x) => x.topic))].map((topic): MenuItem => ({
      label: `ec.topic.${topic}`,
      submenu: () => compactItems(list.filter((x) => x.topic === topic).map((x) => commandItem('economy.indicator', { arg: x.id, label: titleOf(x.id), icon: '' }))),
    }));
    openMenu(el, items, { sheet: true, title: t('ec.indicator') });
  });
  const where = pill('region', 'ec.region', (el) => openMenu(el, compactItems(['', ...REGIONS].map((r) => commandItem('economy.region', { arg: r, label: `ec.region.${r || 'all'}`, icon: '' }))), { sheet: true, title: t('ec.region') }));
  const button = (act: string, title: string, sign: string, command: string): HTMLButtonElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(title), data: { act }, on: { click: () => commands.run(command) } }, icon(sign));
  const save = button('export', 'ec.export', 'download', 'economy.export');
  const shoot = button('image', 'ec.image', 'camera', 'economy.image');
  const notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  const title = h('h2');
  const unit = h('span', { class: 'ec-muted' });
  const note = h('span', { class: 'ec-muted ec-note' });
  const timeline = createTimeline(room);
  const head = h('div', { class: 'ec-head' }, h('div', { class: 'ec-title' }, title, unit, note), timeline.el);
  const waiting = h('p', { class: 'ec-wait', role: 'status', hidden: true });
  const body = h('div', { class: 'ec-body' });
  const source = h('footer', { class: 'ec-source' });
  const el = h(
    'div',
    { class: 'mk-view ec' },
    h('div', { class: 'mk-bar' }, pageSwitch('economy'), h('div', { class: 'mk-markets', role: 'group', 'aria-label': t('ec.view') }, [...views.values()]), what.el, where.el, h('span', { class: 'spacer' }), save, shoot),
    notice,
    head,
    waiting,
    body,
    source,
  );

  menuTarget(el, () => (economy.get().view === 'country' ? null : { target: 'economy.map', title: titleOf(economy.get().id) }));

  const drawSource = (f: Figures | undefined): void => {
    if (!f) return source.replaceChildren();
    const { source: from, also, link, code, asOf, updated } = f.of;
    const name = from === 'World Bank' ? t('ec.source.worldbank') : officeName(from);
    const both = also ? t('ec.source.both', { a: name, b: also }) : name;
    source.replaceChildren(
      `${t('ec.source')}: `,
      h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, both),
      [``, code, LICENCE[from], updated && t('ec.source.changed', { date: dateText(updated, 0) }), asOf ? t('ec.source.read', { date: day(asOf) }) : '', t('ec.source.gaps')].filter((x, i) => i === 0 || Boolean(x)).join(' · '),
      ...(from === BANKS ? [h('p', null, t('ec.source.banks.which')), ...wordsOf(banksOf(f))] : []),
    );
  };
  const drawAll = (): void => {
    const v = economy.get();
    const ofCountry = v.view === 'country';
    if (v.id !== id) {
      id = v.id;
      room.step = null;
    }
    const x = list.find((k) => k.id === v.id);
    if (list.length && !x) return economy.set({ id: list[0].id });
    for (const [name, b] of views) {
      b.classList.toggle('active', name === v.view);
      b.setAttribute('aria-pressed', String(name === v.view));
    }
    what.set(titleOf(v.id));
    where.set(v.region && t(`ec.region.${v.region}`));
    what.el.hidden = where.el.hidden = head.hidden = ofCountry;
    shoot.hidden = ofCountry;
    const got = ofCountry ? null : room.got();
    const f = got?.value;
    setText(title, titleOf(v.id));
    setText(unit, x ? unitOf(x.unit) : '');
    setText(note, noteOf(v.id));
    const empty = f !== undefined && f.n === 0;
    const error = got?.error ?? listFailed;
    const silent = f?.of.state === 'unavailable';
    const missing = f?.of.missing ?? [];
    setText(notice, error ? t('ec.failed', { error }) : silent ? t(empty ? 'ec.unavailable.empty' : 'ec.unavailable', { source: officeName(f.of.source), date: day(f.of.asOf) }) : missing.length > 0 ? t('ec.missing', { names: missing.map(nameOf).join(t('ec.comma')) }) : '');
    notice.hidden = notice.textContent === '';
    waiting.hidden = got?.waits !== true;
    setText(waiting, waiting.hidden ? '' : t('ec.loading'));
    drawSource(f);
    source.hidden = ofCountry || !f;
    if (now !== v.view) {
      part?.destroy();
      now = v.view;
      part = PARTS[now](room);
      body.replaceChildren(part.el);
    }
    timeline.draw();
    part?.draw();
    status.plain(f && f.n > 0 ? `${officeName(f.of.source)} · ${periodText(f.name(room.at()))}` : '');
  };
  const draw = perFrame(drawAll);

  const askNames = (): void =>
    void askList().then(
      (all) => {
        list = all;
        listFailed = '';
        draw();
      },
      (err: Error) => {
        listFailed = err.message;
        draw();
      },
    );
  off.add(registerEconomyMenus(room, () => part), economy.on(draw), news.on('changed', () => draw()), news.on('due', () => {
    if (list.length === 0) askNames();
    if (!document.hidden) draw();
  }), () => draw.cancel(), () => timeline.destroy(), () => part?.destroy());
  askNames();
  drawAll();
  return {
    el,
    refresh: () => {
      indicators.forget();
      countries.forget();
      askNames();
      draw();
    },
    destroy: () => off.dispose(),
  };
}
