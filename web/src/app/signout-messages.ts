import { defineMessages } from '../core/i18n';

export default defineMessages({
  en: {
    'signout.waits': 'You are still signed in here. The page signs out as soon as the server answers, or first thing when it is opened again. From another device you can end this session under “Signed-in devices”.',
    'signout.stay': 'Stay signed in',
    'signout.late': 'no answer',
  },
  zh: {
    'signout.waits': '你在这里仍处于登录状态。服务器一有响应就会退出登录；如果关掉页面，下次打开时会先退出登录。也可以在另一台设备的“已登录的设备”里结束这个会话。',
    'signout.stay': '保持登录',
    'signout.late': '没有响应',
  },
});
