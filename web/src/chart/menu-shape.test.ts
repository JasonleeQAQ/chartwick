import { describe, expect, it } from 'vitest';
import type { ContextEntry, MenuSection } from '../core/contextmenu';
import { BARS, BARS_TOUCH, DRAWING, DRAWING_TOUCH, GENERAL, GENERAL_TOUCH, INDICATOR, INDICATOR_TOUCH, PANE, PRICE_AXIS, PRICE_AXIS_TOUCH, shaped, WATCH_COLUMN, WATCH_LIST, WATCH_ROW, WATCH_ROW_TOUCH } from './menu-shape';

const c = (command: string): ContextEntry => ({ command });
const section = (id: string, ...commands: string[]): MenuSection => ({ id, order: 0, items: commands.map(c) });
const ids = (items: ReadonlyArray<ContextEntry | 'separator' | null | false | undefined>): string[] =>
  items.flatMap((i) => (!i || i === 'separator' ? [] : 'command' in i ? [i.command] : 'submenu' in i ? ids(i.submenu) : []));

describe('the shape of the big menus', () => {
  it('has alert, orders and settings first', () => {
    const got = shaped(GENERAL, [section('view', 'chart.goTo', 'chart.reset'), section('settings', 'chart.settings'), section('trade', 'paper.at', 'paper.at', 'paper.order'), section('alert', 'alert.create')]);
    expect(ids(got.flatMap((s) => s.items)).slice(0, 6)).toEqual(['alert.create', 'paper.at', 'paper.at', 'paper.order', 'chart.settings', 'chart.reset']);
  });

  it('loses nothing: an entry nobody has heard of is under More', () => {
    const given = [section('alert', 'alert.create'), section('new', 'some.thing', 'other.thing'), section('look', 'look.new', 'portfolio.marks'), section('type', 'profile.option')];
    for (const shape of [GENERAL, BARS]) {
      const got = shaped(shape, given);
      expect(ids(got.flatMap((s) => s.items)).sort()).toEqual(given.flatMap((s) => ids(s.items)).sort());
      const more = got.at(-1)?.items.find((i) => i && 'submenu' in i && i.label === 'menu.more');
      expect(more && 'submenu' in more && ids(more.submenu)).toEqual(expect.arrayContaining(['some.thing', 'other.thing']));
    }
  });

  it('loses nothing in the other menus either, and has the alert before the look of an indicator’s pane', () => {
    const given = [section('new', 'some.thing'), section('view', 'chart.reset'), section('alert', 'alert.create', 'alert.other'), section('trade', 'paper.at'), section('look', 'look.new'), section('remove', 'x.remove'), section('settings', 'x.settings'), section('list', 'list.a', 'list.b')];
    for (const shape of [GENERAL_TOUCH, BARS_TOUCH, INDICATOR_TOUCH, PRICE_AXIS_TOUCH, DRAWING_TOUCH, WATCH_ROW_TOUCH, PANE, PRICE_AXIS, DRAWING, INDICATOR, WATCH_ROW, WATCH_LIST, WATCH_COLUMN]) {
      expect(ids(shaped(shape, given).flatMap((s) => s.items)).sort()).toEqual(given.flatMap((s) => ids(s.items)).sort());
    }
    expect(ids(shaped(PANE, given).flatMap((s) => s.items))[0]).toBe('alert.create');
  });

  it('has settings, hiding and removing of a drawing and an indicator right after the alert', () => {
    const drawing = [section('look', 'drawing.order'), section('remove', 'drawing.lock', 'drawing.remove'), section('settings', 'drawing.settings'), section('alert', 'alert.create')];
    expect(ids(shaped(DRAWING, drawing).flatMap((s) => s.items))).toEqual(['alert.create', 'drawing.settings', 'drawing.lock', 'drawing.remove', 'drawing.order']);
    const indicator = [section('copy', 'indicator.copy'), section('remove', 'indicator.visible', 'indicator.remove'), section('settings', 'indicator.reset', 'indicator.settings'), section('alert', 'alert.create')];
    expect(ids(shaped(INDICATOR, indicator).flatMap((s) => s.items))).toEqual(['alert.create', 'indicator.settings', 'indicator.visible', 'indicator.remove', 'indicator.copy', 'indicator.reset']);
  });

  it('has what is done with an indicator first where it is held with a finger', () => {
    const given = [section('alert', 'alert.create'), section('look', 'look.new'), section('settings', 'indicator.settings', 'indicator.visible'), section('remove', 'indicator.remove')];
    expect(ids(shaped(INDICATOR_TOUCH, given).flatMap((s) => s.items)).slice(0, 4)).toEqual(['indicator.settings', 'indicator.visible', 'indicator.remove', 'alert.create']);
  });

  it('has the alerts on a footprint beside the other one', () => {
    const print: ContextEntry = { label: 'alert.new.print', submenu: [c('alert.create')] };
    for (const shape of [GENERAL, BARS]) expect(shaped(shape, [{ id: 'alert', order: 0, items: [c('alert.create'), print] }])[0].items).toEqual([c('alert.create'), print]);
  });

  it('keeps what a right click on a session or a level of a profile offers with the type of the chart', () => {
    const got = shaped(BARS, [section('level', 'profile.option'), section('session', 'profile.settings'), section('profile', 'profile.merge'), section('type', 'type.own')]);
    const type = got.at(-1)?.items.find((i) => i && 'submenu' in i && i.label === 'menu.typeOptions');
    expect(type && 'submenu' in type && ids(type.submenu)).toEqual(['profile.option', 'profile.settings', 'profile.merge', 'type.own']);
  });

  it('makes no submenu for one entry', () => {
    const got = shaped(GENERAL, [section('cell', 'layout.single')]);
    expect(got.flatMap((s) => s.items)).toEqual([c('layout.single')]);
  });
});
