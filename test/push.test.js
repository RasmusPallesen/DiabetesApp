import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createPublicKey, verify } from 'node:crypto';
import { encrypt, newVapidKeys, validSubscription, vapidHeader } from '../lib/webpush.js';
import { Push } from '../lib/push.js';
import { Alerter, currentAlerts, weeklyAlert, weeklyKey } from '../lib/alerts.js';
import { Store } from '../lib/store.js';
import { loadConfig } from '../lib/config.js';
import { buildState, loopStatus, lowSoon, mmol } from '../lib/state.js';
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

const at = (now, { v = 6, trend = 'Flat', age = 0, loopAge = 0, site = null, sensor = null, soon = null, left = null, mode = null, more = {} } = {}) => ({
  ...buildState({ config, now, sources: {} }),
  readings: v === null ? [] : [{ t: now - age * MIN, v, trend }],
  loop: { t: loopAge === null ? null : now - loopAge * MIN, ...more }, lowSoon: soon, insulinLeft: left, loopMode: mode, siteChanged: site, sensorStarted: sensor,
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
  // En time før kommer hele døgnet og i stedet for det almindelige varsel.
  assert.deepEqual(keys(at(night, { site: night - 71 * HOUR, sensor: night - 239.5 * HOUR })), [`pump-${night - 71 * HOUR}-final`, `cgm-${night - 239.5 * HOUR}-final`]);
  assert.deepEqual(keys(at(night, { site: night - 70.9 * HOUR })), []);
  assert.deepEqual(keys(at(night, { site: night - 72 * HOUR })), []);
  assert.equal(currentAlerts(at(NOON, { site: NOON - 71.25 * HOUR }))[0].body, 'Pumpen skal skiftes om 45 min.');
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

const falling = (values, { predicted = [], loopAge = 1 } = {}) => {
  const readings = values.map((mgdl, i) => ({ t: NOON - (values.length - 1 - i) * 5 * MIN, mgdl, v: mmol(mgdl), trend: 'SingleDown' }));
  const loop = { t: loopAge === null ? null : NOON - loopAge * MIN, prediction: predicted.map((v, i) => ({ t: NOON + i * 5 * MIN, v })) };
  return lowSoon(readings, loop, config.limits, NOON);
};

test('lavt på vej findes i Loops prognose og i selve faldet', () => {
  assert.deepEqual(falling([90, 90, 90, 90], { predicted: [5, 4.5, 4, 3.6, 3.4, 3.7, 4.2] }), { v: 3.4, at: NOON + 20 * MIN, urgent: false, by: 'loop' });
  assert.equal(falling([90, 90, 90, 90], { predicted: [5, 4, 3.5, 2.8] }).urgent, true);
  assert.equal(falling([90, 90, 90, 90], { predicted: [5, 5, 5, 5, 5, 5, 4, 3.5] }), null, 'længere end 30 minutter frem');
  assert.equal(falling([90, 90, 90, 90], { predicted: [5, 3.5], loopAge: 40 }), null, 'gammel prognose bruges ikke');
  // 4,4 og hurtigt fald, mens Loop regner med mad
  assert.deepEqual(falling([115, 103, 91, 79], { predicted: [4.4, 5, 6] }), { v: 3.1, at: NOON + 10 * MIN, urgent: false, by: 'trend' });
  assert.equal(falling([139, 130, 121, 112], { predicted: [6.2, 6, 6] }), null, 'langt fra lavt');
  assert.equal(falling([124, 115, 106, 97], { loopAge: null }).by, 'trend', 'uden Loop ses 20 minutter frem');
  assert.equal(falling([115, 95, 78, 79], { predicted: [4.4, 5] }), null, 'faldet er stoppet');
  assert.equal(falling([80, 72, 65, 60], { predicted: [3.3, 3] }), null, 'er allerede lavt');
});

test('varsel før lavt kommer én gang og ikke lige efter et lavt', async () => {
  const { push, run } = alerter();
  push.add(device());
  const soon = { v: 4.6, soon: { v: 3.5, at: NOON + 9 * HOUR, urgent: false, by: 'loop' } };
  assert.equal(await run(0, soon), 1);
  assert.equal(await run(10, { v: 4.6 }), 0);
  assert.equal(await run(5, soon), 0, 'prognosen svinger');
  assert.equal(await run(1, { v: 4.4, soon: { ...soon.soon, v: 2.8, urgent: true } }), 1, 'bliver alvorligt');
  assert.equal(await run(5, { v: 3.8 }), 1);
  assert.equal(await run(10, { v: 4.1, soon: soon.soon }), 0, 'på vej ud af et lavt');
  assert.equal(await run(40, { v: 6 }), 0);
  assert.equal(await run(1, soon), 1, 'ny episode');
  assert.match(currentAlerts(at(NOON, { v: 4.4, trend: 'DoubleDown', soon: { v: 2.8, at: NOON + 20 * MIN, urgent: true, by: 'loop' } }))[0].body, /^4,4 mmol\/L, falder meget hurtigt\. Loop forventer 2,8 om 20 min\.$/);
});

test('pumpe på pause og fejl i Loop varsles, når det varer ved', () => {
  const pump = (minutes, extra) => ({ pump: { t: NOON, suspended: true, suspendedSince: NOON - minutes * MIN }, ...extra });
  assert.deepEqual(keys(at(NOON, { more: pump(5) })), []);
  assert.deepEqual(keys(at(NOON, { more: pump(10) })), ['suspended']);
  assert.deepEqual(keys(at(NOON, { more: pump(20, { failed: true, failedSince: NOON - 20 * MIN }) })), ['suspended']);
  assert.deepEqual(keys(at(NOON, { more: { failed: true, failedSince: NOON - 10 * MIN } })), []);
  assert.deepEqual(keys(at(NOON, { more: { failed: true, failedSince: NOON - 15 * MIN } })), ['loop-failed']);
  assert.deepEqual(keys(at(NOON, { age: 25, more: { failed: true, failedSince: NOON - 15 * MIN } })), ['stale']);
  const rows = [0, 5, 10, 15, 20].map((m) => ({ created_at: new Date(NOON - m * MIN).toISOString(), loop: { failureReason: m < 15 }, pump: { suspended: m < 10 } }));
  const s = loopStatus(rows);
  assert.deepEqual([s.failedSince, s.pump.suspendedSince], [NOON - 10 * MIN, NOON - 5 * MIN]);
  assert.equal(loopStatus(rows.slice(3)).failedSince, null);
});

test('lidt insulin varsles én gang pr. trin, og det første venter til dag', async () => {
  const night = Date.parse('2026-12-25T02:00:00Z');
  const left = (units, over = false) => ({ left: { units, over } });
  assert.deepEqual(keys(at(night, left(15))), []);
  assert.deepEqual(keys(at(night, left(8))), ['insulin-overdue']);
  assert.deepEqual(keys(at(NOON, left(50, true))), []);
  const { push, run } = alerter();
  push.add(device());
  assert.equal(await run(0, left(18)), 1);
  assert.equal(await run(60, left(15)), 0);
  assert.equal(await run(60, left(9)), 1);
  assert.equal(await run(60, left(5)), 0);
  assert.equal(await run(60, left(50, true)), 0);
  assert.equal(await run(60, left(19)), 1, 'ny pumpe');
});

test('Closed Loop slået fra varsles straks, hver tredje time og igen næste gang', async () => {
  const { push, sent, run } = alerter();
  push.add(device());
  assert.equal(await run(0, { mode: 'auto' }), 0);
  assert.equal(await run(1, { mode: 'manual' }), 1);
  assert.equal(await run(60, { mode: null }), 0);
  assert.equal(await run(60, { mode: 'manual' }), 0, 'mistet forbindelse er ikke en ny hændelse');
  assert.equal(await run(60, { mode: 'manual' }), 1, 'påmindelse');
  assert.equal(await run(5, { mode: 'auto' }), 0);
  assert.equal(await run(1, { mode: 'manual' }), 1);
  assert.deepEqual([...new Set(sent)], ['loop-mode']);
});
