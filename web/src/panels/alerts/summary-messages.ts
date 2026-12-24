import { defineMessages } from '../../core/i18n';

export default defineMessages({
  en: {
    'alert.summary': 'Fired in the quiet time: {n}',
    'alert.summary.at': '{time} at {price}',
    'alert.summary.times': '{n} times, last {time} at {price}',
    'alert.summary.times.plain': '{n} times, last {time}',
    'alert.summary.now': 'now {price} ({change})',
    'alert.summary.asOf': 'Prices as of {time}',
    'alert.summary.open': 'Open the log',
  },
  zh: {
    'alert.summary': '安静时段内触发：{n} 次',
    'alert.summary.at': '{time}，价格 {price}',
    'alert.summary.times': '{n} 次，最后一次 {time}，价格 {price}',
    'alert.summary.times.plain': '{n} 次，最后一次 {time}',
    'alert.summary.now': '现价 {price}（{change}）',
    'alert.summary.asOf': '现价截至 {time}',
    'alert.summary.open': '打开记录',
  },
});
