import type { Command } from '../../core/commands';
import type { ContextEntry } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { promptDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import './compare-messages';
import { colName, market } from './market';
import { lengthsOf, type ColumnId, type Screen } from './model';
import { lengthOf, MOST_PARAMS, PARAM_FAMILIES, PARAMS, withDays, type ParamFamily } from './params';
import { screen } from './state';

interface Arg {
  column?: string;
  family?: ParamFamily;
  /** Asked for when it is missing */
  days?: number;
}
const read = (raw: unknown): Arg => (raw ?? {}) as Arg;

async function askDays(family: ParamFamily, now: number): Promise<number | null> {
  const { least, most } = PARAMS[family];
  const typed = await promptDialog({
    title: t(`mkt.param.${family}`).replace('…', ''),
    label: t('mkt.param.ask', { least, most }),
    value: String(now),
    validate: (v) => (/^\d{1,3}$/.test(v.trim()) && withDays(family, Number(v)) ? null : t('mkt.param.bad', { least, most })),
  });
  return typed === null ? null : Number(typed);
}

/** The screen with it, unless it would have more of these columns than the server takes. */
function put(part: Partial<Screen>): void {
  if (lengthsOf({ ...screen.get(), ...part }).size > MOST_PARAMS) return void toast({ title: t('mkt.param.full', { n: MOST_PARAMS }) });
  screen.set(part);
}

export const paramCommands = (): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  return [
    {
      ...hidden,
      id: 'markets.columnLength',
      title: 'mkt.param',
      icon: 'clock',
      checked: (raw) => read(raw).days !== undefined && lengthOf(read(raw).column ?? '')?.days === read(raw).days,
      run: async (raw) => {
        const { column = '', days } = read(raw);
        const now = lengthOf(column);
        const want = now && (days ?? (await askDays(now.family, now.days)));
        const next = now && want ? withDays(now.family, want) : null;
        if (!next) return;
        const { cols, sort, then } = screen.get();
        put({ cols: [...new Set(cols.map((c): ColumnId => (c === column ? next : c)))], sort: sort === column ? next : sort, then: then.map((x) => (x.col === column ? { ...x, col: next } : x)) });
      },
    },
    {
      ...hidden,
      id: 'markets.columnOwn',
      title: 'mkt.param.own',
      icon: 'plus',
      when: () => market.now.daily,
      run: async (raw) => {
        const { family } = read(raw);
        const days = family && (await askDays(family, PARAMS[family].start));
        const next = family && days ? withDays(family, days) : null;
        const { cols } = screen.get();
        if (next && !cols.includes(next)) put({ cols: [...cols, next] });
      },
    },
  ];
};

/** The length of a column that can have others, for the menu of its head */
export const lengthMenu = (column: string): ContextEntry | false => {
  const now = market.now.daily ? lengthOf(column) : null;
  return (
    now !== null && {
      label: 'mkt.param',
      icon: 'clock',
      submenu: [...PARAMS[now.family].ready.map((days) => ({ command: 'markets.columnLength', arg: { column, days }, label: t('mkt.param.days', { n: days }), icon: '' })), 'separator', { command: 'markets.columnLength', arg: { column }, label: 'mkt.param.other', icon: '', checked: false }],
    }
  );
};
/** For the menus of the columns: those that are there, to take them away, and new ones */
export const ownEntries = (entry: (column: string) => ContextEntry): ContextEntry[] =>
  market.now.daily ? [{ label: 'mkt.param.own', icon: '', submenu: [...screen.get().cols.filter((c) => c !== 'rsi' && lengthOf(c)).map(entry), ...PARAM_FAMILIES.map((family) => ({ command: 'markets.columnOwn', arg: { family }, label: `mkt.param.${family}`, icon: '' }))] }] : [];
export const lengthAbout = (column: string): string => {
  const p = lengthOf(column);
  return p ? t(`mkt.about.param.${p.family}`, { n: p.days }) : colName(column);
};
