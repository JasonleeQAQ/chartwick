import type { ChartController } from './controller';
import { settingsPatch, type ChartSettings, type SettingsPatch } from './settings';

/** Changes settings as an undoable step. */
export function editSettings(c: ChartController, patch: SettingsPatch, label: string): void {
  const before = c.settings.get();
  c.settings.update(patch);
  recordSettings(c, before, label);
}

/** Records the way from `before` to the current settings. */
export function recordSettings(c: ChartController, before: ChartSettings, label: string): void {
  const after = c.settings.get();
  if (JSON.stringify(settingsPatch(before)) === JSON.stringify(settingsPatch(after))) return;
  c.undo.push({
    label,
    undo: () => c.settings.replace(before),
    redo: () => c.settings.replace(after),
    mergeKey: `settings:${c.id}:${label}`,
  });
}

/** Runs a change and records how to get back; `take` reads the state, `put` writes it. */
export function editValue<T>(c: ChartController, label: string, take: () => T, put: (v: T) => void, fn: () => void): void {
  const before = take();
  fn();
  const after = take();
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  c.undo.push({ label, undo: () => put(before), redo: () => put(after) });
}
