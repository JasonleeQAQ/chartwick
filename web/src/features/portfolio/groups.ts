import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { facts } from '../../panels/watchlist/facts';
import { industryName } from '../markets/industries';
import type { Group } from './desk';
import type { Row } from './live';

/** What a holding belongs to */
export const nameOf = (group: Group) => (x: Row): string => {
  const f = facts.get(x.h.symbol);
  if (group === 'holding') return shortSymbol(x.h.symbol) + (x.h.short ? ` · ${t('pf.side.short')}` : '');
  if (group === 'currency') return x.h.currency;
  if (group === 'kind') return x.h.kind ? t(`kind.${x.h.kind}`) : t('pf.unknown');
  if (group === 'exchange') return f?.exchange || t('pf.unknown');
  return f?.industry ? industryName(f.industry) || f.industry : t(x.h.kind === 'stock' ? 'pf.industry.none' : 'pf.industry.other');
};
