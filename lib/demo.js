// Opdigtede data i samme format som Loop og Nightscout afleverer. Bruges kun med DEMO=1.
const MIN = 60_000;
const HOUR = 60 * MIN;

export function demoData(now, config) {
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
  const predicted = Array.from({ length: 60 }, (_, i) => current + 26 * Math.sin(Math.min(i, 30) / 12) - i * 0.9);
  return {
    dexcom: null,
    nightscout: {
      entries,
      treatments,
      devicestatus: [{
        created_at: iso(last),
        loop: { timestamp: iso(last), iob: { iob: 2.4 }, cob: { cob: 18 }, predicted: { startDate: iso(last), values: predicted } },
        pump: { reservoir: 120, suspended: false },
        uploader: { battery: 80 },
      }],
      profile: { defaultProfile: 'Default', store: { Default: { basal: [{ time: '00:00', value: 0.6 }, { time: '06:00', value: 0.8 }, { time: '21:00', value: 0.65 }] } } },
      site: [{ created_at: iso(now - 30 * HOUR) }],
      sensor: [{ created_at: iso(now - 100 * HOUR) }],
    },
    config,
  };
}
