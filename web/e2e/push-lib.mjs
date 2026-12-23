import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';

/** What a push service and a browser do, written from the RFCs without any code of the server. */

const url64 = (b) => Buffer.from(b).toString('base64url');

/** A browser with an address at a push service. */
export function makeReceiver(endpoint) {
  const ecdh = createECDH('prime256v1');
  const key = ecdh.generateKeys();
  const secret = randomBytes(16);
  return {
    endpoint,
    keys: { p256dh: url64(key), auth: url64(secret) },
    /** RFC 8291 and 8188 */
    read(body) {
      const [salt, size, n] = [body.subarray(0, 16), body.readUInt32BE(16), body[20]];
      const sender = body.subarray(21, 21 + n);
      const text = body.subarray(21 + n);
      if (text.length > size || body.length > 4096) throw new Error(`${body.length} bytes in records of ${size}`);
      const hkdf = (ikm, s, info, length) => Buffer.from(hkdfSync('sha256', ikm, s, info, length));
      const ikm = hkdf(ecdh.computeSecret(sender), secret, Buffer.concat([Buffer.from('WebPush: info\0'), key, sender]), 32);
      const open = createDecipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12));
      open.setAuthTag(text.subarray(-16));
      const plain = Buffer.concat([open.update(text.subarray(0, -16)), open.final()]);
      const end = plain.lastIndexOf(2);
      if (end < 0 || plain.subarray(end + 1).some((b) => b !== 0)) throw new Error('not the last record');
      return plain.subarray(0, end).toString('utf8');
    },
  };
}

/** The claims of the token in the header, once its signature is right for the key in it (RFC 8292). */
export function readToken(header) {
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(\S+)$/.exec(header);
  if (!m) throw new Error(`no token: ${header}`);
  const [, head, claims, sig, k] = m;
  const point = Buffer.from(k, 'base64url');
  const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: url64(point.subarray(1, 33)), y: url64(point.subarray(33)) } });
  if (!verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))) throw new Error('the signature is wrong');
  return { key: k, alg: JSON.parse(Buffer.from(head, 'base64url')).alg, ...JSON.parse(Buffer.from(claims, 'base64url')) };
}

/** The browser of the tests refuses notifications whatever it is told, so the page counts what it would show. */
export function fakeNotifications() {
  window.shown = 0;
  window.permission = 'granted';
  window.Notification = class extends EventTarget {
    static get permission() { return window.permission; }
    static async requestPermission() { return window.permission; }
    constructor() { super(); window.shown++; }
    close() {}
  };
}

/** The same in the service worker, with the rules of the browser that a mistake would break. */
export function fakeWorkerNotifications() {
  self.notes = [];
  ServiceWorkerRegistration.prototype.showNotification = async (title, o = {}) => {
    if (o.renotify && !o.tag) throw new TypeError('renotify needs a tag');
    if (o.silent && o.vibrate) throw new TypeError('silent with vibrate');
    const note = { title, ...structuredClone(o), close: () => { self.notes = self.notes.filter((n) => n !== note); } };
    self.notes = [...self.notes.filter((n) => n.tag !== o.tag), note];
  };
}

/**
 * Stands in for the browser's own subscription, which would ask a real push service for an address.
 * Runs in the page; what it keeps outlives a reload, as the real one does.
 */
export function fakeSubscription(give) {
  const KEY = 'test.push';
  const bytes = (k) => Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const of = (s) => ({
    endpoint: s.endpoint,
    options: { userVisibleOnly: true, applicationServerKey: bytes(s.key).buffer },
    toJSON: () => ({ endpoint: s.endpoint, expirationTime: null, keys: s.keys }),
    unsubscribe: async () => { localStorage.removeItem(KEY); return true; },
  });
  PushManager.prototype.getSubscription = async () => { const s = localStorage.getItem(KEY); return s ? of(JSON.parse(s)) : null; };
  PushManager.prototype.subscribe = async ({ userVisibleOnly, applicationServerKey }) => {
    if (window.noPushService) throw new DOMException('Registration failed - push service error', 'AbortError');
    if (!userVisibleOnly) throw new Error('userVisibleOnly is missing');
    const s = { ...give, key: btoa(String.fromCharCode(...applicationServerKey)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '') };
    localStorage.setItem(KEY, JSON.stringify(s));
    return of(s);
  };
}
