import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { hasChart } from './coins';
import { cellText, isSigned, numberText, rowCode, sectorName } from './format';
import { colName, mt } from './market';
import { industryName } from './industries';
import type { NumberId } from './model';
import type { Box } from './treemap';
import type { StockRow } from './types';

const FACTS: readonly NumberId[] = ['price', 'pct', 'cap', 'turnover', 'relVolume', 'pe', 'fromHigh', 'pct7d', 'pct30d', 'fromTop'];

/** What a tile is, beside it. After a tap it has a button for the chart. */
export function createCard(host: HTMLElement): { show(r: StockRow, at: Box, pinned: boolean): void; hide(): void; destroy(): void } {
  const el = h('div', { class: 'heat-card', hidden: true });
  host.append(el);
  return {
    show(r, at, pinned) {
      el.classList.toggle('pinned', pinned);
      el.replaceChildren(
        h('div', { class: 'heat-card-code' }, rowCode(r)),
        h('div', { class: 'heat-card-name' }, r.name),
        h('div', { class: 'heat-card-kind' }, [sectorName(r.sector), industryName(r.industry)].filter(Boolean).join(' · ')),
        h(
          'dl',
          null,
          FACTS.filter((id) => r[id] !== undefined || (id === 'cap' && r.capFrom === 'unsure')).map((id) => [
            h('dt', null, colName(id)),
            h('dd', { class: isSigned(id) && r[id] ? ((r[id] ?? 0) > 0 ? 'up' : 'down') : '' }, id === 'pe' ? cellText(id, r) : numberText(id, r[id])),
          ]),
        ),
        ...(r.capFrom === 'unsure' ? [h('div', { class: 'heat-card-kind' }, mt('mkt.cap.unsure'))] : []),
      );
      if (pinned && hasChart(r.symbol)) el.append(h('button', { type: 'button', class: 'btn primary', on: { click: () => commands.run('markets.chart', { symbol: r.symbol }) } }, t('mkt.openChart')));
      el.hidden = false;
      const [w, tall] = [el.offsetWidth, el.offsetHeight];
      const right = at.x + at.w + 8;
      const x = right + w <= host.clientWidth ? right : at.x - w - 8 >= 0 ? at.x - w - 8 : (host.clientWidth - w) / 2;
      // Beside the tile, or below or above one as wide as the page
      const beside = x >= right || x + w <= at.x;
      const y = beside ? at.y : at.y + at.h + 8 + tall <= host.clientHeight ? at.y + at.h + 8 : at.y - tall - 8;
      el.style.left = `${x}px`;
      el.style.top = `${Math.max(4, Math.min(y, host.clientHeight - tall - 4))}px`;
    },
    hide: () => void (el.hidden = true),
    destroy: () => el.remove(),
  };
}
