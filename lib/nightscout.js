const HOUR = 3_600_000;

export class NightscoutClient {
  constructor({ url, token }, { fetch = globalThis.fetch, now = Date.now } = {}) {
    this.url = url;
    this.token = token;
    this.fetch = fetch;
    this.now = now;
    this.slow = null;
  }

  async get(path, query = {}) {
    const url = new URL(`${this.url}/api/v1/${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    if (this.token) url.searchParams.set('token', this.token);
    const res = await this.fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 401 || res.status === 403) throw new Error('Nightscout afviste adgangen. Tjek NIGHTSCOUT_TOKEN');
    if (!res.ok) throw new Error(`Nightscout svarede ${res.status}`);
    return res.json();
  }

  latest(eventType) {
    return this.get('treatments.json', {
      'find[eventType]': eventType,
      'find[created_at][$gte]': new Date(this.now() - 30 * 24 * HOUR).toISOString(),
      count: 1,
    });
  }

  // Profil, kanyleskift og sensorskift ændrer sig sjældent og hentes hvert 10. minut.
  async slowData() {
    if (this.slow && this.now() - this.slow.at < 10 * 60_000) return this.slow;
    const [profile, site, sensorStart, sensorChange] = await Promise.all([
      this.get('profile/current'),
      this.latest('Site Change'),
      this.latest('Sensor Start'),
      this.latest('Sensor Change'),
    ]);
    this.slow = { at: this.now(), profile, site, sensor: [...sensorStart, ...sensorChange] };
    return this.slow;
  }

  async fetchAll() {
    const since = this.now() - 25 * HOUR;
    const [entries, treatments, devicestatus, slow] = await Promise.all([
      this.get('entries/sgv.json', { 'find[date][$gte]': since, count: 1000 }),
      this.get('treatments.json', { 'find[created_at][$gte]': new Date(since).toISOString(), count: 2000 }),
      this.get('devicestatus.json', { count: 10 }),
      this.slowData(),
    ]);
    return { entries, treatments, devicestatus, ...slow };
  }
}
