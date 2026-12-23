/** Drawn by us, all in one way: a plain colour with a number, or one thing in one colour. */
const SHAPES = {
  drop: 'M12 4c3.4 4.3 5.4 7.1 5.4 9.9a5.4 5.4 0 0 1-10.8 0C6.6 11.1 8.6 8.3 12 4Z',
  flame: 'M12.6 3.8c.5 3 4.9 5 4.9 9.9a5.5 5.5 0 0 1-11 0c0-2.3 1.2-3.9 2.5-5.1.1 1.4.6 2.3 1.5 2.8-.3-2.9.4-5.6 2.1-7.6Z',
  bars: 'M9.6 6.5h4.8l1.2 4.5H8.4ZM5.9 12.5h4.8l1.2 4.5H4.7ZM13.3 12.5h4.8l1.2 4.5h-7.2Z',
  grain:
    'M11.5 19.5V9h1v10.5ZM12 4c1.3 1.2 1.3 3 0 4.2-1.3-1.2-1.3-3 0-4.2ZM11.3 12c-2 .1-3.3-1.1-3.3-3 2-.1 3.3 1.1 3.3 3ZM12.7 12c2 .1 3.3-1.1 3.3-3-2-.1-3.3 1.1-3.3 3ZM11.3 16c-2 .1-3.3-1.1-3.3-3 2-.1 3.3 1.1 3.3 3ZM12.7 16c2 .1 3.3-1.1 3.3-3-2-.1-3.3 1.1-3.3 3Z',
};

const THINGS = {
  oil: ['#e0a43a', '#2c2216', 'drop'],
  gas: ['#2b6cb0', '#d8ecff', 'flame'],
  gold: ['#6d4c08', '#ffcf4a', 'bars'],
  silver: ['#56616f', '#e9eef4', 'bars'],
  copper: ['#6b2f16', '#f0935c', 'bars'],
  platinum: ['#35565f', '#d5e6ea', 'bars'],
  metal: ['#3f4854', '#aab4c0', 'bars'],
  grain: ['#56732b', '#fbdc8c', 'grain'],
} satisfies Record<string, [back: string, front: string, shape: keyof typeof SHAPES]>;
export type Thing = keyof typeof THINGS;

const made = new Map<string, string>();
function picture(key: string, back: string, inner: () => string): string {
  let url = made.get(key);
  if (!url) {
    url = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${back}" d="M0 0h24v24H0z"/>${inner()}</svg>`)}`;
    made.set(key, url);
  }
  return url;
}

export function thing(id: Thing): string {
  const [back, front, shape] = THINGS[id];
  return picture(id, back, () => `<path fill="${front}" d="${SHAPES[shape]}"/>`);
}

/** One to four signs. The width is given, so that they fit whatever the font is. */
export function text(s: string, back: string): string {
  const [size, width] = [[15, 9], [12.5, 14], [10.5, 17.5], [8.8, 19.5]][s.length - 1];
  return picture(
    s + back,
    back,
    () =>
      `<text x="12" y="${12 + size * 0.36}" text-anchor="middle" textLength="${width}" lengthAdjust="spacingAndGlyphs" fill="#fff" font-size="${size}" font-weight="700" font-family="system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif">${s}</text>`,
  );
}
