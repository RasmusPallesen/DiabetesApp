import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { loadConfig } from '../lib/config.js';
import { Poller } from '../lib/poller.js';
import { DexcomClient, parseReading } from '../lib/dexcom.js';

const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
const env = { APP_PASSWORD: 'en-lang-testkode', NIGHTSCOUT_URL: 'https://ns.example/', NIGHTSCOUT_TOKEN: 'tok' };

async function serve(t, config, poller) {
  const server = createApp(config, poller).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('data kræver login, og siden selv lækker intet', async (t) => {
  const config = loadConfig(env);
  const base = await serve(t, config, new Poller(config));
  assert.equal((await fetch(`${base}/api/state`)).status, 401);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie: 'session=9999999999999.falsk' } })).status, 401);
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/..%2f.env`)).status, 404);
  const login = (password) => fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
  assert.equal((await login('forkert')).status, 401);
  const ok = await login(env.APP_PASSWORD);
  assert.equal(ok.status, 204);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Lax;.*Secure/);
  const state = await fetch(`${base}/api/state`, { headers: { cookie: cookie.split(';')[0] } });
  assert.equal(state.status, 200);
  assert.ok(!(await state.text()).includes('tok"'));
  for (let i = 0; i < 8; i++) await login('forkert');
  assert.equal((await login(env.APP_PASSWORD)).status, 429);
});

test('opstart afvises uden adgangskode eller datakilde', () => {
  assert.throws(() => loadConfig({ ...env, APP_PASSWORD: 'kort' }), /APP_PASSWORD/);
  assert.throws(() => loadConfig({ APP_PASSWORD: env.APP_PASSWORD }), /datakilde/);
});

test('Dexcom: fornyer udløbet session', async () => {
  const calls = [];
  let expired = true;
  const client = new DexcomClient({ username: 'u', password: 'p', region: 'ous' }, {
    fetch: async (url) => {
      calls.push(url.split('/').at(-1).split('?')[0]);
      if (url.includes('Authenticate')) return reply('konto');
      if (url.includes('LoginPublisher')) return reply('session');
      if (expired) { expired = false; return reply({ Code: 'SessionIdNotFound' }, 500); }
      return reply([{ WT: 'Date(1798194840000)', Value: 126, Trend: 'FortyFiveUp' }]);
    },
  });
  assert.deepEqual(await client.readings(), [{ t: 1798194840000, mgdl: 126, trend: 'FortyFiveUp', source: 'dexcom' }]);
  assert.equal(calls.filter((c) => c === 'LoginPublisherAccountById').length, 2);
  assert.equal(parseReading({ DT: 'Date(1798194840000+0100)', Value: 126, Trend: 4 }).trend, 'Flat');
});

test('Dexcom: afvist login gentages ikke med det samme', async () => {
  let calls = 0;
  let now = 0;
  const client = new DexcomClient({ username: 'u', password: 'p', region: 'ous' }, {
    now: () => now,
    fetch: async () => { calls++; return reply({ Code: 'AccountPasswordInvalid' }, 500); },
  });
  await assert.rejects(client.readings());
  now = 5 * 60_000;
  await assert.rejects(client.readings());
  assert.equal(calls, 1);
  now = 31 * 60_000;
  await assert.rejects(client.readings());
  assert.equal(calls, 2);
});

test('falder Dexcom ud, vises Nightscouts målinger og fejlen', async () => {
  const now = Date.parse('2026-12-25T10:00:00Z');
  const config = loadConfig({ ...env, DEXCOM_USERNAME: 'u', DEXCOM_PASSWORD: 'p' });
  const poller = new Poller(config, {
    now: () => now,
    fetch: async (url) => {
      const u = String(url);
      if (u.includes('dexcom.com')) return reply({ Code: 'ServiceDown' }, 503);
      assert.equal(new URL(u).searchParams.get('token'), 'tok');
      if (u.includes('entries')) return reply([{ type: 'sgv', date: now - 60_000, sgv: 108, direction: 'Flat' }]);
      if (u.includes('profile')) return reply(null);
      return reply([]);
    },
  });
  await poller.pollOnce();
  const state = poller.state();
  assert.equal(state.readings[0].v, 6);
  assert.match(state.sources.dexcom.error, /ServiceDown/);
  assert.equal(state.sources.nightscout.error, null);
});
