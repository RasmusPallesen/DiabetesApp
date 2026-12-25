import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './lib/config.js';
import { Auth } from './lib/auth.js';
import { Poller } from './lib/poller.js';
import { Store } from './lib/store.js';
import { LoopReceiver } from './lib/loop.js';

const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/theme.js': ['theme.js', 'text/javascript; charset=utf-8'],
  '/gear.js': ['gear.js', 'text/javascript; charset=utf-8'],
  '/chart.js': ['chart.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/icon.png': ['icon.png', 'image/png'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
};
const HEADERS = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'cache-control': 'no-store',
};

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 2000) return null;
  }
  try { return JSON.parse(body); } catch { return null; }
}

export function createApp(config, poller, store) {
  const auth = config.demo ? null : new Auth(config);
  const loop = store ? new LoopReceiver(config.loopSecret, store) : null;
  const handle = async (req, res) => {
    const send = (status, body = '', headers = {}) => res.writeHead(status, { ...HEADERS, ...headers }).end(body);
    const json = (status, data, headers) => send(status, JSON.stringify(data), { 'content-type': 'application/json', ...headers });
    const { pathname } = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && pathname === '/healthz') return send(200, 'ok');
    if (req.method === 'POST' && pathname === '/api/login') {
      if (!auth) return send(204);
      // Kræver JSON, så en fremmed side ikke kan sende formularen.
      if (!String(req.headers['content-type']).startsWith('application/json')) return send(415);
      const { status, cookie } = auth.login(req, (await readJson(req))?.password ?? '');
      return send(status, '', cookie ? { 'set-cookie': cookie } : {});
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      if (auth && !auth.check(req)) return json(401, { error: 'login' });
      return json(200, poller.state());
    }
    if (req.method === 'GET' && Object.hasOwn(FILES, pathname)) {
      const [file, type] = FILES[pathname];
      return send(200, await readFile(new URL(`./public/${file}`, import.meta.url)), { 'content-type': type });
    }
    const reply = await loop?.handle(req, pathname);
    if (reply) return json(...reply);
    return send(404);
  };
  return createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(error);
      if (!res.headersSent) res.writeHead(500, HEADERS);
      res.end();
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const config = loadConfig();
  const store = config.demo ? null : new Store(config.databasePath);
  if (store) {
    store.prune();
    setInterval(() => store.prune(), 6 * 3_600_000);
  }
  const poller = new Poller(config, { store });
  createApp(config, poller, store).listen(config.port, () => console.log(`Kører på port ${config.port}${config.demo ? ' med demodata' : config.test ? ' i testtilstand' : ''}`));
  poller.start();
  // Docker stopper med SIGTERM. Luk databasen pænt i stedet for at blive slået ihjel.
  process.once('SIGTERM', () => { store?.close(); process.exit(0); });
}
