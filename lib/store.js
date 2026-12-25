import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const DAY = 24 * 3_600_000;
// Hvor længe hver type gemmes. To år rækker til rapporter over 90 dage og sammenligning over tid.
// En status fylder meget med prognoser og er kun interessant, mens den er ny.
const KEEP = { entry: 730 * DAY, dexcom: 730 * DAY, treatment: 730 * DAY, status: 2 * DAY, profile: 730 * DAY };

const CHANGES = { pump: ['Site Change', 'Pump Change'], cgm: ['Sensor Start', 'Sensor Change'] };
export const CHANGE_AGE = 30 * DAY;
const SAME_CHANGE = DAY / 2;

export class Store {
  constructor(path, now = Date.now) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.now = now;
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS docs (
        kind TEXT NOT NULL, id TEXT NOT NULL, t INTEGER NOT NULL, event TEXT, body TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS docs_time ON docs (kind, t);
      CREATE INDEX IF NOT EXISTS docs_event ON docs (kind, event, t);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
    this.insert = this.db.prepare('INSERT INTO docs (kind, id, t, event, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET t = excluded.t, event = excluded.event, body = excluded.body');
    this.setMeta = this.db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  }

  // Alt eller intet: fejler én række, prøver Loop hele portionen igen.
  save(kind, docs) {
    this.db.exec('BEGIN');
    try {
      const oldest = this.now() - KEEP[kind];
      // Gamle statusser springes over: Loop sender op til 90 dages historik, når den tilsluttes.
      for (const { id, t, event, body } of docs) if (kind !== 'status' || t >= oldest) this.insert.run(kind, id, t, event ?? null, JSON.stringify(body));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  remove(kind, id) {
    this.db.prepare('DELETE FROM docs WHERE kind = ? AND id = ?').run(kind, id);
  }

  since(kind, t) {
    return this.db.prepare('SELECT body FROM docs WHERE kind = ? AND t >= ? ORDER BY t').all(kind, t).map((r) => JSON.parse(r.body));
  }

  between(kind, from, to) {
    return this.db.prepare('SELECT body FROM docs WHERE kind = ? AND t >= ? AND t < ? ORDER BY t').all(kind, from, to).map((r) => JSON.parse(r.body));
  }

  // Basalprofiler, der gjaldt i perioden, inklusive den, der allerede gjaldt ved starten.
  profiles(from, to) {
    const before = this.db.prepare("SELECT body FROM docs WHERE kind = 'profile' AND t < ? ORDER BY t DESC LIMIT 1").all(from).map((r) => JSON.parse(r.body));
    return [...before, ...this.between('profile', from, to)];
  }

  latest(kind, count = 1) {
    return this.db.prepare('SELECT body FROM docs WHERE kind = ? ORDER BY t DESC LIMIT ?').all(kind, count).map((r) => JSON.parse(r.body));
  }

  // Seneste skift af 'pump' eller 'cgm' som { t, manual }, eller null.
  // Loop sender kun et skift én gang. Er det ikke nået frem, kan det være angivet i appen.
  change(kind) {
    const now = this.now();
    const [a, b] = CHANGES[kind];
    const sent = this.db.prepare("SELECT MAX(t) AS t FROM docs WHERE kind = 'treatment' AND event IN (?, ?) AND t BETWEEN ? AND ?").get(a, b, now - CHANGE_AGE, now).t;
    const manual = this.getMark(`change-${kind}`);
    // Ligger de tæt, er det samme skift, og så er Loops tidspunkt det rigtige.
    if (manual !== null && manual >= now - CHANGE_AGE && (sent === null || manual - sent > SAME_CHANGE)) return { t: manual, manual: true };
    return sent === null ? null : { t: sent, manual: false };
  }

  // Returnerer false, hvis Loop allerede har meldt skiftet eller et nyere.
  setChange(kind, t) {
    if (t === null) { this.clearMark(`change-${kind}`); return true; }
    const before = this.getMark(`change-${kind}`);
    this.setMark(`change-${kind}`, t);
    if (this.change(kind)?.manual) return true;
    if (before === null) this.clearMark(`change-${kind}`); else this.setMark(`change-${kind}`, before);
    return false;
  }

  // Hvornår et varsel sidst er sendt. Overlever en genstart.
  getMark(key) { return this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null; }

  setMark(key, t) { this.setMeta.run(key, t); }

  clearMark(key) { this.db.prepare('DELETE FROM meta WHERE key = ?').run(key); }

  touch() { this.setMeta.run('loopContact', this.now()); }

  get lastContact() {
    return this.db.prepare("SELECT value FROM meta WHERE key = 'loopContact'").get()?.value ?? null;
  }

  prune() {
    for (const [kind, keep] of Object.entries(KEEP)) {
      // Den nyeste profil beholdes altid: Loop sender kun en ny, når indstillingerne ændres.
      const spare = kind === 'profile' ? ' AND t < (SELECT MAX(t) FROM docs WHERE kind = \'profile\')' : '';
      this.db.prepare(`DELETE FROM docs WHERE kind = ? AND t < ?${spare}`).run(kind, this.now() - keep);
    }
  }

  // Seneste melding om insulin i pumpen efter det seneste skift, og hvor længe vi har fulgt pumpen.
  reservoirSince(t) {
    const last = this.db.prepare("SELECT t, json_extract(body, '$.pump.reservoir') AS units FROM docs WHERE kind = 'status' AND t >= ? AND units IS NOT NULL ORDER BY t DESC LIMIT 1").get(t);
    const first = this.db.prepare("SELECT MIN(t) AS t FROM docs WHERE kind = 'status' AND json_extract(body, '$.pump') IS NOT NULL").get().t;
    return { units: last?.units ?? null, followedSince: first };
  }

  loopData() {
    const since = this.now() - 25 * 3_600_000;
    const site = this.change('pump');
    return {
      entries: this.since('entry', since),
      treatments: this.since('treatment', since),
      devicestatus: this.latest('status', 10),
      profile: this.latest('profile')[0],
      site,
      reservoir: site ? this.reservoirSince(site.t) : null,
      sensor: this.change('cgm'),
    };
  }

  close() { this.db.close(); }
}
