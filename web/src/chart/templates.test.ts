// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import '../app/card-messages';
import { commands } from '../core/commands';
import { docs } from '../core/docs';
import './later-messages';
import './messages';
import { registerTemplateCommands, templates, type ChartTemplate } from './templates';

afterEach(() => vi.restoreAllMocks());

it('says that a deleted template could not be put back, and offers it once more', async () => {
  const data: ChartTemplate = { name: 'Mine', type: 'line' };
  vi.spyOn(docs, 'list').mockResolvedValue([{ id: 'tpl-1', rev: 1, updatedAt: 1, data }] as never);
  vi.spyOn(docs, 'del').mockResolvedValue();
  const put = vi.spyOn(docs, 'put').mockRejectedValueOnce(new Error('no room')).mockResolvedValue({ id: 'tpl-1', rev: 3, updatedAt: 1, data });
  const off = registerTemplateCommands();
  await templates.load();
  commands.run('chart.template.delete', { id: 'tpl-1' });
  const press = async (title: string): Promise<void> => {
    const toast = await vi.waitFor(() => {
      const el = Array.from(document.querySelectorAll<HTMLElement>('.toast')).find((x) => x.textContent?.includes(title));
      if (!el) throw new Error(`no message "${title}"`);
      return el;
    });
    Array.from(toast.querySelectorAll('button')).find((b) => /Undo|Retry/.test(b.textContent ?? ''))?.click();
  };
  await press('“Mine” deleted');
  await press('“Mine” could not be put back');
  await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
  expect(put.mock.calls.map((c) => c.slice(0, 3))).toEqual([['chart_template', 'tpl-1', data], ['chart_template', 'tpl-1', data]]);
  off();
});
