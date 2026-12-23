import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { h } from '../../ui/dom';
import { hasChart } from './coins';
import { cellText, isSigned, numberText, rowCode, sectorName } from './format';
import { rowLogo } from './logo';
import { colName, mt } from './market';
import { industryName } from './industries';
import { askLine, drawLine } from './line';
import type { NumberId } from './model';
import type { Box } from './treemap';
import type { StockRow } from './types';

const FACTS: readonly NumberId[] = ['price', 'pct', 'cap', 'turnover', 'relVolume', 'pe', 'fromHigh', 'pct7d', 'pct30d', 'fromTop'];

const W = 194;
const H = 40;

/** What a tile is, beside it. After a tap it has a button for the chart. */
export function createCard(host: HTMLElement): { show(r: StockRow, at: Box, pinned: boolean, more?: readonly NumberId[]): void; hide(): void; destroy(): void } {
  const el = h('div', { class: 'heat-card', hidden: true });
  host.append(el);
  let line: HTMLElement | null = null;
  // While the pointer passes over the tiles nothing is asked for.
  const rests = debounce((symbol: string, into: HTMLElement) => {
    void askLine(symbol).then((closes) => {
      if (into !== line) return;
      if (closes) into.replaceChildren(drawLine(closes, W, H), h('div', { class: 'heat-card-kind' }, t('heat.line')));
      else into.remove();
    });
  }, 400);
  return {
    show(r, at, pinned, more = []) {
      line = hasChart(r.symbol) ? h('div', { class: 'heat-card-line' }) : null;
      el.classList.toggle('pinned', pinned);
      el.replaceChildren(
        h('div', { class: 'heat-card-head' }, rowLogo(r), h('span', { class: 'heat-card-code' }, rowCode(r))),
        h('div', { class: 'heat-card-name' }, r.name),
        h('div', { class: 'heat-card-kind' }, [sectorName(r.sector), industryName(r.industry)].filter(Boolean).join(' · ')),
        h(
          'dl',
          null,
          [...new Set([...FACTS, ...more])].filter((id) => r[id] !== undefined || (id === 'cap' && r.capFrom === 'unsure')).map((id) => [
            h('dt', null, colName(id)),
            h('dd', { class: isSigned(id) && r[id] ? ((r[id] ?? 0) > 0 ? 'up' : 'down') : '' }, id === 'pe' ? cellText(id, r) : numberText(id, r[id])),
          ]),
        ),
        ...(line ? [line] : []),
        ...(r.capFrom === 'unsure' ? [h('div', { class: 'heat-card-kind' }, mt('mkt.cap.unsure'))] : []),
      );
      if (pinned && hasChart(r.symbol)) el.append(h('button', { type: 'button', class: 'btn primary', on: { click: () => commands.run('markets.chart', { symbol: r.symbol }) } }, t('mkt.openChart')));
      el.hidden = false;
      if (line) rests(r.symbol, line);
      const [w, tall] = [el.offsetWidth, el.offsetHeight];
      const right = at.x + at.w + 8;
      const x = right + w <= host.clientWidth ? right : at.x - w - 8 >= 0 ? at.x - w - 8 : (host.clientWidth - w) / 2;
      // Beside the tile, or below or above one as wide as the page
      const beside = x >= right || x + w <= at.x;
      const y = beside ? at.y : at.y + at.h + 8 + tall <= host.clientHeight ? at.y + at.h + 8 : at.y - tall - 8;
      el.style.left = `${x}px`;
      el.style.top = `${Math.max(4, Math.min(y, host.clientHeight - tall - 4))}px`;
    },
    hide() {
      el.hidden = true;
      line = null;
      rests.cancel();
    },
    destroy() {
      rests.cancel();
      line = null;
      el.remove();
    },
  };
}
