import { describe, expect, it } from 'vitest';
import { qrCode } from './qr';

const rows = (text: string): string => qrCode(text).map((r) => parseInt(r.map(Number).join(''), 2).toString(16)).join(' ');

describe('a QR code', () => {
  // Made with another encoder (python-qrcode 8, error correction M, mask 5).
  it('is that of version 1', () => {
    expect(rows('a')).toBe(
      '1fcb7f 105641 175a5d 17565d 17495d 104641 1fd57f 1800 1056ce 1303b9 5cd60 ab3ea 1a7bff 1905 1fce9e 104447 174e9c 174be8 174bbb 1047e8 1fd526',
    );
  });
  it('is that of version 7, with four blocks, small squares and the version in it', () => {
    expect(rows('otpauth://totp/OpenBar%20Web:chart.example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=OpenBar%20Web')).toBe(
      '1fcb1d44f17f 105b87d80241 175b0a0d9a5d 175dce53b35d 174579fde75d 1042e5102041 1fd55555557f 1d9d108d00 105c67f425ce b348d5ce7f6 e7670256fce c295302519f 1cf7068b9c50 1c1e833a7baf feb2b364fc8 159a634eae7c dc40f02a48c 7aa841ac988 858e7d6ded5 bb33eb198dd 9f0ddf8e3f6 1f188117671c d517b58a756 111de1114d1c 11f6a3f591f2 1780e7aac965 117e2d2ce4b2 48344dd886e dc741392999 ca290b99b23 1cdfba50c955 17908852ba46 19e07538a07a 112bb21eed7b 1704150b0aa f324c7da34d 134701f91bf3 13a91fc115 1fcfd1528556 10419314dd1e 1746c9f42bf0 174669e0d8ed 1742a6cbe91d 104c65aa58b4 1fd5f252c122',
    );
  });
  it('grows with the text up to version 10', () => {
    const size = (n: number): number => (qrCode('x'.repeat(n)).length - 17) / 4;
    expect([14, 15, 26, 27, 42, 62, 84, 106, 122, 152, 180, 181, 213].map(size)).toEqual([1, 2, 2, 3, 3, 4, 5, 6, 7, 8, 9, 10, 10]);
    expect(() => qrCode('x'.repeat(214))).toThrow();
  });
});
