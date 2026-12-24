/**
 * Asks for the context menu on every kind of thing on the screen and tells what came.
 * Runs in the page: a real right click on a thousand places would take minutes.
 */
async function ask([region, step, native, same]) {
  const box = region ? [...document.querySelectorAll(region)].find((x) => x.getClientRects().length > 0)?.getBoundingClientRect() : new DOMRect(0, 0, innerWidth, innerHeight);
  if (!box) return null;
  const name = (el) => el.tagName.toLowerCase() + [...el.classList].slice(0, 2).map((c) => `.${c}`).join('') + (el.dataset.part ?? el.dataset.draw ?? el.dataset.command ? `[${el.dataset.part ?? el.dataset.draw ?? el.dataset.command}]` : '');
  const path = (el) => {
    const out = [];
    for (let e = el; e && e !== document.body && out.length < 4; e = e.parentElement) out.unshift(name(e));
    return out.join(' > ');
  };
  const before = new Set(document.querySelectorAll('.popover, .menu-sheet'));
  const menu = () => [...document.querySelectorAll('.popover, .menu-sheet')].filter((m) => !before.has(m)).at(-1);
  const escape = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const seen = new Set();
  const like = new Map();
  const places = [];
  for (let y = Math.max(1, Math.ceil(box.top) + 1); y < Math.min(innerHeight, box.bottom); y += step) {
    for (let x = Math.max(1, Math.ceil(box.left) + 1); x < Math.min(innerWidth, box.right); x += step) {
      const el = document.elementFromPoint(x, y);
      if (!el || el === document.documentElement) continue;
      const p = path(el);
      // A canvas has something else at every point; of the rest `same` of a kind are enough.
      if (el.tagName !== 'CANVAS') {
        if (seen.has(el) || (like.get(p) ?? 0) >= same) continue;
        seen.add(el);
        like.set(p, (like.get(p) ?? 0) + 1);
      } else if (Math.round(x / step) % 3 || Math.round(y / step) % 3) continue;
      const free = el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, view: window }));
      if (places.length % 40 === 39) await new Promise((done) => setTimeout(done));
      const m = menu();
      const at = { x, y, path: p, text: (el.textContent || el.dataset.tip || '').trim().slice(0, 30) };
      if (!m) {
        places.push({ ...at, none: !(free && el.closest(native)) });
        continue;
      }
      // The sheet of a phone comes up from below.
      for (const a of (m.closest('.backdrop') ?? m).getAnimations({ subtree: true })) a.finish();
      const r = m.getBoundingClientRect();
      const list = m.querySelector('.menu') ?? m;
      const items = [...m.querySelectorAll('.menu-item')].map((b) => b.querySelector('.menu-label')?.textContent ?? b.getAttribute('aria-label') ?? '');
      const labels = [...m.querySelectorAll('.menu-item:not(.menu-swatch) .menu-label')].map((b) => b.textContent);
      const flaws = [];
      if (r.left < 0 || r.top < 0 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) flaws.push('stands over the edge');
      const over = m.matches('.menu-pop') ? list.scrollHeight - list.clientHeight + m.scrollHeight - m.clientHeight : 0;
      if (over > 1) flaws.push(`is ${over} px taller than the window (${items.length} entries)`);
      for (const l of items) if (l === '' || /^[a-z]\w*(\.\w+)+…?$/.test(l) || /\{\w+\}/.test(l)) flaws.push(`has an entry without a name: "${l}"`);
      if (new Set(labels).size < labels.length) flaws.push(`says the same twice: ${labels.filter((l, i) => labels.indexOf(l) !== i)}`);
      if (items.length > 0 && [...m.querySelectorAll('.menu-item')].every((b) => b.disabled)) flaws.push('has nothing that can be chosen');
      places.push({ ...at, items: labels, flaws });
      for (let i = 0; i < 3 && menu(); i++) escape();
    }
  }
  return places;
}

/** Fields and links keep the menu of the browser. */
const NATIVE = 'input, textarea, select, [contenteditable="true"], a[href], [data-native-menu]';

/**
 * `walk(page, what, {region})` asks on every place of `region` (a selector; missing: the whole page). Each has to have
 * a menu, and none a flaw; `long`: places whose menu is a list that may scroll, such as the time zones. `walk.done()` fails with all that was found, so that one run shows everything.
 */
export function walker() {
  const wrong = [];
  const add = (text) => { wrong.push(text); console.log(`    ! ${text}`); };
  const walk = async (page, what, { region = null, step = 14, same = 2, except = [], long = [] } = {}) => {
    const places = await page.evaluate(ask, [region, step, NATIVE, same]);
    if (!places?.length) return add(`${what}: nothing there to press`) ?? [];
    const bare = places.filter((p) => p.none && !except.some((x) => p.path.includes(x)));
    const flaws = new Map(places.flatMap((p) => (p.flaws ?? []).filter((f) => !(f.includes('taller') && long.some((x) => p.path.includes(x)))).map((f) => [`${f}: ${p.items.slice(0, 3).join(' | ')} …`, p])));
    const kinds = new Set(places.filter((p) => p.items).map((p) => p.items.join('|').replace(/[\d.,:-]+/g, '#')));
    console.log(`    ${what}: ${places.length} places, ${kinds.size} menus, ${bare.length} places without, ${flaws.size} flaws`);
    const at = (p) => `${p.path} at ${p.x},${p.y}`;
    if (bare.length > 0) add(`${what}: no menu on\n      ${bare.slice(0, 12).map((p) => `${at(p)} "${p.text}"`).join('\n      ')}`);
    if (flaws.size > 0) add(`${what}: a menu\n      ${[...flaws].slice(0, 8).map(([f, p]) => `${f} (${at(p)})`).join('\n      ')}`);
    return places;
  };
  walk.done = () => {
    if (wrong.length > 0) throw new Error(wrong.join('\n    '));
  };
  return walk;
}
