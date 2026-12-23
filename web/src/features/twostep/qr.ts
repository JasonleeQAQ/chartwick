/**
 * A QR code (ISO/IEC 18004) of a short text: byte mode, error correction M,
 * versions 1 to 10, which hold 213 bytes. Drawn here so that the text, a
 * secret, goes to nobody.
 */

/** By version: check words per block, then blocks and data words of the one or two groups. */
const BLOCKS: ReadonlyArray<readonly [number, ...number[]]> = [
  [10, 1, 16],
  [16, 1, 28],
  [26, 1, 44],
  [18, 2, 32],
  [24, 2, 43],
  [16, 4, 27],
  [18, 4, 31],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
];
/** Centres of the small squares */
const ALIGN: ReadonlyArray<readonly number[]> = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const times = (a: number, b: number): number => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The check words of Reed and Solomon for a block. */
function check(data: readonly number[], count: number): number[] {
  let poly = [1];
  for (let i = 0; i < count; i++) {
    const next = [...poly, 0];
    poly.forEach((c, k) => (next[k + 1] ^= times(c, EXP[i])));
    poly = next;
  }
  const rest = [...data, ...Array<number>(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const f = rest[i];
    if (f) poly.forEach((c, k) => (rest[i + k] ^= times(c, f)));
  }
  return rest.slice(data.length);
}

function words(text: string): { version: number; stream: number[] } {
  const bytes = new TextEncoder().encode(text);
  const room = BLOCKS.map(([, n1, d1, n2 = 0, d2 = 0]) => n1 * d1 + n2 * d2);
  const version = room.findIndex((n, i) => bytes.length + (i < 9 ? 2 : 3) <= n) + 1;
  if (version === 0) throw new Error('text too long for a QR code');
  const bits: number[] = [];
  const put = (value: number, count: number): void => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const total = room[version - 1];
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < total; pad ^= 0xec ^ 0x11) data.push(pad);

  const [count, n1, d1, n2 = 0, d2 = 0] = BLOCKS[version - 1];
  const blocks: number[][] = [];
  for (let i = 0, at = 0; i < n1 + n2; i++) {
    const size = i < n1 ? d1 : d2;
    blocks.push(data.slice(at, at + size));
    at += size;
  }
  const checks = blocks.map((b) => check(b, count));
  const stream: number[] = [];
  for (let i = 0; i < Math.max(d1, d2); i++) for (const b of blocks) if (i < b.length) stream.push(b[i]);
  for (let i = 0; i < count; i++) for (const c of checks) stream.push(c[i]);
  return { version, stream };
}

const MASKS: ReadonlyArray<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** `value` with the rest of its division by a generator behind it. */
function withRest(value: number, generator: number, bits: number): number {
  let rest = value << bits;
  for (let top = 31 - Math.clz32(generator); rest >> top; ) rest ^= generator << (31 - Math.clz32(rest) - top);
  return (value << bits) | rest;
}

/** How hard the picture is to read, by the four rules of the standard. */
function penalty(m: readonly boolean[][]): number {
  const n = m.length;
  let sum = 0;
  const at = [(r: number, c: number) => m[r][c], (r: number, c: number) => m[c][r]];
  for (const get of at)
    for (let r = 0; r < n; r++) {
      let run = 0;
      let line = '';
      for (let c = 0; c < n; c++) {
        run = c > 0 && get(r, c) === get(r, c - 1) ? run + 1 : 1;
        if (run === 5) sum += 3;
        else if (run > 5) sum++;
        line += get(r, c) ? '1' : '0';
      }
      for (let i = line.indexOf('1011101'); i >= 0; i = line.indexOf('1011101', i + 1)) {
        const light = (from: number, to: number): boolean => from >= 0 && to <= n && !line.slice(from, to).includes('1');
        if (light(i - 4, i) || light(i + 7, i + 11)) sum += 40;
      }
    }
  let dark = 0;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (m[r][c]) dark++;
      if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) sum += 3;
    }
  return sum + 10 * Math.floor(Math.abs((dark * 20) / (n * n) - 10));
}

/** Rows of modules, true for dark, without the light border it needs. */
export function qrCode(text: string): boolean[][] {
  const { version, stream } = words(text);
  const n = 17 + 4 * version;
  const m: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const fixed = m.map((r) => r.map(() => false));
  const set = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    m[r][c] = dark;
    fixed[r][c] = true;
  };
  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [r, c] of [[3, 3], [3, n - 4], [n - 4, 3]])
    for (let y = -4; y <= 4; y++)
      for (let x = -4; x <= 4; x++) {
        const ring = Math.max(Math.abs(x), Math.abs(y));
        set(r + y, c + x, ring !== 2 && ring !== 4);
      }
  const centres = ALIGN[version - 1];
  const last = centres.length - 1;
  centres.forEach((r, i) =>
    centres.forEach((c, k) => {
      if ((i === 0 && k === 0) || (i === 0 && k === last) || (i === last && k === 0)) return;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(r + y, c + x, Math.max(Math.abs(x), Math.abs(y)) !== 1);
    }),
  );
  if (version >= 7) {
    const bits = withRest(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >> i) & 1) === 1;
      set(Math.floor(i / 3), n - 11 + (i % 3), dark);
      set(n - 11 + (i % 3), Math.floor(i / 3), dark);
    }
  }
  const format = (mask: number): void => {
    // 00 stands for the correction M.
    const bits = withRest(mask, 0x537, 10) ^ 0x5412;
    for (let i = 0; i < 15; i++) {
      const dark = ((bits >> i) & 1) === 1;
      set(i < 6 ? i : i < 8 ? i + 1 : n - 15 + i, 8, dark);
      set(8, i < 8 ? n - 1 - i : i === 8 ? 7 : 14 - i, dark);
    }
    set(n - 8, 8, true);
  };
  format(0);

  let bit = 0;
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < n; i++)
      for (const c of [right, right - 1]) {
        const r = up ? n - 1 - i : i;
        if (fixed[r][c]) continue;
        m[r][c] = (((stream[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1) === 1;
        bit++;
      }
  }
  const flip = (mask: number): void => m.forEach((row, r) => row.forEach((_, c) => !fixed[r][c] && MASKS[mask](r, c) && (row[c] = !row[c])));
  let best = 0;
  let least = Infinity;
  for (let k = 0; k < 8; k++) {
    flip(k);
    format(k);
    const p = penalty(m);
    if (p < least) [best, least] = [k, p];
    flip(k);
  }
  flip(best);
  format(best);
  return m;
}

/** The code as a drawing with its light border, dark on light in every colour scheme: phones read it so. */
export function qrPicture(text: string, label: string): SVGSVGElement {
  const m = qrCode(text);
  const size = m.length + 8;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const part = (d: string, fill: string): void => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', fill);
    svg.append(p);
  };
  part(`M0 0h${size}v${size}H0z`, '#fff');
  part(m.flatMap((row, r) => row.map((dark, c) => (dark ? `M${c + 4} ${r + 4}h1v1h-1z` : ''))).join(''), '#000');
  return svg;
}
