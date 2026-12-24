import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from './commands';
import { ContextMenus, isItem, type MenuContext } from './contextmenu';

const at = (more: Partial<MenuContext> = {}): MenuContext => ({ target: 'chart.empty', x: 0, y: 0, origin: 'mouse', ...more });
const make = (): { commands: CommandRegistry; menus: ContextMenus } => {
  const commands = new CommandRegistry();
  return { commands, menus: new ContextMenus(commands) };
};
const ids = (items: ReturnType<ContextMenus['build']>): string[] => items.map((i) => (i === 'separator' ? '|' : 'header' in i ? `# ${i.header}` : 'swatches' in i ? ids(i.swatches) : i.id)).flat();

afterEach(() => vi.restoreAllMocks());

describe('context menus', () => {
  it('merges sections of several providers in order and separates them', () => {
    const { commands, menus } = make();
    for (const id of ['a', 'b', 'c', 'd']) commands.register({ id, title: id, category: 'chart', run: () => undefined });
    menus.register('chart.empty', () => [
      { id: 'late', order: 90, items: [{ command: 'd' }] },
      { id: 'first', order: 10, items: [{ command: 'a' }] },
    ]);
    menus.register(['chart.empty', 'chart.pane'], () => [{ id: 'first', order: 10, items: [{ command: 'b' }] }]);
    const off = menus.register('chart.empty', () => [{ id: 'mid', order: 50, items: [{ command: 'c' }] }]);
    expect(ids(menus.build(at()))).toEqual(['a', 'b', '|', 'c', '|', 'd']);
    off();
    expect(ids(menus.build(at()))).toEqual(['a', 'b', '|', 'd']);
    expect(ids(menus.build(at({ target: 'chart.pane' })))).toEqual(['b']);
  });

  it('keeps a menu asked for early until every provider is there, and opens only the last one', async () => {
    const { commands, menus } = make();
    const shown: string[][] = [];
    menus.setRenderer((ctx, items) => void shown.push([ctx.target, ...ids(items)]));
    commands.register({ id: 'a', title: 'a', category: 'chart', run: () => undefined });
    let ready = (): void => undefined;
    menus.more = new Promise<void>((ok) => (ready = ok)).then(() => void (menus.more = null));
    expect(menus.open(at())).toBe(true);
    expect(menus.open(at({ target: 'chart.pane' }))).toBe(true);
    expect(shown).toEqual([]);
    menus.register(['chart.empty', 'chart.pane'], () => [{ id: 'x', order: 1, items: [{ command: 'a' }] }]);
    ready();
    await vi.waitFor(() => expect(shown).toEqual([['chart.pane', 'a']]));
    expect(menus.open(at())).toBe(true);
    expect(shown.at(-1)).toEqual(['chart.empty', 'a']);
  });

  it('leaves out what no command stands behind, and empty submenus and sections', () => {
    const { commands, menus } = make();
    commands.register({ id: 'real', title: 'real', category: 'chart', run: () => undefined });
    menus.register('chart.empty', () => [
      { id: '1', order: 1, items: [{ command: 'missing' }, null, false] },
      { id: '2', order: 2, items: [{ label: 'sub', submenu: [{ command: 'missing' }, 'separator'] }] },
      { id: '3', order: 3, items: [{ label: 'sub', submenu: ['separator', { command: 'real' }, 'separator', { command: 'missing' }] }] },
    ]);
    const items = menus.build(at());
    expect(ids(items)).toEqual(['sub']);
    expect(isItem(items[0]) && ids(items[0].submenu ?? [])).toEqual(['real']);
  });

  it('leaves out a submenu in which nothing can be chosen', () => {
    const { commands, menus } = make();
    commands.register({ id: 'a', title: 'a', category: 'chart', when: (x) => x === 1, run: () => undefined });
    menus.register('chart.empty', () => [
      { id: 's', order: 1, items: [{ label: 'dead', submenu: [{ command: 'a' }, { command: 'a', arg: 2 }] }, { label: 'alive', submenu: [{ command: 'a' }, { command: 'a', arg: 1 }] }] },
    ]);
    expect(ids(menus.build(at()))).toEqual(['alive']);
  });

  it('asks the command with the argument of the entry and runs it with the same', () => {
    const { commands, menus } = make();
    const run = vi.fn();
    commands.register({ id: 'x', title: 'x', category: 'chart', keys: ['Alt+X'], when: (a) => a === 1, checked: (a) => a === 2, run });
    menus.register('chart.empty', (c) => [{ id: 's', order: 1, items: [{ command: 'x', arg: 1 }, { command: 'x', arg: 2, label: 'at {p}', vars: { p: c.price ?? 0 } }] }]);
    const [one, two] = menus.build(at({ price: 7.25 }));
    if (!isItem(one) || !isItem(two)) throw new Error('no entries');
    expect([one.disabled, one.checked, one.keys]).toEqual([false, false, 'Alt+X']);
    expect([two.disabled, two.checked, two.label]).toEqual([true, true, 'at 7.25']);
    one.run();
    expect(run).toHaveBeenCalledWith(1);
  });

  it('shows a heading only over something, and colours only with a command behind them', () => {
    const { commands, menus } = make();
    for (const id of ['a', 'b']) commands.register({ id, title: id, category: 'chart', run: () => undefined });
    menus.register('chart.empty', () => [
      { id: '1', order: 1, items: [{ header: 'one' }, { command: 'a' }, { header: 'lost' }, { command: 'missing' }] },
      { id: '2', order: 2, items: [{ header: 'colours' }, { swatches: [{ command: 'b' }, { command: 'missing' }] }] },
      { id: '3', order: 3, items: [{ header: 'nothing' }, { swatches: [{ command: 'missing' }] }] },
    ]);
    expect(ids(menus.build(at()))).toEqual(['# one', 'a', '|', '# colours', 'b']);
  });

  it('asks again whether an entry is checked while the menu stays open', () => {
    const { commands, menus } = make();
    let on = false;
    commands.register({ id: 'a', title: 'a', category: 'chart', checked: () => on, run: () => void (on = !on) });
    menus.register('chart.empty', () => [{ id: '1', order: 1, items: [{ command: 'a', keepOpen: true }, { command: 'a', toggle: true }, { command: 'a' }] }]);
    const items = menus.build(at()).filter(isItem);
    expect(items.map((i) => i.keepOpen)).toEqual([true, true, undefined]);
    items[0].run();
    expect(items.map((i) => i.now?.())).toEqual([true, true, undefined]);
  });

  it('has no tick where an entry says so, also on a command that has one', () => {
    const { commands, menus } = make();
    commands.register({ id: 'volume', title: 'Volume', category: 'chart', checked: () => true, run: () => undefined });
    menus.register('chart.empty', () => [{ id: '1', order: 1, items: [{ command: 'volume' }, { command: 'volume', label: 'Hide', checked: undefined }, { command: 'volume', label: 'Hide', checked: undefined, keepOpen: true }] }]);
    const items = menus.build(at()).filter(isItem);
    expect(items.map((i) => i.checked)).toEqual([true, undefined, undefined]);
    expect(items[2].now?.()).toBeUndefined();
  });

  it('survives a provider that throws, and opens nothing when there is nothing', () => {
    const { commands, menus } = make();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const show = vi.fn();
    menus.setRenderer(show);
    menus.register('chart.empty', () => {
      throw new Error('broken');
    });
    expect(menus.open(at())).toBe(false);
    commands.register({ id: 'a', title: 'a', category: 'chart', run: () => undefined });
    menus.register('chart.empty', () => [{ id: 's', order: 1, items: [{ command: 'a' }] }]);
    expect(menus.open(at())).toBe(true);
    expect(show).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledTimes(2);
  });

  it('shows a shortcut only where the keys would do the same', () => {
    const { commands, menus } = make();
    commands.register({ id: 'alert', title: 'Alert', category: 'alert', keys: ['Alt+A'], keysFor: (arg) => arg === undefined || (arg as { symbol: string }).symbol === 'A', run: () => undefined });
    menus.register('watchlist.row', () => [{ id: 'x', order: 1, items: [{ command: 'alert' }, { command: 'alert', arg: { symbol: 'A' } }, { command: 'alert', arg: { symbol: 'B' } }, { command: 'alert', variant: true }] }]);
    expect(menus.build(at({ target: 'watchlist.row' })).map((i) => (isItem(i) ? i.keys : null))).toEqual(['Alt+A', 'Alt+A', undefined, undefined]);
  });

  it('leaves out an entry whose command throws when asked, and keeps the others', () => {
    const { commands, menus } = make();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad = (): boolean => {
      throw new Error('broken');
    };
    commands.register([
      { id: 'bad', title: 'Bad', category: 'alert', when: bad, run: () => undefined },
      { id: 'good', title: 'Good', category: 'alert', run: () => undefined },
    ]);
    menus.register('watchlist.row', () => [{ id: 'x', order: 1, items: [{ command: 'bad' }, { label: 'Sub', submenu: [{ command: 'bad' }] }, { command: 'good' }] }]);
    expect(menus.build(at({ target: 'watchlist.row' })).map((i) => (isItem(i) ? i.id : null))).toEqual(['good']);
    expect(error).toHaveBeenCalledTimes(2);
  });
});
