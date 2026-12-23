import { touch } from './menus.mjs';

/**
 * Real mouse, touch and keys for the specs of habits, counted as a person would count them: a key with its modifiers,
 * a word typed, a click, a drag and a tap are one step each. Moving the mouse is none.
 */
export function hands(page) {
  let steps = 0;
  const step = async (run) => {
    steps++;
    await run();
  };
  const at = async (to) => {
    if (typeof to !== 'string') return to;
    const el = page.locator(to).first();
    await el.waitFor();
    const b = await el.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  return {
    get steps() {
      return steps;
    },
    key: (k) => step(() => page.keyboard.press(k)),
    type: (text) => step(() => page.keyboard.type(text, { delay: 25 })),
    /** A place, or what is in the middle of the element: covered by something else, the press goes to that. */
    click: (to, o) => step(async () => { const p = await at(to); await page.mouse.click(p.x, p.y, o); }),
    double: (to) => step(async () => { const p = await at(to); await page.mouse.dblclick(p.x, p.y); }),
    tap: (to) => step(async () => { const p = await at(to); await page.touchscreen.tap(p.x, p.y); }),
    hold: (to, ms = 700) => step(async () => touch(page, await at(to), ms)),
    move: async (to) => { const p = await at(to); await page.mouse.move(p.x, p.y, { steps: 3 }); },
    drag: (from, to) => step(async () => {
      const a = await at(from);
      const b = await at(to);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
      await page.mouse.move(b.x, b.y, { steps: 6 });
      await page.mouse.up();
    }),
    swipe: (from, to) => step(() => touch(page, from, 0, async (send) => {
      for (let i = 1; i <= 10; i++) {
        await send('touchMove', [{ x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10, id: 1 }]);
        await page.waitForTimeout(16);
      }
    })),
    wheel: (dy) => step(() => page.mouse.wheel(0, dy)),
    back: () => step(() => page.evaluate(() => history.back())),
  };
}

/**
 * Runs habits one after another. Each says how many steps it may take and what the page must show then; how long that
 * took after the last step is written to habits.json.
 */
export function habits(t, page, hand) {
  const rows = [];
  return {
    rows,
    save: () => t.save('habits.json', JSON.stringify(rows, null, 1)),
    habit: (name, steps, act, done, arg) =>
      t.step(name, async () => {
        const before = hand.steps;
        await act();
        const from = performance.now();
        await page.waitForFunction(done, arg, { polling: 'raf' });
        const ms = Math.round(performance.now() - from);
        rows.push({ name, steps: hand.steps - before, ms });
        t.equal(hand.steps - before, steps, 'steps');
      }),
  };
}
