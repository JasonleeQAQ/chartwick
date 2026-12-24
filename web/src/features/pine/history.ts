import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { getScriptHistory, getScriptVersion, restoreScript } from '../../net/api';
import type { ScriptVersion, UserScript } from '../../net/types';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { diffLines, hunks, type DiffRow } from './lang/diff';

/** Versions of a saved script beside what changed between one of them and the text in the editor. */
export function openHistory(o: { id: string; name: string; text: string; restored(s: UserScript): void; /** Another script with the text of a version; false when the user stays. */ copied(v: ScriptVersion): Promise<boolean> }): void {
  const list = h('div', { class: 'pine-versions', role: 'listbox' });
  const view = h('div', { class: 'pine-diff', tabIndex: 0 });
  const whole = h('input', { type: 'checkbox', class: 'check' });
  let chosen: ScriptVersion | null = null;
  let ask = 0;

  const row = (r: DiffRow | null): HTMLElement =>
    r === null
      ? h('div', { class: 'gap' }, '⋯')
      : h('div', { class: `line ${r.kind}` }, h('span', { class: 'n' }, String(r.a ?? '')), h('span', { class: 'n' }, String(r.b ?? '')), h('code', null, `${r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '} ${r.text}`));
  const draw = (): void => {
    const source = chosen?.source;
    if (source === undefined) return;
    const rows = diffLines(source, o.text);
    if (rows.every((r) => r.kind === 'same') && !whole.checked) return view.replaceChildren(h('div', { class: 'empty' }, t('pine.hist.same')));
    view.replaceChildren(...(whole.checked ? rows : hunks(rows)).map(row));
  };
  const pick = async (v: ScriptVersion): Promise<void> => {
    const mine = ++ask;
    for (const el of list.children) el.setAttribute('aria-selected', String((el as HTMLElement).dataset.version === String(v.version)));
    restore.disabled = copy.disabled = true;
    try {
      const full = await getScriptVersion(o.id, v.version);
      if (mine !== ask) return;
      chosen = full;
      restore.disabled = copy.disabled = false;
      draw();
    } catch (err) {
      if (mine === ask) view.replaceChildren(h('div', { class: 'empty' }, t('common.failed', { error: (err as Error).message })));
    }
  };
  whole.addEventListener('change', draw);
  const restore = button(
    t('pine.hist.restore'),
    () => {
      if (!chosen) return;
      restore.disabled = true;
      restoreScript(o.id, chosen.version).then(
        (s) => {
          dlg.close();
          o.restored(s);
        },
        (err: Error) => {
          restore.disabled = false;
          view.replaceChildren(h('div', { class: 'empty' }, t('common.failed', { error: err.message })));
        },
      );
    },
    'primary',
  );
  const copy = button(t('pine.hist.copy'), () => {
    if (chosen) void o.copied(chosen).then((done) => done && dlg.close());
  });
  restore.disabled = copy.disabled = true;
  const dlg = openDialog({
    title: t('pine.hist.title', { name: o.name }),
    className: 'pine-history',
    body: h('div', { class: 'pine-history-body' }, list, view),
    footer: [h('label', { class: 'pine-whole' }, whole, t('pine.hist.whole')), h('span', { class: 'spacer' }), button(t('common.close'), () => dlg.close()), copy, restore],
  });
  getScriptHistory(o.id).then(
    (all) => {
      list.replaceChildren(
        ...all.map((v, i) =>
          h(
            'button',
            { type: 'button', class: 'pine-version', role: 'option', data: { version: String(v.version) }, on: { click: () => void pick(v) } },
            h('b', null, t('pine.hist.version', { n: v.version }), i === 0 ? ` · ${t('pine.hist.newest')}` : ''),
            h('span', { class: 'muted' }, `${formatLocal(v.savedAt)} · ${t('pine.hist.lines', { n: v.lines })}`),
          ),
        ),
      );
      const first = all[1] ?? all[0];
      if (first) void pick(first);
      else view.replaceChildren(h('div', { class: 'empty' }, t('pine.hist.none')));
    },
    (err: Error) => view.replaceChildren(h('div', { class: 'empty' }, t('common.failed', { error: err.message }))),
  );
}
