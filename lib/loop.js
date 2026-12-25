// Modtager data direkte fra Loop. Loops tjeneste "Nightscout" kan sende til en valgfri adresse,
// og her besvares netop de kald, den laver (NightscoutKit/NightscoutClient.swift):
//   GET    /api/v1/experiments/test       tjek af adgang
//   POST   /api/v1/entries                glukose
//   POST   /api/v1/treatments             bolus, kulhydrat, basal, kanyleskift (PUT retter, DELETE sletter)
//   POST   /api/v1/devicestatus           insulin og kulhydrat ombord, prognose, pumpe
//   POST   /api/v1/profile                planlagt basal
// Loop kræver status 200 og et svar med lige så mange objekter, som den sendte, i samme rækkefølge.
import { createHash, timingSafeEqual } from 'node:crypto';

const MAX_BODY = 25 * 1024 * 1024;
const sha1 = (text) => createHash('sha1').update(text).digest('hex');
const makeId = (...parts) => createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 24);

class Rejected extends Error {}

const pick = (row, keys) => Object.fromEntries(keys.filter((k) => row[k] !== undefined && row[k] !== null).map((k) => [k, row[k]]));
const time = (value) => {
  const t = Math.round(typeof value === 'number' ? value : Date.parse(value));
  if (!Number.isFinite(t)) throw new Rejected('Ugyldigt tidspunkt');
  return t;
};

// Fejlens navn uden detaljer. Ældre udgaver af Loop sender det kun som begyndelsen af teksten.
const failure = (loop) => {
  const code = /^[a-z]{1,40}/i.exec(loop.failureCode ?? loop.failureReason ?? '')?.[0];
  return code ? { failureCode: code } : {};
};
// Loop sender også "enacted" med nuller, når Closed Loop er slået fra. Kun en rigtig dosis viser, at den er slået til.
const dosed = (enacted) => {
  const t = Date.parse(enacted?.timestamp);
  return Number.isFinite(t) && (enacted.rate > 0 || enacted.bolusVolume > 0) ? { dosedAt: t } : {};
};

// Kun de felter, skærmen bruger, gemmes. Profilen indeholder fx også telefonens notifikations-nøgle.
export const convert = {
  entry(row) {
    const t = time(row.date ?? row.dateString);
    return { id: makeId('entry', row.type, t), t, body: { ...pick(row, ['type', 'sgv', 'mbg', 'direction']), ...(/MockCGM/.test(row.device) && { simulated: true }), date: t } };
  },
  treatment(row) {
    const created = row.created_at ?? row.timestamp;
    const t = time(created);
    // Loop sender en igangværende bolus eller basal igen med samme syncIdentifier, når den er færdig.
    const id = row._id ? String(row._id) : row.syncIdentifier ? makeId('sync', row.syncIdentifier) : makeId(row.eventType, created);
    return {
      id, t, event: row.eventType ? String(row.eventType) : null,
      body: { _id: id, created_at: new Date(t).toISOString(), ...pick(row, ['eventType', 'insulin', 'automatic', 'carbs', 'foodType', 'absolute', 'rate', 'duration']) },
    };
  },
  status(row) {
    const t = time(row.created_at);
    return {
      id: makeId('status', t), t,
      body: {
        created_at: new Date(t).toISOString(),
        ...(row.loop && { loop: { ...pick(row.loop, ['timestamp', 'iob', 'cob', 'predicted']), failureReason: Boolean(row.loop.failureReason), ...failure(row.loop), ...dosed(row.loop.enacted) } }),
        ...(row.pump && { pump: pick(row.pump, ['reservoir', 'suspended', 'manufacturer']) }),
        ...(row.uploader && { uploader: pick(row.uploader, ['battery']) }),
        ...(row.override && { override: pick(row.override, ['active', 'name']) }),
      },
    };
  },
  profile(row) {
    const t = time(row.startDate);
    const store = Object.fromEntries(Object.entries(row.store || {}).map(([name, p]) => [name, { basal: p?.basal || [] }]));
    const dosingEnabled = row.loopSettings?.dosingEnabled;
    return { id: makeId('profile', t), t, body: { startDate: new Date(t).toISOString(), defaultProfile: row.defaultProfile, store, ...(typeof dosingEnabled === 'boolean' && { dosingEnabled }) } };
  },
};

const KINDS = { entries: 'entry', treatments: 'treatment', devicestatus: 'status', profile: 'profile' };

async function readRows(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Rejected('For stor');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Rejected('Ugyldig JSON'); }
  const rows = Array.isArray(data) ? data : [data];
  if (rows.some((r) => r === null || typeof r !== 'object')) throw new Rejected('Forventede objekter');
  return rows;
}

export class LoopReceiver {
  constructor(secret, store) {
    this.expected = Buffer.from(sha1(secret));
    this.store = store;
  }

  authorized(req) {
    const given = Buffer.from(String(req.headers['api-secret'] || '').toLowerCase());
    return given.length === this.expected.length && timingSafeEqual(given, this.expected);
  }

  // Returnerer [status, svar], eller null hvis kaldet ikke er fra Loop.
  async handle(req, pathname) {
    const match = /^\/api\/v1\/([a-z]+)(?:\.json)?(?:\/([^/]+))?\/?$/.exec(pathname);
    if (!match) return null;
    if (!this.authorized(req)) return [401, { status: 401, message: 'Unauthorized' }];
    const [, resource, id] = match;
    if (resource === 'experiments' && id === 'test' && req.method === 'GET') return [200, { status: 'ok' }];
    const kind = Object.hasOwn(KINDS, resource) ? KINDS[resource] : null;
    try {
      if (kind && !id && (req.method === 'POST' || req.method === 'PUT')) {
        // Én ulæselig række må ikke afvise hele portionen: så ville Loop sende den igen for evigt.
        const docs = (await readRows(req)).map((row) => {
          try { return convert[kind](row); } catch (error) {
            console.error(`Loop: sprang en række over i ${resource}: ${error.message}`);
            return null;
          }
        });
        this.store.save(kind, docs.filter(Boolean));
        this.store.touch();
        return [200, docs.map((d) => ({ _id: d?.id ?? 'NA' }))];
      }
      if (kind === 'treatment' && id && req.method === 'DELETE') {
        this.store.remove(kind, decodeURIComponent(id));
        this.store.touch();
        return [200, {}];
      }
    } catch (error) {
      if (!(error instanceof Rejected)) throw error;
      console.error(`Loop: afviste ${req.method} ${resource}: ${error.message}`);
      return [400, { status: 400, message: error.message }];
    }
    return [404, { status: 404 }];
  }
}
