// Nøgletal efter den internationale konsensus om tid i målområdet (Battelino m.fl., 2019).
// Der regnes i mg/dL, som sensoren måler i: 54, 70, 180 og 250 svarer til 3,0, 3,9, 10,0 og 13,9 mmol/L.
import { basalSteps, mergeReadings, normaliseTreatments, scheduledBasal } from './state.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const PERIODS = [7, 14, 30, 90];
const BIN = 15; // minutter i døgnprofilen

const round = (v, digits = 1) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** digits) / 10 ** digits);
const average = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

// Lokal dato og minut på døgnet. Tidszonens afvigelse slås kun op én gang pr. time.
export function localClock(timeZone) {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const offsets = new Map();
  return (t) => {
    const hour = Math.floor(t / HOUR);
    if (!offsets.has(hour)) {
      const p = Object.fromEntries(format.formatToParts(hour * HOUR).map((x) => [x.type, Number(x.value)]));
      offsets.set(hour, Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - hour * HOUR);
    }
    const local = t + offsets.get(hour);
    return { date: new Date(local).toISOString().slice(0, 10), minute: Math.floor((((local % DAY) + DAY) % DAY) / MIN) };
  };
}

export function ranges(readings) {
  if (!readings.length) return null;
  const share = (test) => round((100 * readings.filter((r) => test(r.mgdl)).length) / readings.length);
  return {
    veryLow: share((v) => v < 54), low: share((v) => v >= 54 && v < 70), inRange: share((v) => v >= 70 && v <= 180),
    high: share((v) => v > 180 && v <= 250), veryHigh: share((v) => v > 250),
  };
}

export function summary(readings, length) {
  if (!readings.length) return null;
  const values = readings.map((r) => r.mgdl);
  const mean = average(values);
  const sd = Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / Math.max(1, values.length - 1));
  const mmol = mean / 18;
  return {
    ranges: ranges(readings),
    mean: round(mmol),
    sd: round(sd / 18),
    cv: round((100 * sd) / mean),
    // GMI, Bergenstal m.fl. 2018: et skøn over HbA1c ud fra gennemsnittet
    gmiPercent: round(3.31 + 0.02392 * mean),
    gmiMmolMol: Math.round(12.71 + 4.70587 * mmol),
    coverage: Math.min(100, Math.round((100 * readings.length * 5 * MIN) / length)),
  };
}

// En lav episode begynder efter 15 minutter under 3,9 og slutter efter 15 minutter over.
export function lowEpisodes(readings) {
  const episodes = [];
  let low = null; // { start, last, min }
  let above = null;
  const close = () => {
    if (low && low.last - low.start >= 15 * MIN) episodes.push({ start: low.start, minutes: Math.round((low.last - low.start) / MIN), min: round(low.min / 18), severe: low.severe });
    low = null;
    above = null;
  };
  let previous = null;
  let below54 = null;
  for (const r of readings) {
    if (previous !== null && r.t - previous > 30 * MIN) { close(); below54 = null; } // hul i data: gæt ikke
    previous = r.t;
    below54 = r.mgdl < 54 ? below54 ?? r.t : null;
    if (r.mgdl < 70) {
      low ??= { start: r.t, min: Infinity, severe: false };
      low.last = r.t;
      low.min = Math.min(low.min, r.mgdl);
      if (below54 !== null && r.t - below54 >= 15 * MIN) low.severe = true;
      above = null;
    } else if (low) {
      above ??= r.t;
      if (r.t - above >= 15 * MIN || low.last - low.start < 15 * MIN) close();
    }
  }
  close();
  return episodes;
}

const percentile = (sorted, p) => {
  const at = (sorted.length - 1) * p;
  const lower = Math.floor(at);
  return sorted[lower] + (sorted[Math.min(lower + 1, sorted.length - 1)] - sorted[lower]) * (at - lower);
};

// Døgnprofil (AGP): fordelingen på hvert tidspunkt af døgnet. Hvert punkt bruger også nabokvartererne.
export function dayProfile(readings, clock) {
  const bins = Array.from({ length: 1440 / BIN }, () => []);
  for (const r of readings) bins[Math.floor(clock(r.t).minute / BIN)].push(r.mgdl);
  return bins.map((own, i) => {
    const values = [...bins.at(i - 1), ...own, ...bins[(i + 1) % bins.length]].sort((a, b) => a - b);
    if (values.length < 9) return null;
    const [p5, p25, p50, p75, p95] = [0.05, 0.25, 0.5, 0.75, 0.95].map((p) => round(percentile(values, p) / 18));
    return { minute: i * BIN + BIN / 2, p5, p25, p50, p75, p95 };
  });
}

function load(source, from, to) {
  return mergeReadings(source.between('dexcom', from, to), source.between('entry', from, to));
}

export function buildReport({ days, now, source, timeZone, ...meta }) {
  const from = now - days * DAY;
  const clock = localClock(timeZone);
  const readings = load(source, from, now);
  const before = load(source, from - days * DAY, from);
  const { boluses, carbs, temps } = normaliseTreatments(source.between('treatment', from - DAY, now));
  const profiles = source.profiles(from, now).map((p) => ({ t: Date.parse(p.startDate), rate: scheduledBasal(p, timeZone) }));
  const scheduled = (t) => (profiles.findLast((p) => p.t <= t) ?? profiles[0])?.rate(t) ?? null;

  const group = (rows) => {
    const map = new Map();
    for (const row of rows) {
      const { date } = clock(row.t);
      if (!map.has(date)) map.set(date, []);
      map.get(date).push(row);
    }
    return map;
  };
  const byDate = { readings: group(readings), boluses: group(boluses.filter((b) => b.t >= from)), carbs: group(carbs.filter((c) => c.t >= from)) };
  const starts = new Map(); // dato -> første tidspunkt i perioden
  for (let t = from; t < now; t += 15 * MIN) { const { date } = clock(t); if (!starts.has(date)) starts.set(date, t); }
  const dates = [...starts.keys()];
  let tempAt = 0;
  const daily = dates.map((date, i) => {
    const start = starts.get(date);
    const end = starts.get(dates[i + 1]) ?? now;
    const whole = i > 0 && i < dates.length - 1;
    const rows = byDate.readings.get(date) ?? [];
    const sum = (list, key) => (list ? round(list.reduce((s, x) => s + x[key], 0)) : null);
    while (tempAt < temps.length && temps[tempAt].t < start - DAY) tempAt++;
    const mine = [];
    for (let k = tempAt; k < temps.length && temps[k].t < end; k++) mine.push(temps[k]);
    const steps = basalSteps(mine, scheduled, start, end);
    const covered = steps.reduce((s, b) => s + b.end - b.t, 0) >= (end - start) * 0.98;
    const s = summary(rows, end - start);
    const bolus = sum(byDate.boluses.get(date), 'units');
    return {
      date, whole, mean: s?.mean ?? null, ranges: s?.ranges ?? null, coverage: s?.coverage ?? 0,
      carbs: sum(byDate.carbs.get(date), 'grams'), bolus,
      // Uden bolus eller midlertidig basal har Loop næppe været tilsluttet den dag.
      basal: covered && (bolus !== null || mine.some((b) => b.end > start)) ? round(steps.reduce((x, b) => x + (b.rate * (b.end - b.t)) / HOUR, 0)) : null,
    };
  });

  // Insulin og kulhydrat pr. døgn regnes kun af hele døgn med gode data.
  const full = daily.filter((d) => d.whole && d.coverage >= 70 && d.basal !== null);
  const bolus = average(full.map((d) => d.bolus ?? 0));
  const basal = average(full.map((d) => d.basal));
  const episodes = lowEpisodes(readings);
  const blocks = [['Nat', 0, 6], ['Morgen og formiddag', 6, 12], ['Eftermiddag', 12, 18], ['Aften', 18, 24]].map(([name, a, b]) => {
    const rows = readings.filter((r) => { const h = clock(r.t).minute / 60; return h >= a && h < b; });
    return { name, from: a, to: b, mean: rows.length ? round(average(rows.map((r) => r.mgdl)) / 18) : null, ranges: ranges(rows) };
  });
  const previous = summary(before, days * DAY);
  return {
    ...meta, now, days, from, to: now, timeZone,
    summary: summary(readings, days * DAY),
    previous: previous && previous.coverage >= 70 ? previous : null,
    profile: new Set(readings.map((r) => clock(r.t).date)).size >= 5 ? dayProfile(readings, clock) : null,
    blocks,
    lows: {
      count: episodes.length, severe: episodes.filter((e) => e.severe).length,
      night: episodes.filter((e) => clock(e.start).minute < 6 * 60).length,
      minutes: episodes.length ? Math.round(average(episodes.map((e) => e.minutes))) : null,
    },
    insulin: full.length ? { days: full.length, total: round(bolus + basal), bolus: round(bolus), basal: round(basal), carbs: Math.round(average(full.map((d) => d.carbs ?? 0))) } : null,
    daily: daily.reverse(),
  };
}
