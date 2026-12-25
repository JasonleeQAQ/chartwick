import { defineMessages } from '../../core/i18n';

export default defineMessages({
  en: {
    'alert.silent': 'This installation sends nothing: no push, no webhooks, no e-mail. Alerts are watched and logged as usual.',
    'alert.unsent': 'Not sent: this installation sends nothing',
  },
  zh: {
    'alert.silent': '这个站点不向外发送任何内容：没有推送、Webhook 和邮件。提醒照常监视，并写入记录。',
    'alert.unsent': '未发送：这个站点不向外发送任何内容',
  },
});
