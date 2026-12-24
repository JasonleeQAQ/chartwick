import type { ChartController } from '../../chart/controller';
import { shortSymbol } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { keptText } from '../../core/kept-text';
import { menuTarget } from '../../ui/contextmenu';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import './messages';
import './notes.css';
import type { PictureMenu } from './picture-menu';
import { MOST_CHARS, MOST_PICTURES, noteId, notes, type NotePicture } from './service';

/** A picture in the dialog; without an id it is not stored yet. */
interface Shot extends Omit<NotePicture, 'id'> {
  id: string;
  url: string | null;
}

const time = (s: number): string => new Date(s * 1000).toLocaleString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const caption = (s: Shot): string => [time(s.at), s.tf, s.price].filter(Boolean).join(' · ');

/** Counts the calls: of those that wait for the list only the last one opens. */
let asked = 0;

/** `price`: what the symbol costs now, for the line with the date. `chart`: one that shows the symbol, for a picture of it. */
export function openNote(symbol: string, price?: string, chart?: ChartController): void {
  const turn = ++asked;
  if (!notes.loaded) {
    // An empty field would say that there is no note.
    return void notes.load().then(
      () => (turn === asked ? openNote(symbol, price, chart) : undefined),
      (err: Error) => turn === asked && toast({ title: t('note.unread', { error: err.message }), kind: 'error' }),
    );
  }
  const old = notes.get(symbol);
  const text = h('textarea', { class: 'field area', rows: 9, maxLength: MOST_CHARS, placeholder: t('note.hint'), 'aria-label': t('note.title', { symbol }) });
  const [id, stored] = [noteId(symbol), old?.text ?? ''];
  const kept = keptText.get(id);
  // Written before the page was signed out or loaded again. When the note is another one by now, both are there.
  text.value = !kept || kept.text === stored ? stored : kept.old === stored ? kept.text : `${stored}\n\n${kept.text}`.trim().slice(0, MOST_CHARS);
  text.addEventListener('input', () => keptText.set(id, { text: text.value, old: stored }));
  let shots: Shot[] = (old?.pictures ?? []).map((p) => ({ ...p, url: null }));
  const strip = h('div', { class: 'note-shots', role: 'list' });

  const stamp = (): void => {
    const line = `${time(Date.now() / 1000)}${price ? ` · ${price}` : ''}: `;
    const before = text.value.slice(0, text.selectionStart);
    text.setRangeText(`${before && !before.endsWith('\n') ? '\n' : ''}${line}`, text.selectionStart, text.selectionEnd, 'end');
    text.focus();
  };

  const take = async (): Promise<void> => {
    if (!chart) return;
    // One at a time: two quick clicks could be one more than there is room for.
    add.disabled = true;
    try {
      const [{ chartBlob }, { shrink }] = await Promise.all([import('../../chart/screenshot'), import('../../ui/picture')]);
      const small = await shrink(await chartBlob(chart));
      if (!small) throw new Error(t('note.shot.none'));
      // The price that is in the picture; that of the dialog is from when it was opened.
      const last = chart.lastClose;
      shots = [...shots, { id: '', url: small.url, at: Math.floor(Date.now() / 1000), tf: chart.tf, price: last === undefined ? price : chart.formatPrice(last) }];
      draw();
      strip.lastElementChild?.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      draw();
      toast({ title: t('note.shot.failed', { error: (err as Error).message }), kind: 'error' });
    }
  };
  const add = button(t('note.shot'), () => void take());

  const draw = (): void => {
    add.disabled = !chart || shots.length >= MOST_PICTURES;
    add.dataset.tip = !chart ? t('note.shot.chart') : shots.length >= MOST_PICTURES ? t('note.shot.most', { n: MOST_PICTURES }) : t('note.shot.tip');
    strip.hidden = shots.length === 0;
    strip.replaceChildren(
      ...shots.map((s) => {
        const img = h('img', { alt: caption(s), ...(s.url ? { src: s.url } : {}) });
        const remove = (): void => {
          shots = shots.filter((x) => x !== s);
          draw();
        };
        const box = h(
          'figure',
          { class: 'note-shot', role: 'listitem' },
          h('button', { type: 'button', class: 'note-shot-open', 'aria-label': t('note.shot.open'), on: { click: () => s.url && enlarge(s) } }, img),
          h('figcaption', null, caption(s)),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('note.shot.remove'), data: { tip: t('note.shot.remove') }, on: { click: remove } }, icon('x')),
        );
        menuTarget(box, () => about(s, { ...(s.url ? { open: () => enlarge(s) } : {}), remove }));
        if (!s.url)
          void notes.picture(s.id).then((url) => {
            s.url = url;
            if (url) img.src = url;
            else box.classList.add('gone');
          });
        return box;
      }),
    );
  };
  const about = (s: Shot, more: Pick<PictureMenu, 'open' | 'remove'>) => ({
    target: 'note.picture' as const,
    title: caption(s),
    data: { url: s.url ?? '', name: `${shortSymbol(symbol)}-${s.tf}-${new Date(s.at * 1000).toISOString().slice(0, 16)}`, ...more } satisfies PictureMenu,
  });
  const enlarge = (s: Shot): void => {
    const img = h('img', { class: 'picture-view', src: s.url ?? '', alt: caption(s) });
    menuTarget(img, () => about(s, {}));
    openDialog({ title: `${shortSymbol(symbol)} · ${caption(s)}`, className: 'picture-dialog', body: h('div', { class: 'dialog-body' }, img) });
  };

  // Closed only when it is stored: until then the text is nowhere else.
  let busy = false;
  const save = async (value: string, list: Shot[]): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      for (const s of list) if (!s.id && s.url) s.id = await notes.keep(s.url);
      await notes.write(symbol, value, list.map(({ id, at, tf, price: p }) => ({ id, at, tf, ...(p ? { price: p } : {}) })), old ?? null);
      dlg.close();
    } catch (err) {
      toast({ title: t('note.failed', { error: (err as Error).message }), kind: 'error' });
    } finally {
      busy = false;
    }
  };
  const dlg = openDialog({
    title: t('note.title', { symbol: shortSymbol(symbol) }),
    className: 'note-dialog',
    body: h('div', { class: 'dialog-body' }, text, strip, text.value !== stored && h('p', { class: 'muted' }, t('note.kept')), old && h('p', { class: 'muted' }, t('note.when', { time: time(old.updatedAt) }))),
    footer: [
      button(t('note.date'), stamp),
      add,
      h('span', { class: 'spacer' }),
      old && button(t('common.delete'), () => void save('', []), 'danger'),
      button(t('common.save'), () => void save(text.value, shots), 'primary'),
    ],
    onClose: () => keptText.drop(id),
  });
  draw();
  dlg.el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) void save(text.value, shots);
  });
  text.focus();
  text.setSelectionRange(text.value.length, text.value.length);
}
