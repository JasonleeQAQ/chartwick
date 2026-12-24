import { t } from '../core/i18n';
import { saveFile } from '../ui/download';
import { toast } from '../ui/toast';
import { writeText } from '../ui/clipboard';
import type { ChartController } from './controller';
import './readout/messages';
import { FONT } from './theme';

/** The chart as a picture, with the symbol and prices written on it. */
export function chartImage(c: ChartController): HTMLCanvasElement {
  const more = c.inPicture();
  let shot: HTMLCanvasElement;
  try {
    shot = c.lwc.takeScreenshot(true, false);
  } finally {
    more.forEach((m) => m.done?.());
  }
  const ctx = shot.getContext('2d');
  if (!ctx) return shot;
  const k = shot.width / c.root.clientWidth;
  ctx.scale(k, k);
  // The library knows nothing of the axes beside its own.
  for (const el of c.root.querySelectorAll<HTMLElement>('.axes:not([hidden])')) {
    const canvas = el.querySelector('canvas');
    if (canvas) ctx.drawImage(canvas, el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight);
  }
  for (const m of more) {
    ctx.save();
    m.paint?.(ctx);
    ctx.restore();
  }
  ctx.textBaseline = 'top';
  const p = c.palette();
  for (const box of c.root.querySelectorAll<HTMLElement>('.legend')) {
    let y = box.offsetTop + 8;
    for (const row of box.querySelectorAll<HTMLElement>('.legend-row')) {
      if (row.offsetParent === null) continue;
      let x = box.offsetLeft + 12;
      const write = (text: string, color: string, font = `12px ${FONT}`): void => {
        ctx.font = font;
        ctx.fillStyle = color;
        ctx.fillText(text, x, y);
        x += ctx.measureText(text).width + 7;
      };
      row.querySelectorAll<HTMLElement>('.legend-symbol-name, .legend-meta, .legend-title, .legend-value').forEach((el) => {
        if (el.hidden || !el.textContent || (el.matches('.legend-title') && el.children.length > 0)) return;
        if (el.matches('.legend-value')) {
          const [label, value] = [el.children[0], el.children[1]];
          if (label.textContent) write(label.textContent, p.muted);
          write(value.textContent ?? '', getComputedStyle(value).color);
        } else if (el.matches('.legend-symbol-name')) write(el.textContent, p.text, `600 14px ${FONT}`);
        else write(el.textContent, el.matches('.legend-meta') ? p.muted : p.text);
      });
      y += 22;
    }
  }
  return shot;
}

/** The bars of the symbol and interval that the picture is named after. */
const there = (c: ChartController): Promise<void> =>
  new Promise((resolve) => {
    if (!c.loading) return resolve();
    const off = c.events.on('status', (s) => {
      if (s.state === 'loading') return;
      off();
      resolve();
    });
  });

export const chartBlob = async (c: ChartController): Promise<Blob> => {
  await there(c);
  return new Promise((resolve, reject) => chartImage(c).toBlob((b) => (b ? resolve(b) : reject(new Error('no image'))), 'image/png'));
};

export async function saveScreenshot(c: ChartController): Promise<void> {
  saveFile(`${c.symbol}-${c.tf}-${new Date().toISOString().slice(0, 16)}.png`, await chartBlob(c));
}

export async function copyScreenshot(c: ChartController): Promise<void> {
  try {
    // The promise goes in directly: Safari only allows the write inside the user's gesture.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': chartBlob(c) })]);
    toast({ title: t('shot.copied'), timeout: 2000 });
  } catch (err) {
    toast({ title: t('shot.failed', { error: (err as Error).message }), kind: 'error' });
  }
}

/** The tab has to be opened within the click; the picture follows. */
export async function openScreenshot(c: ChartController): Promise<void> {
  const tab = window.open('', '_blank');
  if (!tab) {
    toast({ title: t('csv.blocked'), kind: 'error' });
    return;
  }
  const url = URL.createObjectURL(await chartBlob(c));
  tab.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Keeps the picture on the server and copies its address. */
export async function linkScreenshot(c: ChartController): Promise<void> {
  try {
    const { keepPicture, pictureOfHash, openPicture } = await import('./picture-link');
    const url = await keepPicture(await chartBlob(c), `${c.symbol} ${c.tf} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
    await writeText(url);
    toast({ title: t('shot.link.done'), body: url, onClick: () => void openPicture(pictureOfHash(new URL(url).hash) ?? '') });
  } catch (err) {
    toast({ title: t('shot.link.failed', { error: (err as Error).message }), kind: 'error' });
  }
}

/** Prints the picture alone: a style sheet hides everything else on paper. */
export async function printChart(c: ChartController): Promise<void> {
  const url = URL.createObjectURL(await chartBlob(c));
  const img = document.createElement('img');
  img.src = url;
  img.className = 'print-sheet';
  document.body.append(img);
  try {
    await img.decode();
    window.print();
  } finally {
    img.remove();
    URL.revokeObjectURL(url);
  }
}
