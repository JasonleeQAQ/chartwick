import type { IndicatorInstance } from '../../chart/state';
import type { SettingsDialogOptions } from '../../ui/settings-dialog';
import type { OptionSpec, Values } from '../../ui/options';
import { changedValues, nativeDef, nativeValues } from './registry';

/** The settings of one indicator, wherever they are shown */
export interface IndicatorForm extends Pick<SettingsDialogOptions, 'className' | 'tabs' | 'values' | 'defaults' | 'note' | 'defaultsMenu'> {
  /** The indicator with these values */
  build(v: Values): IndicatorInstance;
  /** Milliseconds without a change after which it is drawn anew */
  wait: number;
}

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
export function nativeForm(inst: IndicatorInstance): IndicatorForm | null {
  const def = nativeDef(inst.id);
  if (!def) return null;
  const build = (v: Values): IndicatorInstance => {
    const { [SHOWN]: visible, [LAYER]: layer, ...options } = v;
    const { layer: _l, inputs: _i, ...rest } = inst;
    const inputs = changedValues(inst.id, options);
    return { ...rest, visible: visible !== false, ...(layer === 1 ? { layer: 1 as const } : {}), ...(inputs ? { inputs } : {}) };
  };
  const values: Values = { ...nativeValues(inst.id, inst.inputs), [SHOWN]: inst.visible, [LAYER]: inst.layer === 1 ? 1 : 0 };
  // Where it stands is not a matter of defaults.
  const kept = Object.fromEntries(['start', 'end', 'merged'].filter((k) => k in values && k in (inst.inputs ?? {})).map((k) => [k, values[k]]));
  return {
    tabs: def.tabs.map((x) => (x.id === 'style' ? { ...x, specs: [...x.specs, ...instanceSpecs] } : x)),
    values,
    defaults: { ...def.defaults, ...kept, [SHOWN]: true, [LAYER]: 0 },
    build,
    wait: 60,
  };
}
