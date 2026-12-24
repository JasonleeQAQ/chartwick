import { getLang, t } from '../../core/i18n';
import { h } from '../../ui/dom';
import type { MarketFacts, Profile } from './api';
import { line, type Block, type Ctx, type Item } from './block';
import { outside } from './news';

/** Longer texts, about four lines, are cut until they are asked for. */
const LONG = { zh: 110, en: 230 };

/** The industry in the language of the interface, or in the other one. The table of stocks has finer English names than the SEC. */
export const industryOf = (p: Profile | null | undefined, m: MarketFacts | null | undefined): string => {
  const english = m?.industry || p?.industry;
  return (getLang() === 'zh' ? p?.industryZh || english : english || p?.industryZh) ?? '';
};

const webLine = (c: Ctx, label: string, url: string): HTMLElement => {
  const text = url.replace(/^https?:\/\/(www\.)?/, '');
  const item = (): Item => ({ label, value: text, url });
  return c.item(h('div', { class: 'dt-line' }, h('span', null, label), h('b', null, outside(url, 'dt-link', text))), item);
};

/** Who wrote the text. Wikipedia's license asks for its name and a link. */
const textBy = (by: string | undefined, url: string | undefined): HTMLElement | false =>
  by !== undefined && h('div', { class: 'dt-note' }, t('det.about.from'), ' ', url ? outside(url, 'dt-link', by) : by, url !== undefined && by === 'Wikipedia' && ', CC BY-SA 4.0');

/** "1980-12-12 · NASDAQ · $22.00" */
export const listedText = (x: Profile['listing']): string => (x ? [x.date, x.exchange, x.price && `$${x.price.toFixed(2)}`].filter(Boolean).join(' · ') : '');

export function profileBlock(redraw: () => void): Block {
  let open = '';
  return {
    id: 'profile',
    draw(c) {
      if (!c.symbol.startsWith('US:')) return null;
      const got = c.get('profile');
      if (got === undefined) return 'wait';
      if (got === null) return 'failed';
      const p = got.data;
      if (!p) return null;
      const zh = getLang() === 'zh';
      const chinese = zh && Boolean(p.aboutZh);
      const about = (chinese ? p.aboutZh : p.about) ?? '';
      const long = about.length > LONG[chinese ? 'zh' : 'en'];
      const all = c.large || open === c.symbol || !long;
      const text = (label: string, value: string | undefined): HTMLElement | null => (value ? line(c, { label: t(label), value }) : null);
      return {
        body: [
          about !== '' && c.item(h('p', { class: `dt-about${all ? '' : ' cut'}` }, about), () => ({ label: t('det.about'), value: about })),
          long && !c.large &&
            h('button', { type: 'button', class: 'btn sm dt-more', data: { act: 'about' }, on: { click: () => { open = all ? '' : c.symbol; redraw(); } } }, t(all ? 'det.about.less' : 'det.about.more')),
          about !== '' && textBy(chinese ? p.aboutZhBy : 'Wikipedia', chinese ? p.aboutZhUrl : p.aboutUrl),
          h(
            'div',
            { class: 'dt-lines dt-who' },
            text('det.name', (zh && p.nameZh) || p.name),
            text('det.industry', industryOf(p, c.get('market'))),
            p.website ? webLine(c, t('det.website'), p.website) : null,
            text('det.employees', p.employees ? p.employees.toLocaleString('en-US') : ''),
            text('det.founded', p.founded),
            text('det.listed', listedText(p.listing)),
            text('det.address', p.address),
            text('det.chair', p.chair),
            text('det.isin', p.isin),
          ),
        ],
        source: p.sources.join(', '),
        date: new Date(got.asOf * 1000).toISOString().slice(0, 10),
      };
    },
  };
}
