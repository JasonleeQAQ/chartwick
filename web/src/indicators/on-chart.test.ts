// @vitest-environment happy-dom
import { beforeAll, expect, it, vi } from 'vitest';
import type { ChartController } from '../chart/controller';
import { charts, type ChartHost } from '../chart/host';
import { ApiError } from '../net/api-first';
import type { IndicatorRunResult } from '../net/types';
import { panels } from '../panels/registry';
import { makeChart, never, stubBrowser } from '../testing/chart';
import { setDocked, showDocked } from './docked';
import { isDocked, registerDockedSettings, SETTINGS_PANEL } from './docked-panel';
import * as edits from './edits';
import { IndicatorManager } from './manager';
import { createSettingsPanel } from './settings-panel';

const ran: unknown[] = [];
let broken: Error | null = null;
let resumed = (): void => undefined;
const result = (id: string, inputs: Record<string, unknown> | undefined): IndicatorRunResult =>
  ({
    id,
    title: id,
    short: id.toUpperCase(),
    pane: 'overlay',
    precision: 2,
    format: 'price',
    symbol: 'US:A',
    tf: '1D',
    t: [1_700_000_000, 1_700_086_400],
    inputs: [{ id: 'len', index: 0, title: 'Length', kind: 'int', default: 9, value: inputs?.len }],
    plots: [{ index: 0, title: 'Line', style: 'line', width: 1, color: '#2962ff', values: [1, 2] }],
    cached: false,
    computeMs: 1,
  }) as unknown as IndicatorRunResult;

let c: ChartController;
let m: IndicatorManager;
const host = document.createElement('div');
const text = (sel: string): string => host.querySelector(sel)?.textContent ?? '';
const length = (): HTMLInputElement => host.querySelector<HTMLInputElement>('input[type=number]')!;
const type = async (n: number): Promise<void> => {
  length().value = String(n);
  length().dispatchEvent(new Event('change'));
  await expect.poll(() => m.label('a')).toBe(`EMA ${n}`);
};

beforeAll(async () => {
  stubBrowser();
  m = new IndicatorManager({
    run: async ({ id, inputs }) => {
      ran.push(inputs?.len);
      if (broken) throw broken;
      return result(id ?? '', inputs);
    },
    subscribe: () => undefined,
    onUpdate: never,
    onError: never,
    onResumed: (fn) => ((resumed = fn), never()),
  });
  const state = { symbol: 'US:A', tf: '1D', type: 'candles', indicators: [{ key: 'a', id: 'ema', visible: true }, { key: 'b', id: 'rsi', visible: true }] };
  c = await makeChart(state as never, [m]);
  charts.use({ active: () => c, all: () => [c], undo: c.undo, setSymbol: () => undefined, setInterval: () => undefined } as ChartHost);
  document.body.append(host);
  // What draws them is loaded first.
  await vi.waitFor(() => expect(m.raw('a') && m.raw('b')).toBeTruthy(), 5000);
});

it('draws each change at once, as one step, and follows undo, choice and removal', async () => {
  const panel = createSettingsPanel(host);
  expect(text('.settings-pane')).toContain('EMA 9');
  host.querySelector<HTMLElement>('[data-choose="a"]')!.click();
  expect([text('.dock-name'), length().value, m.selection]).toEqual(['EMA 9', '9', 'a']);
  for (const n of [20, 30, 40]) await type(n);
  expect(ran).toEqual(expect.arrayContaining([20, 30, 40]));
  expect(text('.dock-name')).toBe('EMA 40');
  c.undo.undo();
  expect([length().value, c.undo.canUndo, text('.dock-name')]).toEqual(['9', false, 'EMA 9']);
  c.undo.redo();
  expect(length().value).toBe('40');

  m.select('b');
  expect(text('.dock-name')).toBe('RSI 9');
  m.select(null);
  expect(text('.dock-name'), 'a click beside everything').toBe('RSI 9');
  edits.remove(m, ['b']);
  expect(host.querySelectorAll('[data-choose]')).toHaveLength(1);
  panel.destroy();
  host.replaceChildren();
});

it('is a panel only while it is pinned, and brings back the one it took the place of', () => {
  localStorage.clear();
  const off = registerDockedSettings();
  panels.register({ id: 'list', title: 'list', icon: 'x', area: 'right', order: 1, create: () => ({ destroy: () => undefined }) });
  panels.open('list');
  expect([isDocked(), panels.get(SETTINGS_PANEL)]).toEqual([false, undefined]);
  setDocked(true);
  showDocked({ c, key: 'a' });
  expect([isDocked(), panels.current('right')]).toEqual([true, SETTINGS_PANEL]);
  setDocked(false);
  expect([isDocked(), panels.current('right'), panels.get(SETTINGS_PANEL)]).toEqual([false, 'list', undefined]);
  setDocked(true);
  off();
  registerDockedSettings();
  expect(panels.get(SETTINGS_PANEL), 'after a reload').toBeDefined();
});

it('gives one more of a kind a colour of its own, in the step that adds it', async () => {
  const colour = (key: string): string | undefined => m.result(key)?.plots[0].color;
  const key = edits.add(m, { id: 'ema', name: 'EMA' })!;
  await expect.poll(() => colour(key)).toBe('#ff9800');
  expect(colour('a')).toBe('#2962ff');
  const steps = c.undo.canUndo;
  c.undo.undo();
  expect([steps, m.get(key)]).toEqual([true, undefined]);
  c.undo.redo();
  await expect.poll(() => colour(key)).toBe('#ff9800');
});

it('comes back by itself when nobody answered, and asks no script again that has a fault', async () => {
  broken = new TypeError('Failed to fetch');
  const key = edits.add(m, { id: 'sma', name: 'SMA' })!;
  await expect.poll(() => m.problem(key)).toBe('Failed to fetch');
  broken = new ApiError(400, 'line 3');
  const bad = edits.add(m, { id: 'bad', name: 'Bad' })!;
  await expect.poll(() => m.problem(bad)).toBe('line 3');
  broken = null;
  const before = ran.length;
  resumed();
  await expect.poll(() => m.result(key)).toBeTruthy();
  expect([m.problem(key), m.problem(bad), ran.length - before]).toEqual([undefined, 'line 3', 1]);
});
