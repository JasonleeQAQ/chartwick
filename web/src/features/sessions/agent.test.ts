import { expect, it } from 'vitest';
import { deviceOf } from './agent';

it.each([
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36', ['Chrome', '149', 'Windows', false]],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Edg/149.0.0.0', ['Edge', '149', 'Windows', false]],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1', ['Safari', '26', 'iPhone', true]],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/149.0.1 Mobile/15E148 Safari/604.1', ['Chrome', '149', 'iPhone', true]],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', ['Safari', '26', 'macOS', false]],
  ['Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36', ['Chrome', '149', 'Android', true]],
  ['Mozilla/5.0 (Linux; Android 16; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Safari/537.36', ['Samsung Internet', '29', 'Android', false]],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0', ['Firefox', '150', 'Linux', false]],
  ['curl/8.9', ['', '', '', false]],
  ['', ['', '', '', false]],
])('%s', (agent, [browser, version, os, phone]) => {
  expect(deviceOf(agent)).toEqual({ browser, version, os, phone });
});
