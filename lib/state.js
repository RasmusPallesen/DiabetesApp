// Samler rå data fra Dexcom og Loop til det ene objekt, som skærmen viser.
const HOUR = 3_600_000;
const MIN = 60_000;
export const MGDL_PER_MMOL = 18;

// Én decimal, som på sensoren. Ellers ville 70 mg/dL blive vist som 3,9, men tælle som under 3,9.
export const mmol = (mgdl) => Math.round((mgdl / MGDL_PER_MMOL) * 10) / 10;
const time = (value) => {
  const t = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(t) ? t : null;
};
const finite = (value) => (value === null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

export function mergeReadings(dexcom, entries) {
  const fromLoop = (entries || [])
    .filter((e) => (e.type === undefined || e.type === 'sgv') && e.sgv > 0 && e.date)
    .map((e) => ({ t: e.date, mgdl: e.sgv, trend: e.direction || 'None', source: 'loop' }));
  const merged = [];
  for (const r of [...(dexcom || []), ...fromLoop].sort((a, b) => a.t - b.t)) {
    const last = merged[merged.length - 1];
    // Sensoren måler hvert 5. minut. To målinger tættere end 2,5 minut er den samme fra to kilder.
    if (last && r.t - last.t < 2.5 * MIN) {
      if (r.source === 'dexcom' && last.source !== 'dexcom') merged[merged.length - 1] = r;
    } else merged.push(r);
  }
  return merged.map((r) => ({ t: r.t, v: mmol(r.mgdl), mgdl: r.mgdl, trend: r.trend, source: r.source }));
}

export function delta(readings) {
  const [prev, last] = readings.slice(-2);
  if (!last) return null;
  const gap = last.t - prev.t;
  return gap <= 8 * MIN ? mmol(last.mgdl - prev.mgdl) : null;
}

export function normaliseTreatments(rows) {
  const boluses = [];
  const carbs = [];
  const temps = [];
  for (const row of rows || []) {
    const t = time(row.created_at || row.timestamp);
    if (t === null) continue;
    if (row.eventType === 'Temp Basal') {
      const rate = finite(row.absolute ?? row.rate);
      const minutes = finite(row.duration);
      if (rate !== null && minutes > 0) temps.push({ t, end: t + minutes * MIN, rate });
      continue;
    }
    if (finite(row.insulin) > 0) boluses.push({ t, units: Number(row.insulin), auto: row.automatic === true });
    if (finite(row.carbs) > 0) carbs.push({ t, grams: Number(row.carbs), food: String(row.foodType || '').slice(0, 40) });
  }
  const byTime = (a, b) => a.t - b.t;
  return { boluses: boluses.sort(byTime), carbs: carbs.sort(byTime), temps: temps.sort(byTime) };
}

function secondsIntoDay(t, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(t);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return get('hour') * 3600 + get('minute') * 60 + get('second');
}

export function scheduledBasal(profile, timeZone) {
  const store = profile?.store?.[profile.defaultProfile];
  const schedule = (store?.basal || [])
    .map((b) => {
      const [h, m] = String(b.time || '0:0').split(':').map(Number);
      return { at: h * 3600 + (m || 0) * 60, rate: finite(b.value) };
    })
    .filter((b) => b.rate !== null && Number.isFinite(b.at))
    .sort((a, b) => a.at - b.at);
  if (!schedule.length) return () => null;
  return (t) => {
    const s = secondsIntoDay(t, timeZone);
    return (schedule.findLast((b) => b.at <= s) || schedule[schedule.length - 1]).rate;
  };
}

// Basal som trappe: midlertidig rate hvor Loop har sat en, ellers den planlagte.
export function basalSteps(temps, scheduled, from, to) {
  const active = (t) => {
    const temp = temps.findLast((b) => b.t <= t);
    return temp && t < temp.end ? { rate: temp.rate, temp: true } : { rate: scheduled(t), temp: false };
  };
  const points = new Set([from]);
  for (let t = Math.ceil(from / (30 * MIN)) * 30 * MIN; t < to; t += 30 * MIN) points.add(t);
  for (const b of temps) for (const t of [b.t, b.end]) if (t > from && t < to) points.add(t);
  const steps = [];
  for (const t of [...points].sort((a, b) => a - b)) {
    const now = active(t);
    const last = steps[steps.length - 1];
    if (now.rate === null) {
      if (last && last.end === null) last.end = t;
      continue;
    }
    if (last && last.end === null) {
      if (last.rate === now.rate && last.temp === now.temp) continue;
      last.end = t;
    }
    steps.push({ t, end: null, ...now });
  }
  const last = steps[steps.length - 1];
  if (last && last.end === null) last.end = to;
  return steps;
}

export function loopStatus(rows) {
  const sorted = (rows || [])
    .map((r) => ({ r, t: time(r.created_at) }))
    .filter((x) => x.t !== null)
    .sort((a, b) => b.t - a.t);
  const withLoop = sorted.find((x) => x.r.loop);
  const withPump = sorted.find((x) => x.r.pump);
  const uploader = sorted.find((x) => x.r.uploader)?.r.uploader;
  const loop = withLoop?.r.loop;
  const predicted = loop?.predicted;
  const start = time(predicted?.startDate);
  const override = withLoop?.r.override;
  // Hvor længe noget har stået på: den ældste i den ubrudte række, der ender med den nyeste.
  const streak = (rows, test) => {
    const end = rows.findIndex((x) => !test(x.r));
    return rows[(end < 0 ? rows.length : end) - 1]?.t ?? null;
  };
  return {
    t: withLoop ? time(loop.timestamp) ?? withLoop.t : null,
    failed: Boolean(loop?.failureReason),
    failureCode: loop?.failureCode ?? null,
    failedSince: streak(sorted.filter((x) => x.r.loop), (r) => r.loop.failureReason),
    iob: finite(loop?.iob?.iob ?? null),
    cob: finite(loop?.cob?.cob ?? null),
    prediction: start !== null && Array.isArray(predicted.values)
      ? predicted.values.map((v, i) => ({ t: start + i * 5 * MIN, v: mmol(v) }))
      : [],
    override: override?.active ? String(override.name || 'Aktiv').slice(0, 40) : null,
    pump: withPump ? {
      t: withPump.t,
      reservoir: finite(withPump.r.pump.reservoir ?? null),
      isPod: withPump.r.pump.manufacturer === 'Insulet',
      suspended: withPump.r.pump.suspended === true,
      suspendedSince: streak(sorted.filter((x) => x.r.pump), (r) => r.pump.suspended === true),
    } : null,
    phoneBattery: finite(uploader?.battery ?? null),
  };
}

// Doserer Loop selv? 'auto', 'manual' (Closed Loop er slået fra), 'manual-basal' (en manuel basal kører,
// og Loop venter) eller null, når det ikke vides. Indstillingen kommer med basalprofilen, hver gang den ændres.
// En dosis, Loop selv har givet efter det, viser også, at Closed Loop er slået til.
export function loopMode(profile, rows, loop, now) {
  if (loop.t === null || now - loop.t > 15 * MIN) return null;
  const setAt = typeof profile?.dosingEnabled === 'boolean' ? time(profile.startDate) : null;
  const dosedAt = Math.max(0, ...(rows || []).map((r) => r.loop?.dosedAt ?? 0));
  // Slås Closed Loop fra efter dosen, kommer der en ny indstilling, og så er den nyest.
  const enabled = dosedAt > (setAt ?? 0) ? true : setAt !== null ? profile.dosingEnabled : null;
  if (enabled === false) return 'manual';
  if (loop.failureCode === 'manualTempBasalRunning') return 'manual-basal';
  return enabled ? 'auto' : null;
}

// Loop melder kun mængden, når den ændrer sig, og for Omnipod slet ikke over 50 enheder.
// Derfor gælder seneste melding siden skiftet. Er der ingen, er en pod over 50, men det siges
// først, når pumpen har været fulgt i 3 timer. Ellers kan en melding være gået tabt før tilslutningen.
export function insulinLeft(pump, history, now) {
  if (!pump || now - pump.t > 15 * MIN) return null;
  const units = pump.reservoir ?? history?.units ?? null;
  if (units !== null) return { units, over: false };
  if (pump.isPod && history?.followedSince && now - history.followedSince >= 3 * HOUR) return { units: 50, over: true };
  return null;
}

const SOON = 30 * MIN;

// Er lavt blodsukker på vej? Returnerer { v, at, urgent, by } eller null.
// Loops prognose kender insulin og mad og gælder en halv time frem. Kurven alene er et sikkerhedsnet:
// den ser 10 minutter frem, så forkert indtastet mad ikke skjuler et fald, og 20 minutter, når Loop mangler.
export function lowSoon(readings, loop, limits, now) {
  const last = readings.at(-1);
  if (!last || now - last.t > 15 * MIN || last.v < limits.low) return null;
  const found = (v, at, by) => ({ v, at, urgent: v < limits.urgentLow, by });
  const fresh = loop.t !== null && now - loop.t <= 15 * MIN;
  const ahead = fresh ? loop.prediction.filter((p) => p.t > now && p.t <= now + SOON) : [];
  const lowest = ahead.reduce((min, p) => (min && min.v <= p.v ? min : p), null);
  if (lowest && lowest.v < limits.low) return found(lowest.v, lowest.t, 'loop');

  // Hældningen over et kvarter, og kun hvis det seneste skridt også går ned.
  const before = readings.filter((r) => last.t - r.t >= 9 * MIN && last.t - r.t <= 16 * MIN)[0];
  const previous = readings.at(-2);
  if (!before || !(previous.mgdl > last.mgdl)) return null;
  const at = last.t + (ahead.length ? 10 : 20) * MIN;
  const v = mmol(Math.max(40, last.mgdl + ((last.mgdl - before.mgdl) / (last.t - before.t)) * (at - last.t)));
  return at > now && v < limits.low ? found(v, at, 'trend') : null;
}

export function timeInRange(readings, limits, since) {
  const recent = readings.filter((r) => r.t >= since);
  if (!recent.length) return null;
  const share = (test) => recent.filter(test).length / recent.length;
  const low = share((r) => r.v < limits.low);
  const high = share((r) => r.v > limits.high);
  return { low, high, inRange: 1 - low - high, coverage: Math.min(1, recent.length / 288) };
}

export function buildState({ config, now, dexcom, loop, sources }) {
  const from = now - 24 * HOUR;
  const readings = mergeReadings(dexcom, loop?.entries).filter((r) => r.t >= from && r.t <= now + 5 * MIN);
  const treatments = normaliseTreatments(loop?.treatments);
  const visible = (rows) => rows.filter((r) => r.t >= from && r.t <= now + HOUR);
  const status = loopStatus(loop?.devicestatus);
  return {
    now,
    title: config.title,
    demo: config.demo,
    test: config.test,
    timeZone: config.timeZone,
    limits: config.limits,
    pumpWear: config.pumpWear,
    sensorWear: config.sensorWear,
    sources,
    readings,
    delta: readings.length > 1 ? delta(readings) : null,
    boluses: visible(treatments.boluses),
    carbs: visible(treatments.carbs),
    basal: basalSteps(treatments.temps, scheduledBasal(loop?.profile, config.timeZone), from, now),
    loop: status,
    loopMode: loopMode(loop?.profile, loop?.devicestatus, status, now),
    lowSoon: lowSoon(readings, status, config.limits, now),
    insulinLeft: insulinLeft(status.pump, loop?.reservoir, now),
    siteChanged: loop?.site?.t ?? null,
    sensorStarted: loop?.sensor?.t ?? null,
    manualChange: { pump: loop?.site?.manual ?? false, cgm: loop?.sensor?.manual ?? false },
    simulatedCgm: loop?.entries?.at(-1)?.simulated === true,
    timeInRange: timeInRange(readings, config.limits, from),
  };
}
