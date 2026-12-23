import { docs } from '../core/docs';
import { t } from '../core/i18n';
import { button, confirmDialog, openDialog } from '../ui/dialog';
import { saveFile } from '../ui/download';
import { h } from '../ui/dom';
import { shrink } from '../ui/picture';
import { toast } from '../ui/toast';
import './readout/messages';

/** A picture of a chart kept on the server for its address: a document of kind `misc`. */
interface Shot {
  type: 'picture';
  url: string;
  title: string;
}

/** Their names begin with the time, so the oldest come first. */
const PREFIX = 'shot-';
export const KEPT = 60;

export const pictureLink = (id: string): string => `${location.origin}${location.pathname}#picture=${encodeURIComponent(id)}`;

/** The picture a link names (`#picture=id`), null when it is no such link. */
export const pictureOfHash = (hash: string): string | null => /^#picture=(shot-[\w-]{1,60})$/.exec(hash)?.[1] ?? null;

/** Those that have to go before one more is kept */
export const outdated = (ids: readonly string[]): string[] =>
  ids
    .filter((id) => id.startsWith(PREFIX))
    .sort()
    .slice(0, -(KEPT - 1));

/** Stores a picture and gives its address. The oldest ones make room. */
export async function keepPicture(picture: Blob, title: string): Promise<string> {
  const small = await shrink(picture);
  if (!small) throw new Error(t('shot.link.gone'));
  for (const id of outdated(await docs.ids('misc'))) await docs.del('misc', id);
  const id = `${PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await docs.put<Shot>('misc', id, { type: 'picture', url: small.url, title });
  return pictureLink(id);
}

/** Shows the picture of a link over whatever is open. */
export async function openPicture(id: string): Promise<void> {
  const d = await docs.get<Shot>('misc', id).catch(() => null);
  if (!d || !/^data:image\/(png|jpeg|webp);base64,/.test(d.data.url)) {
    toast({ title: t('shot.link.gone'), kind: 'error' });
    return;
  }
  const { url, title } = d.data;
  const img = h('img', { class: 'picture-view', src: url, alt: title });
  // Not with fetch: the page may only fetch from its own server.
  const save = (): void => {
    const type = /^data:image\/(\w+)/.exec(url)?.[1] ?? 'png';
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (x) => x.charCodeAt(0));
    saveFile(`${title.replace(/[^\w.-]+/g, '-')}.${type}`, new Blob([bytes], { type: `image/${type}` }));
  };
  const remove = async (): Promise<void> => {
    if (!(await confirmDialog({ title: t('shot.link.delete'), message: t('shot.link.ask'), confirm: t('common.delete'), danger: true }))) return;
    dlg.close();
    await docs.del('misc', id);
  };
  const dlg = openDialog({
    title,
    className: 'picture-dialog',
    body: h('div', { class: 'dialog-body' }, img),
    footer: [button(t('shot.link.delete'), () => void remove()), h('span', { class: 'spacer' }), button(t('shot.link.save'), save, 'primary')],
  });
}
