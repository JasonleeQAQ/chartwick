import { t } from '../../core/i18n';
import { deviceOf } from './agent';
import './messages';

/** 'Chrome 149 on Windows', from a `User-Agent`. */
export function deviceName(agent: string): string {
  const { browser, version, os } = deviceOf(agent);
  const program = [browser, version].filter(Boolean).join(' ');
  return program && os ? t('sessions.device', { browser: program, os }) : program || os || t('sessions.unknown');
}
