import type { ChartController } from '../../chart/controller';
import { t } from '../../core/i18n';
import { indicatorsOf } from '../../indicators/manager';
import { runIndicator } from '../../net/api';
import type { AlertOperand, IndicatorRunResult } from '../../net/types';
import { isOf, sourceKey, type ScriptFacts } from './draft';

export function factsOf(r: IndicatorRunResult): ScriptFacts {
  const seen = r.plots.filter((p) => !p.hidden);
  const plots = (seen.length > 0 ? seen : r.plots).map((p) => ({ index: p.index, title: p.title || t('alert.plot', { n: p.index + 1 }) }));
  const last: ScriptFacts['last'] = {};
  for (const p of r.plots) {
    let i = p.values.length - 1;
    while (i >= 0 && p.values[i] === null) i--;
    last[p.index] = p.values[i] ?? undefined;
  }
  return {
    title: r.short || r.title,
    plots,
    conditions: r.alertConditions ?? [],
    alertCalls: r.hasAlertCalls ?? false,
    strategy: (r as { strategy?: unknown }).strategy !== undefined,
    inputs: r.inputs,
    last,
  };
}

export type FactsState = ScriptFacts | { error: string } | 'loading';

/** What the scripts named in a dialog offer; each is run once per symbol and interval. */
export class FactsBook {
  private readonly known = new Map<string, FactsState>();
  private closed = false;

  constructor(
    private readonly c: ChartController | null,
    private readonly changed: () => void,
  ) {}

  close(): void {
    this.closed = true;
  }

  get(o: AlertOperand, symbol: string, tf: string): FactsState {
    const key = `${symbol}|${tf}|${sourceKey(o)}`;
    const now = this.known.get(key);
    if (now) return now;
    if (!symbol || !o.indicatorId) return { error: t('alert.err.symbol') };
    const m = indicatorsOf(this.c);
    const own =
      symbol === this.c?.symbol && tf === this.c.tf
        ? m?.list().find((i) => isOf(o, i))
        : undefined;
    const result = own && m?.result(own.key);
    if (result) {
      const facts = factsOf(result);
      this.known.set(key, facts);
      return facts;
    }
    this.known.set(key, 'loading');
    const done = (s: FactsState): void => {
      this.known.set(key, s);
      if (!this.closed) this.changed();
    };
    runIndicator({ symbol, tf, id: o.indicatorId, inputs: o.inputs, strategy: o.strategy, limit: 200 }).then(
      (r) => done(factsOf(r)),
      (err: Error) => done({ error: err.message }),
    );
    return 'loading';
  }
}

export const isFacts = (s: FactsState): s is ScriptFacts => typeof s === 'object' && 'plots' in s;
