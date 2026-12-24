// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { closeAllOverlays } from '../../ui/overlay';
import type { Draft } from './draft';
import { messageField } from './message-field';

afterEach(() => {
  closeAllOverlays();
  document.body.replaceChildren();
});

it('puts a placeholder at the caret, also when the editor has drawn itself anew while the menu was open', () => {
  let text = 'Now at !';
  const draft = { conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: 1 } }] } as unknown as Draft;
  const field = messageField({ value: () => text, change: (v) => (text = v), draft: () => draft, facts: () => null });
  const draw = (): void => document.body.querySelector('main')?.replaceChildren(field.el());
  const area = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>('textarea')!;
  document.body.append(document.createElement('main'));
  draw();
  area().focus();
  area().setSelectionRange(7, 7);
  area().blur();
  document.querySelector<HTMLElement>('[data-f="placeholder"]')!.click();
  draw();
  document.querySelector<HTMLElement>('.menu [data-item="close"]')!.click();
  expect([area().value, text]).toEqual(['Now at {{close}}!', 'Now at {{close}}!']);
});

it('offers the words at a level only for an alert on levels', () => {
  const offered = (right: object): string[] => {
    const draft = { conditions: [{ left: { type: 'price' }, op: 'crossing', right }] } as unknown as Draft;
    document.body.replaceChildren(messageField({ value: () => '', change: () => undefined, draft: () => draft, facts: () => null }).el());
    document.querySelector<HTMLElement>('[data-f="placeholder"]')!.click();
    const ids = [...document.querySelectorAll<HTMLElement>('.menu [data-item]')].map((x) => x.dataset.item ?? '');
    closeAllOverlays();
    return ids.filter((x) => /^(position|level)\./.test(x));
  };
  const points = [{ t: 1, p: 90 }, { t: 2, p: 100 }];
  expect(offered({ type: 'value', value: 1 })).toEqual([]);
  expect(offered({ type: 'drawing', drawing: { shape: 'levels', points, level: 0.5 } })).toEqual(['level.text']);
  expect(offered({ type: 'drawing', drawing: { shape: 'levels', points, level: 0.5, levels: [0.5, 1] } })).toEqual(['position.level', 'level.text']);
  expect(offered({ type: 'drawing', drawing: { shape: 'plan', points: [...points, points[0]] } })).toEqual(['position.level']);
});
