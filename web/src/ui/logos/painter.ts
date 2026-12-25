import { h } from '../dom';
import { setPainter } from '../symbol-logo';
import { request } from '../../net/api-first';
import { picturesOf, setAdded } from './which';

/** A row that passes by while the list is scrolled asks for nothing. */
const REST_MS = 60;
/** After a picture did not come: until it is asked for again. Twice as long each time. */
const AGAIN_MS = 20_000;
const AGAIN_MOST_MS = 3_600_000;
/** On the first day the server still has to fetch them: so long a row that stands still asks by itself, then only when it is drawn. */
const BY_ITSELF_MS = 80_000;
/** The browser has six connections to a server, and a new logo can hold one for seconds: some stay free for prices. */
const AT_ONCE = 4;

interface Shown {
  symbol: string;
  /** Of which set of added pictures its addresses are */
  set: number;
  urls: string[];
  imgs: HTMLImageElement[];
}
const shown = new WeakMap<Element, Shown>();
const have = new Set<string>();
const missed = new Map<string, { until: number; wait: number }>();

let set = 0;
let busy = 0;
const queue: Array<() => void> = [];
function next(): void {
  while (busy < AT_ONCE && queue.length > 0) queue.shift()?.();
}

const seen = new Set<HTMLElement>();
let timer = 0;
const observer = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) seen.add(e.target as HTMLElement);
    else seen.delete(e.target as HTMLElement);
  }
  if (seen.size > 0) timer ||= window.setTimeout(flush, REST_MS);
});

function flush(): void {
  timer = 0;
  for (const el of seen) {
    observer.unobserve(el);
    const s = shown.get(el);
    if (s && el.isConnected) load(el, s);
  }
  seen.clear();
}

function load(el: HTMLElement, s: Shown): void {
  if (s.imgs.length > 0) return;
  let left = s.urls.length;
  // Ours lie ready; only the server's may take long.
  const slow = s.urls[0].startsWith('/api/') && !have.has(s.urls[0]);
  const over = (): void => {
    if (!slow) return;
    busy--;
    next();
  };
  // Each picture is an element of its own: one that comes late, for the symbol before, is no longer in the page.
  const imgs = s.urls.map((url) => {
    const img = h('img', { alt: '', draggable: false, decoding: 'async' });
    img.addEventListener('load', () => {
      have.add(url);
      missed.delete(url);
      if (--left === 0 && s.imgs === imgs) el.classList.add('painted');
      over();
    });
    img.addEventListener('error', () => {
      let m = missed.get(url);
      // The same symbol in the list and in the legend fails once, not twice.
      if (!m || m.until <= Date.now()) {
        const wait = Math.min(AGAIN_MOST_MS, m ? m.wait * 2 : AGAIN_MS);
        missed.set(url, (m = { until: Date.now() + wait, wait }));
      }
      have.delete(url);
      if (s.imgs === imgs) {
        clear(el, s);
        if (m.wait <= BY_ITSELF_MS) later(el, s, m.until - Date.now());
      }
      over();
    });
    return img;
  });
  s.imgs = imgs;
  el.classList.toggle('pair', imgs.length === 2);
  el.append(...imgs);
  const go = (): void => imgs.forEach((img, i) => (img.src = s.urls[i]));
  if (slow) {
    queue.push(() => {
      if (s.imgs !== imgs) return;
      if (!el.isConnected) return clear(el, s);
      busy++;
      go();
    });
    return next();
  }
  go();
  // Out of the browser's memory it is there at once, and no letter flashes up.
  if (imgs.every((img) => img.complete && img.naturalWidth > 0)) el.classList.add('painted');
}

/** Paints again after a while. The wait does not hold on to a row that is gone, nor to the whole list it stood in. */
function later(el: HTMLElement, s: Shown, ms: number): void {
  const row = new WeakRef(el);
  window.setTimeout(() => {
    const now = row.deref();
    if (now?.isConnected && shown.get(now) === s) paint(now, s.symbol);
  }, ms);
}

function clear(el: HTMLElement, s: Shown): void {
  for (const img of s.imgs) img.remove();
  s.imgs = [];
  el.classList.remove('painted', 'pair');
}

export function paint(el: HTMLElement, symbol: string): void {
  let s = shown.get(el);
  if (s?.symbol !== symbol || s.set !== set) {
    if (s) clear(el, s);
    observer.unobserve(el);
    seen.delete(el);
    s = { symbol, set, urls: picturesOf(symbol), imgs: [] };
    shown.set(el, s);
  }
  if (s.urls.length === 0 || s.imgs.length > 0) return;
  if (s.urls.every((u) => have.has(u))) load(el, s);
  else if (!s.urls.some((u) => (missed.get(u)?.until ?? 0) > Date.now())) observer.observe(el);
}

/** Asked for once. Most servers have none, and nothing waits for the answer: what is on the page by then is painted again. */
async function readAdded(): Promise<void> {
  const { pictures } = await request<{ pictures: Record<string, string> }>('/api/logos');
  if (Object.keys(pictures).length === 0) return;
  setAdded(pictures);
  set++;
  for (const el of document.querySelectorAll<HTMLElement>('.logo')) {
    const s = shown.get(el);
    if (s) paint(el, s.symbol);
  }
}

setPainter(paint);
void readAdded().catch(() => undefined);
