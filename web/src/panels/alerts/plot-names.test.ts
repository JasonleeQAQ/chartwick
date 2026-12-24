// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import { loadPlotNames } from '../../indicators/plot-names';
import type { AlertCondition, AlertOperand } from '../../net/types';
import { closeAllOverlays } from '../../ui/overlay';
import { conditionRows, type ConditionHost } from './condition';
import type { Draft, ScriptFacts } from './draft';
import { conditionText } from './format';
import { messageField } from './message-field';

const basis: AlertOperand = { type: 'plot', indicatorId: 'lib:bollinger', plot: 0, plotTitle: 'Basis' };
const facts: ScriptFacts = { title: 'BB', plots: [{ index: 0, title: 'Basis' }, { index: 1, title: 'Upper' }], conditions: [], alertCalls: false, strategy: false, inputs: [], last: {} };
const crossing = (left: AlertOperand): AlertCondition => ({ left, op: 'crossing', right: { type: 'value', value: 1 } });

beforeEach(async () => {
  setLang('zh');
  await loadPlotNames();
});
afterEach(() => {
  closeAllOverlays();
  document.body.replaceChildren();
  setLang('en');
});

it('an alert tells the plot in Chinese and keeps the name it is found by', () => {
  expect(conditionText(crossing(basis))).toContain('中轨');
  expect(conditionText(crossing({ ...basis, indicatorId: 'user:mine' }))).toContain('Basis');

  let saved: AlertCondition | undefined;
  const host = { change: (c: AlertCondition) => (saved = c), facts: () => facts, count: () => 1, chart: null, sources: () => [], levels: () => null, price: () => 1, tf: () => '1h', trigger: () => 'once', many: () => false, sample: () => 'US:AAPL' } as unknown as ConditionHost;
  document.body.append(conditionRows(host, crossing(basis), 0));
  const select = [...document.querySelectorAll('select')].find((s) => s.dataset.f?.endsWith('left.plot'))!;
  expect([...select.options].map((o) => o.text)).toEqual(['中轨', '上轨']);
  select.value = 'plot:1';
  select.dispatchEvent(new Event('change'));
  expect(saved?.left).toMatchObject({ plot: 1, plotTitle: 'Upper' });
});

it('a placeholder is offered in Chinese and written as the server reads it', () => {
  let text = '';
  const draft = { conditions: [crossing(basis)] } as unknown as Draft;
  document.body.append(messageField({ value: () => text, change: (v) => (text = v), draft: () => draft, facts: () => facts }).el());
  document.querySelector<HTMLElement>('[data-f="placeholder"]')!.click();
  [...document.querySelectorAll<HTMLElement>('.menu [data-item]')].find((x) => x.textContent?.includes('上轨'))!.click();
  expect(text).toBe('{{plot("Upper")}}');
});
