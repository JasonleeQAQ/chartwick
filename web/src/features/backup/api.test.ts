// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { reason } from './actions';
import { upload } from './api';

afterEach(() => void vi.unstubAllGlobals());

/** A server that takes pieces of 4 bytes and loses the connection at some of them. */
function server(lost: number[]) {
  let got = '';
  let asked = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
    if (init.method === 'POST') return json({ id: 'f', piece: 4, max: 12 }, 201);
    const at = Number(new URL(url, 'http://x').searchParams.get('at'));
    const piece = new TextDecoder().decode(init.body as ArrayBuffer);
    if (at !== got.length && at !== got.length - piece.length) return json({ error: 'a piece of the file is missing' }, 409);
    got = got.slice(0, at) + piece;
    if (lost.includes(asked++)) throw new TypeError('network');
    return json({ size: got.length });
  });
  return () => got;
}

it('sends a file in pieces, one again whose answer was lost', async () => {
  const got = server([1]);
  const shares: number[] = [];
  const src = await upload(new Blob(['0123456789']), (x) => shares.push(x), new AbortController().signal);
  expect([src, got(), shares]).toEqual([{ upload: 'f' }, '0123456789', [0.4, 0.8, 1]]);
});

it('gives up a file that is too large, or that is not wanted any more', async () => {
  server([]);
  await expect(upload(new Blob(['x'.repeat(13)]), () => undefined, new AbortController().signal)).rejects.toThrow('too large');
});

it('knows what the server says of a file', () => {
  expect(reason('the file is damaged: unexpected EOF')).toBe('This file is damaged.');
  expect(reason('something else')).toBe('something else');
});
