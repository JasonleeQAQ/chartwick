/*
 * Here for two things: a page that says so when the server cannot be reached, and alerts while no
 * page is open. Nothing is ever stored: no part of the program, no data. All other requests go
 * their usual way.
 */
const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Chartwick</title>
<style>
  :root { color-scheme: dark light; --back: #131722; --text: #d1d4dc; --button: #2962ff }
  @media (prefers-color-scheme: light) { :root { --back: #fff; --text: #131722 } }
  body { display: grid; place-content: center; justify-items: center; gap: 12px; min-height: 100dvh; margin: 0; padding: 24px; box-sizing: border-box;
    background: var(--back); color: var(--text); font: 15px/1.5 system-ui, sans-serif; text-align: center }
  h1 { margin: 8px 0 0; font-size: 20px }
  p { margin: 0 }
  a { margin-top: 12px; padding: 10px 20px; border-radius: 6px; background: var(--button); color: #fff; text-decoration: none }
</style>
<svg width="56" height="56" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
  <path d="M10 7v5m0 9v5M22 6v4m0 9v7M7 12h6v9H7zM19 10h6v9h-6z" opacity=".45"/><path d="M4 28 28 4"/>
</svg>
<h1>No connection · 没有连接</h1>
<p>The server cannot be reached. Nothing is shown here, so that no old prices are taken for new ones.</p>
<p>连不上服务器。这里不显示内容，以免把旧价格当成新的。</p>
<a href="">Try again · 再试一次</a>
</html>`;

const offline = () =>
  new Response(PAGE, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    },
  });

/** What a proxy answers for a server that is down is no page either. */
const page = async (request) => {
  try {
    const got = await fetch(request);
    return got.status >= 502 && got.status <= 504 ? offline() : got;
  } catch {
    return offline();
  }
};

self.addEventListener('install', (e) => {
  self.skipWaiting();
  // Where the browser can do that, all but a page goes past this file.
  e.addRoutes?.({ condition: { not: { requestMode: 'navigate' } }, source: 'network' }).catch(() => undefined);
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.mode === 'navigate') e.respondWith(page(e.request));
});

// --- Alerts without an open page ------------------------------------------------

/** What the server sent, already in the user's language. Browsers want every message to show something. */
const noteOf = (data) => {
  try {
    const n = data.json();
    if (typeof n.title === 'string' && n.title) return n;
  } catch {
    // Empty, or not from this version of the server.
  }
  return { title: 'Chartwick', open: 'log' };
};

self.addEventListener('push', (e) => {
  const n = noteOf(e.data);
  e.waitUntil(
    self.registration.showNotification(n.title, {
      body: n.body ?? '',
      tag: n.tag || 'chartwick',
      renotify: !n.silent,
      silent: n.silent === true,
      lang: n.lang ?? '',
      timestamp: n.at ? n.at * 1000 : Date.now(),
      icon: '/icon-192.png',
      badge: '/badge.png',
      data: { alert: n.open === 'alert' ? n.tag : n.open === 'log' ? 'log' : '' },
    }),
  );
});

/** A page with the charts, the one looked at last; the editor in a window of its own is none. */
const openPage = async () => {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return all.find((c) => new URL(c.url).pathname === '/' && !c.url.endsWith('#pine'));
};

const show = async (alert) => {
  const page = await openPage();
  if (!page) return self.clients.openWindow(alert ? `/#alert=${encodeURIComponent(alert)}` : '/');
  // Browsers may refuse to bring it to the front; it still goes to the chart.
  await page.focus().catch(() => undefined);
  if (alert) page.postMessage({ alert });
};

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(show(e.notification.data?.alert ?? ''));
});

/** The browser has given this device another address. Without an answer the next page does the same. */
const renew = async () => {
  const { key } = await (await fetch('/api/push')).json();
  const s = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = s.toJSON();
  const body = JSON.stringify({ endpoint, p256dh: keys.p256dh, auth: keys.auth, resume: true });
  await fetch('/api/push', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
};

self.addEventListener('pushsubscriptionchange', (e) => e.waitUntil(renew().catch(() => undefined)));
