import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { workspace } from '../../layout/workspace';
import { mayLeave } from '../../layout/leave';
import { ApiError, isAbort } from '../../net/api';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { reason } from './actions';
import { check, restore, settle, upload, type Do, type Entry, type Kept, type Options, type Part, type Plan, type Source } from './api';
import { loadAnew } from './restored';
import './backup.css';
import './dialog-messages';

const DOES: readonly Do[] = ['add', 'replace', 'remove', 'refuse'];
/** Names listed of one kind of change; the count says how many there are. */
const MOST_NAMES = 200;

const nameOf = (e: Entry): string => {
  if (e.kind === 'flags') return t('backup.flags');
  if (e.kind === 'alertTimes') return t('backup.alertTimes');
  const kind = e.kind && e.kind !== 'note' ? `${t(`backup.kind.${e.kind}`)} ` : '';
  return `${kind}${e.name || (e.kind === 'misc' ? '' : e.id)}`.trim();
};

/** Shows what a file would change, part by part, and puts it back when the user says so. */
export async function openPreview(from: { file: File } | { kept: Kept }): Promise<void> {
  if (!(await mayLeave())) return;
  const work = new AbortController();
  const main = h('div', { class: 'backup-plan' });
  const status = h('p', { class: 'backup-status', role: 'status' });
  const exact = h('input', { type: 'checkbox', class: 'check', checked: 'kept' in from, data: { exact: '' } });
  const exactRow = h('label', { class: 'backup-exact', hidden: true }, exact, t('backup.exact'));
  const name = h('input', { type: 'text', class: 'field', maxLength: 80, 'aria-label': t('backup.layout.name') });
  const beside = h('input', { type: 'radio', name: 'backup-layout', value: 'beside', checked: true });
  const over = h('input', { type: 'radio', name: 'backup-layout', value: 'over' });
  const overName = h('span');
  const where = h('fieldset', { class: 'backup-where', hidden: true }, h('label', null, beside, t('backup.layout.beside')), name, h('label', null, over, overName));

  let src: Source | null = 'kept' in from ? { kept: from.kept.name } : null;
  let plan: Plan | null = null;
  let parts: Part[] | undefined;
  let newId = '';
  let ask = 0;

  const say = (text: string, bad = false): void => {
    status.textContent = text;
    status.classList.toggle('error', bad);
  };
  const problem = (err: unknown): void => {
    if (!isAbort(err)) say(reason((err as Error).message), true);
  };
  const options = (): Options => ({
    ...(parts ? { parts } : {}),
    exact: exact.checked,
    ...(newId && beside.checked ? { as: newId, name: name.value.trim() } : {}),
  });

  const partRow = (p: Plan, part: Part): HTMLElement => {
    const mine = p.entries.filter((e) => e.part === part);
    const on = !parts || parts.includes(part);
    const box = h('input', { type: 'checkbox', class: 'check', checked: on, data: { part } });
    const same = p.same[part] ?? 0;
    const counts = [...DOES.map((d) => [d, mine.filter((e) => e.do === d).length] as const), ['same', same] as const].filter(([, n]) => n > 0);
    const head = h('div', { class: 'backup-part' }, h('label', null, box, t(`backup.part.${part}`)), h('span', { class: 'backup-counts' }, counts.map(([d, n]) => h('span', { class: `is-${d}`, data: { count: d } }, t(`backup.${d}`, { n })))));
    // Settings have no names a person knows.
    if (part === 'settings' || mine.length === 0) return head;
    const lists = DOES.map((d) => {
      const some = mine.filter((e) => e.do === d);
      if (some.length === 0) return null;
      return h(
        'div',
        null,
        h('strong', null, t(`backup.${d}.names`)),
        h('ul', null, some.slice(0, MOST_NAMES).map((e) => h('li', null, nameOf(e), d === 'refuse' && h('small', null, reason(e.why ?? '')))), some.length > MOST_NAMES && h('li', { class: 'muted' }, t('backup.andMore', { n: some.length - MOST_NAMES }))),
      );
    });
    const open = opened.has(part) || mine.some((e) => e.do === 'refuse');
    const more = h('details', { open, data: { nativeMenu: '' } }, h('summary', null, t('common.more')), lists);
    more.addEventListener('toggle', () => (more.open ? opened.add(part) : opened.delete(part)));
    return h('div', null, head, more);
  };
  const opened = new Set<Part>();

  const draw = (p: Plan): void => {
    plan = p;
    exactRow.hidden = p.whole.length === 0;
    main.replaceChildren(
      ...[
        h('p', { class: 'muted' }, t('backup.madeAt', { time: formatLocal(p.madeAt) })),
        ...p.has.map((part) => partRow(p, part)),
        p.sendsTo !== undefined && h('p', { class: 'backup-warn' }, t('backup.sendsTo', { hosts: p.sendsTo.join(', ') })),
        p.webhooksLeftOut > 0 && h('p', { class: 'backup-warn' }, t('backup.hooks', { n: p.webhooksLeftOut })),
      ].filter((x) => x !== false),
    );
    const changes = p.entries.some((e) => e.do !== 'refuse');
    say(changes ? t('backup.keeps') : t('backup.nothing'));
    go.disabled = !changes;
    const removes = p.entries.some((e) => e.do === 'remove');
    go.classList.toggle('danger', removes);
    go.classList.toggle('primary', !removes);
  };

  const look = async (): Promise<void> => {
    if (!src) return;
    const mine = ++ask;
    go.disabled = true;
    say(t('backup.looking'));
    try {
      const p = await check(src, options());
      if (mine !== ask) return;
      if (p.layout && !newId && workspace.list().some((l) => l.id === p.layout)) {
        // Of a layout alone: beside the one it was, unless that is wanted otherwise.
        newId = `l-${Date.now().toString(36)}`;
        overName.textContent = t('backup.layout.over', { name: workspace.nameOf(p.layout) });
        name.value = free(p.entries.find((e) => e.kind === 'layout')?.name || workspace.nameOf(p.layout));
        where.hidden = false;
        return void look();
      }
      draw(p);
    } catch (err) {
      if (mine === ask) problem(err);
    }
  };

  const go = button(
    t('backup.do'),
    async () => {
      if (!src || !plan) return;
      go.disabled = true;
      body.inert = true;
      say(t('backup.doing'));
      try {
        const only = plan.layout ? (newId && beside.checked ? name.value.trim() : (plan.entries.find((e) => e.kind === 'layout')?.name ?? '')) : undefined;
        const done = await restore(src, options(), plan.digest);
        loadAnew({ layout: only, failed: done.failed.length, error: done.failed[0]?.why ?? '' });
        return;
      } catch (err) {
        body.inert = false;
        const now = err instanceof ApiError && err.status === 409 ? (err.body as { plan?: Plan }).plan : undefined;
        if (!now) return problem(err);
        draw(now);
        say(t('backup.changed'), true);
      }
    },
    'primary',
  );
  go.disabled = true;

  const body = h('div', { class: 'dialog-body backup' }, main, where, exactRow, status);
  body.addEventListener('change', (ev) => {
    const box = ev.target as HTMLInputElement;
    if (box.dataset.part && plan) parts = plan.has.filter((p) => main.querySelector<HTMLInputElement>(`[data-part="${p}"]`)?.checked);
    name.disabled = !beside.checked;
    void look();
  });
  const dlg = openDialog({
    title: 'kept' in from ? t('backup.look.kept', { time: formatLocal(from.kept.madeAt) }) : t('backup.look', { file: from.file.name }),
    className: 'dialog-small backup-dialog',
    body,
    footer: [button(t('common.cancel'), () => dlg.close()), go],
    onClose: () => work.abort(),
  });

  try {
    await settle();
    if ('file' in from) {
      say(t('backup.sending', { n: 0 }));
      src = await upload(from.file, (share) => say(t('backup.sending', { n: Math.round(share * 100) })), work.signal);
    }
    await look();
  } catch (err) {
    problem(err);
  }
}

/** A name no other layout has. */
function free(wanted: string): string {
  const names = new Set(workspace.list().map((l) => l.name));
  if (!names.has(wanted)) return wanted;
  const copy = t('layout.copyName', { name: wanted });
  if (!names.has(copy)) return copy;
  for (let n = 2; ; n++) if (!names.has(`${copy} ${n}`)) return `${copy} ${n}`;
}
