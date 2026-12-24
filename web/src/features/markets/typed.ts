import { isCross, MOST_BARS, readComparison, rightSides, type Op } from './compare';
import { norm, isNamed, namesOf, placeOfName, scoreOf } from './find-words';
import { familyOf, isFundamental, ofPeriod, usual, type Period } from './fundamental';
import type { Market } from './model';
import { kindOf, parseNumber, type Condition, type NumberId } from './model';
import { withDays, type ParamFamily } from './params';

/** `price > ema50`, `rsi < 30`, `市值 > 100亿`: what is typed as a whole becomes a condition. */

const FAMILY: Record<string, ParamFamily> = { rsi: 'rsi', sma: 'sma', ma: 'sma', 均线: 'sma', 线: 'sma', 简单均线: 'sma', ema: 'ema', 指数均线: 'ema' };
/** 'ema50', 'EMA(50)', 'sma 200 days', '50日均线' → the column of that length. `sma50` as the name of a column means another one, and nobody types that. */
export function lengthTyped(text: string): NumberId | null {
  const s = norm(text).replace(/\./g, ' ').trim();
  const after = /^(rsi|sma|ema|ma|指数均线|简单均线|均线) ?(\d{1,3}) ?(?:d|days?|日|天)?$/.exec(s);
  const before = /^(\d{1,3})(?: ?-?(?:d|days?|日|天) ?| )(rsi|sma|ema|ma|指数均线|简单均线|均线|线)$/.exec(s);
  const [family, days] = after ? [after[1], after[2]] : before ? [before[2], before[1]] : ['', ''];
  return family ? (withDays(FAMILY[family], Number(days)) as NumberId | null) : null;
}

const PERIOD: ReadonlyArray<readonly [RegExp, Period]> = [
  [/ ?(?:quarter|quarterly|\bq|季度|单季)$/, 'q'],
  [/ ?(?:annual|yearly|\by|年度|全年)$/, 'y'],
  [/ ?(?:ttm|12 ?m|近12个月|十二个月)$/, 't'],
];
/** Of the periods of a figure only the usual one is offered. */
const isUsual = (id: string): boolean => {
  const f = familyOf(id);
  return !f || id === usual(f);
};

/** The columns a name stands for, the best first */
export function columnsTyped(text: string, m: Market, most = 4): NumberId[] {
  const q = norm(text);
  if (!q) return [];
  const own = m.indices ? lengthTyped(q) : null;
  if (own) return [own];
  const ids = m.numbers.filter(isUsual);
  const exact = ids.filter((id) => isNamed(q, id)).sort((a, b) => placeOfName(q, a) - placeOfName(q, b));
  for (const [end, period] of exact.length > 0 ? [] : PERIOD) {
    if (!end.test(q)) continue;
    const of = columnsTyped(q.replace(end, ''), m, most).flatMap((id) => (isFundamental(id) ? (ofPeriod(id, period) ?? []) : []));
    if (of.length > 0) return of;
  }
  const like = ids.filter((id) => !exact.includes(id)).map((id) => [id, scoreOf(q, namesOf(id))] as const).filter(([, n]) => n >= 60);
  return [...exact, ...like.sort((a, b) => b[1] - a[1]).map(([id]) => id)].slice(0, most);
}

const UNIT_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(trillion|trn|tn)$/, 't'],
  [/(billion|bln|bn)$/, 'b'],
  [/(million|mln|mio|mn)$/, 'm'],
  [/(thousand)$/, 'k'],
];
/** A number as the server takes it, null for what is none. The decimals stay: they say how exactly "equal" is meant. */
export function numberTyped(text: string): string | null {
  let s = text.normalize('NFKC').toLowerCase().replace(/−/g, '-').replace(/[,，\s$¥€£]/g, '').replace(/(美元|美金|元|usd|dollars?|倍|x|个?点|percent|%|天|days?)$/, '');
  for (const [word, unit] of UNIT_WORDS) s = s.replace(word, unit);
  if (/^-?\d{1,15}(\.\d{1,8})?$/.test(s)) return s;
  const v = parseNumber(s);
  if (typeof v !== 'number') return null;
  const plain = String(Number(v.toPrecision(12)));
  return /^-?\d{1,15}(\.\d{1,8})?$/.test(plain) ? plain : null;
}

type Sign = Op | 'between';
/** Longer words before those they begin with */
const SIGNS: ReadonlyArray<readonly [string, Sign]> = [
  ['crosses above|crosses over|cross above|cross over|crosses up|crossing up|上穿|向上突破|突破', 'up'],
  ['crosses below|crosses under|cross below|cross under|crosses down|crossing down|下穿|跌破', 'down'],
  ['>=|≥|=>|at least|不小于|不低于|不少于|大于等于|大于或等于|至少', 'ge'],
  ['<=|≤|=<|at most|不大于|不高于|不超过|小于等于|小于或等于|至多|最多', 'le'],
  ['>|greater than|more than|higher than|is above|above|over|大于|高于|超过|多于', 'gt'],
  ['<|less than|lower than|is below|below|under|小于|低于|少于', 'lt'],
  ['outside of|outside|之外', 'out'],
  ['is between|between|介于', 'between'],
  ['==|=|equals|equal to|等于', 'eq'],
];
const SIGN = new RegExp(
  SIGNS.flatMap(([words]) => words.split('|'))
    .sort((a, b) => b.length - a.length)
    .map((w) => (/^[a-z]/.test(w) ? `(?<![a-z])${w}(?![a-z])` : w))
    .join('|'),
);
const signOf = (word: string): Sign => SIGNS.find(([words]) => words.split('|').includes(word))?.[1] ?? 'eq';
const BETWEEN = /^(.+?) ?(?:and|to|~|–|\.\.|到|至|和|(?<=\S)-) ?(.+?)(?:之间|之外)?$/;
const PLAIN_RANGE = /^(.+?) ?(-?\d[\d.]*[a-z%万亿千]*) ?(?:-|~|–|\.\.|to|到|至) ?(-?\d[\d.]*[a-z%万亿千]*)$/;
/** 'within 5 days' and '5天内' of a cross */
const WITHIN = / ?(?:(?:with)?in (?:the last )?|最近)?(\d{1,2}) ?(?:days?|天|日)(?: ?(?:内|以内))?$/;

const clean = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/−/g, '-').replace(/\s+/g, ' ').trim();
/** Whether something is meant to be a condition, not a name */
export const hasSign = (text: string): boolean => {
  const s = clean(text);
  return SIGN.test(s) || PLAIN_RANGE.test(s);
};

const range = (col: NumberId, a: string, b: string): Condition => {
  const [x, y] = [Number(a), Number(b)];
  return { col, from: Math.min(x, y), to: Math.max(x, y) };
};
/** Ratings and dates are only asked for as a range. */
const onlyRange = (col: NumberId): boolean => ['rating', 'date'].includes(kindOf(col));

/** The conditions a text can mean, the likeliest first; none when it is no whole condition of this market. */
export function conditionsTyped(text: string, m: Market): Condition[] {
  const s = clean(text);
  const at = SIGN.exec(s);
  if (!at) {
    const r = PLAIN_RANGE.exec(s);
    const [a, b] = r ? [numberTyped(r[2]), numberTyped(r[3])] : [null, null];
    return r && a !== null && b !== null ? columnsTyped(r[1], m).filter((c) => kindOf(c) !== 'candles').map((col) => range(col, a, b)) : [];
  }
  const sign = signOf(at[0]);
  const left = s.slice(0, at.index).trim();
  const right = s.slice(at.index + at[0].length).trim();
  const out: Condition[] = [];
  // 'ema50 > 5%': how far the price is from it.
  const far = m.indices && /%$/.test(right) ? /^(sma|ema)[ (]?(20|50|200)\)?$/.exec(left) : null;
  const cols = far ? [`${far[1]}${far[2]}` as NumberId] : columnsTyped(left, m);
  for (const col of cols) {
    if (kindOf(col) === 'candles') continue;
    if (sign === 'between' || sign === 'out') {
      const two = BETWEEN.exec(right);
      const [a, b] = two ? [numberTyped(two[1]), numberTyped(two[2])] : [null, null];
      if (a === null || b === null) continue;
      if (sign === 'between') out.push(range(col, a, b));
      else {
        const c = readComparison(col, { op: 'out', right: (Number(a) < Number(b) ? [a, b] : [b, a]).join() }, m.indices);
        if (c && !onlyRange(col)) out.push({ col, ...c });
      }
      continue;
    }
    const cross = isCross(sign);
    const within = cross ? WITHIN.exec(right) : null;
    // 'crosses above sma 20 days' has a length there, no time.
    const days = within && right.slice(0, within.index).trim() && !lengthTyped(right) ? within : null;
    const side = days ? right.slice(0, days.index).trim() : right;
    const bars = days ? Math.min(MOST_BARS, Math.max(1, Number(days[1]))) : 1;
    const n = numberTyped(side);
    if (n !== null && onlyRange(col)) {
      if (sign === 'gt' || sign === 'ge') out.push({ col, from: Number(n) });
      else if (sign === 'lt' || sign === 'le') out.push({ col, to: Number(n) });
      else if (sign === 'eq') out.push({ col, from: Number(n), to: Number(n) });
      continue;
    }
    const { ids } = rightSides(col, cross);
    const sides = n !== null ? [n] : columnsTyped(side, m, 8).filter((c) => ids.includes(c) || lengthTyped(side) === c);
    for (const x of sides.slice(0, 2)) {
      const c = readComparison(col, { op: sign, right: x, ...(cross ? { bars } : {}) }, m.indices);
      if (c) out.push({ col, ...c });
    }
  }
  return out.slice(0, 5);
}
