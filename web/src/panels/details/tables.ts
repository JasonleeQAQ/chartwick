import { argOf } from '../../chart/host';
import type { Command } from '../../core/commands';
import type { ContextEntry } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { toCsv, toTabs } from '../../features/paper/csv';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';

/** The table a value stands in, with full numbers, for copying and saving. */
export interface Table {
  /** Names the file */
  name: string;
  head: string[];
  rows: Array<Array<string | number | null>>;
  /** The line the value is in */
  row?: number;
  /** The picture above it */
  image?(): Promise<HTMLCanvasElement>;
}

const read = (raw: unknown): Table | undefined => argOf<{ table: Table }>(raw).table;
const copied = async (rows: Table['rows']): Promise<void> => {
  await writeText(rows.map(toTabs).join('\n'));
  toast({ title: t('det.copied'), timeout: 1500 });
};

export const tableCommands: Command[] = [
  { id: 'details.pickPart', title: 'sg.alone', category: 'panel', icon: 'eye', hidden: true, run: (raw) => argOf<{ pick(): void }>(raw).pick?.() },
  {
    id: 'details.copyRow',
    title: 'sg.copyRow',
    category: 'panel',
    icon: 'copy',
    hidden: true,
    run: async (raw) => {
      const x = read(raw);
      if (x?.row !== undefined) await copied([x.head, x.rows[x.row]]);
    },
  },
  {
    id: 'details.copyTable',
    title: 'sg.copyTable',
    category: 'panel',
    icon: 'copy',
    hidden: true,
    run: async (raw) => {
      const x = read(raw);
      if (x) await copied([x.head, ...x.rows]);
    },
  },
  {
    id: 'details.saveTable',
    title: 'sg.saveTable',
    category: 'panel',
    icon: 'download',
    hidden: true,
    run: (raw) => {
      const x = read(raw);
      if (x) saveFile(`${x.name}.csv`, new Blob([toCsv(x.head, x.rows)], { type: 'text/csv;charset=utf-8' }));
    },
  },
  {
    id: 'details.savePicture',
    title: 'sg.savePicture',
    category: 'panel',
    icon: 'camera',
    hidden: true,
    run: async (raw) => {
      const x = read(raw);
      const canvas = await x?.image?.();
      const blob = canvas && (await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png')));
      if (x && blob) saveFile(`${x.name}.png`, blob);
    },
  },
];

export const tableItems = (table: Table | undefined): Array<ContextEntry | false> =>
  table === undefined
    ? []
    : [
        table.row !== undefined && { command: 'details.copyRow', arg: { table } },
        { command: 'details.copyTable', arg: { table } },
        { command: 'details.saveTable', arg: { table } },
        table.image !== undefined && { command: 'details.savePicture', arg: { table } },
      ];

const LOOK = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-family', 'font-weight'];

/** A drawing with the colours it has on the page, twice as large, below a heading and above the names of its colours */
export async function imageOf(svg: SVGElement, o: { title: string; note: string; items: Array<{ text: string; color: string }> }): Promise<HTMLCanvasElement> {
  const twin = svg.cloneNode(true) as SVGElement;
  const [from, to] = [svg.querySelectorAll('*'), twin.querySelectorAll<SVGElement>('*')];
  from.forEach((el, i) => {
    const css = getComputedStyle(el);
    to[i].removeAttribute('class');
    for (const k of LOOK) to[i].style.setProperty(k, css.getPropertyValue(k));
  });
  twin.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const { width, height } = svg.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const img = new Image(width, height);
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(twin))}`;
  await img.decode();
  const plot = document.createElement('canvas');
  [plot.width, plot.height] = [Math.round(width * dpr), Math.round(height * dpr)];
  plot.getContext('2d')?.drawImage(img, 0, 0, plot.width, plot.height);
  const { captioned } = await import('../../features/graphs/picture');
  return captioned(plot, { ...o, items: o.items.map((x) => ({ ...x, dash: [] })), css: getComputedStyle(svg) });
}
