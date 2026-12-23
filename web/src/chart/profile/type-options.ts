import type { OptionSpec } from '../../ui/options';
import { footprint } from '../types/footprint';
import { marketProfile, sessionProfile } from '../types/session-profile';
import { areaSpec, developingSpecs, hourSpecs, labelsSpec, levelSpecs, modeSpec, partSpecs, periodSpecs, placeSpecs, rowSpecs, tpoLevelSpecs, tpoLookSpecs, tpoSpecs, volumeLookSpecs } from './options';

/** The settings of the chart types made of profiles. They are many, and the first screen can do without them. */
const barsSpec: OptionSpec = {
  kind: 'select',
  key: 'bars',
  label: 'profile.opt.bars',
  choices: ['full', 'faint', 'none'].map((value) => ({ value, label: `profile.bars.${value}` })),
};

footprint.options = [
  {
    kind: 'select',
    key: 'mode',
    label: 'footprint.opt.mode',
    choices: ['bidask', 'delta', 'total', 'ladder'].map((value) => ({ value, label: `footprint.mode.${value}` })),
  },
  {
    kind: 'select',
    key: 'rowLayout',
    label: 'profile.opt.rowLayout',
    choices: [
      { value: 'auto', label: 'footprint.rows.auto' },
      { value: 'ticks', label: 'profile.rows.ticks' },
    ],
  },
  rowSpecs[2],
  { kind: 'bool', key: 'imbalances', label: 'footprint.opt.imbalances' },
  { kind: 'int', key: 'imbalance', label: 'footprint.opt.imbalance', min: 110, max: 2000, step: 10, when: (v) => v.imbalances === true },
  { kind: 'int', key: 'stack', label: 'footprint.opt.stack', min: 2, max: 20, when: (v) => v.imbalances === true },
  { kind: 'range', key: 'valueArea', label: 'profile.opt.valueArea', min: 5, max: 100 },
  { kind: 'bool', key: 'summary', label: 'footprint.opt.summary' },
  { ...barsSpec, group: 'profile.group.look' },
  { kind: 'color', key: 'up', label: 'footprint.bought' },
  { kind: 'color', key: 'down', label: 'footprint.sold', inline: true },
  { kind: 'color', key: 'neutral', label: 'profile.mode.total', when: (v) => v.mode === 'total' },
  { kind: 'bool', key: 'pocShow', label: 'profile.opt.poc' },
  { kind: 'color', key: 'pocColor', label: 'profile.opt.color', inline: true },
  { kind: 'bool', key: 'vaShow', label: 'profile.opt.va' },
];

sessionProfile.options = [
  ...periodSpecs,
  ...hourSpecs,
  ...rowSpecs,
  modeSpec,
  areaSpec,
  ...placeSpecs,
  barsSpec,
  ...volumeLookSpecs,
  ...levelSpecs,
  labelsSpec,
  ...developingSpecs,
];

marketProfile.options = [...tpoSpecs, ...partSpecs, ...hourSpecs, ...tpoLookSpecs, barsSpec, ...levelSpecs, ...tpoLevelSpecs, labelsSpec];
