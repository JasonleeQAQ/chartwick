import { defineMessages } from '../../core/i18n';

/** Texts of a script's log, which is shown in the editor and beside its tables. */
export default defineMessages({
  en: {
    'pine.console.none': 'Nothing here yet. log.info(), log.warning() and log.error() write to this console.',
    'pine.console.clear': 'Clear the console',
    'pine.line': 'line {line}',
    'pine.log.title': 'Log of the script',
    'pine.log.info': 'Info',
    'pine.log.warning': 'Warnings',
    'pine.log.error': 'Errors',
    'pine.log.search': 'Search messages',
    'pine.log.noMatch': 'No message fits the filter.',
    'pine.log.allLines': 'Show the messages of all lines again',
  },
  zh: {
    'pine.console.none': '还没有内容。log.info()、log.warning() 和 log.error() 会写到这里。',
    'pine.console.clear': '清空控制台',
    'pine.line': '第 {line} 行',
    'pine.log.title': '脚本日志',
    'pine.log.info': '信息',
    'pine.log.warning': '警告',
    'pine.log.error': '错误',
    'pine.log.search': '搜索信息',
    'pine.log.noMatch': '没有符合筛选条件的信息。',
    'pine.log.allLines': '重新显示所有行的信息',
  },
});
