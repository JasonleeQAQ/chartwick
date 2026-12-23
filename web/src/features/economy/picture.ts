/** A picture with its heading, what the colours mean and where the figures are from, to be read without the page */
export function framed(inner: HTMLCanvasElement, from: HTMLElement, o: { title: string; items: Array<{ text: string; color: string }>; note: string }): HTMLCanvasElement {
  const css = getComputedStyle(from);
  const ink = (name: string): string => css.getPropertyValue(name).trim() || name;
  const dpr = window.devicePixelRatio || 1;
  const w = inner.width / dpr;
  const hgt = inner.height / dpr;
  const out = document.createElement('canvas');
  const g = out.getContext('2d') as CanvasRenderingContext2D;
  const font = `12px ${css.fontFamily}`;
  g.font = font;
  let [x, line] = [12, 0];
  const places = o.items.map((it) => {
    const wide = 18 + g.measureText(it.text).width + 14;
    if (x > 12 && x + wide > w) [x, line] = [12, line + 1];
    const place = { x, line };
    x += wide;
    return place;
  });
  // The note is broken where the picture ends.
  const notes = [''];
  for (const word of o.note.split(/(?<=[ ，。：；])/)) {
    if (notes[notes.length - 1] && g.measureText(notes[notes.length - 1] + word).width > w - 24) notes.push('');
    notes[notes.length - 1] += word;
  }
  const top = 34;
  const below = top + hgt + 8;
  out.width = inner.width;
  out.height = Math.round((below + (line + 1) * 20 + notes.length * 18 + 8) * dpr);
  g.scale(dpr, dpr);
  g.fillStyle = ink('--panel');
  g.fillRect(0, 0, w, out.height / dpr);
  g.textBaseline = 'middle';
  g.fillStyle = ink('--text-strong');
  g.font = `600 14px ${css.fontFamily}`;
  g.fillText(o.title, 12, 18);
  g.drawImage(inner, 0, top, w, hgt);
  g.font = font;
  o.items.forEach((it, i) => {
    const y = below + places[i].line * 20 + 10;
    g.fillStyle = ink(it.color);
    g.fillRect(places[i].x, y - 6, 12, 12);
    g.strokeStyle = ink('--border-strong');
    g.lineWidth = 1;
    g.strokeRect(places[i].x + 0.5, y - 5.5, 11, 11);
    g.fillStyle = ink('--text');
    g.fillText(it.text, places[i].x + 18, y);
  });
  g.fillStyle = ink('--text-muted');
  notes.forEach((text, i) => g.fillText(text, 12, below + (line + 1) * 20 + 10 + i * 18));
  return out;
}
