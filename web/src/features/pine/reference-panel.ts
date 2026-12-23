import { t } from '../../core/i18n';
import type { ReferenceItem } from '../../net/types';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { about, reference, searchReference, signature } from './reference';

const MOST = 200;

/** The handbook beside the text: everything the engine knows, in our own words, with a search. */
export class ReferencePanel {
  readonly el: HTMLElement;
  private readonly input;
  private readonly list = h('div', { class: 'pine-ref-list', role: 'list' });
  private shown = '';

  constructor(
    private readonly insert: (text: string) => void,
    onClose: () => void,
  ) {
    this.input = h('input', { type: 'search', class: 'field text', placeholder: t('pine.ref.search'), 'aria-label': t('pine.ref.search') });
    this.input.addEventListener('input', () => this.draw());
    this.el = h(
      'aside',
      { class: 'pine-ref', hidden: true, 'aria-label': t('pine.ref') },
      h('div', { class: 'pine-ref-head' }, this.input, h('button', { type: 'button', class: 'icon-btn sm', tip: t('common.close'), on: { click: onClose } }, icon('x'))),
      this.list,
    );
  }

  open(word?: string | null): void {
    this.el.hidden = false;
    if (word !== undefined && word !== null) {
      this.input.value = reference.find(word)?.name ?? word;
      this.shown = this.input.value;
    }
    this.list.replaceChildren(h('div', { class: 'empty' }, t('common.loading')));
    reference.load().then(
      () => this.draw(),
      (err: Error) => this.list.replaceChildren(h('div', { class: 'empty' }, t('common.failed', { error: err.message }))),
    );
    if (!word) this.input.focus();
  }

  close(): void {
    this.el.hidden = true;
  }

  private draw(): void {
    const found = searchReference(reference.items(), this.input.value);
    if (found.length === 0) return this.list.replaceChildren(h('div', { class: 'empty' }, t('common.noMatches')));
    this.list.replaceChildren(...found.slice(0, MOST).map((i) => this.entry(i, i.name === this.shown || found.length === 1)));
    if (found.length > MOST) this.list.append(h('div', { class: 'empty' }, t('pine.ref.more', { n: found.length - MOST })));
    this.list.scrollTop = 0;
  }

  private entry(i: ReferenceItem, open: boolean): HTMLElement {
    const el = h('details', { class: 'pine-ref-item', open }, h('summary', null, h('code', null, i.name), h('span', { class: 'kind' }, t(`pine.kind.${i.kind}`))));
    const fill = (): void => {
      if (el.childElementCount > 1) return;
      const params = (i.params ?? []).map((p) => ({ name: p.replace(/…$/, ''), text: reference.param(p) }));
      el.append(
        h(
          'div',
          { class: 'pine-ref-body' },
          h('p', null, about(i)),
          h('code', { class: 'sig' }, signature(i) + (i.type && i.type !== 'void' ? ` → ${i.type}` : '')),
          params.length > 0 ? h('dl', null, params.flatMap((p) => [h('dt', null, p.name), h('dd', null, p.text)])) : null,
          i.method ? h('p', { class: 'muted' }, t('pine.ref.method', { type: i.method })) : null,
          i.also?.length ? h('p', { class: 'muted' }, t('pine.ref.also', { names: i.also.join(', ') })) : null,
          h('button', { type: 'button', class: 'btn sm', on: { click: () => this.insert(i.kind === 'function' ? `${i.name}()` : i.name) } }, t('pine.ref.insert')),
        ),
      );
    };
    el.addEventListener('toggle', () => el.open && fill());
    if (open) fill();
    return el;
  }
}
