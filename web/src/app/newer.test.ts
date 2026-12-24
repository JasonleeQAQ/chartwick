// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { socket } from '../net/market';
import { clearToasts } from '../ui/toast';
import { entryOf, watchVersion } from './newer';

const page = (entry: string): string => `<!doctype html><head><title>x</title>\n<script type="module" crossorigin src="/assets/${entry}"></script></head>`;
const titles = (): string[] => [...document.querySelectorAll('.toast strong')].map((e) => e.textContent);

afterEach(() => {
  clearToasts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('finds the first script of a page', () => {
  expect(entryOf(page('index-a.js'))).toBe('/assets/index-a.js');
  expect(entryOf('<p>502</p>')).toBeUndefined();
});

it('says once that the server has a newer page, and nothing of one that is the same or not there', async () => {
  const own = document.createElement('template');
  own.innerHTML = '<script src="/assets/index-a.js"></script>';
  vi.spyOn(document, 'querySelector').mockReturnValue(own.content.querySelector('script'));
  let now = (): Response => new Response(page('index-a.js'));
  const f = vi.fn(async () => now());
  vi.stubGlobal('fetch', f);
  const off = watchVersion();
  const back = async (): Promise<void> => {
    socket.events.emit('resumed', undefined);
    await new Promise((r) => setTimeout(r));
  };
  await back();
  now = () => new Response(page('index-x.js'), { status: 502 });
  await back();
  expect(titles()).toEqual([]);
  now = () => new Response(page('index-b.js'));
  await back();
  await back();
  expect(titles()).toEqual(['The server has a new version']);
  off();
  await back();
  expect(f).toHaveBeenCalledTimes(4);
  expect(titles()).toEqual([]);
});
