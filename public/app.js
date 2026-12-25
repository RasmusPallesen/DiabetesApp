import { drawChart, svg } from './chart.js';

const $ = (id) => document.getElementById(id);
const MIN = 60_000;
const HOUR = 60 * MIN;
const STALE = 15 * MIN;
const POLL = 30_000;

let state = null;
let clockOffset = 0; // telefonens ur kan gå forkert, så serverens tid bruges
let lastContact = 0;
let offline = false;
let hours = Number(localStorage.getItem('hours')) || 3;
let format = null;

const now = () => Date.now() + clockOffset;

function makeFormat(timeZone) {
  const clock = new Intl.DateTimeFormat('da-DK', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const numbers = {};
  return {
    clock: (t) => clock.format(t).replace('.', ':'),
    number: (v, digits) => (numbers[digits] ??= new Intl.NumberFormat('da-DK', { minimumFractionDigits: digits === 2 ? 0 : digits, maximumFractionDigits: digits })).format(v),
    offset: (t) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(t).map((x) => [x.type, Number(x.value)]));
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(t / MIN) * MIN;
    },
  };
}

const minutes = (ms) => {
  const m = Math.max(0, Math.round(ms / MIN));
  return m < 1 ? 'under 1 min' : m < 90 ? `${m} min` : `${Math.round(m / 60)} timer`;
};
const age = (ms) => {
  const h = Math.floor(ms / HOUR);
  const d = Math.floor(h / 24);
  return h < 48 ? `${h} timer` : `${d} døgn${h % 24 ? ` ${h % 24} t` : ''}`;
};

function zoneOf(v) {
  const { urgentLow, low, high, urgentHigh } = state.limits;
  if (v < urgentLow) return ['urgent-low', 'Meget lavt'];
  if (v < low) return ['low', 'Lavt'];
  if (v > urgentHigh) return ['urgent-high', 'Meget højt'];
  if (v > high) return ['high', 'Højt'];
  return ['in', 'I målområdet'];
}

const TRENDS = {
  DoubleUp: [-90, 'stiger meget hurtigt', true], SingleUp: [-90, 'stiger hurtigt'], FortyFiveUp: [-45, 'stiger'],
  Flat: [0, 'stabilt'], FortyFiveDown: [45, 'falder'], SingleDown: [90, 'falder hurtigt'], DoubleDown: [90, 'falder meget hurtigt', true],
};

function pairs(host, rows) {
  host.replaceChildren(...rows.filter(Boolean).map(({ name, value, unit, attention }) => {
    const div = document.createElement('div');
    if (attention) div.className = 'attention';
    const dt = document.createElement('dt');
    dt.textContent = name;
    const dd = document.createElement('dd');
    dd.textContent = value;
    if (unit) {
      const small = document.createElement('small');
      small.textContent = ` ${unit}`;
      dd.append(small);
    }
    div.append(dt, dd);
    return div;
  }));
}

function render() {
  if (!state) return;
  const t = now();
  const last = state.readings.at(-1);
  const stale = !last || t - last.t > STALE;
  const loop = state.loop;
  const loopAge = loop.t === null ? Infinity : t - loop.t;
  const loopFresh = loopAge <= STALE;

  $('title').textContent = state.title;
  $('demo').hidden = !state.demo;
  $('demo').textContent = 'Demo: opdigtede data';
  $('testing').hidden = !state.test;

  const [zone, zoneText] = last ? zoneOf(last.v) : ['stale', 'Ingen målinger'];
  const value = last ? format.number(last.v, 1) : '–';
  document.title = (state.test ? 'TEST ' : '') + (stale ? `Ingen nye data · ${state.title}` : `${value} · ${state.title}`);
  $('now').dataset.zone = stale ? 'stale' : zone;
  $('value').textContent = value;
  const trend = !stale && TRENDS[last.trend];
  for (const [id, visible] of [['arrow', Boolean(trend)], ['arrow2', Boolean(trend?.[2])]]) {
    $(id).toggleAttribute('hidden', !visible);
    if (trend) $(id).firstElementChild.setAttribute('transform', `rotate(${trend[0]} 24 24)`);
  }
  $('zone').textContent = stale ? 'Ingen nye målinger' : zoneText;
  $('change').textContent = stale ? '' : [trend?.[1], state.delta === null ? null : `${state.delta > 0 ? '+' : state.delta < 0 ? '−' : ''}${format.number(Math.abs(state.delta), 1)} på 5 min`].filter(Boolean).join(', ');
  $('age').textContent = last ? `mmol/L, målt for ${minutes(t - last.t)} siden` : '';

  const problems = [];
  if (offline) problems.push(`Ingen forbindelse til serveren i ${minutes(Date.now() - lastContact)}. Tallene opdateres ikke.`);
  else if (stale) problems.push(last ? `Ingen nye glukosemålinger i ${minutes(t - last.t)}. Tjek telefon og sensor.` : 'Der er ingen glukosemålinger at vise.');
  if (loop.pump?.suspended && loopFresh) problems.push('Pumpen er sat på pause.');
  if (loop.t !== null && !loopFresh) problems.push(`Loop har ikke kørt i ${minutes(loopAge)}.`);
  else if (loop.failed) problems.push('Loops seneste kørsel fejlede.');
  if (state.sources.dexcom?.error) problems.push(`Dexcom: ${state.sources.dexcom.error}.`);
  if (state.sources.loop && state.sources.loop.okAt === null) problems.push('Loop er ikke forbundet endnu.');
  $('problem').hidden = !problems.length;
  if ($('problem').textContent !== problems.join(' ')) $('problem').textContent = problems.join(' ');

  const basal = state.basal.at(-1);
  const horizon = loop.prediction.filter((p) => p.t <= t + HOUR).at(-1);
  const show = (v, digits) => (loopFresh && v !== null && v !== undefined ? format.number(v, digits) : '–');
  pairs($('loop'), [
    { name: 'Aktivt insulin', value: show(loop.iob, 1), unit: 'E' },
    { name: 'Aktive kulhydrater', value: show(loop.cob, 0), unit: 'g' },
    { name: 'Basal nu', value: show(basal?.rate, 2), unit: 'E/t' },
    { name: 'Loops prognose om 1 time', value: show(horizon?.v, 1), unit: 'mmol/L' },
  ]);

  const site = state.siteChanged === null ? null : t - state.siteChanged;
  const sensor = state.sensorStarted === null ? null : t - state.sensorStarted;
  const pump = loop.pump;
  pairs($('gear'), [
    { name: 'Loop kørte sidst', value: loop.t === null ? 'Ukendt' : `for ${minutes(loopAge)} siden`, attention: loop.t !== null && !loopFresh },
    loop.override && loopFresh && { name: 'Tilsidesættelse', value: loop.override },
    pump && { name: 'Insulin i pumpen', value: pump.reservoir !== null ? `${format.number(pump.reservoir, 1)} E` : pump.note || 'Ukendt', attention: pump.reservoir !== null && pump.reservoir < 20 },
    site !== null && { name: 'Kanyle eller pod', value: `${age(site)}${site > state.siteMaxHours * HOUR ? ', skal skiftes' : ''}`, attention: site > (state.siteMaxHours - 6) * HOUR },
    sensor !== null && { name: 'Sensor', value: `${age(sensor)}${sensor > state.sensorMaxHours * HOUR ? ', skal skiftes' : ''}`, attention: sensor > (state.sensorMaxHours - 24) * HOUR },
    loop.phoneBattery !== null && { name: 'Telefonens batteri', value: `${format.number(loop.phoneBattery, 0)} %`, attention: loop.phoneBattery < 20 },
  ]);

  renderRange();
  renderLog();
  for (const button of $('ranges').children) button.setAttribute('aria-pressed', String(Number(button.dataset.hours) === hours));
  if (!$('chart').matches(':hover, :focus')) {
    drawChart($('chart'), $('readout'), state, { hours, now: t, format, showForecast: !stale && loopFresh && loop.prediction.length > 1 });
  }
  alarm(stale ? 'stale' : zone, stale ? 'Ingen nye målinger' : `${zoneText}: ${value} mmol/L`);
}

function renderRange() {
  const range = state.timeInRange;
  if (!range) { $('tir').textContent = 'Ingen målinger.'; return; }
  const low = Math.round(range.low * 100);
  const high = Math.round(range.high * 100);
  const parts = [['low', 'Under', low], ['in', 'I målområdet', 100 - low - high], ['high', 'Over', high]];
  const bar = svg('svg', { viewBox: '0 0 100 16', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  let left = 0;
  for (const [key, , share] of parts) {
    if (share > 0) bar.append(svg('rect', { x: left, width: Math.max(0.4, share - 0.5), height: 16, class: `dot-${key}` }));
    left += share;
  }
  const list = document.createElement('ul');
  for (const [key, name, share] of parts) {
    const li = document.createElement('li');
    li.className = `k-${key}`;
    const strong = document.createElement('strong');
    strong.textContent = `${share} %`;
    li.append(`${name} `, strong);
    list.append(li);
  }
  $('tir').replaceChildren(bar, list);
  if (range.coverage < 0.9) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = `Bygger på ${Math.round(range.coverage * 100)} % af døgnets målinger.`;
    $('tir').append(note);
  }
}

function renderLog() {
  const rows = [
    ...state.carbs.map((c) => ({ t: c.t, carbs: c })),
    ...state.boluses.filter((b) => !b.auto).map((b) => ({ t: b.t, bolus: b })),
  ].sort((a, b) => b.t - a.t);
  const merged = [];
  for (const row of rows) {
    const last = merged.at(-1);
    if (last && last.t - row.t < 5 * MIN && ((row.carbs && !last.carbs) || (row.bolus && !last.bolus))) Object.assign(last, row);
    else merged.push({ ...row });
  }
  $('log').tBodies[0].replaceChildren(...merged.slice(0, 8).map((row) => {
    const tr = document.createElement('tr');
    for (const text of [
      format.clock(row.t),
      row.carbs ? `${format.number(row.carbs.grams, 0)} g ${row.carbs.food}`.trim() : '',
      row.bolus ? `${format.number(row.bolus.units, 2)} E` : '',
    ]) tr.insertCell().textContent = text;
    return tr;
  }));
}

// Alarmlyd virker kun, mens siden er åben. Browseren kræver et tryk, før den må spille lyd.
let audio = null;
let lastBeep = 0;
let lastAlarm = 'in';
function beep(times) {
  for (let i = 0; i < times; i++) {
    const at = audio.currentTime + i * 0.35;
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.4, at + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
    tone.connect(gain).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.3);
  }
}
function alarm(zone) {
  if (!audio) return;
  const repeat = { 'urgent-low': 1, low: 5, stale: 10, 'urgent-high': 15 }[zone];
  if (!repeat) { lastAlarm = zone; return; }
  if (zone === lastAlarm && Date.now() - lastBeep < repeat * MIN) return;
  lastAlarm = zone;
  lastBeep = Date.now();
  beep(zone === 'urgent-low' ? 6 : 3);
}
$('sound').addEventListener('click', async () => {
  if (audio) { await audio.close(); audio = null; } else {
    audio = new AudioContext();
    await audio.resume();
    beep(1);
    lastAlarm = 'in';
  }
  $('sound').setAttribute('aria-pressed', String(Boolean(audio)));
  $('sound').textContent = audio ? 'Alarmlyd til' : 'Alarmlyd fra';
});

$('ranges').addEventListener('click', (event) => {
  const value = Number(event.target.dataset.hours);
  if (!value) return;
  hours = value;
  localStorage.setItem('hours', hours);
  render();
});

async function refresh() {
  try {
    const res = await fetch('/api/state', { signal: AbortSignal.timeout(15_000) });
    if (res.status === 401) {
      state = null;
      $('app').hidden = true;
      $('login').hidden = false;
      return;
    }
    if (!res.ok) throw new Error(res.status);
    state = await res.json();
    clockOffset = state.now - Date.now();
    lastContact = Date.now();
    offline = false;
    format ??= makeFormat(state.timeZone);
    $('login').hidden = true;
    $('app').hidden = false;
  } catch {
    offline = true;
  }
  render();
}

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('login-error').textContent = '';
  try {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('password').value }) });
    if (res.status === 204) { $('password').value = ''; await refresh(); return; }
    $('login-error').textContent = res.status === 429 ? 'For mange forsøg. Prøv igen om et kvarter.' : 'Forkert adgangskode.';
  } catch {
    $('login-error').textContent = 'Ingen forbindelse til serveren.';
  }
});

refresh();
setInterval(refresh, POLL);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
let resizing;
addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(render, 100); });
