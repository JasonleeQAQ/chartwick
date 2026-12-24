import { defineMessages } from '../../core/i18n';

export default defineMessages({
  en: {
    'nav.range': 'Date range',
    'nav.1D': '1 day in 1-minute bars',
    'nav.5D': '5 days in 5-minute bars',
    'nav.1M': '1 month in 30-minute bars',
    'nav.3M': '3 months in 1-hour bars',
    'nav.6M': '6 months in 2-hour bars',
    'nav.YTD': 'Year to date in daily bars',
    'nav.1Y': '1 year in daily bars',
    'nav.5Y': '5 years in weekly bars',
    'nav.All': 'Everything in monthly bars',
    'nav.first': 'The source has {tf} bars from {date} on.',
    'nav.first.kept': 'Symbols on a watchlist keep theirs: one more day each day.',
    'nav.first.go': 'Further back: {tf} bars',
  },
  zh: {
    'nav.range': '日期区间',
    'nav.1D': '1 天，1 分钟 K 线',
    'nav.5D': '5 天，5 分钟 K 线',
    'nav.1M': '1 个月，30 分钟 K 线',
    'nav.3M': '3 个月，1 小时 K 线',
    'nav.6M': '6 个月，2 小时 K 线',
    'nav.YTD': '今年以来，日线',
    'nav.1Y': '1 年，日线',
    'nav.5Y': '5 年，周线',
    'nav.All': '全部历史，月线',
    'nav.first': '{tf} K 线最早到 {date}，更早的数据源不提供。',
    'nav.first.kept': '自选里的代码每天会多存一天。',
    'nav.first.go': '看更早的：换 {tf} K 线',
  },
});
