import { describe, expect, it } from 'vitest';
import { KEPT, outdated, pictureOfHash } from './picture-link';

describe('links to pictures', () => {
  it('names a picture, never another document', () => {
    expect(pictureOfHash('#picture=shot-mabc-12x')).toBe('shot-mabc-12x');
    for (const h of ['#picture=replay', '#picture=shot-a/../b', '#picture=', '#shot-a']) expect(pictureOfHash(h)).toBeNull();
  });

  it('makes room for one more by dropping the oldest', () => {
    const ids = Array.from({ length: KEPT + 1 }, (_, i) => `shot-m${String(i).padStart(3, '0')}-x`);
    expect(outdated(['replay', 'img-1', ...[...ids].reverse()])).toEqual(ids.slice(0, 2));
    expect(outdated(ids.slice(0, KEPT - 1))).toEqual([]);
  });
});
