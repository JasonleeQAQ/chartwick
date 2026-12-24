import type { ChartController } from '../chart/controller';
import type { IndicatorInstance, IndicatorScale } from '../chart/state';
import { pinChoices, pinValue, readPin } from '../chart/axes/menu';
import { deepEqual } from '../core/equal';
import { t } from '../core/i18n';
import { intervalSeconds } from '../core/time';
import { INTERVAL_GROUPS } from '../core/time-input';
import type { SettingsTab } from '../ui/dialog';
import type { OptionSpec, Values } from '../ui/options';
import { toast } from '../ui/toast';
import { defaultsOf, dropDefaults, hasDefaults, saveDefaults } from './defaults';
import './indicators.css';
import { changedInputs, changedSources, inputOption, plotChoices, plotValue } from './inputs-tab';
import { lowerNote } from './lower';
import type { IndicatorManager } from './manager';
import { declaredScale } from './manager-parts';
import { nativeForm, type IndicatorForm } from './native/settings';
import { isNative } from './native/registry';
import { optionName } from './option-names';
import { pickOnChart } from './pick';
import './settings-messages';
import { readSpans, spanSpecs, spanValues } from './spans-form';
import { readStyles, styleSpecs, styleValues } from './style-tab';

const lookSpecs = (c: ChartController, pane: string, now: string | undefined): OptionSpec[] => [
  { key: 'visible', label: 'ind.visible', kind: 'bool', group: 'ind.group.display' },
  {
    key: 'layer',
    label: 'ind.order',
    kind: 'select',
    choices: [
      { value: 1, label: 'ind.layer.above' },
      { value: -1, label: 'ind.layer.below' },
    ],
  },
  {
    key: 'scale',
    label: 'ind.pinScale',
    kind: 'select',
    choices: [
      { value: 'pane', label: 'ind.pin.pane' },
      { value: 'second', label: `scale.second.${c.scales.secondSide()}` },
      ...pinChoices(c, pane, now),
      { value: 'none', label: 'ind.pin.none' },
    ],
  },
];

const calcSpecs = (c: ChartController, scriptTf: string | undefined): OptionSpec[] => [
  {
    key: 'calcTf',
    label: 'ind.calcTf',
    kind: 'select',
    group: 'ind.group.calc',
    tooltip: 'ind.calcTf.tip',
    choices: [
      ...(scriptTf ? [{ value: '', label: `${t('ind.byScript')} (${scriptTf})` }] : []),
      { value: scriptTf ? 'chart' : '', label: 'ind.chartInterval' },
      ...INTERVAL_GROUPS.flatMap((g) => g.items)
        .filter((tf) => intervalSeconds(tf) > intervalSeconds(c.tf))
        .map((tf) => ({ value: tf, label: tf })),
    ],
  },
  { key: 'waitClose', label: 'ind.waitClose', kind: 'bool', tooltip: 'ind.waitClose.tip', disabled: (v) => !v.calcTf && !scriptTf },
];

/**
 * What the settings of an indicator consist of as it is now, for the dialog and for the panel.
 * `aside` takes away what covers the chart while a point is picked on it.
 */
export function indicatorForm(c: ChartController, m: IndicatorManager, key: string, aside?: (away: boolean) => void): IndicatorForm | null {
  const inst = m.get(key);
  if (!inst) return null;
  if (isNative(inst.id)) return nativeForm(inst);
  const { specs } = m.inputValues(key);
  const raw = m.raw(key);
  const strategy = raw?.isStrategy ?? false;
  const declared = declaredScale(m.paneOf(key), raw, c.scales.side());

  /** Everything the form shows, for an indicator with these settings */
  const valuesOf = (i: IndicatorInstance): Values => ({
    ...Object.fromEntries(
      specs.map((s, n) => {
        const from = i.sources?.[s.id];
        return [`i${n}`, from ? plotValue(from) : (i.inputs?.[s.id] ?? i.inputs?.[s.title] ?? s.default)];
      }),
    ),
    calcTf: i.calcTf ?? '',
    waitClose: i.waitClose ?? raw?.waitClose ?? false,
    ...(raw ? styleValues(raw, i.styles) : {}),
    spans: spanValues(i),
    visible: i.visible,
    layer: i.layer ?? 1,
    scale: pinValue(i.scale ?? declared, i.axis),
  });
  const start = valuesOf(inst);
  const build = (v: Values): IndicatorInstance => {
    const { scale, axis } = readPin<IndicatorScale>(v.scale);
    const spansSame = deepEqual(v.spans, start.spans);
    const next: IndicatorInstance = {
      ...inst,
      visible: v.visible !== false,
      inputs: specs.length > 0 ? changedInputs(specs, v) : inst.inputs,
      sources: specs.length > 0 ? changedSources(specs, v) : inst.sources,
      calcTf: (v.calcTf as string) || undefined,
      waitClose: v.waitClose === start.waitClose ? inst.waitClose : Boolean(v.waitClose),
      styles: raw ? readStyles(raw, v, inst.styles) : inst.styles,
      intervals: spansSame ? inst.intervals : undefined,
      spans: spansSame ? inst.spans : readSpans(v.spans as Values),
      layer: v.layer === -1 ? -1 : undefined,
      scale: scale === declared && !axis ? undefined : scale,
      axis: axis || undefined,
    };
    return Object.fromEntries(Object.entries(next).filter(([, x]) => x !== undefined)) as unknown as IndicatorInstance;
  };
  const bare: IndicatorInstance = { key, id: inst.id, visible: true };

  const pick = async (what: 'time' | 'price', label: string): Promise<number | null> => {
    aside?.(true);
    const at = await pickOnChart(c, t(what === 'time' ? 'ind.pick.time' : 'ind.pick.price', { name: label }));
    aside?.(false);
    return at && at[what];
  };
  const help = {
    plots: plotChoices(c, m, key),
    empty: raw?.lower && 'ind.lower.auto',
    name: (v: string): string => optionName(m.get(key)?.id, v),
    inactive: (id: string): boolean => m.raw(key)?.inputs.find((x) => x.id === id)?.inactive ?? false,
    pick,
  };
  const inputs = specs.flatMap((s, i) => (s.quiet && s.kind === 'string' && !s.title ? [] : [inputOption(s, i, help, specs[i - 1])]));
  const tabs: SettingsTab[] = [
    { id: 'inputs', title: 'ind.inputs', specs: [...inputs, ...(strategy ? [] : calcSpecs(c, raw?.scriptTf))] },
    { id: 'style', title: 'ind.style', specs: [...(raw ? styleSpecs(raw) : []), ...lookSpecs(c, m.paneOf(key), inst.axis)] },
    { id: 'visibility', title: 'ind.visibility', specs: spanSpecs() },
  ];
  return {
    className: 'ind-settings',
    tabs: tabs.filter((x) => x.specs.length > 0),
    wait: 300,
    build,
    note: () => lowerNote(c, m.raw(key)),
    values: start,
    defaults: valuesOf(bare),
    defaultsMenu: (d) => [
      { label: 'ind.def.reset', id: 'reset', icon: 'refresh', run: () => d.set(valuesOf({ ...bare, ...defaultsOf(inst.id) })) },
      ...(hasDefaults(inst.id) ? [{ label: 'ind.def.script', id: 'script', run: () => d.set(valuesOf(bare)) }] : []),
      'separator',
      {
        label: 'ind.def.save',
        id: 'save',
        icon: 'save',
        disabled: !inst.id,
        run: () => {
          saveDefaults(inst.id, build(d.values()));
          toast({ title: t('ind.def.saved', { name: m.title(key) }), timeout: 2500 });
        },
      },
      ...(hasDefaults(inst.id) ? [{ label: 'ind.def.drop', id: 'drop', icon: 'trash', run: () => dropDefaults(inst.id) }] : []),
    ],
  };
}
