import type { ChartController } from '../chart/controller';
import type { IndicatorInstance, IndicatorScale } from '../chart/state';
import { deepEqual } from '../core/equal';
import { t } from '../core/i18n';
import { debounce } from '../core/scheduler';
import { INTERVAL_GROUPS, intervalSeconds } from '../core/time';
import { settingsDialog, type SettingsTab } from '../ui/dialog';
import { isTouch } from '../ui/dom';
import type { OptionSpec, Values } from '../ui/options';
import { toast } from '../ui/toast';
import { defaultsOf, dropDefaults, hasDefaults, saveDefaults } from './defaults';
import { changedInputs, changedSources, inputOption, plotChoices, plotValue } from './inputs-tab';
import './indicators.css';
import { lowerNote } from './lower';
import { indicatorsOf } from './manager';
import { declaredScale } from './manager-parts';
import { isNative } from './native/registry';
import { pinChoices, pinValue, readPin } from '../chart/axes/menu';
import { optionName } from './option-names';
import { openNativeSettings } from './native/settings';
import { pickOnChart } from './pick';
import { readSpans, spanSpecs, spanValues } from './spans';
import { readStyles, styleSpecs, styleValues } from './style-tab';
import { isPoint } from './sources';
import './settings-messages';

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

export function openIndicatorSettings(c: ChartController, key: string, tab?: string): void {
  const m = indicatorsOf(c);
  const inst = m?.get(key);
  if (!m || !inst) return;
  if (isNative(inst.id)) return openNativeSettings(c, m, inst);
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
  const put = (i: IndicatorInstance): void => m.apply(m.list().map((x) => (x.key === key ? i : x)));
  const preview = debounce((v: Values) => put(build(v)), 300);
  const bare: IndicatorInstance = { key, id: inst.id, visible: true };

  let el: HTMLElement | null = null;
  const pick = async (what: 'time' | 'price', label: string): Promise<number | null> => {
    const backdrop = el?.parentElement;
    if (backdrop) backdrop.hidden = true;
    const at = await pickOnChart(c, t(what === 'time' ? 'ind.pick.time' : 'ind.pick.price', { name: label }));
    if (backdrop) backdrop.hidden = false;
    el?.focus({ preventScroll: true });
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
  settingsDialog({
    title: m.title(key),
    className: 'ind-settings',
    tabs: tabs.filter((x) => x.specs.length > 0),
    tab,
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
    ready: (d) => {
      el = d.el;
      // The length is what is changed most: it can be typed at once.
      if (!isTouch() && document.activeElement === el) {
        const first = el.querySelector<HTMLInputElement>('.settings-pane input[type=number]');
        first?.focus({ preventScroll: true });
        first?.select();
      }
      return m.events.on('changed', d.refresh);
    },
    onChange: (v) => {
      if (v !== start) return preview(v);
      preview.cancel();
      put(inst);
    },
    onOk: (v) => {
      preview.cancel();
      // The preview is no step of its own: back to the start, then all at once.
      put(inst);
      m.edit(`${t('ind.settings')}: ${m.title(key)}`, (l) => l.map((x) => (x.key === key ? build(v) : x)));
    },
  });
}

/** Asks for the inputs a script wants to be asked for, by clicks on the chart where they are times and prices; `points`: for all of these again. */
export async function askInputs(c: ChartController, key: string, points = false): Promise<void> {
  const m = indicatorsOf(c);
  const want = m?.raw(key)?.inputs.filter((s) => (points ? isPoint(s) : s.confirm)) ?? [];
  if (!m || want.length === 0) return;
  const got: Record<string, unknown> = {};
  for (let i = 0; i < want.length; i++) {
    const s = want[i];
    if (s.type !== 'time' && s.type !== 'price') continue;
    if (s.id in got) continue;
    const at = await pickOnChart(c, t(s.type === 'time' ? 'ind.pick.time' : 'ind.pick.price', { name: s.title }));
    if (!at) break;
    const read = (x: typeof s): unknown => (x.type === 'time' ? at.time * 1000 : at.price);
    got[s.id] = read(s);
    // A time and a price of one line are one point.
    const pair = want.find((x) => s.inline && x.inline === s.inline && x.type !== s.type && (x.type === 'time' || x.type === 'price'));
    if (pair) got[pair.id] = read(pair);
  }
  if (Object.keys(got).length > 0) m.setInputs(key, { ...m.get(key)?.inputs, ...got });
  if (want.some((s) => s.type !== 'time' && s.type !== 'price')) openIndicatorSettings(c, key, 'inputs');
}
