import test from 'node:test';
import assert from 'node:assert/strict';
import { runs } from '../public/chart.js';
import { bounds, pan, step, validHours, zoom } from '../public/view.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} er ikke ${b}`);

test('zoom holder tidspunktet under fingrene', () => {
  const view = zoom({ hours: 12, back: 0 }, 2, 0.5, -8, 0.5);
  const { from, to } = bounds(view, 2);
  near(view.hours, 5);
  near((from + to) / 2, -8);
});

test('udsnittet bliver inden for det døgn, der er hentet', () => {
  assert.deepEqual(zoom({ hours: 3, back: 0 }, 2, 100, -1, 0.5), { hours: 24, back: 0 });
  assert.equal(zoom({ hours: 3, back: 0 }, 6, 0.01, 0, 0.5).hours, 1);
  const view = pan({ hours: 3, back: 0 }, 99);
  assert.deepEqual(bounds(view, 2), { from: -24, to: -19 });
  assert.equal(pan(view, -99).back, 0);
});

test('knapperne følger faste trin og bliver ved nu', () => {
  assert.deepEqual(step({ hours: 3, back: 0 }, 2, false), { hours: 2, back: 0 });
  assert.deepEqual(step({ hours: 4.4, back: 0 }, 2, true), { hours: 6, back: 0 });
  assert.deepEqual(step({ hours: 24, back: 0 }, 2, true), { hours: 24, back: 0 });
  assert.deepEqual(step({ hours: 1, back: 0 }, 2, false), { hours: 1, back: 0 });
  const { from, to } = bounds(step({ hours: 6, back: 10 }, 2, false), 2);
  near((from + to) / 2, -12);
});

test('gemte værdier kontrolleres', () => {
  assert.deepEqual([0, NaN, 50, 4.5].map((v) => validHours(v)), [3, 3, 3, 4.5]);
});

test('kurven brydes, hvor målinger mangler', () => {
  const at = (...minutes) => minutes.map((m) => ({ t: m * 60_000, v: 6 }));
  assert.deepEqual(runs(at(0, 5, 10, 25, 30, 50, 55)).map((r) => r.length), [5, 2], 'to manglende målinger er i orden');
  assert.deepEqual(runs([]), []);
});
