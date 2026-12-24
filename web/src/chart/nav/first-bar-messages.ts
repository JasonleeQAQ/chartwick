import { defineMessages } from '../../core/i18n';

export default defineMessages({
  en: {
    'nav.first': '{tf} bars begin on {date}: the source gives none before.',
    'nav.first.free': '{tf} bars begin on {date}: free sources only give a recent stretch.',
    'nav.first.kept': '{symbol} is on a watchlist: the server keeps each new day, so there will be more and more.',
    'nav.first.keep': 'With {symbol} on a watchlist the server keeps each new day from now on.',
    'nav.first.add': 'Add to the watchlist',
    'nav.first.go': 'Further back: {tf} bars',
  },
  zh: {
    'nav.first': '{tf} K 线从 {date} 开始，更早的数据源不提供。',
    'nav.first.free': '{tf} K 线从 {date} 开始：免费数据源只给最近一段。',
    'nav.first.kept': '{symbol} 在自选里：服务器每天存下新的一天，以后会越来越长。',
    'nav.first.keep': '把 {symbol} 加进自选，服务器从今天起每天替你存下来。',
    'nav.first.add': '加入自选',
    'nav.first.go': '看更早的：换 {tf} K 线',
  },
});
