import { defineMessages } from '../../core/i18n';

export default defineMessages({
  en: {
    'note.edit': 'Note on the symbol…',
    'note.show': 'Edit note…',
    'note.title': 'Note on {symbol}',
    'note.hint': 'What you want to remember about this symbol. Only you see it.',
    'note.when': 'Last changed {time}',
    'note.date': 'Insert date and price',
    'note.failed': 'The note could not be saved: {error}',
    'note.long': 'The note is too long.',
  },
  zh: {
    'note.edit': '写备注…',
    'note.show': '修改备注…',
    'note.title': '{symbol} 的备注',
    'note.hint': '写下关于这个代码要记住的内容，只有你自己能看到。',
    'note.when': '最后修改：{time}',
    'note.date': '插入日期和价格',
    'note.failed': '备注保存失败：{error}',
    'note.long': '备注太长了。',
  },
});
