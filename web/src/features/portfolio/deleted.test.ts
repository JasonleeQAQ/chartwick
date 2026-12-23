// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../../net/api';
import { closeAllOverlays } from '../../ui/overlay';
import './messages';
import { openDeleted } from './deleted';
import { portfolios } from './store';

const asked: string[] = [];
let answer: (url: string, init?: RequestInit) => unknown = () => ({});
vi.mock('../../net/api', async (orig) => ({ ...(await orig<object>()), request: async (url: string, init?: RequestInit) => (asked.push(`${init?.method ?? 'GET'} ${url}`), answer(url, init)) }));

afterEach(() => {
  closeAllOverlays();
  vi.restoreAllMocks();
  asked.length = 0;
});

it('shows what was deleted and is not there again, and brings it back', async () => {
  vi.spyOn(portfolios, 'load').mockResolvedValue();
  const refresh = vi.spyOn(portfolios, 'refresh').mockResolvedValue();
  vi.spyOn(portfolios, 'get').mockImplementation((id) => (id === 'p-back' ? ({} as never) : undefined));
  let there = true;
  answer = (_, init) => {
    if (init?.method !== 'POST') return { deleted: [{ key: 'p-a.5', id: 'p-a', name: 'Savings', at: 5, size: 1 }, { key: 'p-back.4', id: 'p-back', name: 'Undone', at: 4, size: 1 }] };
    if (there) throw new ApiError(409, 'conflict');
    return {};
  };
  await openDeleted();
  const rows = [...document.querySelectorAll<HTMLElement>('.pf-dialog li')];
  expect(rows.map((x) => x.dataset.deleted)).toEqual(['p-a.5']);
  expect(rows[0]?.textContent).toContain('Savings');
  const b = rows[0]?.querySelector('button');
  b?.click();
  await vi.waitFor(() => expect(document.querySelector('.toast')?.textContent).toContain('there again'));
  expect(b?.disabled).toBe(false);
  there = false;
  b?.click();
  await vi.waitFor(() => expect(document.querySelector('.pf-dialog')).toBeNull());
  expect(asked.at(-1)).toBe('POST /api/deleted/portfolio/p-a.5');
  expect(refresh).toHaveBeenCalledOnce();
});
