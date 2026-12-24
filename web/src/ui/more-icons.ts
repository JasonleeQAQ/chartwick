// lucide-static (ISC). Icons that nothing shows before app/later.ts is there: those of menus, dialogs and panels.
import chart from 'lucide-static/icons/chart-candlestick.svg?raw';
import sort from 'lucide-static/icons/arrow-down-wide-narrow.svg?raw';
import check from 'lucide-static/icons/check.svg?raw';
import copy from 'lucide-static/icons/copy.svg?raw';
import crosshair from 'lucide-static/icons/crosshair.svg?raw';
import latest from 'lucide-static/icons/chevrons-right.svg?raw';
import minus from 'lucide-static/icons/minus.svg?raw';
import panes from 'lucide-static/icons/rows-2.svg?raw';
import paste from 'lucide-static/icons/clipboard-paste.svg?raw';
import pause from 'lucide-static/icons/pause.svg?raw';
import play from 'lucide-static/icons/play.svg?raw';
import printer from 'lucide-static/icons/printer.svg?raw';
import refresh from 'lucide-static/icons/refresh-cw.svg?raw';
import save from 'lucide-static/icons/save.svg?raw';
import scale from 'lucide-static/icons/move-vertical.svg?raw';
import swap from 'lucide-static/icons/arrow-right-left.svg?raw';
import toBack from 'lucide-static/icons/send-to-back.svg?raw';
import toFront from 'lucide-static/icons/bring-to-front.svg?raw';
import folderSvg from 'lucide-static/icons/folder-open.svg?raw';
import keySvg from 'lucide-static/icons/key-round.svg?raw';
import keyboardSvg from 'lucide-static/icons/keyboard.svg?raw';
import languagesSvg from 'lucide-static/icons/languages.svg?raw';
import linkSvg from 'lucide-static/icons/link-2.svg?raw';
import logoutSvg from 'lucide-static/icons/log-out.svg?raw';
import noteSvg from 'lucide-static/icons/notebook-pen.svg?raw';
import clockSvg from 'lucide-static/icons/clock.svg?raw';
import commandSvg from 'lucide-static/icons/command.svg?raw';
import starSvg from 'lucide-static/icons/star.svg?raw';
import externalSvg from 'lucide-static/icons/external-link.svg?raw';
import downloadSvg from 'lucide-static/icons/download.svg?raw';
import eraserSvg from 'lucide-static/icons/eraser.svg?raw';
import uploadSvg from 'lucide-static/icons/upload.svg?raw';
import bellOffSvg from 'lucide-static/icons/bell-off.svg?raw';
import { registerIcons, strokeIcon } from './icons';

registerIcons({
  'price-line': strokeIcon('<path d="M2 12h2M8 12h2"/><rect x="14" y="8" width="8" height="8" rx="1.5"/>'),
  download: downloadSvg,
  external: externalSvg,
  eraser: eraserSvg,
  upload: uploadSvg,
  chart,
  check,
  copy,
  crosshair,
  latest,
  minus,
  panes,
  paste,
  pause,
  play,
  printer,
  refresh,
  save,
  scale,
  sort,
  swap,
  'to-back': toBack,
  'to-front': toFront,
  folder: folderSvg,
  key: keySvg,
  keyboard: keyboardSvg,
  languages: languagesSvg,
  link: linkSvg,
  note: noteSvg,
  logout: logoutSvg,
  clock: clockSvg,
  command: commandSvg,
  dot: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="6"/></svg>',
  'star-on': starSvg.replace('fill="none"', 'fill="currentColor"'),
  'bell-off': bellOffSvg,
});
