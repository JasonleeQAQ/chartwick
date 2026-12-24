import { describe, expect, it } from 'vitest';
import { plainKey, plainText } from './typed';

describe('what was meant', () => {
  it('full-width text', () => {
    expect(plainText('ＮＶＤＡ／ＡＭＤ')).toBe('NVDA/AMD');
    expect(plainText('０７００。hk')).toBe('0700.hk');
    expect(plainText('ES＊2－腾讯')).toBe('ES*2-腾讯');
    expect(plainText('META–NVDA×2')).toBe('META-NVDA*2');
  });
  it('keys of other layouts', () => {
    expect(plainKey({ key: 'a', code: 'KeyQ' })).toBe('a'); // French
    expect(plainKey({ key: 'é', code: 'Digit2' })).toBe('é');
    expect(plainKey({ key: 'ф', code: 'KeyA' })).toBe('a');
    expect(plainKey({ key: 'Ф', code: 'KeyA', shiftKey: true })).toBe('A');
    expect(plainKey({ key: '。', code: 'Period' })).toBe('.');
    expect(plainKey({ key: '、', code: 'Slash' })).toBe('/');
    expect(plainKey({ key: '？', code: 'Slash', shiftKey: true })).toBe('?');
    expect(plainKey({ key: '５', code: 'Digit5' })).toBe('5');
    expect(plainKey({ key: 'Process', code: 'KeyT' })).toBe('t');
    expect(plainKey({ key: 'Process', code: 'Enter' })).toBe('Process');
    expect(plainKey({ key: 'Enter', code: 'Enter' })).toBe('Enter');
  });
});
