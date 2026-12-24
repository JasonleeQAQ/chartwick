import { t } from '../../core/i18n';
import type { SymbolInfo } from '../../net/types';
import { facts } from '../../panels/watchlist/facts';
import { button, openDialog } from '../../ui/dialog';
import { h, setText } from '../../ui/dom';
import { toast } from '../../ui/toast';
import { FIELDS, guess, MOST_LINES, readCells, readEntries, readSettings, repeated, type DateOrder, type Entry, type Field, type Line, type Reading } from './csv';
import { apply, localToday, nextSeq, symbolsOf, type Op } from './model';
import './portfolio.css';
import { blank, freeName, mayCreate } from './settings';
import { portfolios } from './store';
import { exact, priceText, txText, typeText } from './text';
import { MOST_SYMBOLS, MOST_TXS, type Portfolio, type Tx } from './types';

const MOST_BYTES = 8 * 1024 * 1024;
/** Lines the preview shows; the rest is counted */
const SHOWN = 200;
const WRONG_SHOWN = 500;

export interface Judged {
  /** What can be taken over, with the names of symbols the program has */
  good: Array<Entry & { tx: Tx }>;
  bad: Entry[];
  /** Symbols that no list of an exchange has, taken along: perhaps delisted */
  unlisted: string[];
}

/** As with lists of symbols: without an exchange only a pair of coins is one, any word would do otherwise. */
const is = (name: string, f: SymbolInfo | null | undefined): boolean => Boolean(f && (f.kind !== 'crypto' || (!f.unlisted && (name.includes(':') || Boolean(f.currency)))));

/** What a name may be here, the likeliest first: brokers write a stock without its exchange, or with a suffix. */
export function namesOf(name: string): string[] {
  const s = name.trim().toUpperCase();
  if (s.includes(':')) return [name];
  const [, code, place] = /^([A-Z0-9-]+)[. ](US|SS|SH|SZ|HK)$/.exec(s) ?? [];
  if (place === 'US') return [`US:${code}`];
  if (place === 'HK') return [`HKEX:${code.padStart(5, '0')}`];
  if (place) return [`${place === 'SZ' ? 'SZSE' : 'SSE'}:${code}`];
  // Five digits are Hong Kong's, as brokers in China write them.
  if (/^\d{5}$/.test(s)) return [`HKEX:${s}`];
  if (/^\d{6}$/.test(s)) return [`${/^[569]/.test(s) ? 'SSE' : 'SZSE'}:${s}`];
  return /^[A-Z]{1,5}([. /-][A-Z]{1,2})?$/.test(s) ? [name, `US:${s.replace(/[ /-]/, '.')}`] : [name];
}

/** Gives every symbol its name here; what is none is a line that cannot be read. */
export function judge(entries: readonly Entry[], info: (name: string) => SymbolInfo | null | undefined): Judged {
  const out: Judged = { good: [], bad: [], unlisted: [] };
  for (const e of entries) {
    if (!e.tx) {
      out.bad.push(e);
      continue;
    }
    const name = e.tx.symbol;
    if (name === undefined) {
      out.good.push({ ...e, tx: e.tx });
      continue;
    }
    const f = namesOf(name)
      .map((x, i) => ({ x, i, f: info(x) }))
      .find(({ x, i, f: got }) => is(x, got) && (i === 0 || !got?.unlisted))?.f;
    if (!f) out.bad.push({ ...e, tx: null, why: { code: 'unknown', value: name } });
    else {
      if (f.unlisted && !out.unlisted.includes(name)) out.unlisted.push(name);
      out.good.push({ ...e, tx: { ...e.tx, symbol: f.symbol } });
    }
  }
  return out;
}

/** Shows how a file is read, line by line where it cannot be, and asks where it is to go. */
export function openImport(into?: string, done?: (id: string) => void): void {
  let lines: Line[] = [];
  let reading: Reading | null = null;
  let unsure = false;
  let judged: Judged | null = null;
  let known = new Map<string, SymbolInfo | null>();
  let fileName = '';
  let open = true;
  let turn = 0;
  const today = localToday();

  const file = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values', hidden: true });
  const choose = button(t('pf.import.choose'), () => file.click(), 'primary');
  const paste = h('textarea', { class: 'field area', rows: 4, placeholder: t('pf.import.paste'), spellcheck: false, 'aria-label': t('pf.import.paste') });
  const start = h('div', { class: 'pf-import-start' }, h('p', null, t('pf.import.what')), h('div', null, choose, file), paste);
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const main = h('div', { class: 'pf-import-main' });
  const target = h('select', { class: 'field', data: { field: 'target' } }, h('option', { value: '' }, t('pf.import.new')), portfolios.list().map((p) => h('option', { value: p.id, selected: p.id === into }, t('pf.import.into', { name: p.data.name }))));
  const twice = h('input', { type: 'checkbox', class: 'check', data: { field: 'twice' } });
  const fail = (s: string): void => {
    setText(error, s);
    error.hidden = s === '';
  };

  const names = (): Portfolio | undefined => (target.value ? portfolios.get(target.value) : undefined);
  /** What will be taken over: not what is there already, unless that is wanted */
  const chosen = (): { list: Array<Entry & { tx: Tx }>; same: number } => {
    const good = judged?.good ?? [];
    const same = repeated(names()?.txs ?? [], good.map((e) => e.tx));
    return { list: twice.checked ? good : good.filter((e) => !same.has(e.tx.id)), same: same.size };
  };

  const take = async (text: string, name: string): Promise<void> => {
    fail('');
    lines = readCells(text);
    fileName = name;
    if (lines.length === 0) return fail(t('pf.import.none'));
    if (lines.length > MOST_LINES) return fail(t('pf.import.long', { n: MOST_LINES }));
    const g = guess(lines, today);
    ({ unsure } = g);
    reading = g;
    await work();
  };

  const work = async (): Promise<void> => {
    if (!reading) return;
    const mine = ++turn;
    const entries = readEntries(lines, reading, today);
    const wanted = [...new Set(entries.flatMap((e) => (e.tx?.symbol ? namesOf(e.tx.symbol) : [])))];
    const missing = wanted.filter((s) => !known.has(s));
    if (missing.length > 0) {
      go.disabled = true;
      setText(state, t('pf.import.checking'));
      try {
        const got = await facts.of(missing);
        if (!open || mine !== turn) return;
        known = new Map([...known, ...missing.map((s, i) => [s, got[i]] as const)]);
      } catch (err) {
        if (open && mine === turn) fail(t('pf.import.failed', { error: (err as Error).message }));
        return;
      }
    }
    fail('');
    judged = judge(entries, (s) => known.get(s));
    draw();
  };

  const state = h('p', { class: 'pf-import-state', role: 'status' });
  const select = (label: string, value: string, items: Array<[string, string]>, change: (v: string) => void, data: string): HTMLElement => {
    const el = h('select', { class: 'field', data: { map: data } }, items.map(([v, s]) => h('option', { value: v, selected: v === value }, s)));
    el.addEventListener('change', () => {
      change(el.value);
      void work();
    });
    return h('label', { class: 'stack-field' }, h('span', null, label), el);
  };
  const columnName = (i: number): string => {
    const text = lines[0]?.cells[i]?.trim().slice(0, 24) ?? '';
    return reading?.head && text ? text : `${i + 1}${text ? `: ${text}` : ''}`;
  };

  const mapping = (r: Reading): HTMLElement => {
    const wide = Math.min(60, lines.slice(0, 200).reduce((n, l) => Math.max(n, l.cells.length), 0));
    const columns: Array<[string, string]> = [['', '—'], ...Array.from({ length: wide }, (_, i): [string, string] => [String(i), columnName(i)])];
    const set = (f: Field, v: string): void => {
      if (v === '') delete r.columns[f];
      else r.columns[f] = Number(v);
    };
    const head = h('input', { type: 'checkbox', class: 'check', checked: r.head, data: { map: 'head' } });
    head.addEventListener('change', () => {
      r.head = head.checked;
      void work();
    });
    return h(
      'details',
      { class: 'pf-import-map', open: unsure || (judged?.good.length ?? 0) === 0 },
      h('summary', null, t('pf.import.columns')),
      h(
        'div',
        { class: 'pf-form-grid' },
        FIELDS.map((f) => select(t(`pf.col.${f}`), String(r.columns[f] ?? ''), columns, (v) => set(f, v), f)),
        select(t('pf.import.order'), r.order, (['ymd', 'dmy', 'mdy'] as const).map((o) => [o, t(`pf.order.${o}`)]), (v) => {
          r.order = v as DateOrder;
          unsure = false;
        }, 'order'),
        select(t('pf.import.numbers'), r.comma ? 'comma' : 'point', [['point', '1,234.56'], ['comma', '1.234,56']], (v) => (r.comma = v === 'comma'), 'numbers'),
      ),
      h('label', { class: 'pf-check' }, head, t('pf.import.head')),
    );
  };

  const draw = (): void => {
    if (!reading || !judged) return;
    const { list, same } = chosen();
    const { good, bad, unlisted } = judged;
    const several = new Set(good.map((e) => e.portfolio).filter(Boolean)).size;
    start.hidden = true;
    const was = main.querySelector('details')?.open;
    const map = mapping(reading);
    if (was !== undefined) map.toggleAttribute('open', was);
    setText(state, t('pf.import.state', { file: fileName || t('pf.import.pasted'), good: good.length, bad: bad.length }));
    twice.parentElement?.toggleAttribute('hidden', same === 0);
    const why = (e: Entry): string => t(`pf.why.${e.why?.code ?? 'type'}`, { value: e.why?.value ?? '' });
    main.replaceChildren(
      ...[
        state,
        unsure && h('p', { class: 'pf-warn' }, t('pf.import.unsure')),
        map,
        bad.length > 0 &&
          h(
            'div',
            null,
            h('p', null, t('pf.import.bad', { n: bad.length })),
            h('ul', { class: 'pf-import-bad', tabIndex: 0, data: { nativeMenu: '' } }, bad.slice(0, WRONG_SHOWN).map((e) => h('li', { data: { line: String(e.line) } }, h('b', null, t('pf.import.line', { n: e.line })), ` ${why(e)}`)), bad.length > WRONG_SHOWN && h('li', null, t('pf.import.more', { n: bad.length - WRONG_SHOWN }))),
          ),
        unlisted.length > 0 && h('p', { class: 'muted' }, t('pf.import.unlisted', { names: unlisted.slice(0, 20).join(', ') })),
        good.length > 0 && preview(list),
        same > 0 && h('p', { class: 'pf-warn' }, t('pf.import.same', { n: same })),
        several > 1 && target.value === '' && h('p', { class: 'muted' }, t('pf.import.several', { n: several })),
      ].filter((x) => x !== false),
    );
    foot.hidden = false;
    setText(go, t('pf.import.do', { n: list.length }));
    go.disabled = list.length === 0;
  };

  const preview = (list: ReadonlyArray<Entry & { tx: Tx }>): HTMLElement =>
    h(
      'div',
      { class: 'pf-import-table', tabIndex: 0 },
      h(
        'table',
        { class: 'table' },
        h('thead', null, h('tr', null, ['line', 'date', 'type', 'symbol', 'quantity', 'price', 'amount', 'fee', 'note'].map((f, i) => h('th', { scope: 'col', class: i >= 4 && i < 8 ? 'right' : 'left' }, t(`pf.col.${f}`))))),
        h(
          'tbody',
          null,
          list.slice(0, SHOWN).map(({ line, tx: x }) =>
            h('tr', null, h('td', { class: 'muted' }, line), h('td', null, x.date), h('td', null, typeText(x.type)), h('td', null, x.symbol ?? ''), h('td', { class: 'right' }, x.qty ? exact(x.qty) : (x.ratio ?? '')), h('td', { class: 'right' }, x.price ? priceText(Number(x.price)) : ''), h('td', { class: 'right' }, x.amount ? exact(x.amount) : ''), h('td', { class: 'right' }, x.fee ? exact(x.fee) : ''), h('td', { class: 'pf-cut' }, x.note ?? '')),
          ),
          list.length > SHOWN && h('tr', null, h('td', { colSpan: 9, class: 'muted' }, t('pf.import.more', { n: list.length - SHOWN }))),
        ),
      ),
    );

  const store = (): void => {
    const { list } = chosen();
    if (list.length === 0) return;
    const old = names();
    const groups = new Map<string, Array<Entry & { tx: Tx }>>();
    for (const e of list) groups.set(old ? '' : e.portfolio, [...(groups.get(old ? '' : e.portfolio) ?? []), e]);
    const room = (have: Portfolio | undefined, txs: readonly Tx[]): string => {
      if ((have?.txs.length ?? 0) + txs.length > MOST_TXS) return t('pf.import.full', { n: MOST_TXS });
      return new Set([...(have ? symbolsOf(have) : []), ...symbolsOf({ txs: [...txs] })]).size > MOST_SYMBOLS ? t('pf.import.symbols', { n: MOST_SYMBOLS }) : '';
    };
    for (const part of groups.values()) {
      const no = room(old, part.map((e) => e.tx));
      if (no) return fail(no);
    }
    let id = target.value;
    if (old) {
      const from = nextSeq(old);
      const ops = list.map((e): Op => ({ op: 'put', tx: { ...e.tx, seq: from + e.tx.seq } }));
      portfolios.change(id, ops, t('pf.undo.import', { n: list.length }));
    } else {
      if (!mayCreate(groups.size)) return;
      for (const [name, part] of groups) {
        const p = blank({ name: freeName(name || undefined), ...readSettings(part[0].settings) });
        id = portfolios.create(apply(p, part.map((e): Op => ({ op: 'put', tx: e.tx }))));
      }
    }
    dlg.close();
    toast({ title: t('pf.import.done', { n: list.length, name: portfolios.get(id)?.name ?? '' }), body: list.length === 1 ? txText(list[0].tx) : undefined });
    done?.(id);
  };

  const go = button('', store, 'primary');
  go.dataset.act = 'import';
  const foot = h('div', { class: 'pf-import-to', hidden: true }, h('label', { class: 'stack-field' }, h('span', null, t('pf.import.to')), target), h('label', { class: 'pf-check', hidden: true }, twice, t('pf.import.twice')));
  target.addEventListener('change', draw);
  twice.addEventListener('change', draw);
  const load = async (f: File | undefined): Promise<void> => {
    if (!f) return;
    if (f.size > MOST_BYTES) return fail(t('pf.import.big'));
    const bytes = await f.arrayBuffer();
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      // Spreadsheets in China save files in their own encoding; those of UTF-16 tell by their first bytes.
      const [a, b] = new Uint8Array(bytes);
      text = new TextDecoder(a === 0xff && b === 0xfe ? 'utf-16le' : a === 0xfe && b === 0xff ? 'utf-16be' : 'gb18030').decode(bytes);
    }
    if (open) await take(text, f.name);
  };
  file.addEventListener('change', () => void load(file.files?.[0]));
  paste.addEventListener('input', () => void (paste.value.includes('\n') || paste.value.length > 40 ? take(paste.value, '') : undefined));
  const body = h('div', { class: 'dialog-body pf-import' }, start, main, foot, error);
  body.addEventListener('dragover', (ev) => ev.preventDefault());
  body.addEventListener('drop', (ev) => {
    ev.preventDefault();
    void load(ev.dataTransfer?.files[0]);
  });
  go.disabled = true;
  setText(go, t('pf.import.do', { n: 0 }));
  const dlg = openDialog({ title: t('pf.import.title'), className: 'pf-dialog wide', body, footer: [h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), go], onClose: () => (open = false) });
}
