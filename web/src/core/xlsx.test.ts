import { describe, expect, it } from 'vitest';
import { columnName, sheetNames, toXlsx, zip } from './xlsx';

/** The files of an archive by its directory at the end, as a program that opens it reads them. */
function unzip(data: Uint8Array): Record<string, string> {
  const v = new DataView(data.buffer);
  const end = data.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const text = (from: number, n: number): string => new TextDecoder().decode(data.subarray(from, from + n));
  const out: Record<string, string> = {};
  let at = v.getUint32(end + 16, true);
  for (let i = 0; i < v.getUint16(end + 10, true); i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const [size, name, start] = [v.getUint32(at + 24, true), v.getUint16(at + 28, true), v.getUint32(at + 42, true)];
    expect(v.getUint32(start, true)).toBe(0x04034b50);
    out[text(at + 46, name)] = text(start + 30 + v.getUint16(start + 26, true), size);
    at += 46 + name;
  }
  expect(at).toBe(end);
  return out;
}

describe('a zip archive', () => {
  it('has the files, with their checksum', () => {
    const data = zip([['a/é.txt', '123456789'], ['b', '']]);
    expect(unzip(data)).toEqual({ 'a/é.txt': '123456789', b: '' });
    // The check value of CRC-32
    expect(new DataView(data.buffer).getUint32(14, true)).toBe(0xcbf43926);
  });
});

describe('a workbook', () => {
  const sheet = (rows: Parameters<typeof toXlsx>[0][number]['rows'], heads = 0): string => unzip(toXlsx([{ name: 'x', heads, rows }]))['xl/worksheets/sheet1.xml'];

  it('has every part the others name', () => {
    const files = unzip(toXlsx([{ name: 'One', rows: [[1]] }, { name: 'A & B', rows: [] }]));
    expect(Object.keys(files)).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']);
    expect(files['xl/workbook.xml']).toContain('<sheet name="A &amp; B" sheetId="2" r:id="rId2"/>');
    for (const [, target] of files['xl/_rels/workbook.xml.rels'].matchAll(/Target="([^"]+)"/g)) expect(files).toHaveProperty([`xl/${target}`]);
  });

  it('keeps what begins like a formula a text, marked as one', () => {
    const got = sheet([['=HYPERLINK("http://x")', '+1', '-2', '@a', 'a=1']]);
    expect(got).not.toContain('<f');
    expect(got.match(/t="inlineStr" s="3"/g)).toHaveLength(4);
    expect(got).toContain('<c r="A1" t="inlineStr" s="3"><is><t xml:space="preserve">=HYPERLINK(&quot;http://x&quot;)</t></is></c>');
  });

  it('writes numbers as numbers, times as days, and nothing for what is not there', () => {
    expect(sheet([[1.5, -3e-9, NaN, null, '', { time: 86_400 }, true]])).toContain('<row r="1"><c r="A1"><v>1.5</v></c><c r="B1"><v>-3e-9</v></c><c r="F1" s="2"><v>25570</v></c><c r="G1" t="b"><v>1</v></c></row>');
  });

  it('leaves out what a file of this kind cannot hold', () => {
    expect(sheet([['a\u0000\u0007b\ud800 <😀>\r\n']])).toContain('>ab &lt;😀&gt;&#13;\n</t>');
    expect(sheet([['x'.repeat(40_000)]])).toContain(`>${'x'.repeat(32_767)}</t>`);
  });

  it('has the first rows bold and in place', () => {
    const got = sheet([['Name'], ['a']], 1);
    expect(got).toContain('ySplit="1" topLeftCell="A2"');
    expect(got).toContain('<c r="A1" t="inlineStr" s="1">');
    expect(got).toContain('<c r="A2" t="inlineStr"><is>');
  });

  it('names columns and sheets as spreadsheets take them', () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
    const names = sheetNames(['a/b', 'A B', '', "'x'", 'z'.repeat(40), 'Z'.repeat(40)]);
    expect(names).toEqual(['a b', 'A B 2', 'Sheet 3', 'x', 'z'.repeat(31), `${'Z'.repeat(29)} 2`]);
  });
});
