import { getLang, t } from '../../core/i18n';
import { ApiError, request } from '../../net/api';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { toast } from '../../ui/toast';
import './deleted-messages';
import { setLook } from './desk';
import { portfolios } from './store';

/** A portfolio that the server still keeps */
interface Deleted {
  key: string;
  id: string;
  name: string;
  /** Unix seconds */
  at: number;
}

const time = (s: number): string => new Date(s * 1000).toLocaleString(getLang() === 'zh' ? 'zh-CN' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });

/** What was removed in the last 30 days, each with a way back */
export async function openDeleted(): Promise<void> {
  const list = h('ul', { class: 'pf-offers' }, h('li', null, t('pf.loading')));
  const dlg = openDialog({
    title: t('pf.deleted.title'),
    className: 'pf-dialog',
    body: h('div', { class: 'dialog-body' }, h('p', { class: 'muted' }, t('pf.deleted.what')), list),
    footer: [button(t('common.close'), () => dlg.close())],
  });
  const restore = async (d: Deleted, b: HTMLButtonElement): Promise<void> => {
    b.disabled = true;
    try {
      await request(`/api/deleted/portfolio/${encodeURIComponent(d.key)}`, { method: 'POST' });
      await portfolios.refresh();
      setLook({ id: d.id });
      dlg.close();
      toast({ title: t('pf.deleted.back', { name: d.name }) });
    } catch (err) {
      b.disabled = false;
      const there = err instanceof ApiError && err.status === 409;
      toast({ title: t('pf.deleted.failed', { name: d.name }), body: there ? t('pf.deleted.there') : (err as Error).message, kind: 'error' });
    }
  };
  try {
    const [{ deleted }] = await Promise.all([request<{ deleted: Deleted[] }>('/api/deleted/portfolio'), portfolios.load()]);
    // One whose removal was undone is there; what was kept of it is of no use before it is removed again.
    const gone = deleted.filter((d) => !portfolios.get(d.id));
    list.replaceChildren(
      ...gone.map((d) => {
        const b = button(t('pf.deleted.restore'), () => void restore(d, b));
        return h('li', { data: { deleted: d.key } }, h('span', { class: 'pf-offer-date' }, time(d.at)), h('span', { class: 'pf-offer-text' }, d.name || d.id), b);
      }),
    );
    if (gone.length === 0) list.replaceChildren(h('li', { class: 'muted' }, t('pf.deleted.none')));
  } catch (err) {
    list.replaceChildren(h('li', { class: 'error' }, t('pf.load.failed', { error: (err as Error).message })));
  }
}
