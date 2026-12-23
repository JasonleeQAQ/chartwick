import '../../chart/profile/messages';
import { formatPrice } from '../../core/format';
import { t } from '../../core/i18n';
import { getAlertLevels } from '../../net/api';
import type { Adj, AlertLevels, AlertOperand } from '../../net/types';
import { levelInputs, levelOperand, partNames, profileKey, withLevel, type LevelKind } from './level-text';

const VOLUME: LevelKind[] = ['poc', 'vah', 'val'];
const TPO: LevelKind[] = [...VOLUME, 'single', 'poorHigh', 'poorLow'];
export const kindsOf = (o: AlertOperand): LevelKind[] => (levelInputs(o).of === 'tpo' ? TPO : VOLUME);

/** 'Market profile (day), London' */
export function profileName(o: AlertOperand): string {
  const i = levelInputs(o);
  const period = `${(i.every ?? 1) > 1 ? `${i.every} × ` : ''}${t(`profile.period.${i.period}`)}`;
  return [t(`alert.level.of.${i.of}`, { period }), partNames(o)].filter(Boolean).join(', ');
}

/** What can be chosen without a profile on the chart. The server knows the symbol's zone and tick. */
export const PRESETS: AlertOperand[] = [
  { of: 'volume', period: 'day', tf: '5m', rows: 24 },
  { of: 'volume', period: 'week', tf: '15m', rows: 24 },
  { of: 'tpo', period: 'day', tf: '30m', block: 30 },
  { of: 'tpo', period: 'week', tf: '30m', block: 30 },
].map((s) => levelOperand({ back: 0, valueArea: 70, ...s }, 'poc'));

/** Where a level is now, in words; '' while that is not known, '—' when there is none. */
export function valueText(now: AlertLevels | null, kind: LevelKind, price: (v: number) => string = formatPrice): string {
  if (!now) return '';
  if (kind === 'single') return now.singles.length > 0 ? now.singles.slice(-3).map(([a, b]) => `${price(a)}–${price(b)}`).join(', ') : '—';
  const v = now[kind];
  return v === null ? '—' : price(v);
}

/** Asks the server where the levels of a profile are: each once while a dialog is open. */
export class LevelBook {
  private readonly known = new Map<string, AlertLevels | null>();
  private closed = false;

  constructor(private readonly changed: () => void) {}

  close(): void {
    this.closed = true;
  }

  get(o: AlertOperand, of: { symbol: string; session: string; adj: Adj | '' }): AlertLevels | null {
    const key = `${of.symbol}|${of.session}|${of.adj}|${levelInputs(o).back ?? 0}|${profileKey(o)}`;
    const now = this.known.get(key);
    if (now !== undefined || !of.symbol) return now ?? null;
    this.known.set(key, null);
    getAlertLevels({ ...of, inputs: withLevel(o, { level: 'poc' }).inputs ?? {} }).then(
      (r) => {
        this.known.set(key, r);
        if (!this.closed) this.changed();
      },
      () => undefined, // The alert itself says what is wrong.
    );
    return null;
  }
}
