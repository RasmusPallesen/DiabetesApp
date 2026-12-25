// Afgør, hvilke varsler der skal sendes lige nu.
import { wear } from '../public/gear.js';
import { localClock } from './report.js';

const MIN = 60_000;
const STALE = 20 * MIN;
const LOOP_STALE = 30 * MIN;
const mmol = (v) => v.toFixed(1).replace('.', ',');
const TREND = {
  DoubleUp: 'stiger meget hurtigt', SingleUp: 'stiger hurtigt', FortyFiveUp: 'stiger', Flat: 'stabilt',
  FortyFiveDown: 'falder', SingleDown: 'falder hurtigt', DoubleDown: 'falder meget hurtigt',
};

// repeat: minutter mellem gentagelser, eller null for kun én gang.
export function currentAlerts(state) {
  const { now, limits, loop } = state;
  const alerts = [];
  const last = state.readings.at(-1);
  const age = last ? now - last.t : null;
  if (last && age <= STALE) {
    const body = [`${mmol(last.v)} mmol/L`, TREND[last.trend]].filter(Boolean).join(', ');
    const rising = /Up$/.test(last.trend);
    if (last.v < limits.urgentLow) alerts.push({ key: 'urgent-low', kind: 'glucose', repeat: 5, title: 'Meget lavt blodsukker', body });
    else if (last.v < limits.low) alerts.push({ key: 'low', kind: 'glucose', repeat: rising ? null : 15, title: 'Lavt blodsukker', body });
    else if (last.v > limits.urgentHigh) alerts.push({ key: 'urgent-high', kind: 'glucose', repeat: 60, title: 'Meget højt blodsukker', body });
  } else if (last) {
    alerts.push({ key: 'stale', kind: 'glucose', repeat: 60, title: 'Ingen nye glukosemålinger', body: `Seneste måling er ${Math.round(age / MIN)} minutter gammel. Tjek telefon og sensor.` });
  }
  if (loop.t !== null && now - loop.t > LOOP_STALE && alerts[0]?.key !== 'stale') {
    alerts.push({ key: 'loop', kind: 'loop', repeat: 60, title: 'Loop kører ikke', body: `Loop kørte sidst for ${Math.round((now - loop.t) / MIN)} minutter siden.` });
  }
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: state.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (hour >= 7 && hour < 22) { // udskiftning vækker ingen om natten, men kommer om morgenen
    for (const [kind, name, since, limits] of [['pump', 'Pumpen', state.siteChanged, state.pumpWear], ['cgm', 'CGM-sensoren', state.sensorStarted, state.sensorWear]]) {
      const w = wear(since, limits, now);
      if (w?.notice) alerts.push({ key: `${kind}-${since}-${w.stage}`, kind, repeat: null, ttl: 6 * 3600, title: `${name} skal skiftes`, body: `${name} ${w.notice}.` });
    }
  }
  return alerts;
}

// Mandag kl. 8 til 22 lokal tid. Nøglen er datoen, så rapporten kun kommer én gang.
export function weeklyKey(now, timeZone) {
  const { date, minute } = localClock(timeZone)(now);
  const monday = new Date(`${date}T00:00:00Z`).getUTCDay() === 1;
  return monday && minute >= 8 * 60 && minute < 22 * 60 ? `report-${date}` : null;
}

export function weeklyAlert(key, { summary, previous, lows }) {
  if (!summary) return null;
  const share = (s) => `${Math.round(s.ranges.inRange)} %`;
  const body = [
    `I målområdet ${share(summary)}${previous ? ` (ugen før ${share(previous)})` : ''}`,
    `gennemsnit ${mmol(summary.mean)}`,
    lows.count === 1 ? '1 lav episode' : `${lows.count || 'ingen'} lave episoder`,
  ].join(', ');
  const thin = summary.coverage < 70 ? ` Kun målinger ${summary.coverage} % af tiden.` : '';
  return { key, kind: 'report', repeat: null, ttl: 12 * 3600, urgency: 'normal', url: '/rapport?dage=7', title: 'Ugens blodsukkerrapport', body: `${body}.${thin}` };
}

const EPISODE = ['urgent-low', 'low', 'urgent-high', 'stale', 'loop'];

export class Alerter {
  constructor({ poller, store, push, test }) {
    Object.assign(this, { poller, store, push, test });
  }

  async check() {
    if (!this.push.devices().length) return;
    const state = this.poller.state();
    const alerts = currentAlerts(state);
    // En ny episode varsles igen, men tidligst et kvarter efter den forrige, så tal omkring grænsen ikke larmer.
    for (const key of EPISODE) {
      const sent = this.store.getMark(`alert-${key}`);
      if (sent !== null && !alerts.some((a) => a.key === key) && state.now - sent >= 15 * MIN) this.store.clearMark(`alert-${key}`);
    }
    const week = weeklyKey(state.now, state.timeZone);
    if (week && this.store.getMark(`alert-${week}`) === null) {
      // En fejl i rapporten må aldrig holde varsler om blodsukkeret tilbage.
      try {
        const report = weeklyAlert(week, this.poller.report(7));
        if (report) alerts.push(report);
      } catch (error) { console.error('Ugerapport:', error); }
    }
    for (const alert of alerts) {
      const mark = `alert-${alert.key}`;
      const sent = this.store.getMark(mark);
      if (sent !== null && (alert.repeat === null || state.now - sent < alert.repeat * MIN - 5000)) continue;
      const message = this.test ? { ...alert, title: `TEST: ${alert.title}` } : alert;
      // Markeres kun som sendt, hvis mindst én enhed fik det. Ellers prøves igen om et minut.
      if (await this.push.send(message)) this.store.setMark(mark, state.now);
    }
  }

  async start() {
    try { await this.check(); } catch (error) { console.error('Varsler:', error); }
    setTimeout(() => this.start(), MIN);
  }
}
