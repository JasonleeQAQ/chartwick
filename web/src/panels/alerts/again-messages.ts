import { defineMessages } from '../../core/i18n';

export default defineMessages({
  en: {
    'alert.again': 'If it fires in a quiet time: stay on, tell me once more after',
    'alert.again.off': 'It fires once and is over, in a quiet time too: then it is only in the log.',
    'alert.again.cross': 'In a quiet time it is logged once and stays on. After that it tells you the next time the price crosses again, and is over. A webhook goes out only once.',
    'alert.again.holds': 'In a quiet time it is logged once and stays on. After that it tells you with the next price for which the condition holds, and is over. A webhook goes out only once.',
    'alert.volume': 'Volume begins at zero with every bar. If the bar before was above this value, the first trade of a new bar crosses it already.',
    'alert.volume.use': 'Use “greater than”',
  },
  zh: {
    'alert.again': '若在安静时段触发：保持开启，之后再提醒一次',
    'alert.again.off': '只触发一次就结束；在安静时段触发也算，那时只记入日志。',
    'alert.again.cross': '在安静时段触发时只记录一次，提醒保持开启。安静时段结束后，价格再次穿越时提醒你，然后结束。Webhook 只发一次。',
    'alert.again.holds': '在安静时段触发时只记录一次，提醒保持开启。安静时段结束后，出现下一个符合条件的价格时提醒你，然后结束。Webhook 只发一次。',
    'alert.volume': '每根 K 线的成交量都从零开始。如果上一根高于这个数值，新 K 线的第一笔成交就会触发。',
    'alert.volume.use': '改用“大于”',
  },
});
