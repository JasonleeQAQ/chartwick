import { formatPrice, formatVolume } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { FUNDAMENTAL, FUNDAMENTAL_GROUP_IDS, FUNDAMENTAL_GROUPS, isFundamental } from '../../features/markets/fundamental';
import { familyName, fundamentalName } from '../../features/markets/fundamental-view';
import type { AlertCondition, AlertItem, AlertOp, AlertOperand } from '../../net/types';
import './company-editor-messages';
import type { ChoiceGroup } from './controls';
import type { Source } from './sources';

/** Alerts on what a company is worth and reports: which figures there are, and what a condition on one is. */

/** Figures there are alerts on beside the columns of the companies' reports */
export const OWN_FIGURES = ['pe', 'cap', 'fromHigh', 'fromLow'] as const;
const isOwn = (id: string): boolean => (OWN_FIGURES as readonly string[]).includes(id);
export const hasAlert = (id: string): boolean => isFundamental(id) || isOwn(id);

/** Only of US stocks are the companies' figures known. */
export const hasCompany = (symbol: string): boolean => symbol.startsWith('US:') && !/[/*+^() ]/.test(symbol.slice(3));

export type FigureUnit = 'times' | 'percent' | 'money' | 'share' | 'years' | 'days';

export const isCompany = (o: AlertOperand | undefined): boolean => o?.type === 'figure' || o?.type === 'report';
/** What of a company an alert watches, null for one on something else */
export function companyOf(a: Pick<AlertItem, 'conditions'>): AlertOperand | null {
  const left = a.conditions[0]?.left;
  return left && isCompany(left) ? left : null;
}

export const companySources = (): Source[] => [
  { key: 'figure', label: t('alert.src.figure'), make: () => ({ type: 'figure', figure: 'pe' }) },
  { key: 'report', label: t('alert.src.report'), make: () => ({ type: 'report', figure: 'eps' }) },
];

export function unitOf(o: AlertOperand): FigureUnit {
  const id = o.figure ?? '';
  if (o.type === 'report') return id === 'eps' ? 'share' : 'money';
  if (id === 'cap') return 'money';
  if (id === 'fromHigh' || id === 'fromLow') return 'percent';
  if (id === 'divShare' || /^(epsD|book)\./.test(id)) return 'share';
  if (id === 'divYears') return 'years';
  if (id === 'exDays') return 'days';
  const kind = isFundamental(id) ? FUNDAMENTAL[id] : 'ratio';
  return kind === 'money' ? 'money' : kind === 'part' || kind === 'growth' ? 'percent' : 'times';
}

/** 'P/E', 'ROE · 12 m' */
/** Apart from the others of its column 'Yield' says too little. */
const hasName = (id: string): boolean => isOwn(id) || id === 'divYield';
export const figureName = (id = ''): string => (hasName(id) ? t(`alert.company.name.${id}`) : isFundamental(id) ? fundamentalName(id) : id);
const plainName = (id: string): string => (hasName(id) ? figureName(id) : familyName(id));

/** Each figure once, whatever its period, in the parts the screener has them in; `now` is the one that is chosen. */
export const figureGroups = (now = ''): ChoiceGroup[] => {
  const same = (id: string): boolean => id.split('.')[0] === now.split('.')[0];
  const choice = (id: string): { value: string; label: string } => ({ value: same(id) ? now : id, label: plainName(id) });
  return [{ label: t('alert.company.price'), items: OWN_FIGURES.map(choice) }, ...FUNDAMENTAL_GROUP_IDS.map((g) => ({ label: t(`mkt.group.${g}`), items: (FUNDAMENTAL_GROUPS[g] as readonly string[]).map(choice) }))];
};

/** Dollars are typed in thousands of millions, in Chinese in hundreds of millions, as each of them says it. */
export const scaleOf = (unit: FigureUnit): number => (unit !== 'money' ? 1 : getLang() === 'zh' ? 1e8 : 1e9);
export const toField = (v: number | undefined, unit: FigureUnit): number | undefined => (v === undefined ? undefined : Number((v / scaleOf(unit)).toPrecision(12)));
export const ofField = (v: number, unit: FigureUnit): number => Number((v * scaleOf(unit)).toPrecision(12));

/** '29.87', '1.8%', '$3.41T' or '34,100 亿美元' */
export function figureText(v: number | undefined, unit: FigureUnit): string {
  if (v === undefined || !Number.isFinite(v)) return '—';
  const short = (digits: number): string => String(Number(v.toFixed(digits)));
  switch (unit) {
    case 'money':
      if (getLang() === 'zh') return `${formatPrice(v / 1e8, Math.abs(v) < 1e10 ? 2 : 0)} 亿美元`;
      return `${v < 0 ? '-' : ''}$${formatVolume(Math.abs(v))}`;
    case 'percent':
      return `${short(2)}%`;
    case 'share':
      return `${v < 0 ? '-' : ''}$${Math.abs(Number(v.toFixed(4)))}`;
    case 'years':
    case 'days':
      return `${Math.round(v)} ${t(`alert.company.unit.${unit}`)}`;
    default:
      return short(4);
  }
}

/** 'P/E Less Than 25', 'Reported EPS Greater Than the forecast' */
export function companyText(c: AlertCondition): string {
  const o = c.left;
  const name = o.type === 'report' ? t('alert.company.reported', { name: t(`alert.company.${o.figure ?? 'eps'}`) }) : figureName(o.figure);
  const right = c.right?.type === 'forecast' ? t('alert.company.theForecast') : figureText(c.right?.value, unitOf(o));
  return `${name} ${t(`alert.op.${c.op}`)} ${right}`;
}

const FIGURE_OPS: readonly AlertOp[] = ['crossing', 'crossing_up', 'crossing_down', 'greater', 'less'];
const REPORT_OPS: readonly AlertOp[] = ['greater', 'less'];
export const companyOps = (o: AlertOperand): AlertOp[] => [...(o.type === 'report' ? REPORT_OPS : FIGURE_OPS)];

/** The condition with what belongs to a company alone. A number that is not known yet stays open. */
export function settleCompany(c: AlertCondition): AlertCondition {
  const ops = companyOps(c.left);
  const op = ops.includes(c.op) ? c.op : ops[0];
  const guess = c.left.type === 'report' && c.left.figure === 'eps';
  const right: AlertOperand = c.right?.type === 'value' ? c.right : guess ? { type: 'forecast' } : { type: 'value' };
  return { left: c.left, op, right };
}

/** What an alert that is asked for in a menu begins with */
export const companyCondition = (o: AlertOperand): AlertCondition => settleCompany({ left: { type: o.type, figure: o.figure }, op: o.type === 'report' ? 'greater' : 'crossing' });
