import { CONTINENTS, type Continent } from './places';

/** What an indicator is, as the server says it */
export interface Indicator {
  id: string;
  topic: string;
  step: 'year' | 'quarter' | 'month';
  unit: 'usd' | 'intl' | 'percent' | 'gdp' | 'people' | 'years' | 'children' | 'index';
  source: string;
  code: string;
  also?: string;
  link: string;
}
/** Reply of /api/economy/indicator */
export interface IndicatorReply extends Indicator {
  state: 'ok' | 'unavailable';
  asOf: number;
  next?: number;
  more?: boolean;
  updated?: string;
  first?: string;
  last?: string;
  /** Those whose own office did not answer: what is there of them is older */
  missing?: string[];
  areas: Record<string, Series>;
}
export interface Series {
  /** Periods between the first of all and the first of this one */
  at: number;
  v: Array<number | null>;
  from?: string;
}
/** Reply of /api/economy/country */
export interface CountryReply {
  code: string;
  left?: number;
  rows: CountryRow[];
}
export interface CountryRow {
  id: string;
  date?: string;
  value?: number;
  prevDate?: string;
  prev?: number;
  rank?: number;
  of?: number;
  line?: Array<number | null>;
  from: string;
  state: 'ok' | 'unavailable';
  asOf: number;
}

export const GROUPS = ['1W', 'EU', 'EA', 'G7', 'G20', 'OECD'] as const;
export const isGroup = (code: string): boolean => (GROUPS as readonly string[]).includes(code);
const where = new Map((Object.keys(CONTINENTS) as Continent[]).flatMap((c) => CONTINENTS[c].split(' ').map((code) => [code, c] as const)));
export const continentOf = (code: string): Continent | undefined => where.get(code);
export const REGIONS = Object.keys(CONTINENTS) as Continent[];
export const COUNTRIES = [...where.keys()];

const PER_YEAR = { year: 1, quarter: 4, month: 12 } as const;
type Step = Indicator['step'];

/** Counts periods, so that they can be added to: 2025, 2026-Q3, 2026-11 */
export function periodNumber(name: string, step: Step): number {
  const [y, rest = '1'] = name.split('-');
  return Number(y) * PER_YEAR[step] + (step === 'year' ? 0 : Number(rest.replace('Q', '')) - 1);
}
export function periodName(n: number, step: Step): string {
  const per = PER_YEAR[step];
  const [y, i] = [Math.floor(n / per), (n % per) + 1];
  return step === 'year' ? String(y) : step === 'quarter' ? `${y}-Q${i}` : `${y}-${String(i).padStart(2, '0')}`;
}

/** An indicator with all its countries; periods are counted from its first one. */
export class Figures {
  readonly first: number;
  /** How many periods there are */
  readonly n: number;
  readonly codes: string[];
  private ranks = new Map<number, Map<string, number>>();
  private steps: Steps | null = null;

  constructor(readonly of: IndicatorReply) {
    this.first = of.first ? periodNumber(of.first, of.step) : 0;
    this.n = of.first && of.last ? periodNumber(of.last, of.step) - this.first + 1 : 0;
    this.codes = Object.keys(of.areas);
  }

  value(code: string, i: number): number | null {
    const s = this.of.areas[code];
    return s?.v[i - s.at] ?? null;
  }
  name(i: number): string {
    return periodName(this.first + i, this.of.step);
  }
  indexOf(name: string): number {
    return periodNumber(name, this.of.step) - this.first;
  }

  /** Countries, not groups, that have a value for the period, the highest first */
  order(i: number): Map<string, number> {
    let ranks = this.ranks.get(i);
    if (!ranks) {
      const list = this.codes.flatMap((code) => {
        const v = isGroup(code) ? null : this.value(code, i);
        return v === null ? [] : [{ code, v }];
      });
      list.sort((a, b) => b.v - a.v);
      let rank = 0;
      ranks = new Map(list.map((x, k) => [x.code, (rank = k > 0 && list[k - 1].v === x.v ? rank : k + 1)]));
      this.ranks.set(i, ranks);
    }
    return ranks;
  }

  /** The newest period that most countries have: the last one often has only the quickest of them. */
  best(): number {
    const from = Math.max(0, this.n - 12 * PER_YEAR[this.of.step]);
    let most = 0;
    for (let i = from; i < this.n; i++) most = Math.max(most, this.order(i).size);
    for (let i = this.n - 1; i >= from; i--) if (this.order(i).size >= most * 0.6) return i;
    return Math.max(0, this.n - 1);
  }

  /** The value before, of the last period that has one: not of more than three periods ago */
  before(code: string, i: number): { i: number; v: number } | null {
    for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
      const v = this.value(code, k);
      if (v !== null) return { i: k, v };
    }
    return null;
  }

  /** The steps of the colours. They are the same for every period: a colour always means the same. */
  scale(): Steps {
    if (this.steps) return this.steps;
    const from = Math.max(0, this.n - { year: 25, quarter: 40, month: 120 }[this.of.step]);
    const all: number[] = [];
    for (const code of this.codes) {
      if (isGroup(code)) continue;
      for (let i = from; i < this.n; i++) {
        const v = this.value(code, i);
        if (v !== null) all.push(v);
      }
    }
    return (this.steps = stepsOf(all, SIGNED.has(this.of.id)));
  }
}

/** Those where it matters most on which side of zero they are */
export const SIGNED: ReadonlySet<string> = new Set(['growth', 'growth-q', 'industry-m', 'retail-m', 'budget', 'account', 'population-growth']);

export interface Steps {
  /** Where one step ends and the next begins */
  breaks: number[];
  /** Two sides of zero with a colour each, or one colour from little to much */
  signed: boolean;
}
export const SEQUENTIAL = 7;

/** So many countries in each step, at round numbers */
export function stepsOf(values: readonly number[], signed: boolean): Steps {
  const sorted = (signed ? values.map(Math.abs) : [...values]).sort((a, b) => a - b);
  if (sorted.length === 0) return { breaks: [], signed };
  const at = (q: number): number => roundTo(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]);
  if (signed) {
    const [a, b] = [at(0.4), at(0.8)];
    return { breaks: a > 0 && b > a ? [-b, -a, 0, a, b] : [0], signed };
  }
  const breaks = Array.from({ length: SEQUENTIAL - 1 }, (_, i) => at((i + 1) / SEQUENTIAL));
  return { breaks: [...new Set(breaks)], signed };
}

/** 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 and their tenfolds; numbers that lie close together, like the length of a life, keep two digits */
function roundTo(v: number): number {
  if (v === 0) return 0;
  const size = Math.abs(v);
  const ten = 10 ** Math.floor(Math.log10(size));
  const near = size >= 10 && size < 100 ? Math.round(size) : [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].reduce((a, b) => (Math.abs(b * ten - size) < Math.abs(a * ten - size) ? b : a)) * ten;
  return Math.sign(v) * Number(near.toPrecision(3));
}

export const stepOf = (s: Steps, v: number): number => s.breaks.filter((b) => v >= b).length;

/** The token of the colour of a step; fewer steps are spread over all colours. */
export function inkOf(s: Steps, step: number): string {
  const n = s.breaks.length;
  if (s.signed) return `--ec-d${n === 5 ? step + 1 : step === 0 ? 2 : 5}`;
  return `--ec-s${n === 0 ? 4 : Math.round((step * (SEQUENTIAL - 1)) / n) + 1}`;
}

/** How a value has changed: percent of an amount, the difference of what is a share or a rate already */
export function changeOf(unit: Indicator['unit'], now: number | null, before: number | null): number | null {
  if (now === null || before === null) return null;
  if (unit !== 'usd' && unit !== 'intl' && unit !== 'people') return Number((now - before).toPrecision(6));
  return before > 0 ? (now / before - 1) * 100 : null;
}

export type SortBy = 'rank' | 'name' | 'value' | 'change';
export interface TableRow {
  code: string;
  name: string;
  value: number;
  rank: number | null;
  change: number | null;
}
/** Groups first, then the countries; those without a value for the period are left out. */
export function rowsOf(f: Figures, i: number, name: (code: string) => string, inside: (code: string) => boolean): TableRow[] {
  const ranks = f.order(i);
  return f.codes.flatMap((code) => {
    const value = f.value(code, i);
    if (value === null || !inside(code)) return [];
    return [{ code, name: name(code), value, rank: ranks.get(code) ?? null, change: changeOf(f.of.unit, value, f.before(code, i)?.v ?? null) }];
  });
}
/** The world, to compare with, the countries, then the unions of some of them. */
const partOf = (code: string): number => (code === '1W' ? 0 : isGroup(code) ? 2 : 1);

export function sorted(rows: TableRow[], by: SortBy, up: boolean): TableRow[] {
  const sign = up ? 1 : -1;
  const own = (r: TableRow): number | null => (by === 'change' ? r.change : r.value);
  return [...rows].sort((a, b) => {
    const part = partOf(a.code) - partOf(b.code);
    if (part) return part;
    if (by === 'name') return sign * a.name.localeCompare(b.name);
    const [x, y] = [own(a), own(b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return sign * (x - y) || a.name.localeCompare(b.name);
  });
}

/** Where a period by its name is in an indicator whose steps may be others: 2024 is the end of 2024. */
export function placeOf(f: Figures, name: string): number {
  if (name === '') return f.best();
  const step = f.of.step;
  const own = name.includes('Q') ? 'quarter' : name.includes('-') ? 'month' : 'year';
  let same = name;
  if (own !== step) {
    const y = name.slice(0, 4);
    const month = own === 'month' ? Number(name.slice(5)) : own === 'quarter' ? Number(name.slice(6)) * 3 : 12;
    same = step === 'year' ? y : step === 'quarter' ? `${y}-Q${Math.ceil(month / 3)}` : `${y}-${String(month).padStart(2, '0')}`;
  }
  const i = f.indexOf(same);
  return i < 0 ? 0 : i >= f.n ? f.best() : i;
}
