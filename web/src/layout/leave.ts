import { workspace } from './workspace';

/** Asks about changes to the layout that are not stored; true at once when there are none. */
export const mayLeave = async (): Promise<boolean> => !workspace.unsaved || (await import('./unsaved')).leaveLayout();
