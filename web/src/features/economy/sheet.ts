import { t } from '../../core/i18n';
import { nameOf, periodText, titleOf, unitOf } from './look';
import { isGroup, rowsOf, sorted } from './model';
import type { Room, Sheet } from './room';

/** All countries with their values of the period, for the clipboard and for a file */
export function sheetOf(room: Room, inside: (code: string) => boolean): Sheet | null {
  const f = room.got().value;
  if (!f || f.n === 0) return null;
  const i = room.at();
  const { sort, region } = room.view();
  const rows = sorted(rowsOf(f, i, nameOf, (code) => (isGroup(code) ? region === '' : inside(code))), sort.by, sort.up);
  if (rows.length === 0) return null;
  const when = periodText(f.name(i));
  return {
    name: `${f.of.id}-${f.name(i)}`,
    head: ['ISO', t('ec.col.name'), t('ec.col.rank'), `${titleOf(f.of.id)}, ${when} (${unitOf(f.of.unit)})`, t('ec.col.before'), t('ec.col.period')],
    rows: rows.map((r) => {
      const b = f.before(r.code, i);
      return [r.code, r.name, r.rank, r.value, b?.v ?? null, b ? f.name(b.i) : null];
    }),
  };
}
