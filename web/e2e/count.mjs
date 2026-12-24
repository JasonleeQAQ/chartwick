/**
 * For `page.addInitScript`. Counts what the browser does not, in `window.__n`: timers that repeat, listeners of the window and
 * the document, observers, requests, and what the page follows over its socket.
 */
export const count = () => {
  const n = (window.__n = { timers: new Set(), page: new Map(), observers: new Set(), fetched: [], sent: 0, got: 0, charts: new Map(), quotes: 0, sockets: 0 });
  const { setInterval: set, clearInterval: clear } = window;
  window.setInterval = (fn, ms, ...a) => { const id = set(fn, ms, ...a); n.timers.add(id); return id; };
  window.clearInterval = (id) => { n.timers.delete(id); clear(id); };
  for (const [what, el] of [['window', window], ['document', document]]) {
    const { addEventListener: add, removeEventListener: remove } = el;
    const key = (type, opts) => `${what} ${type} ${Boolean(typeof opts === 'object' ? opts?.capture : opts)}`;
    const of = (k) => n.page.get(k) ?? n.page.set(k, new Set()).get(k);
    el.addEventListener = (type, fn, opts) => {
      add.call(el, type, fn, opts);
      if (typeof opts === 'object' && opts?.once) return;
      of(key(type, opts)).add(fn);
      opts?.signal?.addEventListener('abort', () => of(key(type, opts)).delete(fn));
    };
    el.removeEventListener = (type, fn, opts) => { remove.call(el, type, fn, opts); of(key(type, opts)).delete(fn); };
  }
  for (const name of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) {
    const Real = window[name];
    window[name] = class extends Real {
      #me = new WeakRef(this); // the browser drops one whose elements are gone
      observe(...a) { n.observers.add(this.#me); super.observe(...a); }
      disconnect() { n.observers.delete(this.#me); super.disconnect(); }
    };
  }
  const real = window.fetch;
  window.fetch = (...a) => { n.fetched.push(String(a[0]?.url ?? a[0])); return real(...a); };
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(...a) {
      super(...a);
      n.charts.clear();
      n.quotes = 0;
      n.sockets++;
      this.addEventListener('message', () => n.got++);
    }
    send(x) {
      n.sent++;
      super.send(x);
      const m = JSON.parse(x);
      if (m.type === 'sub_chart') n.charts.set(m.chart, `${m.symbol} ${m.tf}`);
      else if (m.type === 'unsub_chart') n.charts.delete(m.chart);
      else if (m.type === 'sub_quotes') n.quotes = m.symbols.length;
    }
  };
};
