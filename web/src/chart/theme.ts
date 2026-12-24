import {
  ColorType,
  CrosshairMode,
  LineStyle,
  type ChartOptions,
  type DeepPartial,
  type LineWidth,
} from 'lightweight-charts';
import type { Theme } from '../net/types';
import type { LineStyleName } from '../ui/options';
import type { ChartSettings } from './settings';

export interface Palette {
  bg: string;
  text: string;
  grid: string;
  border: string;
  separatorHover: string;
  crosshair: string;
  labelBg: string;
  muted: string;
  watermark: string;
}

export const PALETTES: Record<Theme, Palette> = {
  dark: {
    bg: '#131722',
    text: '#b2b5be',
    grid: '#1e222d',
    border: '#2a2e39',
    separatorHover: '#3a4154',
    crosshair: '#758696',
    labelBg: '#363a45',
    muted: '#787b86',
    watermark: 'rgba(178, 181, 190, 0.07)',
  },
  light: {
    bg: '#ffffff',
    text: '#2a2e39',
    grid: '#f0f3fa',
    border: '#e0e3eb',
    separatorHover: '#cbd0db',
    crosshair: '#9598a1',
    labelBg: '#131722',
    muted: '#787b86',
    watermark: 'rgba(19, 23, 34, 0.06)',
  },
};

export const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif";

export const lineStyle = (s: string): LineStyle =>
  s === 'dashed' ? LineStyle.Dashed : s === 'dotted' ? LineStyle.Dotted : LineStyle.Solid;

export const lineWidth = (w: number): LineWidth =>
  Math.max(1, Math.min(4, Math.round(w || 1))) as LineWidth;

/** Dash pattern for canvas drawing, in CSS pixels. */
export const dashOf = (s: LineStyleName | string): number[] =>
  s === 'dashed' ? [6, 4] : s === 'dotted' ? [1.5, 3] : [];

/** `locked`: the vertical line is kept at a bar, so it is drawn whatever else is chosen. */
export function chartOptions(s: ChartSettings, theme: Theme, locked = false): DeepPartial<ChartOptions> {
  const p = PALETTES[theme];
  const c = s.canvas;
  const bg = c.color || p.bg;
  const line = c.lineColor || p.border;
  const crosshair = (on: boolean) => ({
    visible: on && c.cursor !== 'arrow',
    labelVisible: on && c.cursor !== 'arrow',
    color: c.crosshairColor || p.crosshair,
    width: lineWidth(c.crosshairWidth),
    style: lineStyle(c.crosshairStyle),
    labelBackgroundColor: p.labelBg,
  });
  const mode = {
    normal: CrosshairMode.Normal,
    magnet: CrosshairMode.Magnet,
    hidden: CrosshairMode.Hidden,
  }[c.crosshair];
  const scale = { borderVisible: true, borderColor: line, alignLabels: s.scales.alignLabels };
  return {
    layout: {
      background:
        c.background === 'gradient'
          ? { type: ColorType.VerticalGradient, topColor: bg, bottomColor: c.color2 || p.grid }
          : { type: ColorType.Solid, color: bg },
      textColor: c.textColor || p.text,
      fontSize: c.fontSize,
      fontFamily: FONT,
      attributionLogo: true,
      panes: {
        separatorColor: c.separator || p.border,
        separatorHoverColor: p.separatorHover,
        enableResize: true,
      },
    },
    grid: {
      vertLines: {
        visible: c.vertGrid,
        color: c.vertColor || p.grid,
        style: lineStyle(c.vertStyle),
      },
      horzLines: {
        visible: c.horzGrid,
        color: c.horzColor || p.grid,
        style: lineStyle(c.horzStyle),
      },
    },
    crosshair: { mode: mode ?? CrosshairMode.Normal, vertLine: crosshair(locked || c.crosshairLines !== 'horz'), horzLine: crosshair(c.crosshairLines !== 'vert') },
    rightPriceScale: scale,
    leftPriceScale: scale,
    // Not the space on the right: whenever it is handed over, the chart scrolls to the newest bar.
    timeScale: { borderColor: line, rightBarStaysOnScroll: true },
  };
}
