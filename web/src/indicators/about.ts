import { t } from '../core/i18n';
import { said } from '../core/said';
import { commands } from '../core/commands';
import type { ChartController } from '../chart/controller';
import { button, openDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import { catalog } from './catalog';
import { describe, titleOf } from './catalog-groups';
import './indicators.css';
import { inputValues } from './input-values';
import { lowerNote } from './lower';
import { indicatorsOf } from './manager';

/** What an indicator is, how it is computed and which inputs it has. */
export async function openAbout(c: ChartController, key: string): Promise<void> {
  const m = indicatorsOf(c);
  const inst = m?.get(key);
  if (!m || !inst) return;
  await catalog.load().catch(() => undefined);
  const info = catalog.get(inst.id);
  const banks = m.raw(key)?.banks;
  const words = banks ? (await import('../features/economy/words')).wordsOf(banks) : [];
  const { specs, values } = inputValues(m, key);
  const line = (label: string, text: string | undefined): HTMLElement | null =>
    text ? h('div', { class: 'about-line' }, h('div', { class: 'muted' }, t(label)), h('div', null, text)) : null;
  const dlg = openDialog({
    title: info ? titleOf(info) : m.title(key),
    className: 'dialog-small about-dialog',
    body: h(
      'div',
      { class: 'dialog-body' },
      info && describe(info) ? h('p', null, describe(info)) : null,
      line('ind.about.kind', info && t(`ind.kind.${info.kind}`)),
      line('ind.about.formula', info?.formula),
      line('ind.lower', lowerNote(c, m.raw(key))),
      line('ind.about.ref', info?.ref),
      line('ind.inputs', specs.filter((s) => !s.quiet).map((s) => `${s.title || s.id}: ${String(values[s.id])}`).join(' · ')),
      line('ind.about.error', info?.error && said(info.error, info.errorZh)),
      ...words,
    ),
    footer: [
      h('span', { class: 'spacer' }),
      button(t('ind.source'), () => {
        dlg.close();
        commands.run('indicator.source', { chart: c, ids: [key] });
      }),
    ],
  });
}
