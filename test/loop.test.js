import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp } from '../server.js';
import { loadConfig } from '../lib/config.js';
import { Poller } from '../lib/poller.js';
import { Store } from '../lib/store.js';

// Formater og rækkefølge følger LoopKit/NightscoutKit og LoopKit/NightscoutService.
const NOW = Date.parse('2026-12-25T10:00:00Z');
const MIN = 60_000;
const iso = (minutes) => new Date(NOW + minutes * MIN).toISOString().replace('.000', '');
const env = { APP_PASSWORD: 'en-lang-testkode', LOOP_SECRET: 'loop-hemmelighed-123' };
const sha1 = (s) => createHash('sha1').update(s).digest('hex');

async function setup(t, extra = {}, fetchStub) {
  const config = loadConfig({ ...env, ...extra });
  const store = new Store(':memory:', () => NOW);
  const poller = new Poller(config, { now: () => NOW, store, fetch: fetchStub });
  const server = createApp(config, poller, store).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); store.close(); });
  const call = (method, path, body, secret = env.LOOP_SECRET) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers: { 'content-type': 'application/json', accept: 'application/json', 'api-secret': sha1(secret) },
    body: body && JSON.stringify(body),
  });
  const send = async (method, path, body) => {
    const res = await call(method, path, body);
    assert.equal(res.status, 200);
    return res.json();
  };
  return { call, send, store, poller };
}

const bolus = (over) => ({ created_at: iso(-10), timestamp: iso(-10), enteredBy: 'loop://iPhone', eventType: 'Correction Bolus', type: 'normal', syncIdentifier: '74656d70', insulin: 1, programmed: 5, unabsorbed: 0, duration: 1.5, automatic: false, ...over });

test('kun den rigtige nøgle giver adgang', async (t) => {
  const { call } = await setup(t);
  assert.equal((await call('GET', '/api/v1/experiments/test')).status, 200);
  assert.equal((await call('GET', '/api/v1/experiments/test', null, 'forkert')).status, 401);
  assert.equal((await call('POST', '/api/v1/entries', [], 'forkert')).status, 401);
  assert.equal((await call('GET', '/api/v1/entries')).status, 404);
  assert.equal((await call('POST', '/api/v1/constructor', [])).status, 404);
});

test('en hel omgang fra Loop ender på skærmen', async (t) => {
  const { send, poller } = await setup(t);
  assert.equal(poller.state().sources.loop.okAt, null);
  const entries = [10, 5, 0].map((m, i) => ({ date: NOW - m * MIN + 0.25, dateString: iso(-m), device: 'Dexcom', type: 'sgv', sgv: 108 + i * 9, trend: 4, direction: 'Flat' }));
  assert.equal((await send('POST', '/api/v1/entries', entries)).length, 3);
  await send('POST', '/api/v1/profile', [{ defaultProfile: 'Default', startDate: iso(-9000), mills: '1', units: 'mmol/L', loopSettings: { deviceToken: 'fortroligt' }, store: { Default: { timezone: 'ETC/GMT-1', basal: [{ time: '00:00', value: 0.7, timeAsSeconds: 0 }] } } }]);
  await send('POST', '/api/v1/devicestatus', [{
    device: 'loop://iPhone', created_at: iso(0),
    loop: { name: 'Loop', version: '3.14', timestamp: iso(0), iob: { timestamp: iso(0), iob: 2.25 }, cob: { timestamp: iso(0), cob: 18 }, predicted: { startDate: iso(0), values: [126, 144] }, enacted: { rate: 0 } },
    pump: { clock: iso(0), pumpID: 'x', reservoir: 40.5, suspended: false }, uploader: { name: 'iPhone', battery: 77 }, override: { timestamp: iso(0), active: false },
  }]);
  await send('POST', '/api/v1/treatments', [
    { eventType: 'Temp Basal', created_at: iso(-20), temp: 'absolute', rate: 1.4, absolute: 1.4, duration: 30, automatic: true, syncIdentifier: 'b1' },
    { eventType: 'Site Change', created_at: iso(-600), enteredBy: 'loop://iPhone' },
    { eventType: 'Sensor Start', created_at: iso(-3000), notes: 'SensorID: 1' },
  ]);
  const s = poller.state();
  assert.deepEqual(s.readings.map((r) => r.v), [6, 6.5, 7]);
  assert.deepEqual([s.loop.iob, s.loop.cob, s.loop.pump.reservoir, s.loop.phoneBattery, s.loop.failed], [2.25, 18, 40.5, 77, false]);
  assert.equal(s.loop.prediction[1].v, 8);
  assert.deepEqual([s.basal.at(-1).rate, s.basal[0].rate], [1.4, 0.7]);
  assert.deepEqual([s.siteChanged, s.sensorStarted], [NOW - 600 * MIN, NOW - 3000 * MIN]);
  assert.equal(s.sources.loop.okAt, NOW);
});

test('en bolus, der sendes igen som færdig, tælles kun én gang', async (t) => {
  const { send, poller } = await setup(t);
  const [first] = await send('POST', '/api/v1/treatments', [bolus()]);
  const [second] = await send('POST', '/api/v1/treatments', [bolus({ insulin: 5 })]);
  assert.equal(first._id, second._id);
  assert.deepEqual(poller.state().boluses.map((b) => b.units), [5]);
});

test('kulhydrater kan rettes og slettes fra Loop', async (t) => {
  const { send, poller } = await setup(t);
  const carbs = { eventType: 'Carb Correction', created_at: iso(-30), carbs: 40, absorptionTime: 180, syncIdentifier: 'c1' };
  const [{ _id }] = await send('POST', '/api/v1/treatments', [carbs]);
  await send('PUT', '/api/v1/treatments', { ...carbs, _id, carbs: 55, created_at: iso(-25) });
  assert.deepEqual(poller.state().carbs.map((c) => [c.grams, c.t]), [[55, NOW - 25 * MIN]]);
  await send('DELETE', `/api/v1/treatments/${_id}`);
  assert.deepEqual(poller.state().carbs, []);
});

test('svaret har altid samme antal og rækkefølge, også med en ulæselig række', async (t) => {
  const { send, poller, call } = await setup(t);
  const ids = await send('POST', '/api/v1/treatments', [bolus({ syncIdentifier: 'a' }), { created_at: 'vrøvl' }, bolus({ syncIdentifier: 'b' })]);
  assert.equal(ids.length, 3);
  assert.equal(ids[1]._id, 'NA');
  assert.equal(poller.state().boluses.length, 2);
  assert.equal((await call('POST', '/api/v1/treatments', 'tekst')).status, 400);
});

test('en portion på 1000 målinger kan modtages', async (t) => {
  const { send, store } = await setup(t);
  const rows = Array.from({ length: 1000 }, (_, i) => ({ type: 'sgv', date: NOW - i * 5 * MIN, sgv: 120, direction: 'Flat' }));
  assert.equal((await send('POST', '/api/v1/entries', rows)).length, 1000);
  await send('POST', '/api/v1/entries', rows);
  assert.equal(store.since('entry', 0).length, 1000);
});

test('oprydning fjerner gammelt, men beholder den gældende profil', async (t) => {
  const { store } = await setup(t);
  const old = NOW - 800 * 24 * 60 * MIN;
  store.save('entry', [{ id: 'gammel', t: old, body: {} }, { id: 'ny', t: NOW, body: {} }]);
  store.save('profile', [{ id: 'p0', t: old - 1, body: { n: 0 } }, { id: 'p1', t: old, body: { n: 1 } }]);
  store.prune();
  assert.equal(store.since('entry', 0).length, 1);
  assert.deepEqual(store.since('profile', 0), [{ n: 1 }]);
});

test('falder Dexcom ud, bruges glukosen fra Loop', async (t) => {
  const { send, poller } = await setup(t, { DEXCOM_USERNAME: 'u', DEXCOM_PASSWORD: 'p' }, async () => new Response('{"Code":"ServiceDown"}', { status: 503 }));
  await send('POST', '/api/v1/entries', [{ type: 'sgv', date: NOW - MIN, sgv: 108, direction: 'Flat' }]);
  await poller.pollOnce();
  const s = poller.state();
  assert.equal(s.readings[0].v, 6);
  assert.match(s.sources.dexcom.error, /ServiceDown/);
});

test('testtilstand har egen nøgle og database og henter ikke Dexcom', async (t) => {
  const both = { TEST_MODE: '1', LOOP_TEST_SECRET: 'test-hemmelighed-123', DEXCOM_USERNAME: 'u', DEXCOM_PASSWORD: 'p' };
  const testing = loadConfig({ ...env, ...both });
  const live = loadConfig({ ...env, ...both, TEST_MODE: '0' });
  assert.notEqual(testing.databasePath, live.databasePath);
  assert.deepEqual([Boolean(testing.dexcom), Boolean(live.dexcom)], [false, true]);
  assert.throws(() => loadConfig({ ...env, TEST_MODE: '1' }), /LOOP_TEST_SECRET/);
  assert.throws(() => loadConfig({ ...env, LOOP_TEST_SECRET: env.LOOP_SECRET }), /forskellige/);
  const inTest = await setup(t, both);
  assert.equal((await inTest.call('GET', '/api/v1/experiments/test', null, both.LOOP_TEST_SECRET)).status, 200);
  assert.equal((await inTest.call('GET', '/api/v1/experiments/test')).status, 401);
  assert.equal(inTest.poller.state().test, true);
  const inLive = await setup(t, { ...both, TEST_MODE: '0', DEXCOM_USERNAME: '' });
  assert.equal((await inLive.call('POST', '/api/v1/entries', [], both.LOOP_TEST_SECRET)).status, 401);
});

test('insulin i pumpen: seneste melding siden skiftet, ellers over 50 for en pod', async (t) => {
  const { send, poller } = await setup(t);
  const status = (m, reservoir) => ({ created_at: iso(m), loop: { timestamp: iso(m) }, pump: { manufacturer: 'Insulet', ...(reservoir !== undefined && { reservoir }) } });
  const left = async (...rows) => { await send('POST', '/api/v1/devicestatus', rows); return poller.state().insulinLeft; };
  assert.equal(await left(status(-400, 3), status(0)), null, 'skift er ukendt');
  await send('POST', '/api/v1/treatments', [{ eventType: 'Site Change', created_at: iso(-300) }]);
  assert.deepEqual(await left(status(0)), { units: 50, over: true }, 'den gamle pods 3 enheder tæller ikke');
  assert.deepEqual(await left(status(-40, 44.5)), { units: 44.5, over: false });
  assert.deepEqual(await left(status(0, 43)), { units: 43, over: false });
});

test('en ny tilslutning påstår ikke, at der er over 50 enheder', async (t) => {
  const { send, poller } = await setup(t);
  await send('POST', '/api/v1/treatments', [{ eventType: 'Site Change', created_at: iso(-3000) }]);
  await send('POST', '/api/v1/devicestatus', [{ created_at: iso(0), pump: { manufacturer: 'Insulet' } }]);
  assert.equal(poller.state().insulinLeft, null);
});

test('et skift, Loop ikke har sendt, kan angives i appen', async (t) => {
  const { call, send, store, poller } = await setup(t);
  const cookie = (await call('POST', '/api/login', { password: env.APP_PASSWORD })).headers.get('set-cookie').split(';')[0];
  const base = (await call('GET', '/healthz')).url.replace('/healthz', '');
  const change = async (body, headers = { cookie }) => (await fetch(`${base}/api/change`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })).status;
  const at = (hours) => NOW - hours * 60 * MIN;
  const site = () => { const s = poller.state(); return [s.siteChanged, s.manualChange.pump]; };

  assert.equal(await change({ kind: 'pump', t: at(20) }, {}), 401);
  for (const body of [{ kind: 'x', t: at(1) }, { kind: 'pump', t: NOW + 1 }, { kind: 'pump', t: at(24 * 31) }, { kind: 'pump' }]) assert.equal(await change(body), 400);
  assert.deepEqual(site(), [null, false]);
  assert.equal(await change({ kind: 'pump', t: at(20) }), 204);
  assert.deepEqual(site(), [at(20), true]);
  assert.equal(poller.state().sensorStarted, null);

  await send('POST', '/api/v1/treatments', [{ eventType: 'Site Change', created_at: iso(-90 * 60) }]);
  assert.deepEqual(site(), [at(20), true], 'et ældre skift fra Loop ændrer intet');
  await send('POST', '/api/v1/treatments', [{ eventType: 'Site Change', created_at: iso(-21 * 60) }]);
  assert.deepEqual(site(), [at(21), false], 'samme skift: Loops tidspunkt er det rigtige');
  assert.equal(await change({ kind: 'pump', t: at(50) }), 409);
  assert.equal(await change({ kind: 'pump', t: null }), 204);
  assert.equal(store.getMark('change-pump'), null);

  await send('POST', '/api/v1/entries', [{ type: 'sgv', date: NOW, sgv: 108, device: 'LoopKit MockCGMManager MockCGMManager' }]);
  assert.equal(poller.state().simulatedCgm, true);
});

test('nyt skift fra Loop overtager alderen selv, også efter et angivet tidspunkt', async (t) => {
  const { send, store, poller } = await setup(t);
  const ages = () => { const s = poller.state(); return [s.siteChanged, s.sensorStarted].map((x) => (NOW - x) / 60 / MIN); };
  await send('POST', '/api/v1/treatments', [{ eventType: 'Site Change', created_at: iso(-60 * 60) }, { eventType: 'Sensor Start', created_at: iso(-200 * 60) }]);
  assert.deepEqual(ages(), [60, 200]);
  store.setChange('pump', NOW - 30 * 60 * MIN);
  store.setChange('cgm', NOW - 100 * 60 * MIN);
  assert.deepEqual(ages(), [30, 100]);
  await send('POST', '/api/v1/treatments', [{ eventType: 'Site Change', created_at: iso(-60) }, { eventType: 'Sensor Start', created_at: iso(-120) }]);
  assert.deepEqual(ages(), [1, 2]);
  assert.deepEqual(poller.state().manualChange, { pump: false, cgm: false });
});

test('automatisk eller manuel følger Closed Loop i Loop', async (t) => {
  const { send, poller } = await setup(t);
  const status = (m, loop = {}) => send('POST', '/api/v1/devicestatus', [{ created_at: iso(m), loop: { timestamp: iso(m), ...loop } }]);
  const profile = (m, dosingEnabled) => send('POST', '/api/v1/profile', [{ defaultProfile: 'D', startDate: iso(m), store: { D: { basal: [] } }, loopSettings: { dosingEnabled, deviceToken: 'fortroligt' } }]);
  const mode = () => poller.state().loopMode;
  // Loop 3.14 sender sit forslag som "enacted", også når Closed Loop er slået fra, og intet er givet.
  const suggested = (m) => ({ enacted: { rate: 1.2, duration: 30, bolusVolume: 0.1, received: true, timestamp: iso(m) } });

  await status(-12, suggested(-12));
  assert.equal(mode(), null, 'et forslag siger intet om tilstanden');
  await profile(-10, false);
  assert.equal(mode(), 'manual');
  await status(-8, suggested(-8));
  assert.equal(mode(), 'manual', 'et forslag efter skiftet slår ikke automatisk til');
  await profile(-6, true);
  assert.equal(mode(), 'auto');
  await status(-4, { failureReason: 'manualTempBasalRunning' });
  assert.equal(mode(), 'manual-basal');
  await status(-2, { failureReason: 'glucoseTooOld["date": "x"]', failureCode: 'glucoseTooOld' });
  assert.equal(mode(), 'auto');
});

test('tilstanden er ukendt, når Loop ikke har meldt sig', async (t) => {
  const { send, poller } = await setup(t);
  await send('POST', '/api/v1/profile', [{ defaultProfile: 'D', startDate: iso(-90), store: {}, loopSettings: { dosingEnabled: true } }]);
  assert.equal(poller.state().loopMode, null);
  await send('POST', '/api/v1/devicestatus', [{ created_at: iso(-20), loop: { timestamp: iso(-20) } }]);
  assert.equal(poller.state().loopMode, null);
});
