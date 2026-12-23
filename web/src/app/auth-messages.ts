import { defineMessages } from '../core/i18n';

/** Signing in and the password */
export default defineMessages({
  en: {
    'auth.setup.title': 'Chartwick — first start',
    'auth.setup.text': 'Enter the one-time setup code from data/setup-code and choose a strong password (at least 12 characters).',
    'auth.login.text': 'Sign in with your password to open your charts.',
    'auth.code': 'Setup code',
    'auth.code.hint': 'Paste the one-time code',
    'auth.password': 'Password',
    'auth.password.new': 'New password (at least 12 characters)',
    'auth.password.confirm': 'Confirm password',
    'auth.password.current': 'Current password',
    'auth.setup.go': 'Set password and continue',
    'auth.login.go': 'Sign in',
    'auth.err.short': 'The password must have at least 12 characters.',
    'auth.err.match': 'The passwords do not match.',
    'account.password.go': 'Update password',
  },
  zh: {
    'auth.setup.title': 'Chartwick — 首次启动',
    'auth.setup.text': '输入 data/setup-code 里的一次性设置码，并设定密码（至少 12 个字符）。',
    'auth.login.text': '输入密码，打开你的图表。',
    'auth.code': '设置码',
    'auth.code.hint': '粘贴一次性设置码',
    'auth.password': '密码',
    'auth.password.new': '新密码（至少 12 个字符）',
    'auth.password.confirm': '确认密码',
    'auth.password.current': '当前密码',
    'auth.setup.go': '设定密码并继续',
    'auth.login.go': '登录',
    'auth.err.short': '密码至少需要 12 个字符。',
    'auth.err.match': '两次输入的密码不一致。',
    'account.password.go': '更新密码',
  },
});
