// Afgør, hvilke varsler der skal sendes lige nu.
import { reservoirStage, wear } from '../public/gear.js';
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
    else if (state.lowSoon) {
      const { v, at, urgent, by } = state.lowSoon;
      const expected = `${by === 'loop' ? 'Loop forventer' : 'Med samme fald er det'} ${mmol(v)} om ${Math.max(1, Math.round((at - now) / MIN))} min`;
      alerts.push({ key: urgent ? 'soon-urgent' : 'soon', kind: 'glucose', repeat: urgent ? 15 : null, title: urgent ? 'Meget lavt blodsukker på vej' : 'Lavt blodsukker på vej', body: `${body}. ${expected}.` });
    } else if (last.v > limits.urgentHigh) alerts.push({ key: 'urgent-high', kind: 'glucose', repeat: 60, title: 'Meget højt blodsukker', body });
  } else if (last) {
    alerts.push({ key: 'stale', kind: 'glucose', repeat: 60, title: 'Ingen nye glukosemålinger', body: `Seneste måling er ${Math.round(age / MIN)} minutter gammel. Tjek telefon og sensor.` });
  }
  if (loop.t !== null && now - loop.t > LOOP_STALE && alerts[0]?.key !== 'stale') {
    alerts.push({ key: 'loop', kind: 'loop', repeat: 60, title: 'Loop kører ikke', body: `Loop kørte sidst for ${Math.round((now - loop.t) / MIN)} minutter siden.` });
  }
  // En kort pause ved skift af pumpe varsles ikke. Loop melder også fejl, når pumpen er på pause eller glukosen mangler.
  const pump = loop.pump;
  const paused = pump?.suspended && now - pump.t <= LOOP_STALE;
  if (paused && now - pump.suspendedSince >= 10 * MIN) {
    alerts.push({ key: 'suspended', kind: 'pump-state', repeat: 30, title: 'Pumpen er på pause', body: `Der er ikke givet insulin i mindst ${Math.round((now - pump.suspendedSince) / MIN)} minutter.` });
  }
  if (!paused && loop.failed && now - loop.t <= LOOP_STALE && now - loop.failedSince >= 15 * MIN && alerts[0]?.key !== 'stale') {
    const minutes = Math.round((now - loop.failedSince) / MIN);
    alerts.push(state.loopMode === 'manual-basal'
      ? { key: 'loop-failed', kind: 'loop', repeat: 60, title: 'Loop doserer ikke selv', body: `En manuel basal har kørt i mindst ${minutes} minutter.` }
      : { key: 'loop-failed', kind: 'loop', repeat: 60, title: 'Loop melder fejl', body: `Loop har fejlet i mindst ${minutes} minutter. Åbn Loop for at se hvorfor.` });
  }
  if (state.loopMode === 'manual') {
    alerts.push({ key: 'open-loop', kind: 'loop-mode', repeat: 180, ttl: 3600, title: 'Loop kører manuelt', body: 'Closed Loop er slået fra, så Loop justerer ikke selv insulinen.' });
  }
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: state.timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const day = hour >= 7 && hour < 22;
  const insulin = state.insulinLeft;
  const stage = insulin && !insulin.over ? reservoirStage(insulin.units) : 'ok';
  // Under 10 enheder varsles også om natten, for pumpen kan nå at løbe tør.
  if (stage === 'overdue' || (stage === 'soon' && day)) {
    alerts.push({ key: `insulin-${stage}`, kind: 'insulin', repeat: null, ttl: 3600, title: stage === 'overdue' ? 'Pumpen er næsten tom' : 'Lidt insulin i pumpen', body: `Der er ${mmol(insulin.units)} enheder tilbage.` });
  }
  for (const [kind, name, since, limits] of [['pump', 'Pumpen', state.siteChanged, state.pumpWear], ['cgm', 'CGM-sensoren', state.sensorStarted, state.sensorWear]]) {
    const w = wear(since, limits, now);
    // Alarmen en time før kommer hele døgnet. De andre vækker ingen om natten, men kommer om morgenen.
    if (w?.final) alerts.push({ key: `${kind}-${since}-final`, kind, repeat: null, ttl: 3600, title: `${name} udløber om lidt`, body: `${name} ${w.notice}.` });
    else if (w?.notice && day) alerts.push({ key: `${kind}-${since}-${w.stage}`, kind, repeat: null, ttl: 6 * 3600, title: `${name} skal skiftes`, body: `${name} ${w.notice}.` });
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

const EPISODE = ['urgent-low', 'low', 'urgent-high', 'stale', 'loop', 'loop-failed', 'suspended'];
const SOON = ['soon', 'soon-urgent'];
const REFILLED = 25;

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
    // Lavt på vej varsles igen efter en rolig halv time. Prognosen svinger mere end målingerne.
    for (const key of SOON) {
      const sent = this.store.getMark(`alert-${key}`);
      if (sent !== null && !alerts.some((a) => SOON.includes(a.key)) && state.now - sent >= 30 * MIN) this.store.clearMark(`alert-${key}`);
    }
    // Kun når Loop vides at være slået til igen. Mister vi forbindelsen, er det ikke en ny hændelse.
    if (state.loopMode && state.loopMode !== 'manual') this.store.clearMark('alert-open-loop');
    if (state.insulinLeft && state.insulinLeft.units >= REFILLED) for (const stage of ['soon', 'overdue']) this.store.clearMark(`alert-insulin-${stage}`);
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
      if (await this.push.send(message)) {
        this.store.setMark(mark, state.now);
        // Det alvorlige varsel dækker også det mildere, så det ikke kommer bagefter.
        if (['low', 'urgent-low', 'soon-urgent'].includes(alert.key)) this.store.setMark('alert-soon', state.now);
        if (alert.key === 'insulin-overdue') this.store.setMark('alert-insulin-soon', state.now);
      }
    }
  }

  async start() {
    try { await this.check(); } catch (error) { console.error('Varsler:', error); }
    setTimeout(() => this.start(), MIN);
  }
}
