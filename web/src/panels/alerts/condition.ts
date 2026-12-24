import type { ChartController } from '../../chart/controller';
import { t } from '../../core/i18n';
import { INTERVAL_GROUPS } from '../../core/time-input';
import { changedInputs, inputOption } from '../../indicators/inputs-tab';
import { plotName } from '../../indicators/plot-names';
import type { AlertCondition, AlertLevels, AlertOp, AlertOperand, AlertTrigger } from '../../net/types';
import '../../chart/types/messages';
import '../../chart/profile/messages';
import { settingsDialog } from '../../ui/dialog';
import { h, type Child } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { Values } from '../../ui/options';
import { numberField, plain, select, type Choice, type ChoiceGroup } from './controls';
import { isCompany } from './company';
import type { CompanyBook } from './company-facts';
import { companyWhat, companyWith } from './company-form';
import { changeOp, MOST_BARS, needsBars, ofScript, opsFor, scriptOf, settle, sourceKey, speaks } from './draft';
import { eventLines } from './event';
import { momentLine } from './moment';
import { fibLevels, shownLevels, twoSided, vwapBands } from './drawings';
import { isFacts, type FactsState } from './facts';
import { anyLevels } from './fib';
import { isPrint, isPrintPrice, PRINT_DEFAULTS, PRINT_EVENTS, PRINT_NUMBERS, PRINT_PRICES, printInputs, withPrint, type PrintFigure } from './footprint';
import { bandName, indicatorName, isChannel, isMoving, planOf, timeOf } from './format';
import { isLevel, levelInputs, whenText, withLevel, type LevelKind } from './level-text';
import { kindsOf, valueText } from './profile-level';
import type { Source, SourceGroup } from './sources';
import { crossesAtOpen, volumeHint } from './volume-hint';

export interface ConditionHost {
  chart: ChartController | null;
  sources(): SourceGroup[];
  facts(o: AlertOperand, tf?: string): FactsState;
  /** Where the levels of a profile are; null while that is not known */
  levels(o: AlertOperand): AlertLevels | null;
  /** Something to compare with when nothing is known better */
  price(): number;
  /** Interval of the alert, for conditions with their own */
  tf(): string;
  trigger(): AlertTrigger;
  count(): number;
  /** Is it for a whole list? */
  many(): boolean;
  /** What is known of the company of `sample`, whose figures stand for those of a list */
  company: CompanyBook;
  sample(): string;
  /** Draws the form anew, unless `quiet`: then the field in use keeps its focus and caret. */
  change(c: AlertCondition, quiet?: boolean): void;
  remove?(): void;
}

const text = (s: string): HTMLElement => h('span', { class: 'muted' }, s);

/** What is typed does not draw the form anew: each of its fields has to know what was typed into the others. */
export function asTyped(host: ConditionHost, given: AlertCondition): { c: AlertCondition; x: ConditionHost } {
  const c = { ...given };
  const change = (next: AlertCondition, quiet?: boolean): void => {
    for (const k of Object.keys(c)) delete c[k as keyof AlertCondition];
    Object.assign(c, next);
    host.change({ ...next }, quiet);
  };
  return { c, x: { ...host, change } };
}

/** One condition as rows of controls: what is watched, how it compares, and with what. */
export function conditionRows(host: ConditionHost, given: AlertCondition, n: number): HTMLElement {
  const { c, x } = asTyped(host, given);
  const name = (part: string): string => `c${n}.${part}`;
  const put = (next: AlertCondition): void => x.change(settle(next, x.price()));

  const sourceSelect = (part: 'left' | 'right' | 'right2'): HTMLElement => {
    const o = c[part] ?? { type: 'value' as const };
    const joined = x.count() > 1;
    const fits = (s: Source): boolean => {
      if (part === 'left') return !/^(drawing|level):/.test(s.key) && s.key !== 'footprint:price';
      if (s.key === 'footprint' || isPrint(c.left)) return false;
      if (s.key === 'footprint:price' && (c.left.type !== 'price' || x.many())) return false;
      if (s.key.startsWith('level:') && (c.left.type !== 'price' || x.many())) return false;
      if (s.key === 'time' || s.key.startsWith('event:') || (s.key === 'price' && c.left.type === 'price')) return false;
      const side = s.make();
      if (isCompany(side)) return false;
      if (planOf(side)) return part === 'right' && c.left.type === 'price' && !joined;
      return timeOf(side) === null;
    };
    const groups: ChoiceGroup[] = x
      .sources()
      .map((g) => ({
        label: g.label,
        items: g.items.filter(fits).map((s): Choice => ({ value: s.key, label: s.label, disabled: (s.key === 'time' && (joined || x.many())) || ((s.key.startsWith('event:') || isCompany(s.make())) && joined) })),
      }))
      .filter((g) => g.items.length > 0);
    if (part !== 'left') {
      groups.unshift({ label: '', items: [{ value: 'value', label: t('alert.src.value') }] });
      if (ofScript(c.left)) groups.splice(1, 0, { label: t('alert.src.same'), items: [{ value: sourceKey(c.left), label: indicatorName(c.left.indicatorId) }] });
    }
    return select(name(part), t(part === 'left' ? 'alert.f.watch' : 'alert.f.with'), groups, sourceKey(o), (key) => {
      const made = x.sources().flatMap((g) => g.items).find((s) => s.key === key)?.make();
      if (part === 'left') {
        const left = made ?? { type: 'price' as const };
        // A price says nothing about an indicator, nor the other way round: the value is set again from what is watched now.
        const keep = (c.right?.type !== 'value' || isMoving(c.op)) && !isCompany(left) && !isCompany(c.left);
        return x.change({ ...c, left, right: keep ? c.right : undefined, right2: keep ? c.right2 : undefined });
      }
      const same = ofScript(c.left) && key === sourceKey(c.left) ? { type: 'plot' as const, ...scriptOf(c.left) } : undefined;
      put({ ...c, [part]: key === 'value' ? { type: 'value', value: x.price() } : (same ?? made) });
    }, 'grow');
  };

  /** Which plot, price, edge or level of the source. */
  const detail = (part: 'left' | 'right' | 'right2'): Child => {
    const o = c[part];
    if (!o || o.type === 'time' || o.type === 'event' || isCompany(o) || (part === 'left' && planOf(c.right))) return null;
    const set = (v: AlertOperand): void => put({ ...c, [part]: v });
    if (o.type === 'value') {
      return numberField(name(`${part}.value`), t('alert.src.value'), o.value, (value) => x.change({ ...c, [part]: { type: 'value', value } }, true), { cls: 'wide' });
    }
    if (o.type === 'price') {
      const fields = (['close', 'open', 'high', 'low'] as const).map((f) => ({ value: f, label: t(`alert.field.${f}`) }));
      return select(name(`${part}.field`), t('alert.src.price'), plain(fields), o.field ?? 'close', (f) => set({ type: 'price', ...(f === 'close' ? {} : { field: f as 'open' }) }));
    }
    if (o.type === 'drawing') return drawingDetail(part, o);
    if (isLevel(o)) return levelDetail(part, o);
    if (isPrint(o)) return printDetail(part, o);
    const facts = x.facts(o, c.tf);
    if (facts === 'loading') return text(t('common.loading'));
    if (!isFacts(facts)) return h('span', { class: 'alert-bad' }, t('alert.plots.failed', { error: facts.error }));
    const groups: ChoiceGroup[] = [{ label: '', items: facts.plots.map((p) => ({ value: `plot:${p.index}`, label: plotName(o.indicatorId, p.title) })) }];
    if (part === 'left') {
      groups.push({ label: t('alert.src.conditions'), items: facts.conditions.map((k) => ({ value: `condition:${k.index}`, label: plotName(o.indicatorId, k.title) })) });
      const says: Choice[] = [];
      const alone = x.count() > 1;
      if (facts.alertCalls || o.type === 'alert') says.push({ value: 'alert', label: t('alert.src.alerts'), disabled: alone });
      if (facts.strategy || o.type === 'order') says.push({ value: 'order', label: t('alert.src.orders'), disabled: alone });
      groups.push({ label: t('alert.src.script'), items: says });
    }
    if (groups.every((g) => g.items.length === 0)) return h('span', { class: 'alert-bad' }, t('alert.plots.none'));
    const now = o.type === 'plot' || o.type === 'condition' ? `${o.type}:${o.plot ?? ''}` : o.type;
    return select(
      name(`${part}.plot`),
      t('alert.f.plot'),
      groups.filter((g) => g.items.length > 0),
      now,
      (v) => {
        const [type, index] = v.split(':') as [AlertOperand['type'], string | undefined];
        const base = scriptOf(o);
        if (index === undefined) return set({ type, ...base });
        const plotTitle = (type === 'plot' ? facts.plots : facts.conditions).find((p) => p.index === Number(index))?.title;
        const next: AlertOperand = { type, ...base, plot: Number(index), plotTitle };
        const last = facts.last[Number(index)];
        if (part === 'left' && type === 'plot' && o.type === 'plot' && c.right?.type === 'value' && !isMoving(c.op) && last !== undefined) {
          return put({ ...c, left: next, right: { type: 'value', value: Number(last.toPrecision(6)) }, right2: undefined });
        }
        set(next);
      },
      'grow',
    );
  };

  const drawingDetail = (part: 'right' | 'right2' | 'left', o: AlertOperand): Child => {
    const d = o.drawing;
    if (!d) return null;
    const set = (more: Partial<typeof d>): void => put({ ...c, [part]: { type: 'drawing', drawing: { ...d, ...more } } });
    if (d.shape === 'levels') {
      const levels = fibLevels(x.chart, d).map((v) => ({ value: String(v), label: String(v) }));
      if (part === 'right' && c.left.type === 'price' && x.count() === 1) levels.unshift({ value: 'any', label: t('alert.f.anyLevel') });
      return select(name(`${part}.level`), t('alert.f.level'), plain(levels), anyLevels(d) ? 'any' : String(d.level ?? ''), (v) => set(v === 'any' ? { levels: shownLevels(x.chart, d) } : { level: Number(v), levels: undefined }));
    }
    if (d.shape === 'vwap') {
      const bands = vwapBands(x.chart, d);
      const lines: Choice[] = [
        { value: '', label: t('alert.shape.vwap') },
        ...bands.flatMap((b) =>
          (part === 'right' ? (['upper', 'lower', 'both'] as const) : (['upper', 'lower'] as const)).map((e) => ({ value: `${b.id}:${e}`, label: bandName({ ...d, bandSize: b.k }, e) })),
        ),
      ];
      return select(name(`${part}.band`), t('alert.f.plot'), plain(lines), d.band ? `${d.band}:${d.edge ?? 'both'}` : '', (v) => {
        const [band, e] = v.split(':');
        const k = bands.find((b) => b.id === band)?.k;
        set({ band: band || undefined, bandSize: k, edge: e === 'upper' || e === 'lower' ? e : undefined });
      });
    }
    if (d.shape !== 'channel' && d.shape !== 'box') return null;
    const edges = [
      ...(part === 'right' ? [{ value: '', label: t('alert.edge.both') }] : []),
      ...(['upper', 'middle', 'lower'] as const).map((v) => ({ value: v, label: t(`alert.edge.${v}`) })),
    ];
    return select(name(`${part}.edge`), t('alert.f.edge'), plain(edges), d.edge ?? '', (v) => set({ edge: (v || undefined) as 'upper' | undefined }));
  };

  /** Which level of the profile, with its price now, and of which period. */
  const levelDetail = (part: 'left' | 'right' | 'right2', o: AlertOperand): Child => {
    const now = x.levels(o);
    const i = levelInputs(o);
    const set = (p: Partial<typeof i>): void => put({ ...c, [part]: withLevel(o, p) });
    const kinds = kindsOf(o).map((k) => ({ value: k, label: `${t(`profile.level.${k}`)} ${valueText(now, k)}`.trim() }));
    return [
      select(name(`${part}.back`), t('alert.f.when'), plain([0, 1].map((n) => ({ value: String(n), label: whenText(o, n) }))), String(i.back ?? 0), (v) => set({ back: Number(v) })),
      select(name(`${part}.level`), t('alert.f.level'), plain(kinds), i.level, (v) => set({ level: v as LevelKind }), 'grow'),
    ];
  };

  /** Which number, event or price of the footprint, and the options it is worked out with. */
  const printDetail = (part: 'left' | 'right' | 'right2', o: AlertOperand): Child => {
    const i = printInputs(o);
    const set = (p: Partial<typeof i>): void => put({ ...c, [part]: withPrint(o, p) });
    const items = (list: readonly PrintFigure[]): Choice[] => list.map((value) => ({ value, label: t(`alert.print.${value}`) }));
    const pick = (groups: ChoiceGroup[], done: (v: PrintFigure) => void): HTMLElement => select(name(`${part}.figure`), t('alert.print.what'), groups, i.figure, (v) => done(v as PrintFigure), 'grow');
    const open = (): void => {
      settingsDialog({
        title: t('alert.print.options'),
        tabs: [
          {
            id: 'inputs',
            title: 'ind.inputs',
            specs: [
              { kind: 'int', key: 'imbalance', label: 'footprint.opt.imbalance', min: 110, max: 2000, step: 10 },
              { kind: 'int', key: 'stack', label: 'footprint.opt.stack', min: 2, max: 20 },
              { kind: 'range', key: 'valueArea', label: 'profile.opt.valueArea', min: 5, max: 100 },
            ],
          },
        ],
        values: { ...PRINT_DEFAULTS, imbalance: i.imbalance ?? PRINT_DEFAULTS.imbalance, stack: i.stack ?? PRINT_DEFAULTS.stack, valueArea: i.valueArea ?? PRINT_DEFAULTS.valueArea },
        defaults: { ...PRINT_DEFAULTS },
        onOk: (v) => set({ imbalance: Number(v.imbalance), stack: Number(v.stack), valueArea: Number(v.valueArea) }),
      });
    };
    const gear = (PRINT_NUMBERS as readonly string[]).includes(i.figure) ? null : h('button', { type: 'button', class: 'icon-btn sm', tip: t('alert.inputs'), data: { f: name(`${part}.inputs`) }, on: { click: open } }, icon('settings'));
    if (isPrintPrice(o)) {
      return [
        select(name(`${part}.back`), t('alert.f.when'), plain([0, 1].map((n) => ({ value: String(n), label: t(`alert.print.back.${n}`) }))), String(i.back ?? 0), (v) => set({ back: Number(v) })),
        pick(plain(items(PRINT_PRICES)), (figure) => set({ figure })),
        gear,
      ];
    }
    return [
      pick(
        [
          { label: t('alert.print.numbers'), items: items(PRINT_NUMBERS) },
          { label: t('alert.print.events'), items: items(PRINT_EVENTS) },
        ],
        // Another number has another size: its value is chosen again.
        (figure) => x.change({ left: withPrint(o, { figure }), op: c.op, ...(isMoving(c.op) ? { right: c.right, bars: c.bars } : {}) }),
      ),
      gear,
    ];
  };

  /** The inputs of the script that is watched, as in its own settings. */
  const inputsButton = (part: 'left' | 'right' | 'right2'): Child => {
    const o = c[part];
    const facts = o && ofScript(o) ? x.facts(o, c.tf) : null;
    if (!o || !facts || !isFacts(facts) || facts.inputs.length === 0) return null;
    const specs = facts.inputs;
    const open = (): void => {
      const by = (pick: (s: (typeof specs)[number]) => unknown): Values => Object.fromEntries(specs.map((s, i) => [`i${i}`, pick(s)]));
      settingsDialog({
        title: facts.title,
        tabs: [{ id: 'inputs', title: 'ind.inputs', specs: specs.map((s, i) => inputOption(s, i)) }],
        values: by((s) => o.inputs?.[s.id] ?? s.default),
        defaults: by((s) => s.default),
        onOk: (v) => {
          const inputs = changedInputs(specs, v);
          const old = sourceKey(o);
          const next = { ...o, inputs };
          // "Another plot of the same indicator" stays one of the same.
          const follow = (y: AlertOperand | undefined): AlertOperand | undefined => (part === 'left' && y && sourceKey(y) === old ? { ...y, inputs } : y);
          put({ ...c, right: follow(c.right), right2: follow(c.right2), [part]: next });
        },
      });
    };
    return h('button', { type: 'button', class: 'icon-btn sm', tip: t('alert.inputs'), data: { f: name(`${part}.inputs`) }, on: { click: open } }, icon('settings'));
  };

  const row = (part: 'left' | 'right' | 'right2', ...more: Child[]): HTMLElement =>
    h('div', { class: 'alert-line' }, sourceSelect(part), detail(part), inputsButton(part), more);

  const ops = opsFor(c);
  const opSelect =
    ops.length === 1
      ? null
      : select(
          name('op'),
          t('alert.f.condition'),
          [['crossing', 'crossing_up', 'crossing_down', 'greater', 'less'], ['entering', 'exiting', 'inside', 'outside'], ['moving_up', 'moving_down', 'moving_up_pct', 'moving_down_pct', 'moving_pct']]
            .map((list, i) => ({ label: i === 0 ? '' : t(i === 1 ? 'alert.ops.channel' : 'alert.ops.moving'), items: list.filter((o) => ops.includes(o as AlertOp)).map((o) => ({ value: o, label: t(`alert.op.${o}`) })) }))
            .filter((g) => g.items.length > 0),
          c.op,
          (v) => x.change(changeOp(c, v as AlertOp, x.price())),
          'grow',
        );

  const wide = c.right?.type === 'drawing' && twoSided(c.right.drawing);
  const compare = (): Child[] => {
    const spread = [c.left, c.right, c.right2].some((o) => o && isPrint(o) && !(PRINT_NUMBERS as readonly string[]).includes(printInputs(o).figure));
    const said = spread ? h('div', { class: 'alert-line muted', data: { hint: 'print' } }, t('alert.print.hint')) : null;
    if (speaks(c.left)) return [said];
    if (c.left.type === 'event') return eventLines(c, name('event'), (next, quiet) => x.change(next, quiet));
    if (isCompany(c.left)) return [companyWith(c, `c${n}`, (next, quiet) => x.change(next, quiet)), x.company.lines(c, x.sample(), x.many())];
    if (c.left.type === 'time') return [momentLine(x, c, name('right'))];
    if (planOf(c.right)) return [row('right'), h('div', { class: 'alert-line muted', data: { hint: 'plan' } }, t(anyLevels(c.right?.drawing) ? 'alert.f.anyLevel.about' : 'alert.f.plan'))];
    if (isMoving(c.op)) {
      return [
        h(
          'div',
          { class: 'alert-line' },
          detail('right'),
          text(c.op.endsWith('_pct') ? '%' : t('alert.moving.by')),
          text(t('alert.moving.in')),
          numberField(name('bars'), t('alert.f.bars'), c.bars, (bars) => x.change({ ...c, bars }, true), { min: 1, max: MOST_BARS, int: true, cls: 'short' }),
          text(t('alert.moving.bars')),
        ),
      ];
    }
    const moves = [c.right, c.right2].some((o) => o && isLevel(o) && !levelInputs(o).back);
    return [row('right'), isChannel(c.op) && !wide ? row('right2') : null, moves && h('div', { class: 'alert-line muted', data: { hint: 'moves' } }, t('alert.f.level.moves')), crossesAtOpen(c, x.trigger()) && volumeHint(name('greater'), () => x.change(changeOp(c, 'greater', x.price()))), said];
  };

  // Its own interval only makes sense beside other conditions, and only for something judged on bars.
  const tfs = INTERVAL_GROUPS.flatMap((g) => g.items);
  const own =
    x.count() > 1 && needsBars([c]) && ![c.left, c.right, c.right2].some((o) => o && isPrint(o))
      ? h(
          'div',
          { class: 'alert-line' },
          text(t('alert.f.tf')),
          select(name('tf'), t('alert.f.tf'), plain([{ value: '', label: t('alert.tf.same', { tf: x.tf() }) }, ...tfs.slice(tfs.indexOf(x.tf()) + 1).map((v) => ({ value: v, label: v }))]), c.tf ?? '', (v) =>
            put({ ...c, tf: v || undefined }),
          ),
        )
      : null;

  return h(
    'div',
    { class: 'alert-cond', data: { condition: String(n) } },
    row('left', x.remove && h('button', { type: 'button', class: 'icon-btn sm', tip: t('alert.cond.remove'), data: { f: name('remove') }, on: { click: x.remove } }, icon('x'))),
    isCompany(c.left) && companyWhat(c, `c${n}`, (next) => x.change(next)),
    opSelect && h('div', { class: 'alert-line' }, opSelect),
    compare(),
    own,
  );
}
