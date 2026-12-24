import { describe, expect, it } from 'vitest';
import { beside, layoutText } from './shapes';

const measure = (text: string): number => text.length * 6;
const LONG = 'x'.repeat(40); // 240 and twice the padding: 252
const boxAt = (x: number, y: number, w: number) => layoutText(beside({ x, y }, LONG, '#000', { w, measure }), measure);

describe('what a drawing says of the place under the pointer', () => {
  it('stands to the right, to the left at the edge, and inside a narrow pane', () => {
    expect(boxAt(100, 300, 1000).x).toBe(114);
    expect(boxAt(900, 300, 1000)).toMatchObject({ x: 900 - 14 - 252, w: 252 });
    for (const x of [0, 60, 161, 201, 260, 322]) {
      const box = boxAt(x, 300, 322);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(322);
    }
  });

  it('stands above the pointer, and below it at the top of the pane', () => {
    const over = boxAt(201, 300, 322);
    expect(over.y + over.h).toBe(286);
    expect(boxAt(201, 40, 322).y).toBe(54);
  });
});
