import { DexcomClient } from './dexcom.js';
import { buildState } from './state.js';
import { demoData } from './demo.js';

const MIN = 60_000;

// Dexcom hentes af appen. Loop sender selv og ligger i databasen.
export class Poller {
  constructor(config, { now = Date.now, fetch = globalThis.fetch, store = null } = {}) {
    this.config = config;
    this.now = now;
    this.store = store;
    this.dexcom = !config.demo && config.dexcom
      ? { client: new DexcomClient(config.dexcom, { now, fetch }), data: null, okAt: null, error: null }
      : null;
  }

  async pollOnce() {
    const source = this.dexcom;
    if (!source) return;
    // Der kommer først en ny måling efter 5 minutter.
    const newest = source.data?.reduce((max, r) => Math.max(max, r.t), 0);
    if (newest && !source.error && this.now() - newest < 5 * MIN) return;
    try {
      source.data = await source.client.readings();
      source.okAt = this.now();
      source.error = null;
    } catch (error) {
      source.error = error.name === 'TimeoutError' || error.message === 'fetch failed' ? 'Kan ikke få forbindelse' : error.message;
      console.error(`Dexcom: ${source.error}`);
    }
  }

  async start() {
    if (!this.dexcom) return;
    await this.pollOnce();
    setTimeout(() => this.start(), MIN);
  }

  state() {
    const { config } = this;
    const now = this.now();
    if (config.demo) return buildState({ config, now, sources: {}, ...demoData(now) });
    const sources = { loop: { okAt: this.store?.lastContact ?? null } };
    if (this.dexcom) sources.dexcom = { okAt: this.dexcom.okAt, error: this.dexcom.error };
    return buildState({ config, now, dexcom: this.dexcom?.data, loop: this.store?.loopData(), sources });
  }
}
