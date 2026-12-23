/**
 * A small writer of .xlsx files (Office Open XML, ECMA-376): sheets of numbers, texts and times, nothing else. Texts are
 * stored as texts, so that none is ever taken for a formula, and the file has no formulas, links or macros.
 */

/** Seconds since 1970, shown as a date with the time in UTC */
export interface Time {
  time: number;
}
export type Cell = string | number | boolean | Time | null | undefined;
export interface SheetData {
  name: string;
  /** Rows at the top that are bold and stay when one scrolls */
  heads?: number;
  rows: ReadonlyArray<readonly Cell[]>;
}

const NS = 'http://schemas.openxmlformats.org';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** Rows and characters a sheet and a cell take at most */
const MOST_ROWS = 1_048_576;
const MOST_CHARS = 32_767;
/** The styles in xl/styles.xml, by their place */
const STYLE = { plain: 0, bold: 1, time: 2, text: 3 } as const;

/** What XML 1.0 cannot hold goes; the rest is written so that it comes back as it was. */
const xml = (s: string): string =>
  s
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/[&<>"\r]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\r': '&#13;' })[c] as string);

/** 0 → A, 26 → AA */
export function columnName(n: number): string {
  let s = '';
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

/** Days since the end of 1899, as spreadsheets count */
const serial = (sec: number): number => sec / 86_400 + 25_569;

function cell(v: Cell, at: string, bold: boolean): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return `<c r="${at}" t="b"><v>${v ? 1 : 0}</v></c>`;
  if (typeof v === 'number') return Number.isFinite(v) ? `<c r="${at}"${bold ? ` s="${STYLE.bold}"` : ''}><v>${v}</v></c>` : '';
  if (typeof v === 'object') return Number.isFinite(v.time) ? `<c r="${at}" s="${STYLE.time}"><v>${serial(v.time)}</v></c>` : '';
  // With the mark of a text (the apostrophe in front of it), one that begins like a formula stays a text when it is edited.
  const style = /^[=+\-@\t\r]/.test(v) ? STYLE.text : bold ? STYLE.bold : STYLE.plain;
  return `<c r="${at}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xml(v.slice(0, MOST_CHARS))}</t></is></c>`;
}

const widthOf = (v: Cell): number => (typeof v === 'object' && v !== null ? 17 : Array.from(String(v ?? '')).reduce((n, c) => n + (c > '\u2e7f' ? 2 : 1), 0));

function sheetXml({ rows, heads = 0 }: SheetData): string {
  const widths: number[] = [];
  for (const r of rows.slice(0, 1000)) r.forEach((v, i) => (widths[i] = Math.max(widths[i] ?? 8, Math.min(60, widthOf(v) + 2))));
  const cols = Array.from(widths, (w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w ?? 8}" customWidth="1"/>`).join('');
  const pane = heads > 0 ? `<pane ySplit="${heads}" topLeftCell="A${heads + 1}" activePane="bottomLeft" state="frozen"/>` : '';
  const body = rows
    .slice(0, MOST_ROWS)
    .map((r, y) => `<row r="${y + 1}">${r.map((v, x) => cell(v, `${columnName(x)}${y + 1}`, y < heads)).join('')}</row>`)
    .join('');
  return `${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>${cols && `<cols>${cols}</cols>`}<sheetData>${body}</sheetData></worksheet>`;
}

/** Names of sheets: 31 characters, some not allowed, each only once whatever the case. */
export function sheetNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((n, i) => {
    const base = xmlFree(n).replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim() || `Sheet ${i + 1}`;
    for (let k = 1; ; k++) {
      const end = k === 1 ? '' : ` ${k}`;
      const name = `${base.slice(0, 31 - end.length).replace(/[\ud800-\udbff]$/, '').trim()}${end}`;
      if (seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      return name;
    }
  });
}
// eslint-disable-next-line no-control-regex
const xmlFree = (s: string): string => s.replace(/[\u0000-\u001f]/g, ' ');

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (data: Uint8Array): number => {
  let c = 0xffffffff;
  for (const b of data) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A ZIP archive whose files are stored as they are (APPNOTE 6.3): no packing, so nothing to go wrong. */
export function zip(files: ReadonlyArray<readonly [name: string, text: string]>): Uint8Array<ArrayBuffer> {
  const utf8 = new TextEncoder();
  const list = files.map(([name, text]) => {
    const data = utf8.encode(text);
    return { name: utf8.encode(name), data, crc: crc32(data) };
  });
  const size = list.reduce((n, f) => n + 30 + 46 + f.name.length * 2 + f.data.length, 22);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  const put = (...parts: Array<[bytes: 2 | 4, value: number] | Uint8Array>): void => {
    for (const p of parts) {
      if (p instanceof Uint8Array) {
        out.set(p, at);
        at += p.length;
      } else {
        if (p[0] === 2) view.setUint16(at, p[1], true);
        else view.setUint32(at, p[1], true);
        at += p[0];
      }
    }
  };
  /** Version 2.0, names in UTF-8, stored, 1 January 1980, checksum, sizes, length of the name, nothing extra */
  const about = (f: (typeof list)[number]): Array<[2 | 4, number]> => [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, 0x21], [4, f.crc], [4, f.data.length], [4, f.data.length], [2, f.name.length], [2, 0]];
  const starts = list.map((f) => {
    const start = at;
    put([4, 0x04034b50], ...about(f), f.name, f.data);
    return start;
  });
  const directory = at;
  list.forEach((f, i) => put([4, 0x02014b50], [2, 20], ...about(f), [2, 0], [2, 0], [2, 0], [4, 0], [4, starts[i]], f.name));
  const length = at - directory;
  put([4, 0x06054b50], [2, 0], [2, 0], [2, list.length], [2, list.length], [4, length], [4, directory], [2, 0]);
  return out;
}

const STYLES = `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf xfId="0"/><xf fontId="1" applyFont="1" xfId="0"/><xf numFmtId="164" applyNumberFormat="1" xfId="0"/><xf quotePrefix="1" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function toXlsx(sheets: readonly SheetData[]): Uint8Array<ArrayBuffer> {
  const names = sheetNames(sheets.map((s) => s.name));
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const rel = (id: number, kind: string, target: string): string => `<Relationship Id="rId${id}" Type="${NS}/officeDocument/2006/relationships/${kind}" Target="${target}"/>`;
  const rels = (inner: string): string => `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${inner}</Relationships>`;
  return zip([
    [
      '[Content_Types].xml',
      `${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join('')}</Types>`,
    ],
    ['_rels/.rels', rels(rel(1, 'officeDocument', 'xl/workbook.xml'))],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', rels(names.map((_, i) => rel(i + 1, 'worksheet', `worksheets/sheet${i + 1}.xml`)).join('') + rel(names.length + 1, 'styles', 'styles.xml'))],
    ['xl/styles.xml', STYLES],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)] as const),
  ]);
}
