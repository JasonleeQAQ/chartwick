import type { ChartController } from '../../chart/controller';
import { t } from '../../core/i18n';
import { catalog } from '../../indicators/catalog';
import { groupIndicators } from '../../indicators/catalog-groups';
import { indicatorsOf } from '../../indicators/manager';
import { isNative } from '../../indicators/native/registry';
import type { AlertOperand, IndicatorInfo } from '../../net/types';
import { companySources } from './company';
import { isPlain, scriptOf, sourceKey } from './draft';
import { eventSourcesOf } from './event';
import { drawingName, indicatorName } from './format';
import { isLevel } from './level-text';
import { PRESETS, profileName } from './profile-level';

export interface Source {
  key: string;
  label: string;
  /** The operand, its plot left open */
  make(): AlertOperand;
}

export interface SourceGroup {
  label: string;
  items: Source[];
}

const script = (label: string, of: Pick<AlertOperand, 'indicatorId' | 'inputs' | 'strategy'>): Source => {
  const o: AlertOperand = { type: 'plot', ...scriptOf(of) };
  return { key: sourceKey(o), label, make: () => ({ ...o }) };
};

/** An operand that is in use already, whether or not the lists still know it. */
const present = (o: AlertOperand): Source =>
  o.type === 'drawing'
    ? { key: sourceKey(o), label: drawingName({ ...o, drawing: o.drawing && { ...o.drawing, level: undefined, edge: undefined } }), make: () => o }
    : script(o.inputs || o.strategy ? t('alert.src.own', { name: indicatorName(o.indicatorId) }) : indicatorName(o.indicatorId), o);

/** Everything one side of a condition can be, in groups; `used` are the operands to keep in the list. */
export function sourceGroups(c: ChartController | null, used: readonly AlertOperand[], infos: readonly IndicatorInfo[]): SourceGroup[] {
  const m = indicatorsOf(c);
  const market: Source[] = [
    { key: 'price', label: t('alert.src.price'), make: () => ({ type: 'price' }) },
    { key: 'time', label: t('alert.src.time'), make: () => ({ type: 'time' }) },
  ];
  const onChart = (m?.list() ?? []).filter((i) => i.id && catalogKnows(i.id) && isPlain(i)).map((i) => script(m?.label(i.key) ?? i.id, { indicatorId: i.id, inputs: i.inputs, strategy: i.strategy }));
  const known = new Set<string>();
  const fresh = (list: Source[]): Source[] => list.filter((s) => !known.has(s.key) && known.add(s.key));
  const groups: SourceGroup[] = [
    { label: '', items: fresh(market) },
    { label: t('alert.src.events'), items: fresh(eventSourcesOf()) },
    { label: t('alert.src.company'), items: fresh(companySources()) },
    { label: t('alert.src.onChart'), items: fresh(onChart) },
    { label: t('alert.src.levels'), items: fresh([...used.filter(isLevel), ...PRESETS].map((o) => ({ key: sourceKey(o), label: profileName(o), make: () => o }))) },
    { label: t('alert.src.inUse'), items: fresh(used.filter((o) => o.type === 'drawing' || o.indicatorId).map(present)) },
    ...groupIndicators(infos.filter((i) => !i.error), '').map(([name, list]) => ({ label: name, items: fresh(list.map((i) => script(i.name, { indicatorId: i.id }))) })),
  ];
  return groups.filter((g) => g.items.length > 0);
}

/** Neither what only the browser computes nor the unsaved script of the editor: the server judges alerts. */
const catalogKnows = (id: string): boolean => !isNative(id) && (catalog.get(id) !== undefined || /^\w+:/.test(id));
