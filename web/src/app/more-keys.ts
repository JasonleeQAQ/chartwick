import { formatChord } from '../core/chord-text';
import { t } from '../core/i18n';
import './more-keys-messages';

/** What the registry of commands does not know: the mouse, the lists, the text of a script. Chords; `click` and the like are words. */
const MORE: ReadonlyArray<{ title: string; rows: ReadonlyArray<readonly [name: string, ...keys: string[]]> }> = [
  {
    title: 'mk.mouse',
    rows: [
      ['mk.menu', '@right', 'Shift+F10'],
      ['mk.zoom', '@wheel'],
      ['mk.zoomAt', 'Mod+@wheel'],
      ['mk.scroll', '@drag', 'Shift+@wheel'],
      ['mk.axis', '@drag'],
      ['mk.axisBack', '@double'],
      ['mk.measure', 'Shift+@click'],
      ['mk.ink', 'Alt+@drag'],
      ['mk.price', 'Mod+Alt+@click'],
      ['mk.settings', '@double'],
      ['mk.paneMax', '@double'],
      ['mk.paneFold', 'Mod+@double'],
      ['mk.cellMax', 'Alt+@click'],
      ['mk.indicator', '@drag'],
      ['mk.giveUp', 'Escape'],
      ['mk.divider', 'Shift+@drag'],
      ['mk.even', '@double'],
    ],
  },
  {
    title: 'mk.drawing',
    rows: [
      ['mk.many', 'Mod+@click'],
      ['mk.clone', 'Mod+@drag'],
      ['mk.straight', 'Shift+@drag'],
      ['mk.gone', '@middle'],
    ],
  },
  {
    title: 'mk.lists',
    rows: [
      ['mk.step', 'Up', 'Down', 'Space'],
      ['mk.pick', 'Mod+@click', 'Shift+@click'],
      ['mk.more', 'Shift+Up', 'Shift+Down'],
      ['mk.all', 'Mod+A'],
      ['mk.flag', 'Alt+Enter'],
      ['mk.remove', 'Delete'],
      ['mk.removeAlert', 'Shift+Delete'],
      ['mk.saveAlert', 'Mod+Enter'],
    ],
  },
  {
    title: 'mk.script',
    rows: [
      ['mk.everything', 'F1', 'Mod+Shift+P'],
      ['mk.complete', 'Alt+Space'],
      ['mk.reference', 'Mod+@click'],
      ['mk.comment', 'Mod+/'],
      ['mk.find', 'Mod+F'],
      ['mk.replace', 'Mod+Alt+F'],
      ['mk.line', 'Mod+G'],
      ['mk.problem', 'F8'],
      ['mk.moveLine', 'Alt+Up', 'Alt+Down'],
      ['mk.copyLine', 'Alt+Shift+Up', 'Alt+Shift+Down'],
      ['mk.deleteLine', 'Mod+Shift+K'],
      ['mk.same', 'Mod+D'],
      ['mk.cursors', 'Alt+@click'],
    ],
  },
];

/** 'Mod+@wheel' → "Ctrl+wheel" */
function keyText(chord: string): string {
  const word = /@(\w+)/.exec(chord)?.[1];
  return word ? formatChord(chord.replace(`@${word}`, '§')).replace('§', t(`mk.at.${word}`)) : formatChord(chord);
}

export const moreKeys = (): Array<{ title: string; rows: Array<{ name: string; keys: string[] }> }> =>
  MORE.map((s) => ({ title: t(s.title), rows: s.rows.map(([name, ...keys]) => ({ name: t(name), keys: keys.map(keyText) })) }));
