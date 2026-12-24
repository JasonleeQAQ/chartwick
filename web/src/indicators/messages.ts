import { defineMessages } from '../core/i18n';

export default defineMessages({
  en: {
    'ind.source': 'Source code',
    'ind.tpl': 'Indicator templates',
    'ind.unknown': 'This version does not know the indicator {id}',
    'ind.settings': 'Settings',
    'ind.show': 'Show',
    'ind.hide': 'Hide',
    'ind.add': 'Add indicator…',
    'ind.lower.short': 'est. {tf}',
    'ind.lower.none': 'no volume',
    'ind.lower.note': 'An estimate from bars of {tf}, since {since}. It is not the order flow: a bar counts as bought when it closed higher, as sold when it closed lower.',
    'ind.lower.noVolume': 'The source of {symbol} has no volume, so there is nothing to estimate from.',
  },
  zh: {
    'ind.source': '源代码',
    'ind.tpl': '指标模板',
    'ind.unknown': '此版本没有指标 {id}',
    'ind.settings': '设置',
    'ind.show': '显示',
    'ind.hide': '隐藏',
    'ind.add': '添加指标…',
    'ind.lower.short': '估算 {tf}',
    'ind.lower.none': '无成交量',
    'ind.lower.note': '用 {tf} K 线估算，从 {since} 开始。这不是逐笔订单流：收涨的小 K 线算买入量，收跌的算卖出量。',
    'ind.lower.noVolume': '{symbol} 的数据源没有成交量，无法估算。',
  },
});
