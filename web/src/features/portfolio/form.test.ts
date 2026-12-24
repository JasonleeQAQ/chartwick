// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import type { Holding } from './types';

vi.mock('./api', () => ({ check: async () => ({ problems: [] }), getReport: async () => null }));
vi.mock('../../net/api', async (original) => ({ ...(await original<object>()), getSymbolInfos: async (s: string[]) => s.map((symbol) => ({ symbol, currency: 'USD', name: symbol })), putDoc: async () => ({ rev: 1 }), listDocs: async () => [] }));

const { openForm } = await import('./form');
const { blank } = await import('./settings');
const { portfolios } = await import('./store');
const { askHeld } = await import('./adjust');
const { addEntry, useActions } = await import('./actions');
const { commands } = await import('../../core/commands');
const { localToday } = await import('./model');
const { quotes } = await import('../../net/market');

it('the form opens for a new entry and stores what is typed', async () => {
  const id = portfolios.create(blank({ name: 'A' }));
  openForm({ portfolio: id, tx: { type: 'buy' } });
  const pick = document.querySelector<HTMLButtonElement>('.pf-form [data-choice="deposit"]');
  expect(pick).not.toBeNull();
  pick?.click();
  const amount = document.querySelector<HTMLInputElement>('[data-field="amount"]');
  if (amount) amount.value = '1,000.5';
  document.querySelector<HTMLButtonElement>('.pf-dialog .dialog-foot .btn.primary')?.click();
  await vi.waitFor(() => expect(portfolios.get(id)?.txs).toMatchObject([{ type: 'deposit', amount: '1000.5' }]));
});

it('says what is missing, and stores a trade with exact numbers', async () => {
  const id = portfolios.create(blank({ name: 'B' }));
  openForm({ portfolio: id, tx: { type: 'buy', symbol: 'US:A', date: '2026-01-05' } });
  const dlg = Array.from(document.querySelectorAll<HTMLElement>('.pf-dialog')).at(-1) as HTMLElement;
  const field = (name: string): HTMLInputElement => dlg.querySelector(`[data-field="${name}"]`) as HTMLInputElement;
  const save = dlg.querySelector<HTMLButtonElement>('.dialog-foot .btn.primary');
  save?.click();
  await vi.waitFor(() => expect(dlg.querySelector<HTMLElement>('.form-error')?.hidden).toBe(false));
  expect(portfolios.get(id)?.txs).toEqual([]);
  [field('qty').value, field('price').value, field('fee').value] = ['0.1', '1234.5678', '1'];
  field('fee').dispatchEvent(new Event('input', { bubbles: true }));
  save?.click();
  await vi.waitFor(() => expect(portfolios.get(id)?.txs).toMatchObject([{ type: 'buy', symbol: 'US:A', qty: '0.1', price: '1234.5678', fee: '1', date: '2026-01-05' }]));
});

it('offers small prices and quantities in digits, not as 4.1e-7', async () => {
  const id = portfolios.create(blank({ name: 'C' }));
  const last = (name: string): HTMLInputElement => Array.from(document.querySelectorAll<HTMLInputElement>(`.pf-dialog [data-field="${name}"]`)).at(-1) as HTMLInputElement;
  // From a click into the chart
  await addEntry({ portfolio: id, symbol: 'X:C', price: 0.00000041 });
  expect(last('price').value).toBe('0.00000041');
  // The price of now, which a click takes
  const told = vi.spyOn(quotes, 'subscribe').mockImplementation((_, hear) => (hear([{ last: 0.00000041 }] as never), () => undefined));
  openForm({ portfolio: id, tx: { type: 'buy', symbol: 'X:C', date: localToday() } });
  document.querySelectorAll<HTMLButtonElement>('.pf-offer-price').forEach((b, i, all) => i === all.length - 1 && b.click());
  expect(last('price').value).toBe('0.00000041');
  told.mockRestore();
  // All of a holding, to be sold
  portfolios.change(id, [{ op: 'put', tx: { id: 't1', seq: 1, type: 'buy', symbol: 'X:C', date: '2026-01-05', qty: '0.00000012', price: '1' } }], '');
  const off = useActions();
  commands.run('portfolio.tx.add', { portfolio: id, symbol: 'X:C', type: 'sell' });
  await vi.waitFor(() => expect(last('qty').value).toBe('0.00000012'));
  off();
});

it('a quantity that is set counts from what is held when it is confirmed, not when it was asked for', async () => {
  const id = portfolios.create(blank({ name: 'D' }));
  const buy = (txId: string, qty: string): void => void portfolios.change(id, [{ op: 'put', tx: { id: txId, seq: 1, type: 'buy', symbol: 'US:A', date: '2026-01-05', qty, price: '1' } }], '');
  buy('t1', '10');
  const done = askHeld(id, { symbol: 'US:A', short: false, qty: '10', price: 100, currency: 'USD' } as Holding);
  // Another device enters 5 while the dialog is open: of the 20 there are 15.
  buy('t2', '5');
  const input = Array.from(document.querySelectorAll<HTMLInputElement>('.dialog input[data-autofocus]')).at(-1) as HTMLInputElement;
  input.value = '20';
  input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await done;
  expect(portfolios.get(id)?.txs.map((x) => x.qty)).toEqual(['10', '5', '5']);
});
