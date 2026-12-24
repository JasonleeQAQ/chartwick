import type { ChartController } from '../chart/controller';
import { chartSettingsTabs } from '../chart/settings';
import { addCompare } from '../chart/compare/commands';
import { charts } from '../chart/host';
import { commands } from '../core/commands';
import { formatChord } from '../core/chord-text';
import { shortSymbol } from '../core/format';
import { t } from '../core/i18n';
import { prefs, store } from '../core/store';
import { catalog } from '../indicators/catalog';
import { titleOf } from '../indicators/catalog-groups';
import { getSymbolInfo, isAbort, searchSymbols } from '../net/api';
import type { IndicatorInfo, SearchResult } from '../net/types';
import { edits } from '../panels/watchlist/edits';
import { watchlists } from '../panels/watchlist/service';
import { menuTarget } from '../ui/contextmenu';
import { openDialog } from '../ui/dialog';
import { h, isTouch, setText, setTip } from '../ui/dom';
import { icon } from '../ui/icons';
import { symbolLogo } from '../ui/symbol-logo';
import type { SearchArg } from './commands';
import { placePicker } from './search-places';
import './later-messages';
import './messages';

interface Hit {
  el: HTMLElement;
  run(): void;
}

type Found = Pick<SearchResult, 'symbol' | 'code'> & Partial<SearchResult>;

/** Commands after which the search is no longer needed */
const GOES = ['watchlist.open', 'layout.openIn', 'layout.openInNewCell'];
const WAIT_MS = 140;
const KINDS = ['stock', 'index', 'future', 'fx', 'crypto'] as const;

/** Symbol search, adding to the watchlist, and the command palette: one box with one list. */
export function openSearch(o: SearchArg & { chart?: ChartController }): void {
  const { mode = 'open' } = o;
  const palette = mode === 'palette';
  const input = h('input', {
    type: 'text',
    class: 'search-input',
    value: o.text ?? '',
    placeholder: t(o.ids ? 'app.palette.commands' : palette ? 'app.palette.hint' : 'search.hint'),
    autocomplete: 'off',
    spellcheck: false,
    role: 'combobox',
    'aria-expanded': 'true',
  });
  const list = h('div', { class: 'search-list', role: 'listbox' });
  const status = h('div', { class: 'search-status muted', role: 'status', hidden: true });
  let hits: Hit[] = [];
  /** Bring the ticks of the rows up to date: the list may change by an undo or on another device. */
  let ticks: Array<() => void> = [];
  let infos: IndicatorInfo[] = [];
  let at = 0;
  /** Pressed with Shift: add this one and close */
  let last = false;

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
    getSymbolInfo(q.includes(':') ? q : q.toUpperCase()).then(
      ({ symbol }) => dlg.el.isConnected && input.value.trim() === q && pick(symbol, shortSymbol(symbol)),
      (err: Error) => {
        setText(status, t('search.failed', { error: err.message }));
        status.hidden = false;
      },
    );
  };

  const mark = (i: number, scroll = true): void => {
    hits[at]?.el.classList.remove('selected');
    at = Math.max(0, Math.min(i, hits.length - 1));
    const el = hits[at]?.el;
    el?.classList.add('selected');
    if (scroll) el?.scrollIntoView({ block: 'nearest' });
  };
  const add = (el: HTMLElement, run: () => void): HTMLElement => {
    const i = hits.length;
    hits.push({ el, run });
    el.setAttribute('role', 'option');
    el.addEventListener('pointermove', () => at !== i && mark(i, false));
    el.addEventListener('click', (ev) => {
      last = ev.shiftKey;
      run();
    });
    return el;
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

  const symbolRow = (r: Found): HTMLElement => {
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
    show();
    ticks.push(show);
    const logo = symbolLogo();
    logo.set(r.symbol, r.code, r.name);
    const row = h(
      'div',
      { class: `search-row${mode === 'compare' ? ' compare-row' : ''}`, data: { symbol: r.symbol } },
      logo.el,
      h('span', { class: 'search-code' }, r.code),
      h('span', { class: 'search-name' }, r.name || ''),
      h('span', { class: 'search-id muted', data: { tip: r.symbol } }, r.exchange || r.symbol),
      h('span', { class: 'search-kind muted' }, r.kind ? t(`kind.${r.kind}`) : ''),
      mode === 'compare' ? compareButtons(r.symbol) : watch,
    );
    menuTarget(row, () => ({ target: 'search.hit', ids: [r.symbol], data: { symbol: r.symbol, display: r.code }, title: [r.code, r.name].filter(Boolean).join(' · ') }));
    return add(row, () => pick(r.symbol, r.code));
  };

  const commandRows = (q: string): HTMLElement[] => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const offered = o.ids ? o.ids.flatMap((id) => commands.get(id) ?? []) : commands.list().filter((c) => !c.hidden && c.id !== 'app.palette');
    return offered
      .filter((c) => commands.enabled(c.id))
      .map((c) => ({ c, title: t(c.title), text: `${t(c.title)} ${t(`cat.${c.category}`)} ${c.id}`.toLowerCase() }))
      .filter((x) => words.every((w) => x.text.includes(w)))
      .sort((a, b) => Number(!a.title.toLowerCase().startsWith(words[0] ?? '')) - Number(!b.title.toLowerCase().startsWith(words[0] ?? '')))
      .slice(0, words.length > 0 && !o.ids ? 12 : 60)
      .map(({ c, title }) =>
        add(
          h(
            'div',
            { class: 'search-row command-row', data: { command: c.id } },
            c.icon ? icon(c.icon) : h('span', { class: 'icon' }),
            h('span', { class: 'search-name' }, title),
            h('span', { class: 'search-id muted' }, o.ids ? '' : t(`cat.${c.category}`)),
            c.keys?.[0] ? h('kbd', null, formatChord(c.keys[0])) : null,
          ),
          () => {
            dlg.close();
            commands.run(c.id);
          },
        ),
      );
  };

  /** Indicators of the catalogue and the options of the chart settings, for the palette */
  const more = (q: string): HTMLElement[] => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0 || o.ids || !charts.active()) return [];
    const fits = (text: string): boolean => words.every((w) => text.toLowerCase().includes(w));
    const row = (name: string, where: string, iconName: string, data: Record<string, string>, run: () => void): HTMLElement =>
      add(
        h('div', { class: 'search-row command-row', data }, icon(iconName), h('span', { class: 'search-name' }, name), h('span', { class: 'search-id muted' }, where)),
        () => {
          dlg.close();
          run();
        },
      );
    const found = infos.filter((i) => fits(`${titleOf(i)} ${i.name} ${i.id} ${i.alias ?? ''}`)).slice(0, 8);
    const options = chartSettingsTabs()
      .flatMap((tab) => tab.specs.filter((s) => !s.inline).map((s) => ({ tab, s, label: t(s.label) })))
      .filter((x) => fits(`${x.label} ${t(x.tab.title)}`))
      .slice(0, 8);
    return [
      ...(found.length > 0 ? [head('search.indicators')] : []),
      ...found.map((i) => row(titleOf(i), t('cat.indicator'), 'indicators', { indicator: i.id }, () => commands.run('indicator.add', { id: i.id, name: titleOf(i) }))),
      ...(options.length > 0 ? [head('search.settings')] : []),
      ...options.map(({ tab, s, label }) => row(label, t(tab.title), 'settings', { option: s.key }, () => commands.run('chart.settings', { tab: tab.id, key: s.key }))),
    ];
  };

  const head = (key: string): HTMLElement => h('div', { class: 'menu-header' }, t(key));
  const draw = (q: string, symbols: Found[], symbolHead: string): void => {
    hits = [];
    ticks = [];
    const cmds = palette ? commandRows(q) : [];
    const others = palette ? more(q) : [];
    const rows = symbols.map(symbolRow);
    list.replaceChildren(
      ...(cmds.length > 0 ? [head('search.commands'), ...cmds] : []),
      ...others,
      ...(rows.length > 0 ? [head(symbolHead), ...rows] : []),
    );
    mark(0);
  };
  // Pressed once more a kind is let go: then all are found again.
  let kind = '';
  const setKind = (k: string): void => {
    kind = k;
    for (const el of kinds.querySelectorAll<HTMLElement>('[data-kind]')) el.setAttribute('aria-pressed', String(el.dataset.kind === kind));
  };
  const place = placePicker(() => {
    // An exchange of coins has no stocks: the kind chosen before would leave nothing.
    if (kind && place.kind() && place.kind() !== kind) setKind('');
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
        if (kind && place.kind() && place.kind() !== kind) place.clear();
        search(0);
        input.focus();
      });
      return b;
    }),
  );
  const recent = (): Array<{ symbol: string; code: string }> =>
    prefs.get<string[]>('recentSymbols', []).map((symbol) => ({ symbol, code: shortSymbol(symbol) }));

  let timer = 0;
  let abort: AbortController | null = null;
  /** The text whose answer is not there yet, and whether Enter was pressed for it */
  let asked = '';
  let entered = false;
  const search = (wait = WAIT_MS): void => {
    const q = input.value.trim();
    window.clearTimeout(timer);
    abort?.abort();
    asked = '';
    status.hidden = true;
    if (o.ids) return draw(q, [], 'search.symbols');
    const at = palette ? {} : place.now();
    const only = at.exchange ?? at.source;
    if (!q) {
      // Of the recent ones it is not known where they are traded.
      draw('', only ? [] : recent(), 'search.recent');
      if (only) setText(status, t('search.places.type', { name: only }));
      status.hidden = !only;
      return;
    }
    if (palette) draw(q, [], 'search.symbols');
    asked = q;
    timer = window.setTimeout(async () => {
      const own = (abort = new AbortController());
      try {
        const found = await searchSymbols(q, own.signal, { kind, ...at });
        draw(q, found, 'search.symbols');
        setText(status, only ? t('search.places.none', { name: only }) : t(mode === 'compare' || mode === 'add' ? 'cmp.none' : 'search.none'));
        status.hidden = hits.length > 0;
        asked = '';
        if (entered && !palette) hits[0]?.run();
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

  input.addEventListener('input', () => {
    // Until the answer is there Enter means the text, not the rows of the text before.
    if (!palette) hits = [];
    entered = false;
    search();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') mark((at + (ev.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length));
    else if (ev.key === 'PageDown' || ev.key === 'PageUp') mark(at + (ev.key === 'PageDown' ? 8 : -8));
    else if (ev.key === 'Enter') {
      const q = input.value.trim();
      last = ev.shiftKey;
      if (hits[at]) hits[at].run();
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
  search();
  if (palette) {
    catalog.offers().then(
      (l) => {
        infos = l;
        if (input.value.trim()) search();
      },
      () => undefined,
    );
  }
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}
