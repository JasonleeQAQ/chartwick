import { defineMessages } from '../../core/i18n';

/** What is said before the page is open, and by its store */
export default defineMessages({
  en: {
    'mkt.portfolio': 'Portfolios',
    'mkt.tab.portfolio': 'Portfolios',
    'pf.add': 'Add to portfolio…',
    'pf.marks': 'Portfolio trades on the chart',
    'pf.fromPaper': 'Take over into a portfolio…',
    'pf.undo.create': 'New portfolio {name}',
    'pf.undo.remove': 'Remove portfolio {name}',
    'pf.removed': '{name} was removed',
    'pf.notRemoved': '{name} could not be removed',
    'pf.notSaved': 'The change of {name} could not be saved',
    'pf.waits': 'No connection: the change is kept in this browser and sent later',
  },
  zh: {
    'mkt.portfolio': '投资组合',
    'mkt.tab.portfolio': '组合',
    'pf.add': '加入投资组合…',
    'pf.marks': '在图上标出组合的买卖',
    'pf.fromPaper': '转到投资组合…',
    'pf.undo.create': '新建组合 {name}',
    'pf.undo.remove': '删除组合 {name}',
    'pf.removed': '已删除 {name}',
    'pf.notRemoved': '没能删除 {name}',
    'pf.notSaved': '没能保存对 {name} 的修改',
    'pf.waits': '连不上服务器：修改先留在这个浏览器里，连上后再存',
  },
});
