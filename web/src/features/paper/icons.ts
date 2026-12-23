import { registerIcons, strokeIcon } from '../../ui/icons';

registerIcons({
  trade: strokeIcon('<path d="M7 4v16"/><path d="m3 8 4-4 4 4"/><path d="M17 20V4"/><path d="m13 16 4 4 4-4"/>'),
  reverse: strokeIcon('<path d="M4 8h13"/><path d="m13 4 4 4-4 4"/><path d="M20 16H7"/><path d="m11 12-4 4 4 4"/>'),
  protect: strokeIcon('<path d="M12 3 5 6v5c0 5 3 8 7 10 4-2 7-5 7-10V6l-7-3Z"/>'),
  part: strokeIcon('<circle cx="12" cy="12" r="8"/><path d="M12 4v8h8"/>'),
  columns: strokeIcon('<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M9.5 4v16M14.5 4v16"/>'),
  export: strokeIcon('<path d="M12 4v11"/><path d="m8 11 4 4 4-4"/><path d="M4 19h16"/>'),
});
