import { describe, expect, it } from 'vitest';
import type { ContextEntry, MenuSection } from '../core/contextmenu';
import { BARS, GENERAL, shaped } from './menu-shape';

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
