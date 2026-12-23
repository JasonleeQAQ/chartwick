import { expect, it } from 'vitest';
import { barOf, isFor, keyBytes, type Surroundings } from './support';

const chrome: Surroundings = { secure: true, agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/149.0 Safari/537.36', touches: 0, installed: false, able: true, permission: 'default' };
const iPhone = { ...chrome, agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Version/18.5 Mobile/15E148 Safari/604.1', touches: 5, able: false };
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.5 Safari/605.1.15';

it('says what stands in the way', () => {
  expect(barOf(chrome)).toBeNull();
  expect(barOf({ ...chrome, touches: 10 })).toBeNull();
  expect(barOf({ ...chrome, secure: false, able: false })).toBe('insecure');
  expect(barOf({ ...chrome, able: false })).toBe('missing');
  expect(barOf({ ...chrome, permission: 'denied' })).toBe('denied');
  expect(barOf(iPhone)).toBe('install');
  expect(barOf({ ...iPhone, agent: mac })).toBe('install'); // an iPad
  expect(barOf({ ...iPhone, installed: true })).toBe('missing'); // too old
  expect(barOf({ ...iPhone, installed: true, able: true })).toBeNull();
  expect(barOf({ ...chrome, agent: mac, able: false })).toBe('missing'); // a Mac
});

it('knows whose a subscription is', () => {
  const key = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const bytes = keyBytes(key);
  expect([bytes.length, bytes[0], bytes[64]]).toEqual([65, 4, 0x0f]);
  expect(isFor(key, { options: { applicationServerKey: bytes.buffer } })).toBe(true);
  const other = bytes.slice();
  other[9] ^= 1;
  expect(isFor(key, { options: { applicationServerKey: other.buffer } })).toBe(false);
  expect(isFor(key, { options: { applicationServerKey: null } })).toBe(false);
});
