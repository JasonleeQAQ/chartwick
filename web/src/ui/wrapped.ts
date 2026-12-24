/** The lines of a text that is broken where they would get wider than `width`, in the font `g` has. */
export function wrapped(g: Pick<CanvasRenderingContext2D, 'measureText'>, text: string, width: number): string[] {
  const lines = [''];
  for (const word of text.split(/(?<=[ ，。：；])/)) {
    const now = lines[lines.length - 1];
    if (now && g.measureText((now + word).trimEnd()).width > width) lines.push(word);
    else lines[lines.length - 1] += word;
  }
  return lines.map((l) => l.trimEnd());
}
