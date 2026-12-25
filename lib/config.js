const number = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Ugyldigt tal i konfigurationen: ${value}`);
  return n;
};

export function loadConfig(env = process.env) {
  const demo = env.DEMO === '1';
  // Test har egen nøgle og egen database, og Dexcom hentes ikke. Så kan tal fra en test-Loop
  // aldrig blandes med de rigtige, og test-telefonen bliver afvist, når appen er i drift.
  const test = !demo && env.TEST_MODE === '1';
  const dataDir = (env.DATA_DIR || 'data').replace(/\/+$/, '');
  const config = {
    demo,
    test,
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
    pumpWear: { max: number(env.PUMP_MAX_HOURS, 72), warn: number(env.PUMP_WARN_HOURS, 8) },
    sensorWear: { max: number(env.SENSOR_MAX_HOURS, 240), warn: number(env.SENSOR_WARN_HOURS, 24) },
    loopSecret: (test ? env.LOOP_TEST_SECRET : env.LOOP_SECRET) || '',
    databasePath: `${dataDir}/${test ? 'glukose' : 'drift'}.db`,
    pushPath: `${dataDir}/push.db`,
    publicUrl: env.PUBLIC_URL || 'https://diabetes.hookup.dk',
    dexcom: !test && env.DEXCOM_USERNAME && env.DEXCOM_PASSWORD
      ? { username: env.DEXCOM_USERNAME, password: env.DEXCOM_PASSWORD, region: env.DEXCOM_REGION || 'ous' }
      : null,
  };
  const { urgentLow, low, high, urgentHigh } = config.limits;
  if (!(urgentLow < low && low < high && high < urgentHigh)) {
    throw new Error('Grænserne skal være stigende: URGENT_LOW < LOW < HIGH < URGENT_HIGH');
  }
  if (!demo) {
    if (config.password.length < 12) throw new Error('APP_PASSWORD mangler eller er kortere end 12 tegn');
    if (config.loopSecret.length < 16) throw new Error(`${test ? 'LOOP_TEST_SECRET' : 'LOOP_SECRET'} mangler eller er kortere end 16 tegn`);
    if (env.LOOP_SECRET && env.LOOP_SECRET === env.LOOP_TEST_SECRET) throw new Error('LOOP_SECRET og LOOP_TEST_SECRET skal være forskellige');
  }
  return config;
}
