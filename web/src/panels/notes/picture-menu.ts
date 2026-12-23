import { argOf } from '../../chart/host';
import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { saveFile } from '../../ui/download';
import { pngOf } from '../../ui/png';
import { toast } from '../../ui/toast';
import './messages';

/** `data` of a menu context of the target `note.picture`, and the argument of its commands. */
export interface PictureMenu {
  url: string;
  /** For a file, without its ending */
  name: string;
  /** Missing where it is shown large already */
  open?(): void;
  remove?(): void;
}
const read = (raw: unknown) => argOf<PictureMenu>(raw);

const about = (id: string, title: string, icon: string, need: (p: Partial<PictureMenu>) => unknown, run: (p: Partial<PictureMenu>) => void): Command => ({
  id: `note.picture.${id}`,
  title,
  category: 'panel',
  icon,
  hidden: true,
  when: (raw) => Boolean(need(read(raw))),
  run: (raw) => run(read(raw)),
});

const attempt = async (job: () => Promise<unknown>): Promise<void> => {
  try {
    await job();
  } catch (err) {
    toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });
  }
};

const list: Command[] = [
  about('open', 'note.shot.open', 'maximize', (p) => p.open, (p) => p.open?.()),
  about('copy', 'note.shot.copy', 'copy', (p) => p.url, ({ url = '' }) =>
    void attempt(async () => {
      // The promise goes in directly: Safari only allows the write inside the user's gesture.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngOf(url) })]);
      toast({ title: t('note.shot.copied'), timeout: 2000 });
    }),
  ),
  about('save', 'note.shot.save', 'download', (p) => p.url, ({ url = '', name }) => void attempt(async () => saveFile(`${name}.png`, await pngOf(url)))),
  about('remove', 'note.shot.remove', 'x', (p) => p.remove, (p) => p.remove?.()),
];

export function registerPictureMenu(): () => void {
  const off = [
    commands.register(list),
    contextMenus.register('note.picture', (x) => {
      const p = x.data as PictureMenu;
      const cmd = (id: string) => ({ command: `note.picture.${id}`, arg: p });
      return [
        { id: 'open', order: 10, items: [p.open && cmd('open')] },
        { id: 'copy', order: 75, items: [cmd('copy'), cmd('save')] },
        { id: 'remove', order: 90, items: [p.remove && { ...cmd('remove'), danger: true }] },
      ];
    }),
  ];
  return () => off.reverse().forEach((f) => f());
}
