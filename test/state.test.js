import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeReadings, delta, normaliseTreatments, scheduledBasal, basalSteps, loopStatus, timeInRange, buildState } from '../lib/state.js';
import { loadConfig } from '../lib/config.js';

const MIN = 60_000;
const T = Date.parse('2026-12-25T10:00:00Z');

test('samme måling fra to kilder vises én gang, og Dexcom vinder', () => {
  const dexcom = [{ t: T, mgdl: 126, trend: 'FortyFiveUp', source: 'dexcom' }];
  const entries = [{ date: T - 20_000, sgv: 125, direction: 'Flat' }, { date: T - 5 * MIN, sgv: 117, direction: 'Flat' }];
  const merged = mergeReadings(dexcom, entries);
  assert.deepEqual(merged.map((r) => [r.v, r.source]), [[6.5, 'nightscout'], [7, 'dexcom']]);
  assert.equal(delta(merged), 0.5);
});

test('ændring vises ikke hen over et hul i målingerne', () => {
  assert.equal(delta([{ t: T, v: 5 }, { t: T + 20 * MIN, v: 9 }]), null);
});

test('behandlinger deles i bolus, kulhydrat og midlertidig basal', () => {
  const r = normaliseTreatments([
    { eventType: 'Correction Bolus', created_at: '2026-12-25T09:55:00Z', insulin: 5 },
    { eventType: 'Correction Bolus', created_at: '2026-12-25T09:50:00Z', insulin: 0.25, automatic: true },
    { eventType: 'Carb Correction', created_at: '2026-12-25T09:55:00Z', carbs: 50, foodType: '🍎' },
    { eventType: 'Temp Basal', created_at: '2026-12-25T09:30:00Z', absolute: 0, duration: 30 },
    { eventType: 'Note', created_at: 'ikke en dato' },
  ]);
  assert.deepEqual(r.boluses.map((b) => [b.units, b.auto]), [[0.25, true], [5, false]]);
  assert.equal(r.carbs[0].grams, 50);
  assert.equal(r.temps[0].rate, 0);
});

test('basal skifter mellem planlagt og midlertidig rate i lokal tid', () => {
  const profile = { defaultProfile: 'D', store: { D: { basal: [{ time: '00:00', value: 0.5 }, { time: '10:30', value: 0.8 }] } } };
  const scheduled = scheduledBasal(profile, 'Europe/Copenhagen');
  assert.equal(scheduled(Date.parse('2026-12-25T09:29:00Z')), 0.5);
  assert.equal(scheduled(Date.parse('2026-12-25T09:30:00Z')), 0.8);
  const temps = [{ t: T, end: T + 30 * MIN, rate: 0 }, { t: T + 10 * MIN, end: T + 20 * MIN, rate: 1.2 }];
  const steps = basalSteps(temps, scheduled, T - 60 * MIN, T + 60 * MIN);
  assert.deepEqual(steps.map((s) => [(s.t - T) / MIN, (s.end - T) / MIN, s.rate]), [[-60, -30, 0.5], [-30, 0, 0.8], [0, 10, 0], [10, 20, 1.2], [20, 60, 0.8]]);
});

test('Loop-status bruger nyeste kørsel, og nul er ikke det samme som ukendt', () => {
  const s = loopStatus([
    { created_at: '2026-12-25T09:55:00Z', loop: { iob: { iob: 1 } } },
    { created_at: '2026-12-25T10:00:00Z', loop: { iob: { iob: 0 }, predicted: { startDate: '2026-12-25T10:00:00Z', values: [180, 90] } }, pump: { reservoir_display_override: '50+U' } },
  ]);
  assert.equal(s.iob, 0);
  assert.equal(s.cob, null);
  assert.deepEqual(s.prediction, [{ t: T, v: 10 }, { t: T + 5 * MIN, v: 5 }]);
  assert.deepEqual([s.pump.reservoir, s.pump.note], [null, '50+U']);
  assert.equal(loopStatus([]).t, null);
});

test('grænseværdier tæller som i målområdet', () => {
  const r = timeInRange([3.8, 3.9, 10, 10.1].map((v) => ({ t: T, v })), { low: 3.9, high: 10 }, T);
  assert.deepEqual([r.low, r.inRange, r.high], [0.25, 0.5, 0.25]);
});

test('skærmen kan bygges helt uden data', () => {
  const s = buildState({ config: loadConfig({ DEMO: '1' }), now: T, sources: {} });
  assert.deepEqual([s.readings, s.basal, s.delta, s.timeInRange], [[], [], null, null]);
});
