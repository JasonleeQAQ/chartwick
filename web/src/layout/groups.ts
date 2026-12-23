/** Charts with the same colour change symbol and interval together. */
export const GROUPS = {
  red: '#f23645',
  orange: '#f59e0b',
  green: '#089981',
  blue: '#2962ff',
  violet: '#9c27b0',
  pink: '#e91e8c',
} as const;

export type GroupId = keyof typeof GROUPS;

export const isGroup = (v: unknown): v is GroupId => typeof v === 'string' && Object.hasOwn(GROUPS, v);
