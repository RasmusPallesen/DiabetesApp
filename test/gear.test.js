import test from 'node:test';
import assert from 'node:assert/strict';
import { duration, wear } from '../public/gear.js';
import { loadConfig } from '../lib/config.js';

const HOUR = 3_600_000;
const config = loadConfig({ DEMO: '1' });
const at = (hours, limits) => wear(0, limits, hours * HOUR);

test('alder skrives i dage og timer', () => {
  assert.deepEqual([0.5, 1, 24, 49, 147].map((h) => duration(h * HOUR)), ['0 timer', '1 time', '1 dag og 0 timer', '2 dage og 1 time', '6 dage og 3 timer']);
});

test('pumpen varsles 8 timer før 72 timer', () => {
  assert.deepEqual([63.9, 64, 71.5, 72, 75].map((h) => at(h, config.pumpWear).stage), ['ok', 'soon', 'soon', 'overdue', 'overdue']);
  assert.equal(at(66, config.pumpWear).notice, 'skal skiftes om 6 timer');
  assert.equal(at(71.5, config.pumpWear).notice, 'skal skiftes om under 1 time');
  assert.equal(at(75, config.pumpWear).notice, 'skal skiftes nu. Tiden gik for 3 timer siden');
});

test('CGM varsles et døgn før 10 dage', () => {
  assert.deepEqual([215, 216, 240].map((h) => at(h, config.sensorWear).stage), ['ok', 'soon', 'overdue']);
  assert.equal(wear(null, config.sensorWear, 0), null);
});
