import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { toast } from '../../ui/toast';
import { openCondition } from './condition-form';
import { condName } from './display';
import './find-messages';
import { aboutOf, FAMILY_WORDS, namesOf, norm, wordsOf } from './find-words';
import type { FindItem } from './find-item';
import { openFinder } from './finder';
import { FUNDAMENTAL_SET_IDS, isFundamental, type FundamentalId } from './fundamental';
import { familyName, periodChoices, reportEntries } from './fundamental-view';
import { ownSets } from './column-sets';
import { colName, market } from './market';
import { keyOf, lengthsOf, setIds, withCondition, type ColumnId, type Condition, type NumberId } from './model';
import { lengthOf, MOST_PARAMS, PARAM_FAMILIES, PARAMS, withDays } from './params';
import { screen } from './state';
import { isTechnical } from './technical';
import { conditionText, groupEntries } from './technical-view';
import { conditionsTyped, hasSign, lengthTyped } from './typed';

const KEY = 'markets.used';
const LAST = 6;
/** What was added last, as a condition and as a column; the same on every device */
const used = {
  get(kind: 'where' | 'cols'): string[] {
    const v = prefs.get<Record<string, unknown>>(KEY, {})[kind];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  },
  add(kind: 'where' | 'cols', id: string): void {
    prefs.set(KEY, { ...prefs.get<object>(KEY, {}), [kind]: [id, ...used.get(kind).filter((x) => x !== id)].slice(0, 20) });
  },
  /** Those this market has */
  of: (kind: 'where' | 'cols', items: readonly FindItem[]): string[] => used.get(kind).filter((id) => items.some((x) => x.id === id && !x.asked)).slice(0, LAST),
};

const isPlain = (id: string): boolean => !isTechnical(id) && !isFundamental(id);
const hasGroups = (): boolean => market.now.numbers.some(isTechnical);
const hasReports = (): boolean => market.now.numbers.some(isFundamental);

/** Whole conditions people look for by a name of their own */
const READY: ReadonlyArray<readonly [text: string, words: string]> = [
  ['price > ema20', 'price above ema|above average|站上均线|价格高于均线'],
  ['price > ema50', 'price above ema|above average|站上均线|价格高于均线'],
  ['price > ema200', 'price above ema|above average|站上均线|价格高于均线'],
  ['price > sma50', 'price above sma|price above ma|above average|站上均线|价格高于均线'],
  ['price > sma200', 'price above sma|price above ma|above average|站上均线|站上年线|价格高于均线'],
  ['ema20 crosses above ema50', 'ema cross|average cross|均线金叉|均线上穿'],
  ['sma50 crosses above sma200', 'golden cross|average cross|金叉|均线金叉'],
  ['sma50 crosses below sma200', 'death cross|average cross|死叉|均线死叉'],
  ['rsi < 30', 'oversold|超卖'],
  ['rsi > 70', 'overbought|超买'],
  ['macd crosses above macd signal', 'macd cross|macd金叉|金叉'],
  ['volume > avg volume', 'volume above average|high volume|放量'],
];

const textOf = (c: Condition): string => `${condName(c.col)} ${conditionText(c)}`;

/** Puts a condition on the screen, unless there would be more columns with a length than the server takes. */
function put(c: Condition): void {
  const next = withCondition(screen.get(), c);
  if (lengthsOf(next).size > MOST_PARAMS) return void toast({ title: t('mkt.param.full', { n: MOST_PARAMS }) });
  screen.set(next);
  used.add('where', isFundamental(c.col) ? usualOf(c.col) : c.col);
}
const usualOf = (id: string): string => reportEntries((x) => x).flatMap((g) => g.submenu).find((x) => periodChoices(id).some((p) => p.id === x)) ?? id;

const item = (id: string, group: string, more: Partial<FindItem> & Pick<FindItem, 'run'>): FindItem => ({ id, label: colName(id), group: t(group), names: namesOf(id), about: aboutOf(id), ...more });

/** The columns in their parts, each made into a line by `one` */
const inParts = (ids: readonly string[], one: (id: string, group: string) => FindItem): FindItem[] => [
  ...ids.filter(isPlain).map((id) => one(id, 'mkt.group.market')),
  ...[...(hasGroups() ? groupEntries((id) => id) : []), ...(hasReports() ? reportEntries((id) => id as string) : [])].flatMap((g) => g.submenu.map((id) => one(id, g.label))),
];

/** What is chosen from a list of names, not by a number; the bar has their menus. */
export interface NamedChoice {
  id: 'venue' | 'industry' | 'country';
  label: string;
  checked(): boolean;
  open(anchor: HTMLElement): void;
}

export function openAddCondition(anchor: HTMLElement, choices: readonly NamedChoice[]): void {
  const has = screen.get().where.map((w) => w.col as string);
  const ask = (col: string): void => {
    used.add('where', isFundamental(col) ? usualOf(col) : col);
    openCondition(anchor, col as NumberId);
  };
  const number = (id: string, group: string): FindItem => {
    // One line for all periods: which one is chosen with the range.
    const all = isFundamental(id) ? [id, ...periodChoices(id).map((p) => p.id as FundamentalId)] : [id];
    return item(id, group, { label: isFundamental(id) ? familyName(id) : colName(id), checked: () => all.some((c) => has.includes(c)), run: () => ask(all.find((c) => has.includes(c)) ?? id) });
  };
  const whole = (c: Condition, group: string, names: string[] = []): FindItem => ({ id: `= ${keyOf(c)}`, label: textOf(c), group, names, asked: true, icon: 'plus', run: () => put(c) });
  const ready = market.now.daily
    ? READY.flatMap(([text, words]) => {
        const c = conditionsTyped(text, market.now)[0];
        return c ? [whole(c, t('mkt.find.ready'), [norm(text), norm(textOf(c)), ...wordsOf(words)])] : [];
      })
    : [];
  const items: FindItem[] = [
    ...choices.map((c): FindItem => ({ ...item(c.id, 'mkt.group.market', { run: () => c.open(anchor) }), label: c.label, names: [norm(c.label), ...namesOf(c.id)], checked: c.checked })),
    ...inParts(market.now.numbers, number),
    // The averages themselves; the length is chosen with the condition.
    ...(market.now.daily
      ? PARAM_FAMILIES.map((f): FindItem => {
          const label = t(`mkt.param.${f}`);
          return { id: `${f}.`, label, group: t('mkt.param.own'), names: [norm(label), ...wordsOf(FAMILY_WORDS[f])], checked: () => has.some((c) => c !== 'rsi' && lengthOf(c)?.family === f), run: () => {
            used.add('where', `${f}.`);
            openCondition(anchor, withDays(f, PARAMS[f].start) as NumberId);
          } };
        })
      : []),
    ...ready,
  ];
  openFinder(anchor, {
    title: t('mkt.condition'),
    placeholder: t('mkt.find.condition'),
    hint: t('mkt.find.condition.hint'),
    items,
    recent: used.of('where', items),
    recentTitle: t('mkt.find.recent'),
    typed: (text) => {
      const own = market.now.daily ? lengthTyped(text) : null;
      if (own && own !== 'rsi') return [item(own, 'mkt.param.own', { run: () => openCondition(anchor, own) })];
      return conditionsTyped(text, market.now).map((c) => whole(c, t('mkt.find.add')));
    },
    none: (text) => (hasSign(text) ? t('mkt.find.none.condition') : t('mkt.find.none', { text })),
  });
}

export function openAddColumn(anchor: HTMLElement): void {
  const shown = (column: string) => (): boolean => screen.get().cols.includes(column as ColumnId);
  const turn = (column: string): void => {
    const { cols } = screen.get();
    if (!shown(column)()) {
      if (lengthsOf({ ...screen.get(), cols: [...cols, column as ColumnId] }).size > MOST_PARAMS) return void toast({ title: t('mkt.param.full', { n: MOST_PARAMS }) });
      used.add('cols', column);
    }
    commands.run('markets.column', { column });
  };
  const column = (id: string, group: string): FindItem => item(id, group, { checked: shown(id), stays: true, run: () => turn(id) });
  const all = setIds(market.now).map((set): FindItem => {
    const label = t(`mkt.set.${set}`);
    const reports = (FUNDAMENTAL_SET_IDS as readonly string[]).includes(set);
    return { id: `set ${set}`, label, group: t(reports ? 'mkt.set.reports' : 'mkt.find.sets'), names: [norm(label)], checked: () => commands.get('markets.columnSet')?.checked?.({ set }) ?? false, run: () => commands.run('markets.columnSet', { set }) };
  });
  const isReport = (x: FindItem): boolean => x.group === t('mkt.set.reports');
  // Those that are shown and no line of the parts has: other lengths and other periods
  const parts = inParts(market.now.columns, column);
  const others = screen.get().cols.filter((c) => !parts.some((x) => x.id === c));
  const mine: FindItem[] = [
    ...ownSets.list().map(({ name }): FindItem => ({ id: `own ${name}`, label: name, group: t('mkt.own'), names: [norm(name)], checked: () => ownSets.shown()?.name === name, run: () => commands.run('markets.ownColumns', { name }) })),
    { id: 'own', label: t('mkt.own.save'), group: t('mkt.own'), names: [norm(t('mkt.own.save'))], icon: 'save', run: () => commands.run('markets.saveColumns') },
  ];
  const items: FindItem[] = [
    ...mine,
    ...all.filter((x) => !isReport(x)),
    ...all.filter(isReport),
    ...parts,
    ...others.map((c) => column(c, isFundamental(c) ? 'mkt.set.reports' : 'mkt.param.own')),
    ...(market.now.daily
      ? PARAM_FAMILIES.map((family): FindItem => {
          const label = t(`mkt.param.${family}`);
          return { id: `${family}.`, label, group: t('mkt.param.own'), names: [norm(label), ...wordsOf(FAMILY_WORDS[family])], run: () => commands.run('markets.columnOwn', { family }) };
        })
      : []),
  ];
  openFinder(anchor, {
    title: t('mkt.columns'),
    placeholder: t('mkt.find.column'),
    hint: t('mkt.find.column.hint'),
    items,
    recent: used.of('cols', items),
    recentTitle: t('mkt.find.recent'),
    typed: (text) => {
      const own = market.now.daily ? lengthTyped(text) : null;
      return own && own !== 'rsi' ? [column(own, 'mkt.param.own')] : [];
    },
    none: (text) => t('mkt.find.none', { text }),
    align: 'end',
  });
}
