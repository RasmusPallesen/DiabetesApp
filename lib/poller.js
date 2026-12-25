import { DexcomClient } from './dexcom.js';
import { NightscoutClient } from './nightscout.js';
import { buildState } from './state.js';
import { demoData } from './demo.js';

const MIN = 60_000;

export class Poller {
  constructor(config, { now = Date.now, fetch = globalThis.fetch } = {}) {
    this.config = config;
    this.now = now;
    this.sources = {};
    if (config.demo) return;
    if (config.dexcom) this.add('dexcom', new DexcomClient(config.dexcom, { now, fetch }), (c) => c.readings());
    if (config.nightscout) this.add('nightscout', new NightscoutClient(config.nightscout, { now, fetch }), (c) => c.fetchAll());
  }

  add(name, client, load) {
    this.sources[name] = { load: () => load(client), data: null, okAt: null, error: null };
  }

  async pollOnce() {
    await Promise.all(Object.entries(this.sources).map(async ([name, source]) => {
      // Dexcom har først en ny måling efter 5 minutter.
      const newest = name === 'dexcom' ? source.data?.reduce((max, r) => Math.max(max, r.t), 0) : 0;
      if (newest && !source.error && this.now() - newest < 5 * MIN) return;
      try {
        source.data = await source.load();
        source.okAt = this.now();
        source.error = null;
      } catch (error) {
        source.error = error.name === 'TimeoutError' || error.message === 'fetch failed' ? 'Kan ikke få forbindelse' : error.message;
        console.error(`${name}: ${source.error}`);
      }
    }));
  }

  async start() {
    if (this.config.demo) return;
    const tick = async () => {
      await this.pollOnce();
      this.timer = setTimeout(tick, MIN);
    };
    await tick();
  }

  state() {
    const now = this.now();
    if (this.config.demo) return buildState({ config: this.config, now, sources: {}, ...demoData(now, this.config) });
    return buildState({
      config: this.config,
      now,
      dexcom: this.sources.dexcom?.data,
      nightscout: this.sources.nightscout?.data,
      sources: Object.fromEntries(Object.entries(this.sources).map(([name, s]) => [name, { okAt: s.okAt, error: s.error }])),
    });
  }
}
