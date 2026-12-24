import { connect, createServer } from 'node:net';

/**
 * The network between a page and the server, for a spec to cut:
 * `open`; `cut`: every connection is refused at once; `hole`: nothing arrives and nobody says so, as while a laptop
 * sleeps or a network drops everything. What was connected then stays dead afterwards.
 */
export async function openLine(to) {
  const dead = new Set();
  const live = new Set();
  let mode = 'open';
  const server = createServer((a) => {
    a.on('error', () => undefined);
    if (mode === 'cut') return a.destroy();
    if (mode === 'hole') return bury(a);
    const { hostname, port } = new URL(line.to);
    const b = connect(Number(port), hostname);
    const pair = { a, b };
    live.add(pair);
    b.on('error', () => undefined);
    for (const [x, y] of [[a, b], [b, a]]) {
      x.pipe(y);
      x.on('close', () => live.delete(pair) && y.destroy());
    }
  });
  const bury = (a) => {
    dead.add(a);
    a.on('data', () => undefined);
    a.on('close', () => dead.delete(a));
  };
  const line = {
    to,
    url: '',
    set(next) {
      mode = next;
      if (next === 'open') return;
      for (const pair of [...live]) {
        live.delete(pair);
        pair.a.unpipe();
        pair.b.unpipe();
        pair.b.destroy();
        if (next === 'cut') pair.a.destroy();
        else bury(pair.a);
      }
    },
    close() {
      line.set('cut');
      for (const a of dead) a.destroy();
      server.close();
    },
  };
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  line.url = `http://127.0.0.1:${server.address().port}`;
  return line;
}
