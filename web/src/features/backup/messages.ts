import { defineMessages } from '../../core/i18n';

/** Texts of the commands; those of the dialogs come with them. */
export default defineMessages({
  en: {
    'backup.open': 'Back up and restore…',
    'layout.export': 'Save as a file',
    'layout.import': 'Layout from a file…',
    'backup.restore': 'Restore…',
    'backup.download': 'Save as a file',
    'backup.delete': 'Delete…',
    'backup.done': 'The backup is restored',
    'backup.done.kept': 'What was there before is under “Back up and restore”.',
    'backup.done.layout': 'The layout “{name}” is imported',
    'backup.unsent': 'The last change has not reached the server: it is not in the file, and an import may be written over by it',
    'backup.partly': '{n} entries could not be restored: {error}',
  },
  zh: {
    'backup.open': '备份与恢复…',
    'layout.export': '存成文件',
    'layout.import': '从文件导入布局…',
    'backup.restore': '恢复…',
    'backup.download': '存成文件',
    'backup.delete': '删除…',
    'backup.done': '备份已恢复',
    'backup.done.kept': '之前的内容可以在“备份与恢复”里找到。',
    'backup.done.layout': '布局“{name}”已导入',
    'backup.unsent': '最近的修改还没有传到服务器：文件里没有它，导入的内容也可能被它覆盖',
    'backup.partly': '有 {n} 项没能恢复：{error}',
  },
});
