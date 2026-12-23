// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartController } from '../chart/controller';
import { commands } from '../core/commands';
import * as api from '../net/api';
import type { IndicatorInfo, UserScript } from '../net/types';
import { openScriptDialog } from '../features/pine/open-dialog';
import { catalog } from './catalog';
import { openIndicatorPicker } from './picker';

const info = (id: string, name: string): IndicatorInfo => ({ id, name, short: name, kind: 'builtin', category: 'x', pane: 'overlay', inputs: [], plots: [] }) as unknown as IndicatorInfo;
const script = (id: string, name: string, updatedAt = 0): UserScript => ({ id, name, updatedAt }) as unknown as UserScript;
const field = (): HTMLInputElement => document.querySelector<HTMLInputElement>('.dialog .search-input') as HTMLInputElement;
const press = (key: string, el: Element = field()): boolean => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const type = (text: string): void => {
  field().value = text;
  field().dispatchEvent(new Event('input'));
};
const names = (): string[] => [...document.querySelectorAll('.dialog .ind-row-name')].map((e) => e.textContent ?? '');
const marked = (): string => document.querySelector('.dialog .ind-row.selected .ind-row-name')?.textContent ?? '';
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 5));
/** Something that comes when the test says so */
function later<T>() {
  let come = (_: T): void => undefined;
  let fail = (_: Error): void => undefined;
  const promise = new Promise<T>((a, b) => ((come = a), (fail = b)));
  return { promise, come, fail };
}

/** As a person would */
const close = (): void => document.querySelectorAll<HTMLElement>('.dialog .dialog-actions .icon-btn:last-child').forEach((b) => b.click());

afterEach(() => {
  close();
  vi.restoreAllMocks();
});

describe('indicators, typed and entered before the list is there', () => {
  const open = () => {
    const list = later<IndicatorInfo[]>();
    vi.spyOn(catalog, 'offers').mockReturnValue(list.promise);
    const run = vi.spyOn(commands, 'run').mockReturnValue(undefined as never);
    openIndicatorPicker({} as ChartController);
    return { ...list, added: () => run.mock.calls.filter(([id]) => id === 'indicator.add').map(([, a]) => (a as { id: string }).id) };
  };
  const all = [info('sma', 'Moving average'), info('rsi', 'Relative strength')];

  it('adds the first one found, once', async () => {
    const o = open();
    type('relative');
    press('Enter');
    press('Enter');
    o.come(all);
    await settle();
    expect(o.added()).toEqual(['rsi']);
  });

  it('adds none when more was typed after Enter, without a text, or when it was closed', async () => {
    for (const then of [() => type('moving'), () => press('Escape', document.body)]) {
      const o = open();
      type('relative');
      press('Enter');
      then();
      o.come(all);
      await settle();
      expect(o.added()).toEqual([]);
      close();
    }
    const o = open();
    press('Enter');
    o.come(all);
    await settle();
    expect(o.added()).toEqual([]);
  });

  it('keeps the marked row when the list is read again', async () => {
    const o = open();
    o.come(all);
    await settle();
    press('ArrowDown');
    const was = marked();
    catalog.events.emit('changed', undefined);
    await settle();
    expect([was !== names()[0], marked()]).toEqual([true, was]);
  });
});

describe('scripts to open', () => {
  const open = () => {
    const mine = later<UserScript[]>();
    vi.spyOn(api, 'listScripts').mockReturnValue(mine.promise);
    const run = vi.spyOn(commands, 'run').mockReturnValue(undefined as never);
    openScriptDialog();
    return { ...mine, opened: () => run.mock.calls.filter(([id]) => id === 'pine.open').map(([, a]) => (a as { id: string }).id) };
  };
  const text = (): string => document.querySelector('.dialog .ind-list')?.textContent ?? '';

  it('opens the one typed and entered before the list is there, and does not say there is none', async () => {
    const o = open();
    type('two');
    await settle();
    expect(text()).toBe('Loading…');
    press('Enter');
    o.come([script('1', 'One'), script('2', 'Two')]);
    await settle();
    expect(o.opened()).toEqual(['2']);
  });

  it('opens none after Escape', async () => {
    const o = open();
    type('two');
    press('Enter');
    press('Escape', document.body);
    o.come([script('2', 'Two')]);
    await settle();
    expect(o.opened()).toEqual([]);
  });

  it('shows the list of the tab one is at, whichever comes last', async () => {
    const included = later<IndicatorInfo[]>();
    vi.spyOn(catalog, 'load').mockReturnValue(included.promise);
    const o = open();
    const tabs = [...document.querySelectorAll<HTMLElement>('.dialog [role="tab"]')];
    tabs[1].click();
    tabs[0].click();
    o.come([script('1', 'One')]);
    await settle();
    included.come([info('sma', 'Moving average')]);
    await settle();
    expect(names()).toEqual(['One']);
  });

  it('says why there is no list', async () => {
    const o = open();
    o.fail(new Error('no line'));
    await settle();
    expect(text()).toContain('no line');
  });
});
