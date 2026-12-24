import { expect, it } from 'vitest';
import { rounds, SOUNDS } from './sound';

it('a round of each sound is over before the next begins, so they never add up', () => {
  for (const [id, { every, tones }] of Object.entries(SOUNDS)) {
    expect(Math.max(...tones.map(([at, , length]) => at + length)), id).toBeLessThanOrEqual(every);
    expect(rounds(id, 60).at(-1)).toBeLessThan(60);
  }
});
