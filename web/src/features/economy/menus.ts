import { commands, type Command } from '../../core/commands';
import { contextMenus, type ContextEntry } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { writeText } from '../../ui/clipboard';
import { saveFile } from '../../ui/download';
import { toast } from '../../ui/toast';
import { MOST, withEntry } from '../graphs/state';
import { toCsv, toTabs } from '../paper/csv';
import { hasYields } from '../yields/countries';
import { chartCommand } from './chart';
import type { FigureData } from './country-part';
import { nameOf, titleOf } from './look';
import { COUNTRIES, continentOf, REGIONS } from './model';
import type { Part, PlaceData, Room, Which } from './room';
import { economy, isPlace, RANGES, SCALES, VIEWS, type EconomyView } from './state';

interface StepData {
  step: number;
  names: string[];
}
const hidden = { category: 'view', hidden: true } as const;
const which = (raw: unknown): Which => (raw === 'lines' ? 'lines' : 'table');
const isTable = (v: EconomyView): boolean => v.view === 'table';
const topics = (list: Room): string[] => [...new Set(list.list().map((x) => x.topic))];

async function copy(text: string): Promise<void> {
  await writeText(text);
  toast({ title: t('ec.copied'), timeout: 2000 });
}

const pageCommands = (room: Room, part: () => Part | null): Command[] => {
  const get = economy.get;
  const set = economy.set;
  const sheet = (raw: unknown) => part()?.sheet(which(raw)) ?? null;
  const onMap = (): boolean => get().view === 'map';
  return [
    { ...hidden, id: 'economy.view', title: 'ec.view', checked: (raw) => get().view === raw, run: (raw) => set({ view: VIEWS.find((x) => x === raw) }) },
    { ...hidden, id: 'economy.indicator', title: 'ec.indicator', checked: (raw) => get().id === raw, run: (raw) => set({ id: String(raw) }) },
    { ...hidden, id: 'economy.region', title: 'ec.region', checked: (raw) => get().region === raw, run: (raw) => {
      const to = REGIONS.find((x) => x === raw) ?? '';
      set({ region: get().region === to ? '' : to });
    } },
    { ...hidden, id: 'economy.latest', title: 'ec.period.latest', icon: 'latest', when: () => room.got().value !== undefined && room.at() !== room.got().value?.best(), run: () => room.setAt(null) },
    { ...hidden, id: 'economy.step', title: 'ec.legend.only', checked: (raw) => room.step === raw, run: (raw) => {
      room.step = room.step === raw || typeof raw !== 'number' ? null : raw;
      part()?.draw();
    } },
    { ...hidden, id: 'economy.steps', title: 'ec.legend.all', icon: 'eye', when: () => room.step !== null, run: () => {
      room.step = null;
      part()?.draw();
    } },
    { ...hidden, id: 'economy.zoom', title: 'ec.zoom.in', icon: 'plus', when: onMap, run: (raw) => part()?.zoom?.(Number(raw)) },
    { ...hidden, id: 'economy.whole', title: 'ec.zoom.all', icon: 'globe', when: () => part()?.zoomed?.() === true, run: () => part()?.goTo?.(null) },
    { ...hidden, id: 'economy.goTo', title: 'ec.zoom.to', icon: 'crosshair', when: (raw) => onMap() && COUNTRIES.includes(String(raw)), run: (raw) => part()?.goTo?.(String(raw)) },
    { ...hidden, id: 'economy.compare', title: 'ec.compare', checked: (raw) => get().picks.some((p) => p.id === raw), run: (raw) => {
      if (!isPlace(raw)) return;
      const { picks } = get();
      if (picks.some((p) => p.id === raw)) return set({ picks: picks.filter((p) => p.id !== raw) });
      const next = withEntry(picks, raw);
      if (next === picks) toast({ title: t('ec.compare.full', { n: MOST }), timeout: 4000 });
      else set({ picks: next });
    } },
    { ...hidden, id: 'economy.only', title: 'ec.compare.only', icon: 'eye', run: (raw) => {
      const { picks } = get();
      const own = picks.filter((p) => p.id === raw);
      if (isPlace(raw)) set({ picks: own.length ? own : withEntry([], raw) });
    } },
    { ...hidden, id: 'economy.clear', title: 'ec.compare.clear', icon: 'trash', when: () => get().picks.length > 0, run: () => {
      const { picks } = get();
      set({ picks: [] });
      toast({ title: t('ec.compare.clear'), action: { label: t('cmd.undo'), run: () => set({ picks }) }, timeout: 6000 });
    } },
    { ...hidden, id: 'economy.years', title: 'ec.years', checked: (raw) => get().years === raw, run: (raw) => set({ years: Number(raw) }) },
    { ...hidden, id: 'economy.scale', title: 'ec.scale', checked: (raw) => get().scale === raw, run: (raw) => set({ scale: SCALES.find((x) => x === raw) }) },
    { ...hidden, id: 'economy.sort', title: 'ec.sort', run: (raw) => {
      const { sort } = get();
      const by = (['name', 'value', 'change'] as const).find((x) => x === raw) ?? 'value';
      set({ sort: { by, up: sort.by === by ? !sort.up : by === 'name' } });
    } },
    { ...hidden, id: 'economy.copyText', title: 'ec.copy.line', icon: 'copy', run: (raw) => copy(String(raw)) },
    { ...hidden, id: 'economy.copy', title: 'ec.copy', icon: 'copy', when: (raw) => sheet(raw) !== null, run: (raw) => {
      const s = sheet(raw);
      if (s) return copy([s.head, ...s.rows].map((r) => toTabs(r.map((x) => (x === null ? '' : String(x))))).join('\n'));
    } },
    { ...hidden, id: 'economy.export', title: 'ec.export', icon: 'download', when: (raw) => sheet(raw) !== null, run: (raw) => {
      const s = sheet(raw);
      if (s) saveFile(`${s.name}.csv`, new Blob([toCsv(s.head, s.rows)], { type: 'text/csv;charset=utf-8' }));
    } },
    { ...hidden, id: 'economy.image', title: 'ec.image', icon: 'camera', when: () => get().view !== 'country' && room.got().value !== undefined && (onMap() || part()?.sheet('lines') !== null), run: async () => {
      const blob = await new Promise<Blob | null>((ok) => {
        const canvas = part()?.image();
        if (canvas) canvas.toBlob(ok, 'image/png');
        else ok(null);
      });
      const name = onMap() ? `map-${part()?.sheet('table')?.name ?? get().id}` : (part()?.sheet('lines')?.name ?? get().id);
      if (blob) saveFile(`${name}.png`, blob);
    } },
  ];
};

/** The menus of the page: a country wherever it stands, a figure of a country, a step of the legend, the map and the picture */
export function registerEconomyMenus(room: Room, part: () => Part | null): () => void {
  const choice = (label: string, icon: string, command: string, all: ReadonlyArray<string | number>, name: (x: string | number) => string): ContextEntry => ({ label, icon, submenu: all.map((x) => ({ command, arg: x, label: name(x), variant: true, icon: '' })) });
  const indicators = (): ContextEntry => ({ label: 'ec.indicator', icon: 'indicators', submenu: topics(room).map((topic): ContextEntry => ({ label: `ec.topic.${topic}`, submenu: room.list().filter((x) => x.topic === topic).map((x) => ({ command: 'economy.indicator', arg: x.id, label: titleOf(x.id), variant: true })) })) });
  const regions = (): ContextEntry => choice('ec.region', 'globe', 'economy.region', ['', ...REGIONS], (x) => `ec.region.${x || 'all'}`);
  const files = (of: Which): ContextEntry[] => [{ command: 'economy.export', arg: of }, { command: 'economy.image' }, { command: 'markets.refresh' }];
  const texts = (value?: string, line?: string): ContextEntry[] => [
    ...(value ? [{ command: 'economy.copyText', arg: value, label: 'ec.copy.value', vars: { value } }] : []),
    ...(line ? [{ command: 'economy.copyText', arg: line }] : []),
  ];

  const off = [
    commands.register([...pageCommands(room, part), chartCommand]),
    contextMenus.register('economy.country', (x) => {
      const { code, value, line } = x.data as PlaceData;
      const v = economy.get();
      const name = nameOf(code);
      const continent = continentOf(code);
      const inPicture = v.picks.some((p) => p.id === code);
      return [
        { id: 'open', order: 10, items: [
          { command: 'economy.country', arg: code, label: 'ec.country', vars: { name } },
          !isTable(v) && { command: 'economy.open', arg: { view: 'table', add: code }, label: 'ec.compare', icon: 'compare' },
          { command: 'economy.chart', arg: { code, id: v.id } },
          hasYields(code) && { command: 'yields.country', arg: code, label: 'ec.yields', vars: { name } },
        ] },
        { id: 'place', order: 40, items: [
          { command: 'economy.compare', arg: code, label: 'ec.compare.of', vars: { name }, toggle: true },
          isTable(v) && inPicture && v.picks.length > 1 && { command: 'economy.only', arg: code, label: 'ec.compare.only', vars: { name } },
        ] },
        { id: 'edit', order: 50, items: texts(value, line) },
        { id: 'look', order: 60, items: [
          { command: 'economy.goTo', arg: code, vars: { name } },
          continent && { command: 'economy.region', arg: continent, label: 'ec.region.only', vars: { name: t(`ec.region.${continent}`) }, icon: 'filter' },
        ] },
      ];
    }),
    contextMenus.register('economy.figure', (x) => {
      const { code, id, value, line } = x.data as FigureData;
      const vars = { name: titleOf(id) };
      return [
        { id: 'open', order: 10, items: [
          { command: 'economy.open', arg: { view: 'table', id, add: code }, label: 'ec.compare', icon: 'compare' },
          { command: 'economy.open', arg: { view: 'map', id }, label: 'ec.map.of', vars, icon: 'globe' },
          { command: 'economy.chart', arg: { code, id } },
        ] },
        { id: 'edit', order: 50, items: [...texts(value, line), { command: 'economy.copy' }] },
        { id: 'file', order: 80, items: [{ command: 'economy.export' }, { command: 'markets.refresh' }] },
      ];
    }),
    contextMenus.register('economy.step', (x) => {
      const { step, names } = x.data as StepData;
      return [
        { id: 'look', order: 20, items: [{ command: 'economy.step', arg: step, toggle: true }, { command: 'economy.steps' }] },
        { id: 'edit', order: 50, items: [names.length > 0 && { command: 'economy.copyText', arg: names.join('\n'), label: 'ec.legend.copy' }] },
      ];
    }),
    contextMenus.register('economy.map', () => {
      const v = economy.get();
      return [
        { id: 'look', order: 20, items: [indicators(), regions(), { command: 'economy.latest' }, { command: 'economy.steps' }, v.view === 'map' && { command: 'economy.whole' }] },
        { id: 'open', order: 30, items: [{ command: 'economy.view', arg: isTable(v) ? 'map' : 'table', label: isTable(v) ? 'ec.map.of' : 'ec.table.of', vars: { name: titleOf(v.id) }, icon: isTable(v) ? 'globe' : 'table', variant: true }] },
        { id: 'edit', order: 50, items: [{ command: 'economy.copy' }] },
        { id: 'file', order: 80, items: files('table') },
      ];
    }),
    contextMenus.register('economy.lines', () => [
      { id: 'look', order: 20, items: [indicators(), choice('ec.years', 'calendar', 'economy.years', RANGES, (x) => `ec.years.${x}`), choice('ec.scale', 'scale', 'economy.scale', SCALES, (x) => `ec.scale.${x}`)] },
      { id: 'edit', order: 50, items: [{ command: 'economy.copy', arg: 'lines' }] },
      { id: 'file', order: 80, items: files('lines') },
      { id: 'remove', order: 90, items: [{ command: 'economy.clear', danger: true }] },
    ]),
  ];
  return () => off.forEach((f) => f());
}
