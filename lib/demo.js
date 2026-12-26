// Opdigtede data i samme format som Loop afleverer. Bruges kun med DEMO=1.
const MIN = 60_000;
const HOUR = 60 * MIN;

export function demoData(now) {
  const last = now - 2 * MIN;
  const iso = (t) => new Date(t).toISOString();
  const curve = (h) => // h = timer før nu
    7.2 + 1.6 * Math.sin(h / 1.9 + 0.4) + 1.3 * Math.sin(h / 0.83 + 1)
    + 5.5 * Math.exp(-((h - 15) ** 2) / 1.4) + 3 * Math.exp(-((h - 7) ** 2) / 0.8)
    - 4.6 * Math.exp(-((h - 0.5) ** 2) / 0.09) - 3.4 * Math.exp(-((h - 20.5) ** 2) / 0.2);
  const mgdl = (h) => Math.round(Math.max(2.4, curve(h)) * 18);
  const entries = Array.from({ length: 288 }, (_, i) => ({
    type: 'sgv', date: last - i * 5 * MIN, sgv: mgdl((i * 5) / 60), direction: i === 0 ? 'FortyFiveUp' : 'Flat',
  }));
  const current = entries[0].sgv;
  const treatments = [
    [2, 50, 5.0, '🍎'], [7.6, 40, 4.1, ''], [15.6, 62, 6.4, '🍝'], [21.5, 45, 4.8, ''],
  ].flatMap(([h, carbs, insulin, foodType]) => [
    { eventType: 'Carb Correction', created_at: iso(now - h * HOUR), carbs, foodType },
    { eventType: 'Correction Bolus', created_at: iso(now - h * HOUR), insulin, automatic: false },
  ]);
  for (let i = 0; i < 9; i++) {
    treatments.push({ eventType: 'Correction Bolus', created_at: iso(now - (2.9 - i * 0.085) * HOUR), insulin: 0.2 + (i % 3) * 0.05, automatic: true });
  }
  for (const [h, minutes, rate] of [[2.9, 35, 0], [2.0, 70, 0], [0.4, 30, 1.2], [6.5, 60, 1.4], [14.5, 120, 1.6], [20.7, 50, 0]]) {
    treatments.push({ eventType: 'Temp Basal', created_at: iso(now - h * HOUR), duration: minutes, absolute: rate, rate });
  }
  const predicted = Array.from({ length: 75 }, (_, i) => current + 26 * Math.sin(Math.min(i, 30) / 12) - i * 0.9);
  return {
    dexcom: null,
    loop: {
      entries,
      treatments,
      devicestatus: [{
        created_at: iso(last),
        loop: { timestamp: iso(last), iob: { iob: 2.4 }, cob: { cob: 18 }, predicted: { startDate: iso(last), values: predicted } },
        pump: { reservoir: 120, suspended: false },
        uploader: { battery: 80 },
      }],
      profile: { defaultProfile: 'Default', dosingEnabled: true, store: { Default: { basal: [{ time: '00:00', value: 0.6 }, { time: '06:00', value: 0.8 }, { time: '21:00', value: 0.65 }] } } },
      site: { t: now - 67 * HOUR, manual: false },
      sensor: { t: now - 100 * HOUR, manual: false },
    },
  };
}

// 180 dage med gentagelige udsving, så rapporten kan prøves.
export function demoHistory(now) {
  const DAY = 24 * HOUR;
  const wave = (n) => { const x = Math.sin(n * 127.1) * 43758.5; return x - Math.floor(x); };
  const midnight = Math.floor(now / DAY) * DAY - HOUR;
  const meals = [[7.5, 45, 4.2], [12, 60, 5.4], [15.5, 25, 2], [18.5, 70, 6.5]];
  const entries = (from, to) => {
    const rows = [];
    for (let t = Math.ceil(from / (5 * MIN)) * 5 * MIN; t < to; t += 5 * MIN) {
      const day = Math.floor((t - midnight) / DAY);
      const h = (((t - midnight) % DAY) + DAY) % DAY / HOUR;
      if (wave(day * 3.3) > 0.93 && h > 9 && h < 15) continue;
      let v = 6.9 + 1.5 * (wave(day) - 0.4) + 0.7 * Math.sin(h / 2.1 + day);
      meals.forEach(([at], i) => { const x = h - at; if (x > 0) v += (1.5 + 6 * wave(day * 7 + i)) * x * Math.exp(1 - x / 0.9) * 0.9; });
      if (wave(day + 0.5) > 0.6) v -= 4 * Math.exp(-((h - 3 - 14 * wave(day * 1.7)) ** 2) / 0.35);
      rows.push({ type: 'sgv', date: t, sgv: Math.round(Math.max(2.5, v) * 18) });
    }
    return rows;
  };
  const treatments = (from, to) => {
    const rows = [];
    for (let d = Math.floor((from - midnight) / DAY); midnight + d * DAY < to; d++) {
      meals.forEach(([at, carbs, insulin], i) => {
        const created_at = new Date(midnight + d * DAY + at * HOUR).toISOString();
        const k = 0.7 + 0.6 * wave(d * 5 + i);
        rows.push({ eventType: 'Carb Correction', created_at, carbs: Math.round(carbs * k) }, { eventType: 'Correction Bolus', created_at, insulin: Math.round(insulin * k * 10) / 10 });
      });
    }
    return rows.filter((r) => Date.parse(r.created_at) >= from && Date.parse(r.created_at) < to);
  };
  return {
    between: (kind, from, to) => ({ entry: entries, treatment: treatments }[kind]?.(Math.max(from, now - 180 * DAY), to) ?? []),
    profiles: () => [{ startDate: new Date(0).toISOString(), defaultProfile: 'D', store: { D: { basal: [{ time: '00:00', value: 0.7 }] } } }],
  };
}
