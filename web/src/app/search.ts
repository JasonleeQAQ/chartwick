import type { ChartController } from '../chart/controller';
import { addCompare } from '../chart/compare/commands';
import { charts } from '../chart/host';
import { commands } from '../core/commands';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { prefs, store } from '../core/store';
import { catalog } from '../indicators/catalog';
import { getSymbolInfo, getSymbolInfos, isAbort, searchSymbols } from '../net/api';
import type { IndicatorInfo } from '../net/types';
import { edits } from '../panels/watchlist/edits';
import { facts } from '../panels/watchlist/facts';
import { namesIn } from '../panels/watchlist/paste';
import { labelOf, watchlists } from '../panels/watchlist/service';
import { menuTarget } from '../ui/contextmenu';
import { openDialog } from '../ui/dialog';
import { h, isTouch, setText, setTip } from '../ui/dom';
import { icon } from '../ui/icons';
import { symbolLogo } from '../ui/symbol-logo';
import type { SearchArg } from './commands';
import { allWords, paletteRows } from './palette';
import { isCode, ownHits, withOwn, type Found } from './search-own';
import { placePicker } from './search-places';
import { marked, wanted } from './search-text';
import './later-messages';
import './messages';

interface Hit {
  el: HTMLElement;
  run(): void;
}

/** Puts them into the list and leaves those alone that are in their place: one that is taken out while the button is down gets no click. */
function fill(list: HTMLElement, want: readonly HTMLElement[]): void {
  const keep = new Set(want);
  for (const el of Array.from(list.children)) if (!keep.has(el as HTMLElement)) el.remove();
  want.forEach((el, i) => list.children[i] !== el && list.insertBefore(el, list.children[i] ?? null));
}

/** Commands after which the search is no longer needed */
const GOES = ['watchlist.open', 'layout.openIn', 'layout.openInNewCell'];
const WAIT_MS = 140;
const KINDS = ['stock', 'fund', 'index', 'future', 'fx', 'crypto'] as const;
let boxes = 0;

/** Symbol search, adding to the watchlist, and the command palette: one box with one list. */
export function openSearch(o: SearchArg & { chart?: ChartController }): void {
  const { mode = 'open' } = o;
  const palette = mode === 'palette';
  const listId = `search-list-${++boxes}`;
  const input = h('input', {
    type: 'text',
    class: 'search-input',
    value: o.text ?? '',
    placeholder: t(o.ids ? 'app.palette.commands' : palette ? 'app.palette.hint' : 'search.hint'),
    autocomplete: 'off',
    spellcheck: false,
    role: 'combobox',
    'aria-expanded': 'true',
    'aria-autocomplete': 'list',
    'aria-controls': listId,
    'aria-label': t(palette ? 'app.palette' : 'search.title'),
  });
  const list = h('div', { class: 'search-list', role: 'listbox', id: listId, 'aria-label': t(palette ? 'app.palette' : 'search.symbols') });
  const status = h('div', { class: 'search-status muted', role: 'status', hidden: true });
  let hits: Hit[] = [];
  /** Bring the ticks of the rows up to date: the list may change by an undo or on another device. */
  let ticks: Array<() => void> = [];
  let infos: IndicatorInfo[] = [];
  let at = 0;
  /** Pressed with Shift: add this one and close */
  let last = false;
  let composing = false;
  const text = (): string => wanted(input.value, composing);

  const open = (symbol: string): void => {
    dlg.close();
    if (o.onPick) o.onPick(symbol);
    else charts.host?.setSymbol(symbol, o.chart);
  };
  const pick = (symbol: string, code: string): void => {
    if (mode === 'compare') {
      dlg.close();
      const c = o.chart ?? charts.active();
      if (c) addCompare(c, symbol, {});
      return;
    }
    // The chart stays where it is, and the box is there for the next one.
    if (mode === 'add') {
      edits.add([{ symbol, display: code }], { section: o.section, after: o.after });
      if (last) return dlg.close();
      input.focus({ preventScroll: true });
      input.select();
      return;
    }
    if (o.onPick) {
      dlg.close();
      o.onPick(symbol);
      return;
    }
    open(symbol);
  };

  /** Exactly what was typed, by the name the server has for it. What is no symbol leaves the chart as it is. */
  const typed = (q: string): void => {
    // No symbol has a Chinese name for its code.
    if (/\p{Script=Han}/u.test(q)) return;
    getSymbolInfo(q.includes(':') ? q : q.toUpperCase()).then(
      ({ symbol }) => dlg.el.isConnected && text() === q && pick(symbol, shortSymbol(symbol)),
      (err: Error) => {
        setText(status, t('search.failed', { error: err.message }));
        status.hidden = false;
      },
    );
  };

  const mark = (i: number, scroll = true): void => {
    hits[at]?.el.classList.remove('selected');
    hits[at]?.el.setAttribute('aria-selected', 'false');
    at = Math.max(0, Math.min(i, hits.length - 1));
    const el = hits[at]?.el;
    el?.classList.add('selected');
    el?.setAttribute('aria-selected', 'true');
    // The keyboard stays in the field: this tells a screen reader which row is meant.
    if (el) input.setAttribute('aria-activedescendant', el.id);
    else input.removeAttribute('aria-activedescendant');
    if (scroll) el?.scrollIntoView({ block: 'nearest' });
  };
  let named = 0;
  /** Answers to the pointer as a line of the list. */
  const answers = (el: HTMLElement, run: () => void): HTMLElement => {
    el.setAttribute('role', 'option');
    el.id = `${listId}-${++named}`;
    el.addEventListener('pointermove', () => {
      const i = hits.findIndex((x) => x.el === el);
      if (i >= 0 && at !== i) mark(i, false);
    });
    el.addEventListener('click', (ev) => {
      last = ev.shiftKey;
      run();
    });
    return el;
  };
  const add = (el: HTMLElement, run: () => void): HTMLElement => {
    hits.push({ el, run });
    return answers(el, run);
  };

  /** The dialog stays open, so that several can be added. */
  const compareButtons = (symbol: string): HTMLElement =>
    h(
      'span',
      { class: 'compare-btns' },
      (['same', 'second', 'pane'] as const).map((where) => {
        const btn: HTMLButtonElement = h(
          'button',
          {
            type: 'button',
            class: 'btn sm',
            data: { where },
            on: {
              click: (ev) => {
                ev.stopPropagation();
                const c = o.chart ?? charts.active();
                if (!c || !addCompare(c, symbol, { where })) return;
                btn.classList.add('done');
                btn.replaceChildren(icon('check'), t('cmp.added'));
              },
              // Enter on a button is the button's, not the marked row's.
              keydown: (ev) => ev.stopPropagation(),
            },
          },
          t(`cmp.where.${where}`),
        );
        return btn;
      }),
    );

  interface SymbolRow extends Hit {
    /** The answer of the server may know more of it than what was at hand. */
    write(r: Found, q: string): void;
    tick(): void;
  }
  const symbolRow = (r: Found, q: string): SymbolRow => {
    const watch = h(
      'button',
      {
        type: 'button',
        class: 'icon-btn sm search-watch',
        tabIndex: -1,
        on: {
          click: (ev) => {
            ev.stopPropagation();
            // The list is the one that is open; it says what was taken out, with a way back.
            if (watchlists.has(r.symbol)) edits.drop([r.symbol]);
            else edits.add([{ symbol: r.symbol, display: r.code }], { section: o.section, after: o.after });
            show();
            input.focus({ preventScroll: true });
          },
        },
      },
    );
    const show = (): void => {
      const has = watchlists.has(r.symbol);
      watch.setAttribute('aria-pressed', String(has));
      setTip(watch, t(has ? 'watch.remove' : 'search.watch'));
      watch.replaceChildren(icon(has ? 'check' : 'plus'));
    };
    const logo = symbolLogo();
    const [code, name, id, kind] = ['search-code', 'search-name', 'search-id muted', 'search-kind muted'].map((cls) => h('span', { class: cls }));
    id.dataset.tip = r.symbol;
    const row = h('div', { class: `search-row${mode === 'compare' ? ' compare-row' : ''}`, data: { symbol: r.symbol } }, logo.el, code, name, id, kind, mode === 'compare' ? compareButtons(r.symbol) : watch);
    const write = (now: Found, q: string): void => {
      r = now;
      logo.set(r.symbol, r.code, r.name);
      code.replaceChildren(...(marked(r.code, q) as Array<Node | string>));
      name.replaceChildren(...(marked(r.nameZh && r.name !== r.nameZh && r.nameZh.includes(q) && q ? `${r.name} · ${r.nameZh}` : r.name || '', q) as Array<Node | string>));
      setText(id, r.exchange || r.symbol);
      setText(kind, r.kind ? t(`kind.${r.kind}`) : '');
      show();
    };
    write(r, q);
    menuTarget(row, () => ({ target: 'search.hit', ids: [r.symbol], data: { symbol: r.symbol, display: r.code }, title: [r.code, r.name].filter(Boolean).join(' · ') }));
    const run = (): void => pick(r.symbol, r.code);
    return { el: answers(row, run), run, write, tick: show };
  };

  const head = (key: string): HTMLElement => h('div', { class: 'menu-header' }, t(key));
  const symbolHead = head('search.symbols');
  let shown = new Map<string, SymbolRow>();
  let drawn = '';
  const draw = (q: string, symbols: readonly Found[], title = 'search.symbols'): void => {
    // The row chosen with the arrows stays the one, wherever it comes to stand.
    const was = q === drawn && at > 0 ? hits[at]?.el : undefined;
    const n = q === drawn ? at : 0;
    drawn = q;
    for (const el of list.querySelectorAll('.selected')) {
      el.classList.remove('selected');
      el.setAttribute('aria-selected', 'false');
    }
    hits = [];
    const others = palette
      ? paletteRows(q, {
          ids: o.ids,
          infos,
          head,
          add: (el, run) =>
            add(el, () => {
              dlg.close();
              run();
            }),
        })
      : [];
    const rows = symbols.map((r) => {
      const row = shown.get(r.symbol) ?? symbolRow(r, q);
      row.write(r, q);
      return row;
    });
    shown = new Map(rows.map((x, i) => [symbols[i].symbol, x]));
    ticks = rows.map((x) => x.tick);
    hits.push(...rows);
    setText(symbolHead, t(title));
    fill(list, [...others, ...(rows.length > 0 ? [symbolHead, ...rows.map((x) => x.el)] : [])]);
    const i = hits.findIndex((x) => x.el === was);
    mark(i >= 0 ? i : n);
  };
  // Pressed once more a kind is let go: then all are found again.
  let kind = '';
  const setKind = (k: string): void => {
    kind = k;
    for (const el of kinds.querySelectorAll<HTMLElement>('[data-kind]')) el.setAttribute('aria-pressed', String(el.dataset.kind === kind));
  };
  /** Has the chosen place such a kind? Funds are traded where stocks are. */
  const together = (): boolean => !place.kind() || place.kind() === (kind === 'fund' ? 'stock' : kind);
  const place = placePicker(() => {
    // An exchange of coins has no stocks: the kind chosen before would leave nothing.
    if (kind && !together()) setKind('');
    search(0);
    input.focus({ preventScroll: true });
  });
  const kinds = h(
    'div',
    { class: 'search-kinds', role: 'group', hidden: palette },
    place.el,
    KINDS.map((k) => {
      const b: HTMLButtonElement = h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', data: { kind: k } }, t(`kind.${k}`));
      b.addEventListener('click', () => {
        setKind(kind === k ? '' : k);
        if (kind && !together()) place.clear();
        search(0);
        input.focus();
      });
      return b;
    }),
  );
  /** Only the codes of those opened last are kept: the names come after them, into rows that stand already. */
  let recents: Found[] = palette ? [] : prefs.get<string[]>('recentSymbols', []).map((symbol) => ({ symbol, code: shortSymbol(symbol) }));
  const recent = (): Found[] => {
    const { exchange, source } = place.now();
    return recents.filter((r) => (!kind || r.kind === kind) && (!exchange || r.exchange === exchange) && (!source || r.source === source));
  };
  /** What needs no answer: the symbols of the lists, those opened last, and what the last answer had. */
  let listed: Found[] = [];
  let answer: Found[] = [];
  const atHand = (q: string): Found[] => {
    const limits = palette ? {} : { kind, ...place.now() };
    return withOwn(q, ownHits(q, [...listed, ...recents], limits), ownHits(q, answer, limits));
  };
  const readLists = (): void => {
    const all = watchlists.all().flatMap((w) => w.sections.flatMap((s) => s.symbols));
    listed = all.map((x) => {
      const f = facts.known(x.symbol);
      return { ...f, symbol: x.symbol, code: shortSymbol(x.symbol), label: labelOf(x), kind: f?.fund ? 'fund' : f?.kind };
    });
  };

  /** Before the answer the first symbol is a guess, unless it is one of the own and has the very code that was typed. */
  const isGuess = (q: string): boolean => {
    const first = Array.from(shown.keys()).find((s) => shown.get(s) === hits[0]);
    return asked !== '' && first !== undefined && ![...listed, ...recents].some((r) => r.symbol === first && isCode(r, q));
  };

  let timer = 0;
  let abort: AbortController | null = null;
  /** The text whose answer is not there yet, and whether Enter was pressed for it */
  let asked = '';
  let entered = false;
  const search = (wait = WAIT_MS): void => {
    const q = text();
    window.clearTimeout(timer);
    abort?.abort();
    asked = '';
    status.hidden = true;
    if (o.ids) return draw(q, []);
    const at = palette ? {} : place.now();
    const only = at.exchange ?? at.source;
    if (!q) {
      draw('', recent(), 'search.recent');
      if (only) setText(status, t('search.places.type', { name: only }));
      status.hidden = !only;
      return;
    }
    // Several at once, typed or pasted with commas between them
    const names = mode === 'add' ? namesIn(q).flatMap((s) => s.names) : [];
    if (names.length > 1) {
      hits = [];
      ticks = [];
      shown.clear();
      list.replaceChildren(
        add(h('div', { class: 'search-row command-row', data: { several: String(names.length) } }, icon('plus'), h('span', { class: 'search-name' }, t('watch.addAll', { n: names.length }))), () => {
          commands.run('watchlist.paste', { text: q, section: o.section, after: o.after });
          if (last) return dlg.close();
          input.value = '';
          search();
        }),
      );
      mark(0);
      return;
    }
    asked = q;
    const now = atHand(q);
    // Until there is something new the rows of the text before stay to be seen, but Enter does not mean them.
    if (palette || now.length > 0) draw(q, now);
    timer = window.setTimeout(async () => {
      const own = (abort = new AbortController());
      try {
        answer = await searchSymbols(q, own.signal, { kind, ...at });
        draw(q, withOwn(q, ownHits(q, [...listed, ...recents], { kind, ...at }), answer));
        setText(status, only ? t('search.places.none', { name: only }) : t(mode === 'compare' || mode === 'add' ? 'cmp.none' : 'search.none'));
        status.hidden = hits.length > 0;
        asked = '';
        if (entered) hits[0]?.run();
        entered = false;
      } catch (err) {
        if (isAbort(err)) return;
        asked = '';
        if (entered) return typed(q);
        setText(status, t('search.failed', { error: (err as Error).message }));
        status.hidden = false;
      }
    }, wait);
  };

  // The lines of a pasted column would run into each other in a field of one line.
  input.addEventListener('paste', (ev) => {
    const text = ev.clipboardData?.getData('text/plain') ?? '';
    if (mode !== 'add' || !/\n|\t/.test(text.trim()) || namesIn(text).length === 0) return;
    ev.preventDefault();
    input.setRangeText(text.trim().split(/[\n\r\t]+/).join(', '), input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end');
    search(0);
  });
  input.addEventListener('input', () => {
    // Until the answer is there Enter means the text, not the rows of the text before.
    if (!palette) hits = [];
    entered = false;
    search();
  });
  for (const type of ['compositionstart', 'compositionend'] as const) {
    input.addEventListener(type, () => {
      composing = type === 'compositionstart';
      if (!composing) search();
    });
  }
  input.addEventListener('keydown', (ev) => {
    // Enter and the arrows are for the list of the Chinese keyboard then.
    if (composing || ev.isComposing) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') mark((at + (ev.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length));
    else if (ev.key === 'PageDown' || ev.key === 'PageUp') mark(at + (ev.key === 'PageDown' ? 8 : -8));
    else if (ev.key === 'Enter') {
      const q = text();
      last = ev.shiftKey;
      if (hits[at] && (at > 0 || !isGuess(q))) hits[at].run();
      // Typed faster than the answer comes: the first one found is meant, as soon as it is there. "US:AAPL" is no question.
      else if (asked && !q.includes(':')) {
        if (!entered) search(0);
        entered = true;
      } else if (q) typed(q);
    } else return;
    ev.preventDefault();
  });

  const off = store.subscribe((s) => watchlists.active(s), () => ticks.forEach((f) => f()));
  // From the menu of a row: what shows the symbol somewhere has done what the search was for.
  const offRan = commands.events.on('ran', ({ id }) => GOES.includes(id) && dlg.close());
  const dlg = openDialog({
    title: t(palette ? 'app.palette' : mode === 'compare' ? 'cmp.title' : mode === 'add' ? 'search.add.title' : 'search.title'),
    className: 'search-dialog',
    body: h('div', { class: 'search-body' }, h('div', { class: 'search-head' }, icon(palette ? 'command' : 'search'), input), kinds, status, list, mode === 'add' && !isTouch() && h('div', { class: 'search-foot muted' }, t('search.add.hint'))),
    onClose: () => {
      off();
      offRan();
      window.clearTimeout(timer);
      abort?.abort();
    },
  });
  readLists();
  search();
  facts.of(Array.from(new Set(listed.map((r) => r.symbol))).slice(0, 300)).then(
    () => {
      readLists();
      // Their names are known only now.
      if (dlg.el.isConnected && asked) draw(asked, atHand(asked));
    },
    () => undefined,
  );
  if (palette) {
    const again = (): void => {
      if (dlg.el.isConnected && text()) search();
    };
    catalog.offers().then(
      (l) => {
        infos = l;
        again();
      },
      () => undefined,
    );
    allWords().then(again, () => undefined);
  }
  if (recents.length > 0) {
    getSymbolInfos(recents.map((r) => r.symbol)).then(
      (list) => {
        recents = recents.map((r, i) => ({ ...r, ...list[i], symbol: r.symbol, code: r.code, kind: list[i]?.fund ? 'fund' : list[i]?.kind }));
        if (dlg.el.isConnected && !text()) search();
      },
      () => undefined,
    );
  }
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
