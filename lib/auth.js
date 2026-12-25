import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

const DAYS_90 = 90 * 24 * 3_600_000;
const WINDOW = 15 * 60_000;
const MAX_FAILURES = 8;

export class Auth {
  constructor({ password, cookieSecure, trustProxy }, now = Date.now) {
    // Nøglen afledes af adgangskoden: skiftes den, logges alle enheder ud.
    this.salt = 'diabetes-app-session-v1';
    this.key = scryptSync(password, this.salt, 32);
    this.cookieSecure = cookieSecure;
    this.trustProxy = trustProxy;
    this.now = now;
    this.failures = new Map();
  }

  sign(expires) {
    return createHmac('sha256', this.key).update(String(expires)).digest('base64url');
  }

  check(req) {
    const value = /(?:^|;\s*)session=(\d+)\.([\w-]+)/.exec(req.headers.cookie || '');
    if (!value || Number(value[1]) < this.now()) return false;
    const expected = Buffer.from(this.sign(value[1]));
    const actual = Buffer.from(value[2]);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  address(req) {
    const forwarded = this.trustProxy && req.headers['x-forwarded-for'];
    return forwarded ? forwarded.split(',').at(-1).trim() : req.socket.remoteAddress;
  }

  login(req, password) {
    const now = this.now();
    for (const [key, f] of this.failures) if (now - f.since > WINDOW) this.failures.delete(key);
    const address = this.address(req);
    const failure = this.failures.get(address) || { count: 0, since: now };
    if (failure.count >= MAX_FAILURES) return { status: 429 };
    failure.count += 1; // tælles før det dyre opslag, så samtidige forsøg ikke slipper udenom
    this.failures.set(address, failure);
    if (!timingSafeEqual(scryptSync(String(password).slice(0, 200), this.salt, 32), this.key)) return { status: 401 };
    this.failures.delete(address);
    const expires = now + DAYS_90;
    return { status: 204, cookie: this.cookie(`${expires}.${this.sign(expires)}`, DAYS_90 / 1000) };
  }

  cookie(value, maxAge) {
    return `session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${this.cookieSecure ? '; Secure' : ''}`;
  }
}
