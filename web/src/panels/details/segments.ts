import { formatVolume } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import type { SegmentRow, Segments, SegmentView } from './api';
import { oldNote, percent, signOf, type Block, type Ctx, type Drawn, type Item } from './block';
import { choice } from './choice';
import { columns, legend, quarterText, yearText, type Columns } from './columns';
import { segmentsOffer } from './offer';
import { plotsOf } from './plots';
import './segment-messages';
import { changeAt, chosenOf, colourOf, coloursOf, endedAt, newestOf, shareAt, stackOf, type Chosen, type Slice } from './segments-model';
import './segments.css';
import { detailSettings } from './settings';
import { stacks } from './stacked';
import { imageOf, type Table } from './tables';

const TOTAL = 'total';
const REST = 'rest';
/** So many parts have room in the panel. */
const FEW = 6;
const AGAIN_MS = 1500;

const cls = (colour: number): string => (colour < 0 ? 'cx' : `c${colour}`);
const head = (v: SegmentView): ((end: string) => string) => (v.period === 'FY' ? yearText : quarterText);
const short = (v: number): string => formatVolume(v).replace(/\.0+(?=[A-Z]|$)/, '').replace(/(\.\d*[1-9])0+(?=[A-Z])/, '$1');
const measureText = (v: SegmentView): string => t(`sg.${v.measure}`);

/** Countries and the usual words in the language of the page; what the company calls its own stays as it is. */
function nameOf(r: SegmentRow, v: SegmentView): string {
  const member = r.id.replace(/#\d+$/, '').replace(/^.*:/, '');
  const known = t(`sg.name.${member}`);
  let name = known.startsWith('sg.name.') || r.id.includes('|') ? r.name : known;
  if (/^[A-Z]{2}$/.test(member)) {
    try {
      name = new Intl.DisplayNames([getLang() === 'zh' ? 'zh-CN' : 'en'], { type: 'region' }).of(member) ?? name;
    } catch {
      // The company's own word will do.
    }
  }
  const ended = endedAt(r, v);
  return ended < 0 ? name : t('sg.until', { name, date: head(v)(v.ends[ended]) });
}

const chips = (of: string, all: ReadonlyArray<{ id: string; text: string; on: boolean; tip?: string }>, pick: (id: string) => void): HTMLElement =>
  h(
    'div',
    { class: 'dt-chips', role: 'group', data: { of } },
    all.map((x) => h('button', { type: 'button', class: `dt-chip${x.on ? ' on' : ''}`, 'aria-pressed': String(x.on), data: { mode: x.id }, ...(x.tip ? { tip: x.tip } : {}), on: { click: () => pick(x.id) } }, x.text)),
  );
const axisChips = (x: Chosen): HTMLElement | false => x.axes.length > 1 && chips('axis', x.axes.map((a) => ({ id: a, text: t(`sg.${a}`), on: a === x.axis })), (id) => detailSettings.set({ axis: x.axes.find((a) => a === id) }));

/** What is said instead of figures, null where there are some */
function without(s: Segments, x: Chosen | null): string | null {
  if (x) return null;
  if (s.left > 0) return t('sg.reading', { n: s.left });
  if (s.refused) return t('sg.refused');
  return t(s.single ? 'sg.single' : 'sg.none');
}

/** While files are being read the server is asked again and again, as long as somebody looks. */
const waiter = (redraw: () => void): ((s: Segments, el: HTMLElement) => void) => {
  let timer = 0;
  return (s, el) => {
    window.clearTimeout(timer);
    if (s.left === 0) return;
    const again = (): void => {
      if (!el.isConnected) return;
      if (document.hidden) timer = window.setTimeout(again, AGAIN_MS);
      else redraw();
    };
    timer = window.setTimeout(again, AGAIN_MS);
  };
};

const filingAt = (s: Segments, v: SegmentView, i: number): Item['filing'] => s.filings[v.from[i]];
const plots = (v: SegmentView): Item['plots'] => plotsOf(v.period, v.measure === 'revenue' ? 'TOTAL_REVENUE' : v.measure === 'operating' ? 'OPER_INCOME' : 'PRETAX_INCOME');

/** Revenue and profit by segment, product and region: a picture and a table */
export function segmentsPage(redraw: () => void): (c: Ctx) => Drawn | 'wait' | 'failed' | null {
  let picked = '';
  const wait = waiter(redraw);
  const place = { key: '', from: 0 };

  return (c) => {
    const got = c.get('segments', 'all');
    if (got === undefined) return 'wait';
    if (got === null) return 'failed';
    const s = got.data;
    if (!s) return { body: h('div', { class: 'dt-wait' }, t('sg.none')) };
    const set = detailSettings.get();
    const x = chosenOf(s.views, { axis: set.axis, measure: set.measure, yearly: set.reports === 'years' });
    const note = without(s, x);
    if (!x) {
      const el = h('div', { class: 'dt-wait' }, note);
      wait(s, el);
      return { body: el };
    }
    const { view: v } = x;
    const text = head(v);
    const colours = coloursOf(s.views, v.axis);
    // Percent of a whole that may be a loss says nothing.
    const share = set.share && v.measure === 'revenue';
    const extra: SegmentRow[] = [
      ...(v.rest ? [{ id: REST, name: t('sg.rest'), values: v.rest }] : []),
      { id: TOTAL, name: t('sg.total'), values: v.total },
    ];
    const rows = [...v.rows.map((r) => ({ ...r, name: nameOf(r, v) })), ...extra];
    const chosen = rows.find((r) => r.id === picked);
    const pick = (id: string): void => {
      picked = picked === id ? '' : id;
      redraw();
    };
    const amount = (value: number | null): string => (value === null ? '—' : `${formatVolume(value)} ${s.currency}`);
    const show = (value: number | null, i: number): string => {
      if (!share) return value === null ? '—' : formatVolume(value);
      const p = shareAt(v, value, i);
      return p === null ? '—' : `${p.toFixed(1)}%`;
    };
    const lineOf = (r: SegmentRow, i: number): string => {
      const p = r.id === TOTAL || v.measure !== 'revenue' ? null : shareAt(v, r.values[i], i);
      const g = changeAt(v, r.values, i);
      return [amount(r.values[i]), p !== null && t('sg.of', { share: p.toFixed(1) }), g !== null && t('st.against', { change: percent(g, 1) })].filter(Boolean).join(' · ');
    };

    let image: Table['image'];
    const table = (row?: string): Table => ({
      name: `${c.symbol.replace(/^US:/, '')}-${v.axis}-${v.measure}-${v.period}`,
      head: [`${measureText(v)}, ${s.currency}`, ...v.ends],
      rows: rows.map((r) => [r.name, ...r.values]),
      ...(row === undefined ? {} : { row: rows.findIndex((r) => r.id === row) }),
      image,
    });
    const item = (r: SegmentRow, i: number): Item => ({
      label: `${r.name} ${text(v.ends[i])}`,
      value: lineOf(r, i),
      date: v.ends[i],
      filing: filingAt(s, v, i),
      // A script knows the figures of the whole company only.
      ...(r.id === TOTAL ? { plots: plots(v) } : { compare: plots(v) }),
      table: table(r.id),
      first: [{ command: 'details.pickPart', arg: { pick: () => pick(r.id) }, ...(picked === r.id ? { label: 'sg.all' } : { vars: { name: r.name } }) }],
    });

    const newest = v.ends.length - 1;
    const read = h('div', { class: 'dt-read' });
    const readOf = (n: number | null): void => {
      const i = n ?? newest;
      const list = chosen ? [chosen] : rows.filter((r) => r.id !== TOTAL && r.values[i] !== null && r.values[i] !== 0);
      const tail = chosen ? '' : ` — ${list.map((r) => `${r.name} ${show(r.values[i], i)}`).join(' · ')}`;
      setText(read, `${text(v.ends[i])}: ${chosen ? `${chosen.name} ${lineOf(chosen, i)}` : `${t('sg.total')} ${amount(v.total[i])}`}${tail}`);
    };
    readOf(null);
    const stack = chosen ? null : many(c, v, { colours, share, text, readOf });
    const drawn = stack ?? one(c, v, chosen ?? rows[0], { colour: colourOf(chosen ?? rows[0], colours), share, text, readOf });
    drawn.slots.forEach((el, i) => c.item(el, () => item(chosen ?? rows[rows.length - 1], i)));
    stack?.pieces.forEach((l, i) => l.forEach((el, k) => {
      const slice = stack.slices[i][k];
      // One of several in the grey: the largest speaks for them.
      const id = [...slice.rows].sort((a, b) => Math.abs(b.values[i] ?? 0) - Math.abs(a.values[i] ?? 0))[0].id;
      const r = rows.find((y) => y.id === id);
      if (r) c.item(el, () => item(r, i));
    }));

    const names = chosen ? [{ cls: chosen.id === TOTAL ? 'ct' : chosen.id === REST ? 'cx' : cls(colourOf(chosen, colours)), row: chosen, text: chosen.name }] : namesOf(rows, colours);
    const key = legend(names);
    [...key.children].forEach((el, i) => c.item(el, () => item(names[i].row, newest)));
    image = () => {
      const el = drawn.el.querySelector<SVGElement>('svg');
      if (!el) throw new Error('no picture');
      return imageOf(el, { title: `${c.symbol.replace(/^US:/, '')} · ${measureText(v)} · ${t(`sg.${v.axis}`)}`, note: `${s.currency} · ${t('sg.source')}`, items: names.map((n, i) => ({ text: n.text, color: getComputedStyle((key.children[i] as HTMLElement).querySelector('i') as Element).backgroundColor })) });
    };

    const tools = h(
      'div',
      { class: 'dt-st-tools' },
      axisChips(x),
      x.measures.length > 1 && chips('measure', x.measures.map((m) => ({ id: m, text: t(`sg.${m}`), on: m === x.measure })), (id) => detailSettings.set({ measure: id === 'profit' ? 'profit' : 'revenue' })),
      x.periods.length > 1 && choice('reports', ['quarters', 'years'], x.yearly ? 'years' : 'quarters'),
      chips(
        'look',
        [...(v.measure === 'revenue' ? [{ id: 'share', text: t('sg.share'), on: share, tip: t('sg.share.tip') }] : []), { id: 'growth', text: t('st.growth'), on: set.growth, tip: t('st.growth.tip') }],
        (id) => detailSettings.set(id === 'share' ? { share: !set.share } : { growth: !set.growth }),
      ),
    );
    const key2 = [c.symbol, v.axis, v.measure, v.period].join();
    if (place.key !== key2) Object.assign(place, { key: key2, from: 0 });
    const body = h(
      'div',
      { class: 'dt-segments' },
      tools,
      oldNote(v.ends.at(-1)),
      key,
      h('div', { class: 'dt-st-picture' }, drawn.el, read),
      tableOf(c, s, v, rows, { text, show, colours, growth: set.growth, picked, pick, item, place }),
      ...notes(s, v, rows, text).map((n) => h('div', { class: 'dt-note' }, n)),
    );
    wait(s, body);
    const from = v.ends.map((_, i) => filingAt(s, v, i)).filter((f) => f !== undefined).at(-1);
    return { body, source: t('sg.source'), date: from && t('sg.from', { form: from.form, date: from.filed }) };
  };
}

interface Look {
  share: boolean;
  text(end: string): string;
  readOf(n: number | null): void;
}
const sized = (c: Ctx): { width: number; height: number } => ({ width: Math.max(220, c.width - 24), height: 240 });

function many(c: Ctx, v: SegmentView, o: Look & { colours: ReadonlyMap<string, number> }): ReturnType<typeof stacks> & { slices: Slice[][] } {
  const scale = (i: number, x: number): number => (o.share ? (shareAt(v, x, i) ?? 0) : x);
  const slices = v.ends.map((_, i) => stackOf(v, i, o.colours));
  const list = v.ends.map((end, i) => ({
    label: o.text(end),
    pieces: slices[i].map((p) => ({ cls: cls(p.colour), from: scale(i, p.from), to: scale(i, p.to) })),
    total: v.total[i] === null ? null : scale(i, v.total[i] ?? 0),
    fresh: v.breaks?.some((b) => b.at === i),
    faint: v.derived?.[i],
  }));
  return { ...stacks(list, { ...sized(c), format: (y) => (o.share ? `${y}%` : short(y)), name: `${measureText(v)}, ${t(`sg.${v.axis}`)}`, pick: o.readOf }), slices };
}

function one(c: Ctx, v: SegmentView, r: SegmentRow, o: Look & { colour: number }): Columns {
  const share = o.share && r.id !== TOTAL;
  return columns(
    v.ends.map((end, i) => ({ label: o.text(end), values: [share ? shareAt(v, r.values[i], i) : r.values[i]], faint: v.derived?.[i] })),
    { ...sized(c), classes: [r.id === TOTAL ? 'ct' : r.id === REST ? 'cx' : cls(o.colour)], format: (y) => (share ? `${y}%` : short(y)), name: r.name, pick: o.readOf },
  );
}

/** A colour once: a part from before the company was divided anew has that of its namesake, and small ones share theirs. */
function namesOf(rows: SegmentRow[], colours: ReadonlyMap<string, number>): Array<{ cls: string; text: string; row: SegmentRow }> {
  const out: Array<{ cls: string; text: string; row: SegmentRow; colour: number }> = [];
  for (const r of rows) {
    if (r.id === TOTAL || r.id === REST) continue;
    const colour = colourOf(r, colours);
    if (out.some((x) => x.colour === colour)) continue;
    const alone = colour > 0 || rows.filter((x) => x.id !== TOTAL && x.id !== REST && colourOf(x, colours) === colour).length === 1;
    out.push({ cls: cls(colour), colour, text: alone ? r.name : t(colour < 0 ? 'sg.offs' : 'sg.others'), row: r });
  }
  const at = (c: number): number => (c < 1 ? 100 - c : c);
  return out.sort((a, b) => at(a.colour) - at(b.colour));
}

function notes(s: Segments, v: SegmentView, rows: SegmentRow[], text: (end: string) => string): string[] {
  const names = (ids: string[]): string => ids.map((id) => rows.find((r) => r.id === id)?.name ?? id).join(', ') || t('sg.nothing');
  const gaps = v.ends.filter((_, i) => v.from[i] < 0).map(text);
  const sep = getLang() === 'zh' ? '、' : ', ';
  return [
    s.left > 0 ? t('sg.reading', { n: s.left }) : '',
    s.refused ? t('sg.refusedPart') : '',
    v.derived?.some(Boolean) ? t('det.derived') : '',
    v.breaks?.length ? t('sg.break') : '',
    ...(v.breaks ?? []).map((b) => t('sg.break.at', { date: text(v.ends[b.at]), gone: names(b.gone), fresh: names(b.new) })),
    v.rest ? t('sg.restNote') : '',
    gaps.length > 0 ? t('sg.gap', { list: gaps.join(sep) }) : '',
    s.unread ? t('sg.unread', { n: s.unread }) : '',
  ].filter(Boolean);
}

interface TableLook {
  text(end: string): string;
  show(value: number | null, i: number): string;
  colours: ReadonlyMap<string, number>;
  growth: boolean;
  picked: string;
  pick(id: string): void;
  item(r: SegmentRow, i: number): Item;
  place: { from: number };
}

function tableOf(c: Ctx, s: Segments, v: SegmentView, rows: SegmentRow[], o: TableLook): HTMLElement {
  const fresh = (i: number): string => (v.breaks?.some((b) => b.at === i) ? ' brk' : '');
  const top = v.ends.map((end, i) => {
    const f = filingAt(s, v, i);
    const tip = [end, f && t('sg.from', { form: f.form, date: f.filed }), v.derived?.[i] && t('sg.derivedOne')].filter(Boolean).join(' · ');
    return c.item(h('th', { scope: 'col', class: fresh(i), tip }, o.text(end)), () => o.item(rows[rows.length - 1], i));
  });
  const nameCell = (r: SegmentRow): HTMLElement => {
    const own = r.id !== TOTAL && r.id !== REST;
    const last = r.values.reduce<number>((at, x, i) => (x === null ? at : i), 0);
    const button = h('button', { type: 'button', class: 'dt-row-name', 'aria-pressed': String(r.id === o.picked), tip: r.id === REST ? t('sg.rest.tip') : t('st.show'), data: { row: r.id }, on: { click: () => o.pick(r.id) } }, r.name);
    return c.item(h('th', { scope: 'row' }, h('span', { class: 'dt-row' }, h('i', { class: `dt-key ${own ? cls(colourOf(r, o.colours)) : ''}` }), button)), () => o.item(r, last));
  };
  const cell = (r: SegmentRow, i: number): HTMLElement => {
    const x = r.values[i];
    if (x === null) return h('td', { class: fresh(i) }, '—');
    const g = o.growth ? changeAt(v, r.values, i) : null;
    return c.item(h('td', { class: `${v.derived?.[i] ? 'faint' : ''}${fresh(i)}` }, r.id === TOTAL ? formatVolume(x) : o.show(x, i), o.growth && h('small', { class: signOf(g ?? 0) }, g === null ? '—' : percent(g, 1))), () => o.item(r, i));
  };
  const wrap = h(
    'div',
    { class: 'dt-scroll dt-sheet dt-statement' },
    h(
      'table',
      null,
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, `${measureText(v)}, ${s.currency}`), top)),
      h('tbody', null, rows.map((r) => h('tr', { class: [r.id === o.picked && 'on', r.id === TOTAL && 'dt-whole'].filter(Boolean).join(' ') }, nameCell(r), r.values.map((_, i) => cell(r, i))))),
    ),
  );
  const end = (): number => wrap.scrollWidth - wrap.clientWidth;
  requestAnimationFrame(() => {
    wrap.scrollLeft = end() - o.place.from;
    wrap.addEventListener('scroll', () => (o.place.from = end() - wrap.scrollLeft), { passive: true });
  });
  return wrap;
}

/** In the panel: the newest period, part by part. All of it is in the large view, the same page as in the statements. */
export function segmentsBlock(redraw: () => void): Block {
  const page = segmentsPage(redraw);
  const wait = waiter(redraw);
  return {
    id: 'segments',
    draw(c) {
      if (!segmentsOffer.on() || !c.symbol.startsWith('US:')) return null;
      if (c.large) return page(c);
      const got = c.get('segments');
      if (got === undefined) return 'wait';
      if (got === null) return 'failed';
      const s = got.data;
      if (!s) return null;
      const x = newestOf(s, { axis: detailSettings.get().axis, measure: 'revenue' });
      const note = without(s, x);
      if (!x) {
        const el = h('div', { class: 'dt-wait' }, note);
        wait(s, el);
        return { body: el };
      }
      const { view: v } = x;
      let i = v.ends.length - 1;
      while (i > 0 && v.from[i] < 0) i--;
      const colours = coloursOf(s.views, v.axis);
      const all = v.rows.filter((r) => r.values[i] !== null && r.values[i] !== 0).sort((a, b) => Number(a.kind === 'other') - Number(b.kind === 'other') || (b.values[i] ?? 0) - (a.values[i] ?? 0));
      const shown = all.length > FEW + 1 ? all.slice(0, FEW) : all;
      const rest = all.slice(shown.length);
      const line = (name: string, value: number, colour: string, change: number | null): HTMLElement => {
        const p = shareAt(v, value, i) ?? 0;
        const it: Item = { label: `${name} ${head(v)(v.ends[i])}`, value: `${formatVolume(value)} ${s.currency} · ${p.toFixed(1)}%`, date: v.ends[i], filing: filingAt(s, v, i), compare: plots(v) };
        return c.item(
          h(
            'div',
            { class: 'dt-part' },
            h('span', { class: 'dt-part-name' }, name),
            h('b', null, `${p.toFixed(1)}%`),
            h('span', { class: `dt-part-change ${signOf(change ?? 0)}` }, change === null ? '' : percent(change, 0)),
            h('span', { class: 'dt-part-bar' }, h('i', { class: colour, style: { width: `${Math.min(100, Math.max(0, p)).toFixed(1)}%` } })),
          ),
          () => it,
        );
      };
      const sum = rest.reduce((n, r) => n + (r.values[i] ?? 0), 0);
      const missing = v.rest?.[i] ?? 0;
      const body = h(
        'div',
        { class: 'dt-parts' },
        axisChips(x),
        h('div', { class: 'dt-parts-head', tip: t('st.growth.tip') }, `${t('sg.revenue')} ${head(v)(v.ends[i])}`, h('b', null, `${formatVolume(v.total[i] ?? 0)} ${s.currency}`)),
        ...shown.map((r) => line(nameOf(r, v), r.values[i] ?? 0, cls(colourOf(r, colours)), changeAt(v, r.values, i))),
        rest.length > 0 && line(t('sg.others'), sum, 'c0', null),
        Math.abs(missing) > 0.001 * Math.abs(v.total[i] ?? 0) && line(t('sg.rest'), missing, 'cx', null),
        s.left > 0 && h('div', { class: 'dt-note' }, t('sg.reading', { n: s.left })),
        s.refused && h('div', { class: 'dt-note' }, t('sg.refusedPart')),
      );
      wait(s, body);
      const from = filingAt(s, v, i);
      return { body, source: t('sg.source'), date: from && t('sg.from', { form: from.form, date: from.filed }) };
    },
  };
}
