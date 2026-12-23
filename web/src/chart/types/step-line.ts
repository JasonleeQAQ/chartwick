import { LineType } from 'lightweight-charts';
import { lineType } from './line';

export const stepLine = lineType('step', 'type-step', { lineType: LineType.WithSteps });
