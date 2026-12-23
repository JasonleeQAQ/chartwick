import { commands, type Command } from '../../core/commands';
import { t } from '../../core/i18n';
import { charts } from '../../chart/host';
import { toast } from '../../ui/toast';
import { indicatorsOf } from '../../indicators/manager';
import { nameOf, titleOf } from './look';

/** The names the script "world_economy" has for the indicators; a test of the server holds them together. */
export const OPTIONS: Record<string, string> = {
  'gdp': 'GDP',
  'growth': 'Real GDP growth',
  'growth-q': 'Real GDP growth, by quarter',
  'gdp-head': 'GDP per head',
  'gdp-ppp': 'GDP at purchasing power',
  'gdp-head-ppp': 'GDP per head at purchasing power',
  'industry-m': 'Industrial output, by month',
  'retail-m': 'Retail sales, by month',
  'investment': 'Investment',
  'savings': 'Savings',
  'research': 'Research and development',
  'inflation': 'Inflation',
  'inflation-m': 'Inflation, by month',
  'policy': 'Policy rate',
  'overnight': 'Overnight rate',
  'rate-3m': 'Three-month rate',
  'rate-10y': 'Ten-year government yield',
  'unemployment': 'Unemployment',
  'unemployment-m': 'Unemployment, by month',
  'participation': 'Labour force participation',
  'debt': 'Central government debt',
  'budget': 'Government budget balance',
  'taxes': 'Tax revenue',
  'military': 'Military spending',
  'account': 'Current account',
  'exports': 'Exports',
  'imports': 'Imports',
  'fdi': 'Foreign direct investment',
  'reserves': 'Reserves with gold',
  'market-cap': 'Value of listed companies',
  'population': 'Population',
  'population-growth': 'Population growth',
  'old': 'People aged 65 and over',
  'births': 'Births per woman',
  'life': 'Life expectancy',
  'urban': 'People in cities',
  'gini': 'Inequality of incomes (Gini)',
};

/** Puts a figure of a country below the bars of the chart, each value from the time it was out. */
export const chartCommand: Command = {
  id: 'economy.chart',
  title: 'ec.chart',
  category: 'view',
  icon: 'indicators',
  hidden: true,
  when: (raw) => charts.active() !== null && OPTIONS[(raw as { id?: string } | undefined)?.id ?? ''] !== undefined,
  run: (raw) => {
    const { code, id } = raw as { code: string; id: string };
    const chart = charts.active();
    const count = (): number => indicatorsOf(chart)?.list().length ?? 0;
    const before = count();
    commands.run('indicator.add', { chart, id: 'lib:world_economy', inputs: { Country: code, Figure: OPTIONS[id] } });
    if (count() > before) toast({ title: t('ec.charted', { name: `${nameOf(code)} · ${titleOf(id)}` }), action: { label: t('ec.charted.show'), run: () => commands.run('markets.close') }, timeout: 5000 });
  },
};
