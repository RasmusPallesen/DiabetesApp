import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, dayProfile, localClock, lowEpisodes, ranges, summary } from '../lib/report.js';
import { Store } from '../lib/store.js';
import { demoHistory } from '../lib/demo.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-25T11:00:00Z');
const series = (values, t = 0) => values.map((mgdl, i) => ({ t: t + i * 5 * MIN, mgdl }));
const zone = 'Europe/Copenhagen';

test('grænserne følger konsensus', () => {
  assert.deepEqual(ranges(series([53, 54, 69, 70, 180, 181, 250, 251])), { veryLow: 12.5, low: 25, inRange: 25, high: 25, veryHigh: 12.5 });
  assert.equal(ranges([]), null);
});

test('gennemsnit, variation og GMI', () => {
  const s = summary(series([100, 200]), 10 * MIN);
  assert.deepEqual([s.mean, s.cv, s.gmiPercent, s.gmiMmolMol, s.coverage], [8.3, 47.1, 6.9, 52, 100]);
});

test('lave episoder kræver 15 minutter under og 15 minutter over', () => {
  const ok = [100, 100, 100, 100];
  assert.equal(lowEpisodes(series([...ok, 65, 65, 65, ...ok])).length, 0, '10 minutter er for kort');
  const one = lowEpisodes(series([...ok, 65, 60, 50, 50, 50, 50, 65, 75, 65, 65, ...ok]));
  assert.deepEqual(one, [{ start: 20 * MIN, minutes: 45, min: 2.8, severe: true }]);
  assert.equal(lowEpisodes(series([65, 65, 65, 65, ...ok, 65, 65, 65, 65])).length, 2);
  assert.equal(lowEpisodes([...series([65, 65]), ...series([65, 65], 5 * HOUR)]).length, 0, 'et hul tæller ikke som lavt');
});

test('lokal tid følger sommertid', () => {
  const clock = localClock(zone);
  assert.deepEqual(clock(Date.parse('2026-10-25T00:30:00Z')), { date: '2026-10-25', minute: 150 });
  assert.deepEqual(clock(Date.parse('2026-10-25T01:30:00Z')), { date: '2026-10-25', minute: 150 });
  assert.deepEqual(clock(Date.parse('2026-12-24T23:10:00Z')), { date: '2026-12-25', minute: 10 });
});

test('døgnprofil giver rigtige percentiler', () => {
  const readings = Array.from({ length: 101 }, (_, d) => ({ t: d * DAY + 12 * HOUR, mgdl: 90 + d * 1.8 }));
  const bin = dayProfile(readings, localClock('UTC'))[48];
  assert.deepEqual([bin.p5, bin.p25, bin.p50, bin.p75, bin.p95], [5.5, 7.5, 10, 12.5, 14.5]);
});

function filled(days) {
  const store = new Store(':memory:', () => NOW);
  const entries = [];
  const treatments = [];
  for (let t = NOW - days * DAY; t < NOW; t += 5 * MIN) entries.push({ id: `e${t}`, t, body: { type: 'sgv', date: t, sgv: 126 } });
  for (let d = 0; d < days; d++) {
    const at = (h) => new Date(NOW - d * DAY - h * HOUR);
    for (const [id, h, body] of [['b', 2, { insulin: 4 }], ['c', 2, { carbs: 50 }], ['x', 5, { eventType: 'Temp Basal', absolute: 2, duration: 60 }]]) treatments.push({ id: id + d, t: +at(h), body: { created_at: at(h).toISOString(), ...body } });
  }
  store.save('entry', entries);
  store.save('treatment', treatments);
  store.save('profile', [{ id: 'p', t: NOW - 400 * DAY, body: { startDate: new Date(NOW - 400 * DAY).toISOString(), defaultProfile: 'D', store: { D: { basal: [{ time: '00:00', value: 0.5 }] } } } }]);
  return store;
}

test('insulin pr. døgn: planlagt basal, midlertidig basal og bolus', () => {
  const r = buildReport({ days: 14, now: NOW, source: filled(14), timeZone: zone });
  assert.deepEqual(r.insulin, { days: 13, total: 17.5, bolus: 4, basal: 13.5, carbs: 50 });
  assert.deepEqual([r.summary.ranges.inRange, r.summary.coverage, r.lows.count, r.previous], [100, 100, 0, null]);
  assert.equal(r.daily[0].date, '2026-12-25');
  assert.equal(r.daily.length, 15);
});

test('Dexcom fylder huller ud, og tom historik giver ingen fejl', () => {
  const store = new Store(':memory:', () => NOW);
  const empty = buildReport({ days: 90, now: NOW, source: store, timeZone: zone });
  assert.deepEqual([empty.summary, empty.insulin, empty.profile], [null, null, null]);
  store.save('dexcom', [{ id: '1', t: NOW - HOUR, body: { t: NOW - HOUR, mgdl: 90, trend: 'Flat', source: 'dexcom' } }]);
  assert.equal(buildReport({ days: 7, now: NOW, source: store, timeZone: zone }).summary.mean, 5);
});

test('90 dage beregnes hurtigt', () => {
  const source = demoHistory(NOW);
  const start = performance.now();
  const r = buildReport({ days: 90, now: NOW, source, timeZone: zone });
  assert.ok(performance.now() - start < 3000);
  assert.ok(r.previous && r.profile.every(Boolean));
});
