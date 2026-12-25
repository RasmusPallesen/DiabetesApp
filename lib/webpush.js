// Web Push uden pakker: kryptering efter RFC 8291 og afsenderbevis (VAPID) efter RFC 8292.
// Apple og Google kan ikke læse indholdet, kun telefonen kan.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64 = (data) => Buffer.from(data).toString('base64url');
const raw = (text) => Buffer.from(text, 'base64url');
const hkdf = (key, salt, info, length) => Buffer.from(hkdfSync('sha256', key, salt, info, length));

export function newVapidKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { jwk, publicKey: b64(Buffer.concat([Buffer.from([4]), raw(jwk.x), raw(jwk.y)])) };
}

export function encrypt(text, { p256dh, auth }, { salt = randomBytes(16), privateKey } = {}) {
  const ecdh = createECDH('prime256v1');
  if (privateKey) ecdh.setPrivateKey(privateKey); else ecdh.generateKeys();
  const receiver = raw(p256dh);
  const sender = ecdh.getPublicKey();
  const secret = hkdf(ecdh.computeSecret(receiver), raw(auth), Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]), 32);
  const key = hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = hkdf(secret, salt, 'Content-Encoding: nonce\0', 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([sender.length]), sender, cipher.update(text, 'utf8'), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

export function vapidHeader(endpoint, vapid, subject, now) {
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject };
  const token = `${b64('{"typ":"JWT","alg":"ES256"}')}.${b64(JSON.stringify(claims))}`;
  const signature = sign('sha256', Buffer.from(token), { key: createPrivateKey({ key: vapid.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${token}.${b64(signature)}, k=${vapid.publicKey}`;
}

const HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

// Serveren må kun kunne sendes hen til de kendte varslingstjenester.
export function validSubscription(sub) {
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === 'https:' && !url.port && HOSTS.some((h) => h.test(url.hostname)) && sub.endpoint.length < 1000
      && raw(sub.keys.p256dh).length === 65 && raw(sub.keys.auth).length === 16;
  } catch { return false; }
}
