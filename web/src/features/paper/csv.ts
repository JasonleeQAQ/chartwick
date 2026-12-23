/** A table as text for spreadsheets. */
export function toCsv(head: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  const cell = (v: string | number | null): string => {
    if (v === null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    // A name must not become a formula; an amount of money is none.
    const s = /^[=+\-@\t]/.test(v) && !/^[+-][\d,.]+( [A-Z]{3}|%)?$/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  // The mark tells Excel that it is UTF-8.
  return `\uFEFF${[head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** A line of cells for the clipboard. A spreadsheet it is pasted into reads names as formulas too, and not all are ours. */
export const toTabs = (cells: ReadonlyArray<string | number | null>): string =>
  cells
    .map((v) => {
      const s = String(v ?? '').replace(/[\t\r\n]+/g, ' ');
      return typeof v === 'string' && /^\s*[=+\-@]/.test(s) && !/^[+-][\d,.]+ ?(%|\p{L}{1,4})?$/u.test(s) ? `'${s}` : s;
    })
    .join('\t');

export function saveText(name: string, text: string, type = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name.replace(/[^\w\u4e00-\u9fff.-]+/g, '-');
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** Local time in a form spreadsheets read. */
export function csvTime(sec: number | undefined): string {
  if (!sec) return '';
  const d = new Date(sec * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
