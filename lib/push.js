import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { encrypt, newVapidKeys, validSubscription, vapidHeader } from './webpush.js';

// Tilmeldte enheder ligger i deres egen fil, så de også får varsler efter skift mellem test og drift.
export class Push {
  constructor(path, { subject, now = Date.now, fetch = globalThis.fetch }) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.subject = subject;
    this.now = now;
    this.fetch = fetch;
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS devices (endpoint TEXT PRIMARY KEY, keys TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS vapid (id INTEGER PRIMARY KEY CHECK (id = 1), keys TEXT NOT NULL);
    `);
    const saved = this.db.prepare('SELECT keys FROM vapid').get();
    this.vapid = saved ? JSON.parse(saved.keys) : newVapidKeys();
    if (!saved) this.db.prepare('INSERT INTO vapid VALUES (1, ?)').run(JSON.stringify(this.vapid));
  }

  add(sub) {
    if (!validSubscription(sub)) return false;
    this.db.prepare('INSERT INTO devices VALUES (?, ?) ON CONFLICT (endpoint) DO UPDATE SET keys = excluded.keys')
      .run(sub.endpoint, JSON.stringify({ p256dh: sub.keys.p256dh, auth: sub.keys.auth }));
    return true;
  }

  remove(endpoint) { this.db.prepare('DELETE FROM devices WHERE endpoint = ?').run(String(endpoint)); }

  devices(endpoint) {
    return this.db.prepare('SELECT * FROM devices').all().filter((d) => endpoint === undefined || d.endpoint === endpoint);
  }

  // Returnerer antallet af enheder, hvor varslingstjenesten tog imod.
  async send(message, endpoint) {
    const results = await Promise.all(this.devices(endpoint).map((device) => this.sendTo(device, message)));
    return results.filter(Boolean).length;
  }

  async sendTo({ endpoint, keys }, message) {
    try {
      const res = await this.fetch(endpoint, {
        method: 'POST',
        headers: {
          authorization: vapidHeader(endpoint, this.vapid, this.subject, this.now()),
          'content-type': 'application/octet-stream',
          'content-encoding': 'aes128gcm',
          ttl: String(message.ttl ?? 600), // et gammelt varsel om lavt blodsukker må ikke dukke op timer senere
          urgency: message.urgency ?? 'high',
          topic: message.kind,
        },
        body: encrypt(JSON.stringify({ title: message.title, body: message.body, kind: message.kind, url: message.url }), JSON.parse(keys)),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return true;
      if (res.status === 404 || res.status === 410) this.remove(endpoint);
      console.error(`Varsel: ${new URL(endpoint).hostname} svarede ${res.status}`);
    } catch (error) {
      console.error(`Varsel: ${new URL(endpoint).hostname}: ${error.message}`);
    }
    return false;
  }

  close() { this.db.close(); }
}
