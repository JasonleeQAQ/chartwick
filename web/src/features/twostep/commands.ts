import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import './icons';
import { copy, saveCodes } from './keep';
import './messages';

/** `data` of a menu context of the target `twostep`: the key, or the recovery codes and the one below the pointer. */
export interface TwoStepMenu {
  key?: string;
  code?: string;
  codes?: readonly string[];
  /** All codes were copied or saved. */
  kept?(): void;
}
const read = (raw: unknown): TwoStepMenu & { text?: string } => (raw ?? {}) as TwoStepMenu & { text?: string };

const list: Command[] = [
  { id: 'account.twostep', title: 'twostep.open', category: 'help', icon: 'twostep', run: async () => (await import('./dialog')).openTwoStep() },
  { id: 'account.twostep.copy', title: 'twostep.codes.copy', category: 'help', icon: 'copy', hidden: true, when: (raw) => Boolean(read(raw).text), run: (raw) => void copy(read(raw).text ?? '') },
  {
    id: 'account.twostep.copyCodes',
    title: 'twostep.codes.copyAll',
    category: 'help',
    icon: 'copy',
    hidden: true,
    when: (raw) => read(raw).codes !== undefined,
    run: (raw) => void copy((read(raw).codes ?? []).join('\n')).then(read(raw).kept),
  },
  {
    id: 'account.twostep.saveCodes',
    title: 'twostep.codes.save',
    category: 'help',
    icon: 'download',
    hidden: true,
    when: (raw) => read(raw).codes !== undefined,
    run: (raw) => {
      saveCodes(read(raw).codes ?? []);
      read(raw).kept?.();
    },
  },
];

export function registerTwoStep(): () => void {
  const off = [
    commands.register(list),
    contextMenus.register('twostep', (x) => {
      const { key, code, codes, kept } = x.data as TwoStepMenu;
      return [
        {
          id: 'copy',
          order: 75,
          items: [
            key !== undefined && { command: 'account.twostep.copy', arg: { text: key }, label: 'twostep.secret.copy' },
            code !== undefined && { command: 'account.twostep.copy', arg: { text: code }, label: 'twostep.code.copy' },
            codes !== undefined && { command: 'account.twostep.copyCodes', arg: { codes, kept } },
            codes !== undefined && { command: 'account.twostep.saveCodes', arg: { codes, kept } },
          ],
        },
      ];
    }),
  ];
  return () => off.reverse().forEach((f) => f());
}
