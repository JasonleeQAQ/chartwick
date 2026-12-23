import { defineMessages } from '../../core/i18n';

/** Of the details, the table of the watchlist and that of the stocks */
export default defineMessages({
  en: {
    'pe.about': 'Price / diluted earnings per share of the four quarters to {date}, {eps} USD. Source: SEC filings.',
    'pe.eps': 'Diluted, of the four quarters to {date}, in the shares of today. The last quarter of a fiscal year is the year less the other three. Source: SEC filings.',
    'pe.income': 'Market value / net income of the four quarters to {date}. It stands in for price / earnings per share: none that hold are filed. Source: SEC filings.',
    'pe.quote': 'As the source of the prices (Sina) has it: it does not say of which quarters. No filing bears it out.',
    'pe.why.loss': 'None: a loss in the last four quarters',
    'pe.why.few': 'None: fewer than four quarters of earnings are known, as after a new listing',
    'pe.why.unfiled': 'None: no four quarters filed in the US, as of a foreign or newly listed company',
    'pe.why.unsure': 'Left out: the sources contradict each other, or nothing bears out the only one',
    'pe.why.reading': 'The filings are being read',
  },
  zh: {
    'pe.about': '股价 ÷ 截至 {date} 四个季度的稀释每股收益（{eps} USD）。来源：SEC 申报文件。',
    'pe.eps': '稀释后，截至 {date} 的四个季度合计，按现在的股数折算。财年最后一季等于全年减去前三季。来源：SEC 申报文件。',
    'pe.income': '市值 ÷ 截至 {date} 四个季度的净利润。代替股价 ÷ 每股收益：申报文件里没有可靠的每股收益。来源：SEC 申报文件。',
    'pe.quote': '报价源（新浪）自己给的数，没有说明是哪几个季度，也没有申报文件可以核对。',
    'pe.why.loss': '没有：最近四个季度合计亏损',
    'pe.why.few': '没有：已知的季度盈利不足四个，例如刚上市',
    'pe.why.unfiled': '没有：没有在美国申报过四个季度的报告，例如外国公司或刚上市的公司',
    'pe.why.unsure': '没有显示：几个数据源互相矛盾，或者唯一的数无法核对',
    'pe.why.reading': '正在读取申报文件',
  },
});
