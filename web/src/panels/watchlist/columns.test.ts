import { describe, expect, it } from 'vitest';
import { slotAt } from './columns';
import { moveColumn, readView, withColumn } from './settings';

describe('columns', () => {
  it('keep the order they are stored in, each once and only known ones', () => {
    expect(readView({ ordered: true, cols: ['chg', 'last', 'rsi', 'chg', 'later'] }).cols).toEqual(['chg', 'last', 'rsi']);
    expect(readView(readView({ ordered: true, cols: ['chg', 'last'] })).cols).toEqual(['chg', 'last']);
    expect(readView({ ordered: true, cols: [] }).cols).toEqual([]);
    expect(readView({}).cols).toEqual(['last', 'chg']);
  });

  it('of an earlier version stay where they were shown', () => {
    expect(readView({ cols: ['last', 'chg', 'abs'] }).cols).toEqual(['last', 'abs', 'chg']);
  });

  it('a new one comes where the menu has it, unless they were moved', () => {
    expect(withColumn(['last', 'chg'], 'abs')).toEqual(['last', 'abs', 'chg']);
    expect(withColumn(['last', 'chg'], 'cap')).toEqual(['last', 'chg', 'cap']);
    expect(withColumn(['cap', 'last'], 'vol')).toEqual(['vol', 'cap', 'last']);
  });

  it('are moved to a place among the others', () => {
    expect(moveColumn(['last', 'chg', 'vol'], 'vol', 0)).toEqual(['vol', 'last', 'chg']);
    expect(moveColumn(['last', 'chg', 'vol'], 'last', 9)).toEqual(['chg', 'vol', 'last']);
    expect(moveColumn(['last', 'chg'], 'cap', 0)).toEqual(['last', 'chg']);
    expect([5, 25, 99].map((x) => slotAt([10, 30], x))).toEqual([0, 1, 2]);
  });
});
