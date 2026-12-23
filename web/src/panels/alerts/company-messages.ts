import { defineMessages } from '../../core/i18n';

/** What menus outside the alerts need of alerts on companies */
export default defineMessages({
  en: {
    'alert.company.when': 'Alert when {name}…',
    'alert.company.any': 'Alert on a figure or report…',
    'alert.company.report.eps': 'Alert when EPS is reported…',
    'alert.company.report.revenue': 'Alert when revenue is reported…',
    'alert.company.list': 'Alert for the whole list: {name}…',
  },
  zh: {
    'alert.company.when': '{name} 达到时提醒…',
    'alert.company.any': '估值或财报提醒…',
    'alert.company.report.eps': '公布每股收益时提醒…',
    'alert.company.report.revenue': '公布营收时提醒…',
    'alert.company.list': '整个列表的 {name} 提醒…',
  },
});
