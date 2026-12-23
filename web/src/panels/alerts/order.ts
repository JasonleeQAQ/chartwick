import type { AlertItem } from '../../net/types';
import { alertName, alertSummary, targetName } from './format';
import type { AlertView } from './prefs';

const RANK = { error: 0, active: 1, triggered: 2, paused: 3, expired: 4 } as const;

const KEYS: Record<AlertView['sort'], (a: AlertItem) => string | number> = {
  symbol: (a) => targetName(a).toLowerCase(),
  name: (a) => alertName(a).toLowerCase(),
  message: (a) => (a.message || alertSummary(a)).toLowerCase(),
  created: (a) => a.createdAt,
  fired: (a) => a.lastTriggeredAt ?? 0,
  status: (a) => RANK[a.status],
};

/** The alerts the panel lists, filtered and in order. */
export function arrange(list: readonly AlertItem[], v: AlertView, query: string, symbol: string | undefined): AlertItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const key = KEYS[v.sort] ?? KEYS.created;
  const dir = v.desc ? -1 : 1;
  return list
    .filter((a) => {
      if (v.onlySymbol && symbol && a.symbol !== symbol) return false;
      if ((v.status && a.status !== v.status) || (v.type && a.type !== v.type)) return false;
      const hay = `${a.symbol} ${targetName(a)} ${a.name} ${alertSummary(a)} ${a.message} ${a.tf ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .map((a) => ({ a, k: key(a) }))
    .sort((x, y) => {
      const c = typeof x.k === 'string' ? x.k.localeCompare(String(y.k)) : x.k - Number(y.k);
      // Equal ones stay with the newest first, whichever way the list is turned.
      return c * dir || y.a.createdAt - x.a.createdAt || x.a.id.localeCompare(y.a.id);
    })
    .map((x) => x.a);
}
