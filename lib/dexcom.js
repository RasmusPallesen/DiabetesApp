// Dexcom Share: samme uofficielle grænseflade som Dexcom Follow bruger.
// Den officielle Dexcom-API leverer data med timers forsinkelse.
const HOSTS = { us: 'share2.dexcom.com', ous: 'shareous1.dexcom.com' };
const APPLICATION_ID = 'd89443d2-327c-4a6f-89e5-496bbb0317db';
const NIL_ID = '00000000-0000-0000-0000-000000000000';
const RETRY_AFTER_REJECTED_LOGIN = 30 * 60_000;

export class DexcomClient {
  constructor({ username, password, region }, { fetch = globalThis.fetch, now = Date.now } = {}) {
    if (!HOSTS[region]) throw new Error(`Ukendt DEXCOM_REGION: ${region}`);
    this.base = `https://${HOSTS[region]}/ShareWebServices/Services/`;
    this.username = username;
    this.password = password;
    this.fetch = fetch;
    this.now = now;
    this.session = null;
    this.blockedUntil = 0;
  }

  async post(path, body = {}) {
    const res = await this.fetch(this.base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const error = new Error(`Dexcom svarede ${data?.Code || res.status}`);
      error.code = data?.Code;
      throw error;
    }
    return data;
  }

  async login() {
    // Gentagne afviste login kan låse Dexcom-kontoen, så vent længe imellem.
    if (this.now() < this.blockedUntil) throw new Error('Dexcom afviste login. Tjek brugernavn og adgangskode');
    try {
      const credentials = { password: this.password, applicationId: APPLICATION_ID };
      const accountId = await this.post('General/AuthenticatePublisherAccount', { accountName: this.username, ...credentials });
      const session = await this.post('General/LoginPublisherAccountById', { accountId, ...credentials });
      if (!session || session === NIL_ID) throw Object.assign(new Error('Dexcom gav ingen session'), { code: 'NoSession' });
      this.session = session;
    } catch (error) {
      if (error.code) this.blockedUntil = this.now() + RETRY_AFTER_REJECTED_LOGIN;
      throw error;
    }
  }

  async readings(minutes = 1440) {
    const read = () => this.post(
      `Publisher/ReadPublisherLatestGlucoseValues?sessionId=${encodeURIComponent(this.session)}&minutes=${minutes}&maxCount=288`,
    );
    if (!this.session) await this.login();
    let rows;
    try {
      rows = await read();
    } catch (error) {
      if (!['SessionIdNotFound', 'SessionNotValid'].includes(error.code)) throw error;
      this.session = null;
      await this.login();
      rows = await read();
    }
    if (!Array.isArray(rows)) throw new Error('Uventet svar fra Dexcom');
    return rows.map(parseReading).filter(Boolean);
  }
}

const TRENDS = ['None', 'DoubleUp', 'SingleUp', 'FortyFiveUp', 'Flat', 'FortyFiveDown', 'SingleDown', 'DoubleDown', 'NotComputable', 'RateOutOfRange'];

export function parseReading(row) {
  const t = Number(/Date\((\d+)/.exec(row?.WT || row?.DT || '')?.[1]);
  const mgdl = Number(row?.Value);
  if (!t || !(mgdl > 0)) return null;
  const trend = typeof row.Trend === 'number' ? TRENDS[row.Trend] : row.Trend;
  return { t, mgdl, trend: trend || 'None', source: 'dexcom' };
}
