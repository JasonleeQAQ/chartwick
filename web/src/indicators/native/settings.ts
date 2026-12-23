import type { ChartController } from '../../chart/controller';
import type { IndicatorInstance } from '../../chart/state';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { settingsDialog } from '../../ui/dialog';
import type { OptionSpec, Values } from '../../ui/options';
import type { IndicatorManager } from '../manager';
import { changedValues, nativeDef, nativeValues } from './registry';

/** Form keys of the instance itself, apart from the options of any definition */
const SHOWN = '@visible';
const LAYER = '@layer';

const instanceSpecs: OptionSpec[] = [
  { key: SHOWN, label: 'ind.visible', kind: 'bool' },
  {
    key: LAYER,
    label: 'ind.order',
    kind: 'select',
    choices: [
      { value: 0, label: 'ind.layer.below' },
      { value: 1, label: 'ind.layer.above' },
    ],
  },
];

/** Options of an indicator that is computed in the browser. */
export function openNativeSettings(_c: ChartController, m: IndicatorManager, inst: IndicatorInstance): void {
  const def = nativeDef(inst.id);
  if (!def) return;
  const { key } = inst;
  const build = (v: Values): IndicatorInstance => {
    const { [SHOWN]: visible, [LAYER]: layer, ...options } = v;
    const { layer: _l, inputs: _i, ...rest } = inst;
    const inputs = changedValues(inst.id, options);
    return { ...rest, visible: visible !== false, ...(layer === 1 ? { layer: 1 as const } : {}), ...(inputs ? { inputs } : {}) };
  };
  const start: Values = { ...nativeValues(inst.id, inst.inputs), [SHOWN]: inst.visible, [LAYER]: inst.layer === 1 ? 1 : 0 };
  const put = (i: IndicatorInstance): void => m.apply(m.list().map((x) => (x.key === key ? i : x)));
  const preview = debounce((v: Values) => put(build(v)), 60);
  // Where it stands is not a matter of defaults.
  const kept = Object.fromEntries(['start', 'end', 'merged'].filter((k) => k in start && k in (inst.inputs ?? {})).map((k) => [k, start[k]]));
  settingsDialog({
    title: m.title(key),
    tabs: def.tabs.map((x) => (x.id === 'style' ? { ...x, specs: [...x.specs, ...instanceSpecs] } : x)),
    values: start,
    defaults: { ...def.defaults, ...kept, [SHOWN]: true, [LAYER]: 0 },
    onChange: (v) => {
      if (v !== start) return preview(v);
      preview.cancel();
      put(inst);
    },
    onOk: (v) => {
      preview.cancel();
      put(inst);
      m.edit(`${t('ind.settings')}: ${m.title(key)}`, (l) => l.map((x) => (x.key === key ? build(v) : x)));
    },
  });
}
