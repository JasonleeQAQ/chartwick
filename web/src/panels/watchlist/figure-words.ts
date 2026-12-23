import { cellText, doubtOf, isSigned } from '../../features/markets/format';
import '../../features/markets/page-messages';
import { cellTip } from '../../features/markets/technical-view';
import type { StockRow } from '../../features/markets/types';
import type { FigureId } from './settings';
import { signClass } from './view';

export const figureText = (id: FigureId, r: StockRow): string => cellText(id, r);
export const figureTip = (id: FigureId, r: StockRow): string | undefined => cellTip(id, r) ?? doubtOf(id, r);
export const figureClass = (id: FigureId, v: number): string => (isSigned(id, v) ? signClass(v) : '');
