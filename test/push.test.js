import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createPublicKey, verify } from 'node:crypto';
import { encrypt, newVapidKeys, validSubscription, vapidHeader } from '../lib/webpush.js';
import { Push } from '../lib/push.js';
import { Alerter, currentAlerts, weeklyAlert, weeklyKey } from '../lib/alerts.js';
import { Store } from '../lib/store.js';
import { loadConfig } from '../lib/config.js';
import { buildState } from '../lib/state.js';
import { createApp } from '../server.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOON = Date.parse('2026-12-25T11:00:00Z');
const config = loadConfig({ APP_PASSWORD: 'en-lang-testkode', LOOP_SECRET: 'loop-hemmelighed-123' });

function device(name = 'a') {
  const ecdh = createECDH('prime256v1');
  return { endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: ecdh.generateKeys('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') } };
}

test('kryptering giver præcis eksemplet i RFC 8291', () => {
  const body = encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') });
  assert.equal(body.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('afsenderbeviset er gyldigt', () => {
  const keys = newVapidKeys();
  const [, head, claims, signature] = /t=([^.]+)\.([^.]+)\.([^,]+), k=/.exec(vapidHeader('https://web.push.apple.com/x', keys, 'https://eksempel.dk', NOON));
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: keys.jwk.x, y: keys.jwk.y }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://web.push.apple.com');
});

test('kun kendte varslingstjenester accepteres', () => {
  const ok = device();
  assert.ok(validSubscription(ok));
  for (const endpoint of ['http://web.push.apple.com/a', 'https://127.0.0.1/a', 'https://push.apple.com.ond.dk/a', 'https://fcm.googleapis.com:8080/a']) assert.ok(!validSubscription({ ...ok, endpoint }));
  assert.ok(!validSubscription(null));
});

const at = (now, { v = 6, trend = 'Flat', age = 0, loopAge = 0, site = null, sensor = null } = {}) => ({
  ...buildState({ config, now, sources: {} }),
  readings: v === null ? [] : [{ t: now - age * MIN, v, trend }],
  loop: { t: loopAge === null ? null : now - loopAge * MIN }, siteChanged: site, sensorStarted: sensor,
});
const keys = (state) => currentAlerts(state).map((a) => a.key);

test('rigtige varsler ved rigtige tal', () => {
  assert.deepEqual(keys(at(NOON)), []);
  assert.deepEqual(keys(at(NOON, { v: 2.9 })), ['urgent-low']);
  assert.deepEqual(keys(at(NOON, { v: 3.8 })), ['low']);
  assert.deepEqual(keys(at(NOON, { v: 14 })), []);
  assert.deepEqual(keys(at(NOON, { v: 14.1 })), ['urgent-high']);
  assert.deepEqual(keys(at(NOON, { v: 2.9, age: 25, loopAge: 60 })), ['stale']);
  assert.deepEqual(keys(at(NOON, { loopAge: 31 })), ['loop']);
  assert.deepEqual(keys(at(NOON, { v: null, loopAge: null })), []);
  assert.equal(currentAlerts(at(NOON, { v: 2.9, trend: 'SingleDown' }))[0].body, '2,9 mmol/L, falder hurtigt');
});

test('udskiftning varsles om dagen og venter om natten', () => {
  const night = Date.parse('2026-12-25T02:00:00Z');
  assert.deepEqual(keys(at(NOON, { site: NOON - 65 * HOUR })), [`pump-${NOON - 65 * HOUR}-soon`]);
  assert.deepEqual(keys(at(NOON, { sensor: NOON - 241 * HOUR })), [`cgm-${NOON - 241 * HOUR}-overdue`]);
  assert.deepEqual(keys(at(night, { site: night - 65 * HOUR })), []);
});

function alerter(respond = () => 201) {
  const sent = [];
  let now = NOON;
  let state = {};
  const store = new Store(':memory:');
  const push = new Push(':memory:', { subject: 'https://eksempel.dk', now: () => now, fetch: async (url, o) => { const status = respond(url); if (status < 300) sent.push(o.headers.topic); return new Response(null, { status }); } });
  const poller = { state: () => at(now, state), report: () => ({ summary: null }) };
  const a = new Alerter({ poller, store, push });
  return { push, poller, sent, run: async (minutes, s) => { now += minutes * MIN; state = s; const before = sent.length; await a.check(); return sent.length - before; } };
}

test('gentager passende og larmer ikke omkring grænsen', async () => {
  const { push, run } = alerter();
  push.add(device());
  assert.equal(await run(0, { v: 3.8 }), 1);
  assert.equal(await run(5, { v: 4.0 }), 0);
  assert.equal(await run(5, { v: 3.8 }), 0);
  assert.equal(await run(5, { v: 3.7 }), 1);
  assert.equal(await run(1, { v: 2.9 }), 1, 'meget lavt sendes straks');
  assert.equal(await run(4, { v: 2.8 }), 0);
  assert.equal(await run(1, { v: 2.8 }), 1);
  assert.equal(await run(15, { v: 3.5, trend: 'SingleUp' }), 0, 'på vej op gentages ikke');
  assert.equal(await run(20, { v: 6 }), 0);
  assert.equal(await run(1, { v: 3.8, trend: 'FortyFiveUp' }), 1, 'ny episode');
  const site = NOON - 60 * HOUR;
  assert.equal(await run(300, { site }), 1);
  assert.equal(await run(60, { site }), 0);
});

test('mislykket afsendelse prøves igen, og afmeldte enheder fjernes', async () => {
  let status = 500;
  const { push, run } = alerter(() => status);
  push.add(device());
  assert.equal(await run(0, { v: 2.5 }), 0);
  status = 201;
  assert.equal(await run(1, { v: 2.5 }), 1);
  status = 410;
  await run(5, { v: 2.5 });
  assert.equal(push.devices().length, 0);
});

test('ugerapporten kommer mandag kl. 8 dansk tid, og kun én gang', async () => {
  const zone = 'Europe/Copenhagen';
  assert.equal(weeklyKey(Date.parse('2026-12-28T06:59:00Z'), zone), null);
  assert.equal(weeklyKey(Date.parse('2026-12-28T07:00:00Z'), zone), 'report-2026-12-28');
  assert.equal(weeklyKey(Date.parse('2026-07-06T06:00:00Z'), zone), 'report-2026-07-06', 'sommertid');
  assert.equal(weeklyKey(Date.parse('2026-12-29T09:00:00Z'), zone), null);

  const summary = { ranges: { inRange: 74.6 }, mean: 8, coverage: 95 };
  assert.equal(weeklyAlert('k', { summary, previous: { ranges: { inRange: 70 } }, lows: { count: 2 } }).body, 'I målområdet 75 % (ugen før 70 %), gennemsnit 8,0, 2 lave episoder.');
  assert.equal(weeklyAlert('k', { summary: { ...summary, coverage: 40 }, previous: null, lows: { count: 0 } }).body, 'I målområdet 75 %, gennemsnit 8,0, ingen lave episoder. Kun målinger 40 % af tiden.');
  assert.equal(weeklyAlert('k', { summary: null }), null);

  const { push, sent, run, poller } = alerter();
  push.add(device());
  poller.report = () => ({ summary, previous: null, lows: { count: 1 } });
  await run(0, {});
  assert.deepEqual(sent, [], 'fredag');
  await run(3 * 24 * 60, {});
  await run(1, {});
  assert.deepEqual(sent, ['report']);
  await run(7 * 24 * 60, {});
  assert.deepEqual(sent, ['report', 'report']);
  poller.report = () => { throw new Error('prøve'); };
  await run(7 * 24 * 60, { v: 2.5 });
  assert.deepEqual(sent.at(-1), 'glucose', 'fejl i rapporten stopper ikke andre varsler');
});

test('tilmelding kræver login', async (t) => {
  const store = new Store(':memory:');
  const push = new Push(':memory:', { subject: 'https://eksempel.dk', fetch: async () => new Response(null, { status: 201 }) });
  const server = createApp(config, { state: () => ({}) }, store, push).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  assert.equal((await post('/api/push', device())).status, 401);
  assert.equal(push.devices().length, 0);
  const cookie = (await post('/api/login', { password: 'en-lang-testkode' })).headers.get('set-cookie').split(';')[0];
  const mine = device();
  assert.equal((await post('/api/push', mine, cookie)).status, 204);
  assert.equal((await post('/api/push', { endpoint: 'https://ond.dk' }, cookie)).status, 400);
  assert.equal((await post('/api/push/test', { endpoint: mine.endpoint }, cookie)).status, 204);
  assert.equal((await post('/api/push/test', { endpoint: 'ukendt' }, cookie)).status, 502);
  assert.equal((await post('/api/push/remove', { endpoint: mine.endpoint }, cookie)).status, 204);
  assert.equal(push.devices().length, 0);
});
