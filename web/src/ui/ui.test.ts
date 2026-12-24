// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../core/messages';
import { parseColor, toCss, withAlpha } from './color';
import { contrastText } from './contrast';
import { PALETTE } from './palette';
import { confirmDialog, promptDialog } from './dialog';
import { openSettingsDialog } from './settings-dialog';
import { h, setText } from './dom';
import { buildForm } from './form';
import { compactItems, openMenu } from './menu';
import type { OptionSpec, Values } from './options';
import { closeAllOverlays, isOverlayOpen, overlayDepth, stepUp } from './overlay';
import { createTable } from './table';

const click = (sel: string, root: ParentNode = document): void => {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`no ${sel}`);
  el.click();
};
const key = (k: string, target: EventTarget = document.activeElement ?? document.body): void =>
  void target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

afterEach(() => {
  closeAllOverlays();
  document.body.replaceChildren();
});

describe('dom helper', () => {
  it('never turns text into markup', () => {
    const el = h('p', { title: '<b>' }, '<img src=x>', 5, null, ['a', false]);
    expect(el.children).toHaveLength(0);
    expect(el.textContent).toBe('<img src=x>5a');
    setText(el, 'x');
    const node = el.firstChild;
    setText(el, 'y');
    expect(el.firstChild).toBe(node);
    expect(el.textContent).toBe('y');
  });
});

describe('colours', () => {
  it('reads and writes the usual formats', () => {
    expect(parseColor('#089981')).toEqual({ r: 8, g: 153, b: 129, a: 1 });
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('rgba(1, 2, 3, 0.5)')).toEqual({ r: 1, g: 2, b: 3, a: 0.5 });
    expect(parseColor('nope')).toBeNull();
    expect(toCss({ r: 1, g: 2, b: 3, a: 0.25 })).toBe('rgba(1, 2, 3, 0.25)');
    expect(withAlpha('#ff0000', 0.5)).toBe('rgba(255, 0, 0, 0.5)');
    expect(contrastText('#ffffff')).toBe('#131722');
    expect(PALETTE.every((row) => row.length === 10 && row.every((c) => parseColor(c)))).toBe(true);
  });
});

describe('dialogs', () => {
  it('prompts, validates and resolves', async () => {
    const p = promptDialog({ title: 'Name', validate: (v) => (v === 'bad' ? 'no' : null) });
    expect(isOverlayOpen()).toBe(true);
    const input = document.querySelector<HTMLInputElement>('.dialog input')!;
    const submit = (): boolean =>
      document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    input.value = 'bad';
    submit();
    expect(document.querySelector('.form-error')?.textContent).toBe('no');
    input.value = ' good ';
    submit();
    expect(await p).toBe('good');
    expect(isOverlayOpen()).toBe(false);
  });

  it('closes only the topmost overlay with Escape', async () => {
    const outer = confirmDialog({ title: 'a', message: 'a' });
    const inner = confirmDialog({ title: 'b', message: 'b' });
    key('Escape');
    expect(await inner).toBe(false);
    expect(document.querySelectorAll('.dialog')).toHaveLength(1);
    click('.btn.primary');
    expect(await outer).toBe(true);
  });

  it('previews settings live, restores them on Cancel and applies defaults', () => {
    const specs: OptionSpec[] = [
      { kind: 'bool', key: 'grid.on', label: 'Grid' },
      { kind: 'int', key: 'grid.n', label: 'N', min: 1, max: 9 },
    ];
    const start: Values = { grid: { on: true, n: 3 } };
    const seen: Values[] = [];
    const ok = vi.fn();
    const open = () =>
      openSettingsDialog({
        title: 's',
        tabs: [{ id: 'a', title: 'A', specs }],
        values: start,
        defaults: { grid: { on: false, n: 1 } },
        onChange: (v) => seen.push(v),
        onOk: ok,
      });
    open();
    click('.check');
    expect(seen.at(-1)).toEqual({ grid: { on: false, n: 3 } });
    key('Escape', document.querySelector('.dialog')!);
    expect(seen.at(-1)).toBe(start);
    expect(ok).not.toHaveBeenCalled();
    open();
    click('.dialog-foot .btn');
    click('.dialog-foot .primary');
    expect(ok).toHaveBeenCalledWith({ grid: { on: false, n: 1 } });
  });
});

describe('forms', () => {
  it('shows dependent options, clamps numbers and keeps other values', () => {
    const changes: Values[] = [];
    const form = buildForm(
      [
        { kind: 'bool', key: 'a', label: 'a' },
        { kind: 'number', key: 'b', label: 'b', min: 0, max: 10, when: (v) => v.a === true },
        { kind: 'color', key: 'c', label: 'c', inline: true },
        { kind: 'select', key: 'd', label: 'd', choices: [{ value: 1, label: 'one' }, { value: 2, label: 'two' }] },
      ],
      { a: false, b: 5, c: '#fff', d: 1, keep: 'x' },
      (v) => changes.push(v),
    );
    document.body.append(form.el);
    const num = form.el.querySelector<HTMLInputElement>('input[type=number]')!;
    expect(num.hidden).toBe(true);
    click('.check', form.el);
    expect(num.hidden).toBe(false);
    num.value = '99';
    num.dispatchEvent(new Event('change'));
    expect(num.value).toBe('10');
    const sel = form.el.querySelector('select')!;
    sel.value = '2';
    sel.dispatchEvent(new Event('change'));
    expect(form.values()).toEqual({ a: true, b: 10, c: '#fff', d: 2, keep: 'x' });
    expect(changes).toHaveLength(3);
  });

  it('tells of a line with several fields by the last of its tooltips', () => {
    const field = (key: string, more: object): OptionSpec => ({ kind: 'int', key, label: key, ...more });
    const form = buildForm(
      [field('a', { tooltip: 'first' }), field('b', { inline: true, tooltip: 'second' }), field('c', { inline: true, named: true, tooltip: 'own' }), field('d', {}), field('e', { inline: true, tooltip: 'only' })],
      {},
      () => undefined,
    );
    expect(Array.from(form.el.querySelectorAll<HTMLElement>('.form-label-wrap'), (e) => [e.textContent, e.dataset.tip])).toEqual([['a', 'second'], ['d', 'only']]);
    expect(form.el.querySelector<HTMLElement>('.form-inline-label')?.dataset.tip).toBe('own');
    // The name and its field stay together, and go together.
    expect(form.el.querySelector('.form-inline > .form-inline-label + input')).not.toBeNull();
  });
});

describe('menus', () => {
  it('runs an entry, skips disabled ones with the arrow keys and tidies separators', () => {
    expect(compactItems(['separator', null, { label: 'a' }, 'separator', false, 'separator'])).toEqual([
      { label: 'a' },
    ]);
    const run = vi.fn();
    openMenu({ x: 1, y: 1 }, [
      { label: 'one', disabled: true },
      { label: 'two', run },
      { label: 'three' },
    ]);
    key('ArrowDown');
    expect(document.activeElement?.textContent).toBe('two');
    key('ArrowUp');
    expect(document.activeElement?.textContent).toBe('three');
    key('ArrowDown');
    (document.activeElement as HTMLElement).click();
    expect(run).toHaveBeenCalledOnce();
    expect(isOverlayOpen()).toBe(false);
  });

  it('leaves the choice to the keyboard while the pointer rests', () => {
    const over = (type: string, x: number): void => {
      const rows = document.querySelectorAll('.menu-item');
      rows[1].dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 5, pointerType: 'mouse', bubbles: type === 'pointermove' }));
    };
    document.body.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 5, bubbles: true }));
    openMenu({ x: 1, y: 1 }, [{ label: 'one' }, { label: 'two' }], { selectFirst: true });
    over('pointerenter', 5);
    over('pointermove', 5);
    expect(document.activeElement?.textContent).toBe('one');
    over('pointermove', 6);
    expect(document.activeElement?.textContent).toBe('two');
    key('Escape');
  });

  it('in a sheet only a click opens a submenu, not a mouse resting on the row', () => {
    vi.useFakeTimers();
    vi.stubGlobal('innerWidth', 390);
    try {
      openMenu({ x: 1, y: 1 }, [{ label: 'more', submenu: [{ label: 'deep' }] }], { sheet: true });
      const row = document.querySelector<HTMLElement>('.menu-item');
      row?.dispatchEvent(new MouseEvent('pointerenter'));
      vi.advanceTimersByTime(500);
      expect(row?.isConnected).toBe(true);
      row?.click();
      expect(document.querySelector('.menu')?.textContent).toContain('deep');
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('in a sheet Back and Escape go one submenu up before they close it', () => {
    vi.stubGlobal('innerWidth', 390);
    try {
      openMenu({ x: 1, y: 1 }, [{ label: 'more', submenu: [{ label: 'deep', submenu: [{ label: 'end' }] }] }], { sheet: true });
      const text = (): string => document.querySelector('.menu')?.textContent ?? '';
      click('.menu-item');
      click('.menu-item:not(.menu-back)');
      expect(text()).toContain('end');
      expect(overlayDepth()).toBe(3);
      expect(stepUp()).toBe(true);
      // The row at the top names the menu one is in.
      expect(text()).toBe('moredeep');
      key('Escape');
      expect(text()).toBe('more');
      expect(overlayDepth()).toBe(1);
      expect(stepUp()).toBe(false);
      key('Escape');
      expect(isOverlayOpen()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('has entries side by side that are chosen like the others', () => {
    const run = vi.fn();
    openMenu({ x: 1, y: 1 }, [{ tiles: [{ id: 'a', label: '1m', checked: true }, { id: 'b', label: '5m', run }] }]);
    expect(document.querySelector('.menu-tile[data-item="a"]')?.getAttribute('aria-checked')).toBe('true');
    click('.menu-tile[data-item="b"]');
    expect(run).toHaveBeenCalledOnce();
    expect(isOverlayOpen()).toBe(false);
  });

  it('goes away as a whole, whichever level is used or closed', () => {
    const items = [{ label: 'more', submenu: [{ label: 'deep', submenu: [{ label: 'end', run: () => undefined }] }] }];
    const levels = (): number => document.querySelectorAll('.menu').length;
    openMenu({ x: 1, y: 1 }, items);
    key('ArrowDown');
    key('ArrowRight');
    key('ArrowRight');
    expect(levels()).toBe(3);
    (document.activeElement as HTMLElement).click();
    expect(levels()).toBe(0);
    const menu = openMenu({ x: 1, y: 1 }, items);
    key('ArrowDown');
    key('ArrowRight');
    menu?.close();
    expect(levels()).toBe(0);
    expect(isOverlayOpen()).toBe(false);
  });

  it('keeps a submenu open when its entry is clicked after resting on it', () => {
    openMenu({ x: 1, y: 1 }, [{ label: 'more', submenu: [{ label: 'deep' }] }, { label: 'other' }]);
    const levels = (): number => document.querySelectorAll('.menu').length;
    const press = (el: Element): void => {
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
      (el as HTMLElement).click();
    };
    const [more] = document.querySelectorAll('.menu-item');
    press(more);
    expect(levels()).toBe(2);
    press(more);
    expect(levels()).toBe(2);
    key('Escape');
    key('Escape');
    expect(isOverlayOpen()).toBe(false);
  });

  it('goes back one level with Escape', () => {
    const levels = (): number => document.querySelectorAll('.menu').length;
    openMenu({ x: 1, y: 1 }, [{ label: 'one' }, { label: 'more', submenu: [{ label: 'deep' }] }]);
    key('End');
    key('ArrowRight');
    expect(levels()).toBe(2);
    key('Escape');
    expect(levels()).toBe(1);
    expect(document.activeElement?.textContent).toContain('more');
    key('Escape');
    expect(levels()).toBe(0);
  });

  it('takes a space as part of a name being typed', () => {
    openMenu({ x: 1, y: 1 }, [{ label: 'Chart image' }, { label: 'Chart type' }, { label: 'Settings' }]);
    for (const k of 'chart ty') key(k);
    expect(document.activeElement?.textContent).toBe('Chart type');
    key('Escape');
  });
});

describe('a menu and scrolling', () => {
  const scroll = (el: Element): void => void el.dispatchEvent(new Event('scroll'));

  it('goes when the thing it is about scrolls, stays when another list does', () => {
    const [button, own, other] = [h('button', {}), h('div', {}), h('div', {})];
    own.append(button);
    document.body.append(own, other);
    openMenu(button, [{ label: 'One', run: () => undefined }]);
    scroll(other);
    expect(document.querySelector('.menu-pop')).not.toBeNull();
    // The late event of a scroll from before it opened: the button stands where it stood.
    scroll(own);
    expect(document.querySelector('.menu-pop')).not.toBeNull();
    button.getBoundingClientRect = () => new DOMRect(0, -40, 10, 10);
    scroll(own);
    expect(document.querySelector('.menu-pop')).toBeNull();
  });

  it('goes when the wheel turns outside', () => {
    openMenu({ x: 5, y: 5 }, [{ label: 'One', run: () => undefined }]);
    document.body.dispatchEvent(new Event('wheel', { bubbles: true }));
    expect(document.querySelector('.menu-pop')).toBeNull();
  });
});

describe('submenus', () => {
  const rows = (): string[] => Array.from(document.querySelectorAll('.menu-label'), (e) => e.textContent ?? '');
  const open = (run?: () => void): void => {
    openMenu({ x: 1, y: 1 }, [{ label: 'more', submenu: [{ label: 'inner', run }] }, { label: 'last' }]);
  };
  it('close together with their menu when an entry is chosen', () => {
    const run = vi.fn();
    open(run);
    click('.menu-item');
    expect(rows()).toEqual(['more', 'last', 'inner']);
    click('.menu-pop:last-of-type .menu-item');
    expect(run).toHaveBeenCalledOnce();
    expect(rows()).toEqual([]);
    expect(isOverlayOpen()).toBe(false);
  });
  it('do not open after their menu is gone', () => {
    vi.useFakeTimers();
    open();
    document.querySelector('.menu-item')?.dispatchEvent(new PointerEvent('pointerenter'));
    key('Escape');
    vi.advanceTimersByTime(1000);
    expect(rows()).toEqual([]);
    vi.useRealTimers();
  });
});

describe('table', () => {
  it('sorts by a column, with missing values last in both directions', () => {
    const table = createTable({
      columns: [
        { id: 'n', title: 'Name', value: (r: { n: string; v: number | null }) => r.n },
        { id: 'v', title: 'Value', align: 'right', value: (r) => r.v },
      ],
      rows: [
        { n: 'b', v: 2 },
        { n: 'a', v: null },
        { n: 'c', v: 3 },
      ],
      key: (r) => r.n,
    });
    const names = (): string =>
      Array.from(table.el.querySelectorAll('tbody tr'), (r) => r.children[0].textContent).join('');
    expect(names()).toBe('bac');
    table.sort('v', 'desc');
    expect(names()).toBe('cba');
    table.sort('v', 'asc');
    expect(names()).toBe('bca');
    table.updateRow({ n: 'b', v: 9 });
    expect(table.el.querySelector('tbody tr td:nth-child(2)')?.textContent).toBe('9');
  });

  it('keeps the elements of its rows, so that a click survives new values', () => {
    type Row = { n: string; v: number };
    const clicked: number[] = [];
    const table = createTable<Row>({
      columns: [
        { id: 'n', title: 'Name', value: (r) => r.n },
        { id: 'v', title: 'Value', value: (r) => r.v },
      ],
      rows: [
        { n: 'a', v: 1 },
        { n: 'b', v: 2 },
      ],
      key: (r) => r.n,
      onRow: (r) => clicked.push(r.v),
    });
    const trs = (): HTMLTableRowElement[] => Array.from(table.el.querySelectorAll<HTMLTableRowElement>('tbody tr'));
    const [a, b] = trs();
    const name = a.children[0];
    table.updateRow({ n: 'a', v: 5 });
    table.setRows([
      { n: 'b', v: 3 },
      { n: 'a', v: 6 },
      { n: 'a', v: 7 },
    ]);
    expect(trs().map((r) => r.textContent)).toEqual(['b3', 'a6', 'a7']);
    expect([trs()[0], trs()[1], a.children[0]]).toEqual([b, a, name]);
    a.click();
    expect(clicked).toEqual([6]);
    table.setRows([]);
    expect(trs().length).toBe(1);
  });
});
