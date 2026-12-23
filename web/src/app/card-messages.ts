import { defineMessages } from '../core/i18n';

/** What the two pages of cards.ts say. In both languages with the code (texts-apart.ts): they show when nothing more can be loaded. */
export default defineMessages({
  en: {
    'common.retry': 'Retry',
    'auth.broken': 'The page could not be opened',
    'auth.broken.text': 'The last layout may be the reason. It is stored as it was; you can open the page without it.',
    'auth.broken.empty': 'Open without the last layout',
    'auth.offline': 'The server cannot be reached: {error}',
  },
  zh: {
    'common.retry': '重试',
    'auth.broken': '页面打不开',
    'auth.broken.text': '可能是上次的布局造成的。它原样保存着，你可以先不带它打开页面。',
    'auth.broken.empty': '不带上次的布局打开',
    'auth.offline': '无法连接服务器：{error}',
  },
});
