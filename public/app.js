import { AXIS, drawChart, svg } from './chart.js';
import { reservoirStage, wear } from './gear.js';
import { initPush } from './push.js';
import { MAX_HOURS, MIN_HOURS, bounds, pan, step, validHours, zoom } from './view.js';

const $ = (id) => document.getElementById(id);
const MIN = 60_000;
const HOUR = 60 * MIN;
const STALE = 15 * MIN;
const POLL = 30_000;

let state = null;
let clockOffset = 0; // telefonens ur kan gå forkert, så serverens tid bruges
let lastContact = 0;
let offline = false;
let view = { hours: validHours(Number(localStorage.getItem('hours'))), back: 0 };
const AHEAD = [0, 1, 2, 3, 4, 5, 6];
const savedAhead = localStorage.getItem('ahead');
let aheadChoice = savedAhead !== null && AHEAD.includes(Number(savedAhead)) ? Number(savedAhead) : 2;
let format = null;
let pushReady = false;
let loadedVersion = null;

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
  bedside();
  if (!state) { document.body.classList.remove('bedside'); return; }
  const t = now();
  const last = state.readings.at(-1);
  const stale = !last || t - last.t > STALE;
  const loop = state.loop;
  const loopAge = loop.t === null ? Infinity : t - loop.t;
  const loopFresh = loopAge <= STALE;

  $('title').textContent = state.title;
  $('testing').hidden = !state.test && !state.demo;
  $('testing').textContent = state.demo ? 'Demo: tallene er opdigtede.' : 'Testtilstand: tallene kommer fra en test-Loop og ikke fra den rigtige.';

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

  const eventual = !stale && loopFresh ? loop.prediction.at(-1) : null;
  $('heading').hidden = !eventual;
  if (eventual) {
    $('eventual').textContent = format.number(eventual.v, 1);
    $('eventual').dataset.zone = zoneOf(eventual.v)[0].replace('urgent-', '');
  }

  const mode = loopFresh ? state.loopMode : null;
  $('mode').hidden = loop.t === null;
  $('mode').dataset.mode = mode ?? 'unknown';
  $('mode-text').textContent = { auto: 'Loop kører automatisk', manual: 'Loop kører manuelt (Closed Loop er slået fra)', 'manual-basal': 'Loop venter, mens en manuel basal kører' }[mode]
    ?? (loopFresh ? 'Loop: automatisk eller manuel er ukendt' : 'Loop: tilstanden er ukendt lige nu');

  const problems = [];
  const soon = !stale && !offline ? state.lowSoon : null;
  if (soon) problems.push(`${soon.urgent ? 'Meget lavt' : 'Lavt'} blodsukker på vej: ${soon.by === 'loop' ? 'Loop forventer' : 'med samme fald'} ${format.number(soon.v, 1)} kl. ${format.clock(soon.at)}.`);
  if (offline) problems.push(`Ingen forbindelse til serveren i ${minutes(Date.now() - lastContact)}. Tallene opdateres ikke.`);
  else if (stale) problems.push(last ? `Ingen nye glukosemålinger i ${minutes(t - last.t)}. Tjek telefon og sensor.` : 'Der er ingen glukosemålinger at vise.');
  if (loop.pump?.suspended && loopFresh) problems.push('Pumpen er sat på pause.');
  if (loop.t !== null && !loopFresh) problems.push(`Loop har ikke kørt i ${minutes(loopAge)}.`);
  else if (loop.failed && mode !== 'manual-basal') problems.push('Loops seneste kørsel fejlede.');
  if (state.sources.dexcom?.error) problems.push(`Dexcom: ${state.sources.dexcom.error}.`);
  if (state.sources.loop && state.sources.loop.okAt === null) problems.push('Loop er ikke forbundet endnu.');
  $('problem').hidden = !problems.length;
  if ($('problem').textContent !== problems.join(' ')) $('problem').textContent = problems.join(' ');

  const basal = state.basal.at(-1);
  const horizon = loop.prediction.filter((p) => p.t <= t + HOUR).at(-1);
  const show = (v, digits) => (loopFresh && v !== null && v !== undefined ? format.number(v, digits) : '–');
  pairs($('loop'), [
    { name: 'Aktivt insulin', value: show(loop.iob, 1), unit: 'E' },
    { name: 'Kulhydrater', value: show(loop.cob, 0), unit: 'g' },
    { name: 'Basal nu', value: show(basal?.rate, 2), unit: 'E/t' },
    { name: 'Om 1 time', value: show(horizon?.v, 1), unit: 'mmol/L' },
  ]);

  const pumpWear = wear(state.siteChanged, state.pumpWear, t);
  const sensorWear = wear(state.sensorStarted, state.sensorWear, t);
  const pump = loop.pump;
  pairs($('gear'), [
    { name: 'Loop kørte sidst', value: loop.t === null ? 'Ukendt' : `for ${minutes(loopAge)} siden`, attention: loop.t !== null && !loopFresh },
    loop.override && loopFresh && { name: 'Tilsidesættelse', value: loop.override },
  ]);

  const insulin = loopFresh ? state.insulinLeft : null;
  renderWear([
    { name: 'Pumpe', kind: 'pump', wear: pumpWear },
    { name: 'CGM', kind: 'cgm', wear: sensorWear },
    { name: 'Insulin i pumpen', left: insulin && { value: `${format.number(insulin.units, insulin.units < 10 ? 1 : 0)}${insulin.over ? '+' : ''}`, unit: 'E', stage: reservoirStage(insulin.units) } },
  ]);
  renderBattery(loop.phoneBattery, loopFresh);

  const notices = [
    pumpWear?.notice && { final: pumpWear.final, key: `pump-${state.siteChanged}-${pumpWear.final ? 'final' : pumpWear.stage}`, text: `Pumpen ${pumpWear.notice}.` },
    sensorWear?.notice && { final: sensorWear.final, key: `cgm-${state.sensorStarted}-${sensorWear.final ? 'final' : sensorWear.stage}`, text: `CGM-sensoren ${sensorWear.notice}.` },
  ].filter(Boolean);
  $('notice').hidden = !notices.length;
  $('notice').replaceChildren(...notices.map(({ text }) => Object.assign(document.createElement('p'), { textContent: text })));
  chime(notices);

  renderRange();
  renderLog();
  renderChart();
  alarm(stale ? 'stale' : soon ? 'soon' : zone);
}

// Timer frem på grafen. Uden en frisk prognose er der kun lidt luft til højre.
function forecastHours() {
  const last = state.readings.at(-1);
  const { t, prediction } = state.loop;
  const fresh = last && now() - last.t <= STALE && t !== null && now() - t <= STALE && prediction.length > 1;
  return fresh ? Math.max(0, Math.min(aheadChoice, (prediction.at(-1).t - now()) / HOUR)) : 0;
}
const chartAhead = () => forecastHours() || view.hours * 0.03;

function renderChart() {
  if (!state || isBedside()) return;
  for (const button of $('ranges').children) button.setAttribute('aria-pressed', String(!view.back && Number(button.dataset.hours) === view.hours));
  $('ahead').value = String(aheadChoice);
  $('to-now').hidden = !view.back;
  $('zoom-in').disabled = view.hours <= MIN_HOURS;
  $('zoom-out').disabled = view.hours >= MAX_HOURS;
  const t = now();
  const { from, to } = bounds(view, chartAhead());
  drawChart($('chart'), $('readout'), state, { from: t + from * HOUR, to: t + to * HOUR, now: t, forecastTo: t + forecastHours() * HOUR, format });
}

function setView(next) {
  view = next;
  localStorage.setItem('hours', String(Math.round(view.hours * 100) / 100));
  renderChart();
}

// En smal linje: hvor gammel, og hvor meget af levetiden der er brugt.
function renderWear(items) {
  $('wear').replaceChildren(...items.map(({ name, kind, wear: w, left }) => {
    const div = document.createElement('div');
    const dt = Object.assign(document.createElement('dt'), { textContent: name });
    const dd = document.createElement('dd');
    div.dataset.stage = (w ?? left)?.stage ?? 'unknown';
    if (w) {
      dd.append(changeButton(kind, w.short, `${name}: ${w.age}, ${w.due}. Ret tidspunkt`));
      div.title = `${w.age}, ${w.due}`;
      const bar = svg('svg', { viewBox: '0 0 100 4', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
      bar.append(svg('rect', { class: 'track', width: 100, height: 4 }), svg('rect', { class: 'used', width: w.used * 100, height: 4 }));
      div.append(dt, dd, bar);
      return div;
    }
    if (kind) dd.append(changeButton(kind, 'Angiv', `${name}: angiv, hvornår den blev skiftet`));
    else dd.textContent = left ? `${left.value} ${left.unit}` : 'Ukendt';
    div.append(dt, dd);
    return div;
  }));
}

function changeButton(kind, text, label) {
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
  button.setAttribute('aria-label', label);
  button.addEventListener('click', () => openChange(kind));
  return button;
}

// Loop sender kun et skift én gang. Mangler det, kan tidspunktet angives her.
let changing = null;
const localInput = (t) => new Date(t - new Date(t).getTimezoneOffset() * MIN).toISOString().slice(0, 16);
function openChange(kind) {
  changing = kind;
  const pump = kind === 'pump';
  const t = pump ? state.siteChanged : state.sensorStarted;
  const manual = state.manualChange[kind];
  $('change-title').textContent = pump ? 'Hvornår blev pumpen skiftet?' : 'Hvornår blev CGM-sensoren sat på?';
  $('change-why').textContent = manual ? 'Tidspunktet er angivet i appen. Næste skift fra Loop overtager selv.'
    : t !== null ? 'Tidspunktet kommer fra Loop.'
    : !pump && state.simulatedCgm ? 'Loop bruger en simuleret CGM, og den melder ikke, hvornår sensoren er startet.'
    : 'Loop har ikke sendt tidspunktet. Loop sender det kun, når en ny pumpe eller sensor startes. Næste skift fra Loop overtager selv.';
  $('change-time').min = localInput(now() - 30 * 24 * HOUR + HOUR);
  $('change-time').max = localInput(now());
  $('change-time').value = localInput(t ?? now());
  $('change-remove').hidden = !manual;
  $('change-error').textContent = '';
  $('change-box').showModal();
}
async function saveChange(t) {
  $('change-error').textContent = '';
  try {
    const res = await fetch('/api/change', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: changing, t }) });
    if (res.ok) { $('change-box').close(); await refresh(); return; }
    $('change-error').textContent = res.status === 409 ? 'Loop har allerede meldt dette skift eller et nyere.'
      : res.status === 400 ? 'Tidspunktet skal være inden for de seneste 30 dage.' : 'Det kunne ikke gemmes.';
  } catch {
    $('change-error').textContent = 'Ingen forbindelse til serveren.';
  }
}
$('change-form').addEventListener('submit', (event) => { event.preventDefault(); saveChange(Math.min(new Date($('change-time').value).getTime(), Math.floor(now()))); });
$('change-cancel').addEventListener('click', () => $('change-box').close());
$('change-remove').addEventListener('click', () => saveChange(null));

function renderBattery(percent, fresh) {
  $('battery').hidden = percent === null;
  if (percent === null) return;
  const level = Math.min(100, Math.max(0, Math.round(percent)));
  $('battery').dataset.level = !fresh ? 'old' : level < 20 ? 'low' : level < 40 ? 'medium' : 'good';
  $('battery').querySelector('.charge').setAttribute('width', Math.max(1.5, (19 * level) / 100));
  $('battery-text').textContent = `${level} %`;
  $('battery').setAttribute('aria-label', `Telefonens batteri: ${level} %${fresh ? '' : ', gammel måling'}`);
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
let lastSoon = 0;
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
  if (zone === 'soon') { // prognosen kan svinge omkring grænsen
    if (Date.now() - lastSoon < 15 * MIN) return;
    lastSoon = Date.now();
  }
  const repeat = { 'urgent-low': 1, low: 5, soon: 15, stale: 10, 'urgent-high': 15 }[zone];
  if (!repeat) { lastAlarm = zone; return; }
  if (zone === lastAlarm && Date.now() - lastBeep < repeat * MIN) return;
  lastAlarm = zone;
  lastBeep = Date.now();
  beep(zone === 'urgent-low' ? 6 : 3);
}
// Udskiftning: ét kort bip, når varslet kommer, og når tiden er gået. Alarmen en time før er længere
// og høres også i natbordsvisning.
function chime(notices) {
  if (!audio) return;
  const heard = JSON.parse(localStorage.getItem('chimed') || '[]').filter((key) => notices.some((n) => n.key === key));
  const fresh = notices.filter((n) => !heard.includes(n.key) && (n.final || !isBedside()));
  if (fresh.length) beep(fresh.some((n) => n.final) ? 5 : 2);
  localStorage.setItem('chimed', JSON.stringify([...heard, ...fresh.map((n) => n.key)]));
}

// Natbord ligger i adressen, så visningen overlever en genindlæsning og kan gemmes på hjemmeskærmen.
let wakeLock = null;
let wakeFailed = false;
const isBedside = () => location.hash === '#natbord';
async function keepAwake() {
  if (!isBedside()) { await wakeLock?.release(); wakeLock = null; return; }
  if (document.hidden || (wakeLock && !wakeLock.released)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeFailed = false; } catch { wakeFailed = true; }
  bedside();
}
function bedside() {
  const on = isBedside();
  document.body.classList.toggle('bedside', on);
  const m = Math.floor(Date.now() / MIN);
  // Flyt tallet lidt hvert minut, så det ikke brænder fast i skærmen.
  $('now').style.setProperty('transform', on ? `translate(${(m % 5) * 6 - 12}px, ${(Math.floor(m / 5) % 5) * 6 - 12}px)` : 'none');
  $('hint').textContent = [audio ? 'Alarmlyd er slået til.' : 'Alarmlyd er slået fra.', wakeFailed && 'Skærmen kan slukke af sig selv.', 'Tryk for at gå tilbage.'].filter(Boolean).join(' ');
}
$('bedside').addEventListener('click', (event) => { event.stopPropagation(); location.hash = 'natbord'; });
const leave = () => { if (isBedside()) location.hash = ''; };
document.body.addEventListener('click', leave);
addEventListener('keydown', (event) => { if (event.key === 'Escape') leave(); });
addEventListener('hashchange', () => { keepAwake(); render(); });

$('sound').addEventListener('click', async () => {
  if (audio) { await audio.close(); audio = null; } else {
    audio = new AudioContext();
    await audio.resume();
    beep(1);
    lastAlarm = 'in';
  }
  $('sound').setAttribute('aria-pressed', String(Boolean(audio)));
  $('sound-label').textContent = audio ? 'Lyd til' : 'Lyd fra';
});

// Henter nye tal uden at genindlæse, så alarmlyden bliver ved med at være slået til.
// Er appen opdateret på serveren, genindlæses siden.
$('reload').addEventListener('click', async () => {
  const button = $('reload');
  if (button.disabled) return;
  button.disabled = true;
  button.classList.add('busy');
  await Promise.all([refresh(), new Promise((done) => setTimeout(done, 600))]);
  if (!offline && state && state.version !== loadedVersion) { location.reload(); return; }
  button.classList.remove('busy');
  button.disabled = false;
});

$('ranges').addEventListener('click', (event) => {
  const value = Number(event.target.dataset.hours);
  if (!value) return;
  setView({ hours: value, back: 0 });
});
$('zoom-in').addEventListener('click', () => setView(step(view, chartAhead(), false)));
$('zoom-out').addEventListener('click', () => setView(step(view, chartAhead(), true)));
$('to-now').addEventListener('click', () => setView({ ...view, back: 0 }));
$('ahead').addEventListener('change', () => {
  aheadChoice = Number($('ahead').value);
  localStorage.setItem('ahead', String(aheadChoice));
  renderChart();
});

// To fingre zoomer og flytter grafen. Én finger aflæser værdier, og lodret rul virker som normalt.
const chart = $('chart');
const place = (clientX) => {
  const box = chart.getBoundingClientRect();
  return Math.min(1, Math.max(0, (clientX - box.left) / (box.width - AXIS)));
};
let pinch = null;
const fingers = ({ touches: [a, b] }) => ({ gap: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), place: place((a.clientX + b.clientX) / 2) });
chart.addEventListener('touchstart', (event) => {
  if (event.touches.length !== 2 || !state) return;
  event.preventDefault();
  const start = fingers(event);
  const ahead = chartAhead();
  const { from, to } = bounds(view, ahead);
  pinch = { view, ahead, gap: start.gap, at: from + start.place * (to - from) };
  chart.dataset.pinching = '1';
  delete chart.dataset.at;
}, { passive: false });
chart.addEventListener('touchmove', (event) => {
  if (!pinch || event.touches.length !== 2) return;
  event.preventDefault();
  const current = fingers(event);
  setView(zoom(pinch.view, pinch.ahead, pinch.gap / current.gap, pinch.at, current.place));
}, { passive: false });
for (const type of ['touchend', 'touchcancel']) chart.addEventListener(type, (event) => {
  if (event.touches.length < 2) pinch = null;
  if (!event.touches.length) delete chart.dataset.pinching;
});
// Pegefelt: knib zoomer, vandret rul flytter.
chart.addEventListener('wheel', (event) => {
  if (!state) return;
  const ahead = chartAhead();
  const { from, to } = bounds(view, ahead);
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    const spot = place(event.clientX);
    setView(zoom(view, ahead, Math.exp(Math.max(-50, Math.min(50, event.deltaY)) * 0.01), from + spot * (to - from), spot));
  } else if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
    event.preventDefault();
    setView(pan(view, (-event.deltaX / chart.clientWidth) * (to - from)));
  }
}, { passive: false });
chart.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || !['+', '-'].includes(event.key) || !state) return;
  event.preventDefault();
  setView(step(view, chartAhead(), event.key === '-'));
});

async function refresh() {
  try {
    const res = await fetch('/api/state', { signal: AbortSignal.timeout(15_000) });
    if (res.status === 401) {
      state = null;
      $('app').hidden = true;
      $('login').hidden = false;
      document.body.classList.remove('bedside');
      return;
    }
    if (!res.ok) throw new Error(res.status);
    state = await res.json();
    clockOffset = state.now - Date.now();
    loadedVersion ??= state.version;
    lastContact = Date.now();
    offline = false;
    format ??= makeFormat(state.timeZone);
    $('login').hidden = true;
    $('app').hidden = false;
    if (!pushReady && !state.demo) { pushReady = true; initPush(); }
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
keepAwake();
setInterval(refresh, POLL);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); keepAwake(); } });
let resizing;
addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(render, 100); });
