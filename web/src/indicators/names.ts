import { getLang, t } from '../core/i18n';
import type { IndicatorInfo } from '../net/types';
import type { Entry } from './manager-parts';
import { nativeDef } from './native/registry';
import { catalog } from './catalog';
import { settingNames } from './option-names';

type Named = Pick<Entry, 'inst' | 'name' | 'raw' | 'result' | 'native'>;

/** A name that is not in the catalogue or that its settings give, else none */
function ownName(e: Named): string | undefined {
  const def = nativeDef(e.inst.id);
  if (def) return t(def.name);
  if (e.native?.loading) return '';
  return settingNames.get(e.inst.id)?.((name) => {
    const s = e.raw?.inputs?.find((x) => x.title === name);
    return String((s && e.inst.inputs?.[s.id]) ?? s?.value ?? e.inst.inputs?.[name] ?? '');
  }) || undefined;
}

/** "Exponential Moving Average" */
export function fullName(e: Named): string {
  const own = ownName(e);
  if (own !== undefined) return own;
  const known = catalog.get(e.inst.id);
  return (known?.nameZh && getLang() === 'zh' ? known.nameZh : e.result?.title) || (e.name !== e.inst.id && e.name) || known?.name || e.inst.id;
}

/** "EMA"; a Chinese name is short itself, and only an abbreviation says more than it. */
export function shortName(e: Named, known: Pick<IndicatorInfo, 'nameZh' | 'short'> | undefined = catalog.get(e.inst.id)): string {
  const own = ownName(e);
  if (own !== undefined) return own;
  const short = e.result?.short || known?.short;
  if (!short) return fullName(e);
  return getLang() === 'zh' && known?.nameZh && /[a-z]/.test(short) ? known.nameZh : short;
}
