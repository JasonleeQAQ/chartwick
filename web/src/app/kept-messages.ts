import { defineMessages } from '../core/i18n';

export default defineMessages({
  en: {
    'app.kept': 'Your last changes are kept in this browser',
    'app.kept.offline': 'The server cannot be reached. They are sent by themselves as soon as it answers.',
    'app.kept.full': 'The disk of the server is full. They are stored by themselves as soon as there is room again.',
    'app.kept.readonly': 'The server cannot write to its disk. They are stored by themselves as soon as it can.',
    'app.kept.server': 'The server could not store them ({error}). They are sent again by themselves.',
    'app.kept.done': 'Your changes are stored',
  },
  zh: {
    'app.kept': '最近的修改先保存在这个浏览器里',
    'app.kept.offline': '连不上服务器。恢复连接后会自动发送。',
    'app.kept.full': '服务器的磁盘满了。有空间后会自动保存。',
    'app.kept.readonly': '服务器写不了磁盘。能写入后会自动保存。',
    'app.kept.server': '服务器没能保存（{error}）。会自动重新发送。',
    'app.kept.done': '修改已保存到服务器',
  },
});
