import { getLang } from '../../core/i18n';
import type { EconomicEvent } from './api';

/** Name in the source, then what it is in English and in Chinese: our own words. The first that fits is taken. */
const TEXTS: ReadonlyArray<readonly [RegExp, string, string]> = [
  [/通胀预期/, 'What consumers expect prices to do. Central banks watch it because expected inflation finds its way into wages and prices.', '消费者对未来物价的预期。预期会传导到工资和定价，所以央行很看重它。'],
  [/CPI|零售物价指数/, 'The change in what households pay for goods and services. Above the forecast it speaks for higher interest rates, which weighs on bonds and often on shares. “Core” leaves out food and energy, which jump about.', '居民购买商品和服务的价格变化。高于预测意味着利率可能更高，对债券不利，对股票往往也不利。“核心”剔除了波动大的食品和能源。'],
  [/PCE\)?物价指数/, 'The price measure the Federal Reserve sets its 2% goal by. Wider than the CPI, and it follows what people switch to when something gets dearer.', '美联储 2% 通胀目标所依据的物价指标。范围比 CPI 更广，也会反映人们因涨价而改买别的东西。'],
  [/PPI|批发价格|工业品价格|原材料价格|企业商品物价|服务价格指数/, 'Prices at the factory gate or in wholesale trade. They come before consumer prices, though companies do not pass on every change.', '出厂或批发环节的价格，通常领先于消费价格，但企业不一定全部转嫁。'],
  [/进口价格|出口价格/, 'Prices of goods that cross the border; shows how much inflation comes from abroad and from the exchange rate.', '进出口商品的价格，反映有多少通胀来自国外和汇率。'],
  [/平减指数/, 'How the prices of everything the economy produced changed, exports and investment with them. It turns GDP in today’s prices into real growth.', '整个经济产出的价格变化，包括出口和投资，不只是消费。用它把按现价算的 GDP 换成实际增长。'],
  [/GDP|GVA/, 'The value of everything the economy produced, after price changes unless it says “nominal”. It comes in several readings; the first moves markets most because the later ones only correct it.', '整个经济产出的总值，扣除了价格变化（写明“名义”的除外）。会分几次公布，初值影响最大，后面的只是修正。'],
  [/利率决策|政策利率|现金利率|存款利率|回购利率|再融资利率|便利利率|贷款利率/, 'The interest rate the central bank sets for banks. The decision is often expected, so what moves markets is the difference from that and the words about what comes next.', '央行给银行定的利率。结果往往已被预期，真正影响市场的是意外的部分和对下一步的措辞。'],
  [/LPR/, 'The rate Chinese banks lend at to their best customers, set on the 20th of the month. Mortgages follow the five-year one.', '中国的银行给最优质客户的贷款利率，每月 20 日公布。房贷参考五年期。'],
  [/非农就业人口|私营部门就业人口|制造业就业人口/, 'Jobs added or lost outside farming in a month, from a survey of employers. The most watched figure on the US economy; the two months before are revised with it.', '一个月内非农部门增减的就业岗位，来自对雇主的调查。这是最受关注的美国数据，同时会修正前两个月。'],
  [/ADP/, 'Private jobs counted from the payrolls ADP runs. It comes two days before the official report and often differs from it.', '根据 ADP 处理的工资单统计的私营就业。比官方报告早两天，但两者经常不一致。'],
  [/JOLTS|求才求职/, 'How many jobs are open. Many openings for each person out of work mean that wages may rise faster.', '职位空缺的数量。每个失业者对应的空缺越多，工资上涨的压力越大。'],
  [/失业救济|失业金申请/, 'People who asked for unemployment benefit. It comes every week, so it is one of the first places where a turn in the labour market shows.', '申请失业救济的人数。每周公布，是劳动力市场转向时最早能看到的信号之一。'],
  [/参与率/, 'The share of people of working age who have a job or look for one. A rise can lift unemployment and jobs at the same time.', '劳动年龄人口中有工作或正在找工作的比例。它上升时，失业率和就业可能同时上升。'],
  [/失业率/, 'The share of those who want to work and have no job. It can fall because people stop looking, so it is read together with the participation rate.', '想工作却没有工作的人所占比例。有人放弃找工作时它也会下降，所以要和劳动参与率一起看。'],
  [/就业|裁员|招聘/, 'The state of the labour market. More work means more income and spending, and more pressure on wages.', '反映劳动力市场的状况。就业越多，收入和消费越多，工资压力也越大。'],
  [/工资|薪资|劳动力成本|现金收入/, 'What work costs. Wages that rise faster than output per hour tend to push prices up.', '劳动力的价格。工资涨得比生产率快，往往会推高物价。'],
  [/零售(?!库存)|家庭支出|消费支出|个人消费/, 'What households spend. Consumption is the largest part of most economies, so a surprise here changes the view on growth.', '居民的消费支出。消费在多数经济体里占比最大，出现意外会改变对增长的看法。'],
  [/消费者(信心|现况|预期)|家庭消费者/, 'How households see their finances and the economy, from a survey. It hints at spending to come, but moods and purchases do not always agree.', '居民对自身财务和经济的看法，来自调查。能提示未来的消费，但心情和实际购买并不总是一致。'],
  [/PMI|ISM/, 'A survey of purchasing managers. Above 50 more of them report growth than decline, below 50 the reverse. It comes out early in the month, before the hard figures.', '对采购经理的调查。高于 50 表示报告扩张的多于收缩的，低于 50 则相反。月初就公布，早于各种实际数据。'],
  [/全国活动指数/, 'One number made of 85 monthly figures on output, jobs, spending and orders. Zero is growth at its long-run average, below zero is slower.', '由 85 项月度数据（产出、就业、消费、订单）合成的一个数。0 表示按长期平均速度增长，低于 0 表示更慢。'],
  [/IFO|ZEW|Sentix|景气|信心|乐观|前景|现况|联储.*指数|订单差值/, 'A survey among companies, investors or economists about business now and in the coming months. Early to come out, but it is opinion and not output.', '对企业、投资者或经济学家的调查，问的是现在和未来几个月的经营状况。公布得早，但反映的是看法而不是产出。'],
  [/设备(使用|利用)/, 'How much of what the plants could make they really make. Close to the limit, prices tend to rise and new plants are built.', '工厂实际产出占最大产能的比例。接近上限时，价格容易上涨，企业也会扩建。'],
  [/工业产出|制造业产出|工业增加值|建筑业产出/, 'What factories, mines and utilities produced. It moves more with the cycle than services do.', '工厂、矿山和公用事业的产出。它比服务业更随经济周期波动。'],
  [/订单|装船|工业销售/, 'Orders placed with manufacturers are work for the coming months; shipments and sales are what has left the plants. Aircraft make the total jump, so the figure without transport says more.', '制造商收到的订单是未来几个月的活，装船和销售则是已经出厂的。飞机订单会让总数大起大落，所以剔除运输类的更能说明问题。'],
  [/新屋|成屋|营建|房价|房产|抵押贷款|房地产/, 'The housing market, which feels a change of interest rates first and pulls building, furniture and lending along with it.', '房地产市场对利率变化最敏感，并会带动建筑、家居和贷款。'],
  [/贸易|经常帐|出口|进口/, 'What a country sells abroad against what it buys. Exports show demand in the world, imports demand at home.', '一国卖到国外和从国外买入的对比。出口反映全球需求，进口反映国内需求。'],
  [/原油|汽油|精炼油|天然气|钻井|精炼厂/, 'Stocks and output of energy. A larger draw from stocks than expected usually lifts the price of oil or gas, a build lowers it.', '能源的库存和产量。库存降幅超出预期通常会推高油气价格，库存增加则相反。'],
  [/货币供应|货币存量|基础货币|社会融资|贷款|信贷/, 'How much money and credit is about. In China new lending is read as a measure of how much support the economy gets.', '市场上有多少货币和信贷。在中国，新增贷款和社融常被当作政策支持力度的指标。'],
  [/库存/, 'Goods waiting to be sold. Stocks that grow faster than sales can mean less production later.', '等待出售的货物。库存增长快于销售，可能意味着以后减产。'],
  [/资本(净)?流入|购买|买入|买进|净买/, 'Money that crosses the border for shares and bonds; shows whether a country finds buyers for its securities.', '为购买股票和债券而跨境流动的资金，反映一国的证券是否有人买。'],
];

const OFFICES: ReadonlyArray<readonly [string, RegExp, string, string]> = [
  ['US', /芝加哥联储/, 'Federal Reserve Bank of Chicago', '芝加哥联储'],
  ['US', /纽约联储/, 'Federal Reserve Bank of New York', '纽约联储'],
  ['US', /费城联储/, 'Federal Reserve Bank of Philadelphia', '费城联储'],
  ['US', /里士满联储/, 'Federal Reserve Bank of Richmond', '里士满联储'],
  ['US', /达拉斯联储/, 'Federal Reserve Bank of Dallas', '达拉斯联储'],
  ['US', /堪萨斯联储/, 'Federal Reserve Bank of Kansas City', '堪萨斯联储'],
  ['US', /PCE|个人(消费|收入)|GDP|经常帐/, 'Bureau of Economic Analysis', '美国经济分析局'],
  ['US', /ADP/, 'ADP', 'ADP'],
  ['US', /ISM/, 'Institute for Supply Management', '美国供应管理协会（ISM）'],
  ['US', /密歇根/, 'University of Michigan', '密歇根大学'],
  ['US', /谘商会/, 'The Conference Board', '世界大型企业联合会'],
  ['US', /EIA/, 'Energy Information Administration', '美国能源信息署'],
  ['US', /失业救济/, 'Department of Labor', '美国劳工部'],
  ['US', /FOMC/, 'Federal Reserve', '美联储'],
  ['US', /CPI|PPI|非农|失业率|JOLTS|平均每|(进|出)口价格|就业人口|劳动力/, 'Bureau of Labor Statistics', '美国劳工统计局'],
  ['US', /成屋/, 'National Association of Realtors', '全美房地产经纪人协会'],
  ['US', /零售|新屋|营建|订单|库存|贸易/, 'Census Bureau', '美国人口普查局'],
  ['US', /工业产出|设备/, 'Federal Reserve', '美联储'],
  ['CN', /LPR|货币供应|社会融资|人民币贷款|外汇储备/, 'People’s Bank of China', '中国人民银行'],
  ['CN', /出口|进口|贸易/, 'General Administration of Customs', '海关总署'],
  ['CN', /CPI|PPI|GDP|官方|工业|零售|投资|失业/, 'National Bureau of Statistics', '国家统计局'],
  ['EU', /ZEW/, 'ZEW', 'ZEW'],
  ['EU', /Sentix/, 'Sentix', 'Sentix'],
  ['EU', /景气|信心/, 'European Commission', '欧盟委员会'],
  ['EU', /欧洲央行|货币供应/, 'European Central Bank', '欧洲中央银行'],
  ['EU', /CPI|GDP|失业|零售|工业|贸易/, 'Eurostat', '欧盟统计局'],
];

const zh = (): boolean => getLang() === 'zh';

export function aboutFigure(e: Pick<EconomicEvent, 'name'>): string {
  const hit = TEXTS.find(([re]) => re.test(e.name));
  return hit ? hit[zh() ? 2 : 1] : '';
}

/** Who publishes it, where we are sure */
export function officeOf(e: Pick<EconomicEvent, 'name' | 'country'>): string {
  if (/标普全球|S&P/.test(e.name)) return 'S&P Global';
  const hit = OFFICES.find(([country, re]) => country === e.country && re.test(e.name));
  return hit ? hit[zh() ? 3 : 2] : '';
}
