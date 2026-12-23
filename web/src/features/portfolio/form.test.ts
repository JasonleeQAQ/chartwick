// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

vi.mock('./api', () => ({ check: async () => ({ problems: [] }), getReport: async () => null }));
vi.mock('../../net/api', async (original) => ({ ...(await original<object>()), getSymbolInfos: async (s: string[]) => s.map((symbol) => ({ symbol, currency: 'USD', name: symbol })), putDoc: async () => ({ rev: 1 }), listDocs: async () => [] }));

const { openForm } = await import('./form');
const { blank } = await import('./settings');
const { portfolios } = await import('./store');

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
