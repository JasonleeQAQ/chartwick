const NS = 'http://www.w3.org/2000/svg';

/** An SVG element with attributes; text goes in as text. */
export function svg(tag: string, attrs: Record<string, string>, ...children: Array<Node | string>): SVGElement {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

/** Round steps that cut a range into about `n` parts. */
export function steps(min: number, max: number, n: number): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const raw = span / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? 10 * p;
  const out: number[] = [];
  for (let i = Math.ceil(min / step); i * step <= max; i++) out.push(i * step + 0); // no minus zero
  return out;
}
