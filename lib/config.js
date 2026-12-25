const number = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Ugyldigt tal i konfigurationen: ${value}`);
  return n;
};

export function loadConfig(env = process.env) {
  const demo = env.DEMO === '1';
  const config = {
    demo,
    port: number(env.PORT, 3000),
    title: env.APP_TITLE || 'Glukose',
    password: env.APP_PASSWORD || '',
    cookieSecure: env.COOKIE_SECURE !== '0',
    trustProxy: env.TRUST_PROXY === '1',
    timeZone: env.TIME_ZONE || 'Europe/Copenhagen',
    limits: {
      urgentLow: number(env.URGENT_LOW, 3.0),
      low: number(env.LOW, 3.9),
      high: number(env.HIGH, 10.0),
      urgentHigh: number(env.URGENT_HIGH, 14.0),
    },
    siteMaxHours: number(env.SITE_MAX_HOURS, 72),
    sensorMaxHours: number(env.SENSOR_MAX_HOURS, 240),
    nightscout: env.NIGHTSCOUT_URL
      ? { url: env.NIGHTSCOUT_URL.replace(/\/+$/, ''), token: env.NIGHTSCOUT_TOKEN || '' }
      : null,
    dexcom: env.DEXCOM_USERNAME && env.DEXCOM_PASSWORD
      ? { username: env.DEXCOM_USERNAME, password: env.DEXCOM_PASSWORD, region: env.DEXCOM_REGION || 'ous' }
      : null,
  };
  const { urgentLow, low, high, urgentHigh } = config.limits;
  if (!(urgentLow < low && low < high && high < urgentHigh)) {
    throw new Error('Grænserne skal være stigende: URGENT_LOW < LOW < HIGH < URGENT_HIGH');
  }
  if (!demo) {
    if (config.password.length < 12) throw new Error('APP_PASSWORD mangler eller er kortere end 12 tegn');
    if (!config.nightscout && !config.dexcom) throw new Error('Angiv mindst én datakilde: NIGHTSCOUT_URL eller DEXCOM_USERNAME og DEXCOM_PASSWORD');
  }
  return config;
}
