import { expect, it } from 'vitest';
import { TopHub } from './tops';

it('asks once for all charts, tells them, and forgets what nobody shows', () => {
  const asked: string[][] = [];
  const hub = new TopHub((s) => asked.push(s));
  const seen: string[] = [];
  const offA = hub.follow('BTCUSDT', () => seen.push('a'));
  const offB = hub.follow('BTCUSDT', () => seen.push('b'));
  const offC = hub.follow('ADAUSDT', () => seen.push('c'));
  expect(asked).toEqual([['BTCUSDT'], ['ADAUSDT', 'BTCUSDT']]);
  hub.receive({ type: 'top', symbol: 'BTCUSDT', bid: 99, ask: 101 });
  hub.receive({ type: 'top', symbol: 'ETHUSDT', bid: 1, ask: 2 });
  expect([seen, hub.get('BTCUSDT'), hub.get('ETHUSDT')]).toEqual([['a', 'b'], { bid: 99, ask: 101 }, undefined]);
  offA();
  offA();
  expect(asked).toHaveLength(2);
  hub.receive({ type: 'top', symbol: 'BTCUSDT', state: 'wait' });
  expect([seen, hub.get('BTCUSDT')]).toEqual([['a', 'b', 'b'], undefined]);
  hub.receive({ type: 'top', symbol: 'BTCUSDT', bid: 98, ask: 100 });
  hub.status('reconnecting');
  expect([seen.length, hub.get('BTCUSDT')]).toEqual([5, undefined]);
  offB();
  offC();
  expect(asked.slice(2)).toEqual([['ADAUSDT'], []]);
});
