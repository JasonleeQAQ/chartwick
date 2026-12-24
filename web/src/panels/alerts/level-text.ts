import { sessionName } from '../../chart/profile/session-name';
import { t } from '../../core/i18n';
import type { AlertOperand } from '../../net/types';
import './level-messages';

/** Levels of volume and market profiles, which the server works out as the chart does. */
export type LevelKind = 'poc' | 'vah' | 'val' | 'single' | 'poorHigh' | 'poorLow';

export interface LevelInputs {
  of: 'tpo' | 'volume';
  level: LevelKind;
  period: string;
  every?: number;
  back?: number;
  parts?: Array<{ name?: string }>;
}
export const levelInputs = (o: AlertOperand): LevelInputs => o.inputs as unknown as LevelInputs;

export const isLevel = (o: AlertOperand | undefined): boolean => o?.type === 'level';
/** Single prints are zones: the price comes to them, and is neither above nor below. */
export const isSingle = (o: AlertOperand | undefined): boolean => o !== undefined && isLevel(o) && levelInputs(o).level === 'single';

export const levelOperand = (spec: object, level: string): AlertOperand => ({ type: 'level', inputs: { ...spec, level } });
export const withLevel = (o: AlertOperand, p: Partial<LevelInputs>): AlertOperand => ({ type: 'level', inputs: { ...o.inputs, ...p } });

/** The other bound of a channel */
export const opposite = (o: AlertOperand): AlertOperand => withLevel(o, { level: levelInputs(o).level === 'val' ? 'vah' : 'val' });

/** Names the profile, whichever of its levels and whether of now or before. */
export function profileKey(o: AlertOperand): string {
  const { level: _l, back: _b, ...rest } = levelInputs(o);
  return `level:${JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)))}`;
}

export const partNames = (o: AlertOperand): string => (levelInputs(o).parts ?? []).map((p) => sessionName(p.name ?? '')).filter(Boolean).join(' + ');

export const whenText = (o: AlertOperand, back = levelInputs(o).back ?? 0): string =>
  t(`alert.level.when.${(levelInputs(o).every ?? 1) > 1 ? 'period' : levelInputs(o).period}.${back}`);

/** 'Yesterday’s London POC (volume)' */
export function levelText(o: AlertOperand): string {
  const i = levelInputs(o);
  const level = [partNames(o), t(`profile.level.${i.level}`)].filter(Boolean).join(' ');
  return t('alert.level.text', { when: whenText(o), level, of: t(`alert.level.short.${i.of}`) });
}
