import { registerIcons, strokeIcon } from '../../ui/icons';

registerIcons({
  'replay-step': strokeIcon('<path d="M6 5v14l10-7L6 5Z"/><path d="M19 5v14"/>'),
  'replay-back': strokeIcon('<path d="M18 5v14L8 12l10-7Z"/><path d="M5 5v14"/>'),
  'replay-pick': strokeIcon('<path d="M8 3v18" stroke-dasharray="3 3"/><path d="M12 9h4v7h-4zM14 6v3M14 16v2"/><path d="M20 11v3"/>'),
  'replay-live': strokeIcon('<path d="m4 5 7 7-7 7V5Z"/><path d="m12 5 7 7-7 7V5Z"/><path d="M21 5v14"/>'),
  dice: strokeIcon('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h.01M15 15h.01M15 9h.01M9 15h.01"/>'),
  first: strokeIcon('<path d="M5 5v14"/><path d="m18 6-8 6 8 6"/>'),
});
