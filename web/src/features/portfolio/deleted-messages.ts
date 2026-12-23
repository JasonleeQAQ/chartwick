import { defineMessages } from '../../core/i18n';

export default defineMessages({
  en: {
    'pf.deleted.title': 'Recently deleted portfolios',
    'pf.deleted.what': 'A deleted portfolio stays on your server for 30 days, the last 50 at most. A backup file does not have them.',
    'pf.deleted.none': 'Nothing was deleted in the last 30 days.',
    'pf.deleted.restore': 'Restore',
    'pf.deleted.back': '“{name}” is back',
    'pf.deleted.failed': '“{name}” could not be restored',
    'pf.deleted.there': 'It is there again already.',
  },
  zh: {
    'pf.deleted.title': '最近删除的组合',
    'pf.deleted.what': '删除的组合在你的服务器上保留 30 天，最多留最近 50 个。备份文件里没有它们。',
    'pf.deleted.none': '最近 30 天没有删除过组合。',
    'pf.deleted.restore': '恢复',
    'pf.deleted.back': '“{name}”已恢复',
    'pf.deleted.failed': '“{name}”没能恢复',
    'pf.deleted.there': '它已经在列表里了。',
  },
});
