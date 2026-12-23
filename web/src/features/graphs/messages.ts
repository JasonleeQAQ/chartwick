import { defineMessages } from '../../core/i18n';

/** Of the commands; the page has its own. */
export default defineMessages({
  en: {
    'mkt.graphs': 'Fundamentals',
    'mkt.tab.graphs': 'Fundamentals',
    'gr.add': 'Compare the figures of its reports',
    'gr.addMany': 'Compare the figures of {n} companies',
    'gr.full': 'There is room for {n} companies. Take one away first.',
    'gr.full.figures': 'There is room for {n} figures. Take one away first.',
  },
  zh: {
    'mkt.graphs': '基本面对比',
    'mkt.tab.graphs': '基本面',
    'gr.add': '对比它的财报数字',
    'gr.addMany': '对比 {n} 家公司的财报数字',
    'gr.full': '最多放 {n} 家公司，请先去掉一家。',
    'gr.full.figures': '最多放 {n} 项指标，请先去掉一项。',
  },
});
