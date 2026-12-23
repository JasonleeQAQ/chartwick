import { describe, expect, it } from 'vitest';
import { dateOf, guess, readCells, readEntries, readSettings, repeated, writeCsv, type Entry } from './csv';
import type { Portfolio, Tx } from './types';

const TODAY = '2026-12-16';
const read = (text: string): Entry[] => {
  const lines = readCells(text);
  return readEntries(lines, guess(lines, TODAY), TODAY);
};
const bare = (e: Entry): Partial<Tx> | string => {
  if (!e.tx) return `${e.line}:${e.why?.code}:${e.why?.value}`;
  const { id: _, seq: __, ...rest } = e.tx;
  return rest;
};

const FULL: Portfolio = {
  name: "'=Main, \"one\"",
  currency: 'EUR',
  benchmark: 'TVC:SPX',
  cash: 'on',
  riskFree: 2.5,
  createdAt: 5,
  txs: [
    { id: 'a', type: 'deposit', date: '2025-01-02', seq: 1, amount: '1000.10', currency: 'USD', rate: '0.9' },
    { id: 'b', type: 'buy', date: '2025-01-02', seq: 2, symbol: 'US:AAPL', qty: '0.1234567891', price: '172.350', fee: '1', note: '=1+1' },
    { id: 'c', type: 'split', date: '2025-03-01', seq: 3, symbol: 'US:AAPL', ratio: '4:1', note: "'=quoted, \"with\" two\nlines; and a tab\t" + 'x' },
    { id: 'd', type: 'dividend', date: '2025-03-02', seq: 4, symbol: 'US:AAPL', amount: '3.21', fee: '0.48', at: 1741000000 },
    { id: 'e', type: 'fee', date: '2025-03-02', seq: 5, amount: '7' },
    { id: 'f', type: 'short', date: '2025-03-03', seq: 6, symbol: 'SSE:600519', qty: '100', price: '1500' },
    { id: 'g', type: 'cover', date: '2025-03-04', seq: 7, symbol: 'SSE:600519', qty: '100', price: '0' },
    { id: 'h', type: 'sell', date: '2025-03-04', seq: 8, symbol: 'US:AAPL', qty: '0.1', price: '45', note: '-5%' },
    { id: 'i', type: 'withdrawal', date: '2025-03-05', seq: 9, amount: '10', note: '备注，中文' },
  ],
};

describe('an export', () => {
  it('comes back as it was', () => {
    const got = read(writeCsv([FULL]));
    // Numbers lose their closing zeros and nothing else.
    const want = FULL.txs.map(({ id: _, seq: __, ...x }) => ({ ...x, ...(x.amount === '1000.10' ? { amount: '1000.1' } : {}), ...(x.price === '172.350' ? { price: '172.35' } : {}) }));
    expect(got.map(bare)).toEqual(want);
    expect(got.every((e) => e.portfolio === FULL.name)).toBe(true);
    expect(readSettings(got[0].settings)).toEqual({ currency: 'EUR', cash: 'on', riskFree: 2.5, benchmark: 'TVC:SPX' });
    expect(readSettings('EUR auto 0')).toEqual({ currency: 'EUR', cash: 'auto', riskFree: 0, benchmark: '' });
    expect(readSettings('x')).toEqual({});
  });

  it('that is read into the same portfolio finds everything there', () => {
    const have = read(writeCsv([FULL])).map((e) => e.tx as Tx);
    const again = read(writeCsv([FULL])).map((e) => e.tx as Tx);
    expect(repeated(have, again).size).toBe(have.length);
    expect(repeated(have, [again[1], { ...again[1], id: 'twice' }])).toEqual(new Set([again[1].id]));
  });
});

describe('files of others', () => {
  it('a broker with the newest first, dollars and brackets', () => {
    const got = read('Trade Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount\r\n"03/14/2025","Sell","AAPL","APPLE INC","-5","$172.35","$1.00","$860.75"\r\n03/13/2025,Bought,AAPL,APPLE INC,"1,000",$170,,($170000.00)\r\n03/01/2025,Qualified Dividend,AAPL,APPLE INC,,,,$24.5\r\n');
    expect(got.map(bare)).toEqual([
      { type: 'sell', date: '2025-03-14', symbol: 'AAPL', qty: '5', price: '172.35', fee: '1', note: 'APPLE INC' },
      { type: 'buy', date: '2025-03-13', symbol: 'AAPL', qty: '1000', price: '170', note: 'APPLE INC' },
      { type: 'dividend', date: '2025-03-01', symbol: 'AAPL', amount: '24.5', note: 'APPLE INC' },
    ]);
    expect(got.map((e) => e.tx?.seq)).toEqual([3, 2, 1]);
  });

  it('semicolons, decimal commas and the day first', () => {
    const got = read('Date;Type;Symbol;Quantity;Price\n14.03.2025;buy;SAP;1.000,5;12,30\n02.01.2025;buy;SAP;3;7\n');
    expect(got.map(bare)).toEqual([
      { type: 'buy', date: '2025-03-14', symbol: 'SAP', qty: '1000.5', price: '12.3' },
      { type: 'buy', date: '2025-01-02', symbol: 'SAP', qty: '3', price: '7' },
    ]);
  });

  it('a Chinese one, and one without names of columns', () => {
    expect(read('成交日期\t证券代码\t买卖方向\t成交数量\t成交价格\t手续费\n20250314\t600519\t证券买入\t100\t1500.5\t5\n').map(bare)).toEqual([{ type: 'buy', date: '2025-03-14', symbol: '600519', qty: '100', price: '1500.5', fee: '5' }]);
    expect(read('2025-03-14,AAPL,10,170\n2025-03-15,AAPL,-4,171\n').map(bare)).toEqual([
      { type: 'buy', date: '2025-03-14', symbol: 'AAPL', qty: '10', price: '170' },
      { type: 'sell', date: '2025-03-15', symbol: 'AAPL', qty: '4', price: '171' },
    ]);
  });

  it('says of every line that cannot be read what is wrong with it', () => {
    const got = read('date,type,symbol,quantity,price,amount,ratio\n2025-02-30,buy,A,1,1\n2027-01-01,buy,A,1,1\n2025-01-01,gift,A,1,1\n2025-01-01,buy,A,one,1\n\n2025-01-01,buy,A,-1,1\n2025-01-01,buy,,1,1\n2025-01-01,buy,A,,1\n2025-01-01,split,A,,,,x\n2025-01-01,deposit,,,\n,,A\n2025-01-01,buy,A,1,1\n');
    expect(got.map(bare)).toEqual(['2:date:2025-02-30', '3:future:2027-01-01', '4:type:gift', '5:quantity:one', '7:sign:-1', '8:symbol.none:', '9:quantity.none:', '10:ratio:x', '11:amount.none:', '12:date:', { type: 'buy', date: '2025-01-01', symbol: 'A', qty: '1', price: '1' }]);
  });

  it('dates', () => {
    const list: Array<[string, 'ymd' | 'dmy' | 'mdy', string | null]> = [['3/4/2025', 'mdy', '2025-03-04'], ['3/4/2025', 'dmy', '2025-04-03'], ['3/4/25 10:30', 'dmy', '2025-04-03'], ['25/04/03', 'ymd', '2025-04-03'], ['14 Mar 2025', 'mdy', '2025-03-14'], ['Mar 14, 2025', 'mdy', '2025-03-14'], ['14-Mar-2025', 'mdy', '2025-03-14'], ['2025年3月4日', 'mdy', '2025-03-04'], ['2025-03-04T10:00:00Z', 'mdy', '2025-03-04'], ['2025-03-04, 10:00:00', 'mdy', '2025-03-04'], ['13/13/2025', 'mdy', null], ['2025', 'ymd', null], ['', 'ymd', null]];
    for (const [text, order, want] of list) expect(dateOf(text, order, TODAY), `${text} ${order}`).toBe(want);
    const lines = readCells('date,symbol\n3/4/2025,A\n');
    expect(guess(lines, TODAY)).toMatchObject({ order: 'mdy', unsure: true });
  });

  it('nothing, rubbish and quotes that never end', () => {
    expect(readCells('')).toEqual([]);
    expect(readCells('\n\n')).toEqual([]);
    expect(readCells('a,"b\nc')).toEqual([{ line: 1, cells: ['a', 'b\nc'] }]);
    expect(readCells('sep=;\na;b,c')).toEqual([{ line: 2, cells: ['a', 'b,c'] }]);
    expect(readCells('"a""b" x,c')).toEqual([{ line: 1, cells: ['a"b', 'c'] }]);
    expect(read('\u0000\u0001,,,\n')).toHaveLength(1);
  });
});

it('a file of a broker with commas in numbers and days before months', () => {
  const list = read('Trade date;Action;Ticker;Shares;Price;Commission\n14.03.2025;Bought;AAPL;5;170,50;1,00\n31.02.2025;Bought;AAPL;5;170,50;1,00\n17.03.2025;Sold;AAPL;two;180;0\n18.03.2025;Sold;AAPL;2;180,25;1,00');
  expect(list.map(bare)).toEqual([
    { type: 'buy', date: '2025-03-14', symbol: 'AAPL', qty: '5', price: '170.5', fee: '1' },
    '3:date:31.02.2025',
    '4:quantity:two',
    { type: 'sell', date: '2025-03-18', symbol: 'AAPL', qty: '2', price: '180.25', fee: '1' },
  ]);
});

it('no cell keeps the page busy', () => {
  const head = 'date,type,symbol,quantity,price,ratio\n';
  const wide = (n: number): string => ' '.repeat(n);
  const began = performance.now();
  for (const n of [50, 200, 100_000]) {
    for (const cell of [`(${wide(n)}x`, `1${wide(n)}x`, `${'1'.repeat(n)}x`, '('.repeat(n), `1${wide(n)}:x`]) {
      const got = read(`${head}2025-03-14,buy,US:AAPL,${cell},5,\n2025-03-14,split,US:AAPL,,,${cell}\n${cell},${cell},${cell}`);
      expect(got.every((e) => e.tx === null)).toBe(true);
    }
  }
  expect(performance.now() - began).toBeLessThan(1500);
  // What was read before still is.
  const nums = ['( 1 234.50 )', '$ 12', '- 3', '1 000 USD', '5.', '7 股'].map((c) => read(`date,type,amount\n2025-03-14,deposit,"${c}"`)[0].tx);
  expect(nums.map((x) => x && [x.type, x.amount])).toEqual([['withdrawal', '1234.5'], ['deposit', '12'], ['withdrawal', '3'], ['deposit', '1000'], ['deposit', '5'], ['deposit', '7']]);
});

it("reads the words of Schwab's file for money that comes from the bank and goes there", () => {
  const got = read('"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"\n"06/16/2026","MoneyLink Transfer","","Tfr BANK","","","","-$250.00"\n"06/12/2026","Wire Sent","","","","","","-$40.00"\n"06/10/2026","MoneyLink Transfer","","Tfr BANK","","","","$10,000.00"');
  expect(got.map((e) => e.tx && [e.tx.date, e.tx.type, e.tx.amount])).toEqual([['2026-06-16', 'withdrawal', '250'], ['2026-06-12', 'withdrawal', '40'], ['2026-06-10', 'deposit', '10000']]);
});
