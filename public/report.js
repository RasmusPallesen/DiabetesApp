const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const n = (v, digits = 1) => (v === null || v === undefined ? '–' : v.toLocaleString('da-DK', { minimumFractionDigits: digits, maximumFractionDigits: digits }));
const percent = (v) => (v === null || v === undefined ? '–' : v > 0 && v < 1 ? `${n(v)} %` : `${Math.round(v)} %`);

function make(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}
function draw(tag, attributes, parent, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  parent?.append(node);
  return node;
}
const row = (...cells) => make('tr', {}, ...cells.map((c, i) => (i === 0 ? make('th', { scope: 'row' }, c) : make('td', {}, c))));

const BANDS = [
  { key: 'veryHigh', label: 'Over 13,9', goal: '< 5 %' },
  { key: 'high', label: '10,1 til 13,9' },
  { key: 'inRange', label: '3,9 til 10,0', goal: '> 70 %' },
  { key: 'low', label: '3,0 til 3,8' },
  { key: 'veryLow', label: 'Under 3,0', goal: '< 1 %' },
];

function duration(share) {
  const minutes = Math.round((share / 100) * 1440);
  const h = Math.floor(minutes / 60);
  return h ? `${h} t ${minutes % 60} min` : `${minutes} min`;
}

// Vandret fordeling fra lavt til højt.
function distribution(ranges, height) {
  const svg = draw('svg', { viewBox: `0 0 1000 ${height}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': BANDS.map((b) => `${b.label}: ${percent(ranges[b.key])}`).join(', ') });
  let x = 0;
  for (const { key } of [...BANDS].reverse()) {
    const width = ranges[key] * 10;
    if (width > 0) draw('rect', { x, y: 0, width: Math.max(1.5, width - (x + width < 999 ? 3 : 0)), height, class: `r-${key}` }, svg);
    x += width;
  }
  return svg;
}

function figure(label, value, unit, detail) {
  const dd = make('dd', {}, value);
  if (unit) dd.append(' ', make('small', {}, unit));
  const box = make('div', {}, make('dt', {}, label), dd);
  if (detail) box.append(make('dd', { class: 'detail' }, detail));
  return box;
}

function profileChart(box, readout, profile, paper = false) {
  const W = paper ? 700 : Math.max(320, Math.round(box.clientWidth || 700));
  const H = paper || W < 500 ? 260 : 320;
  const left = 30, right = 8, top = 10, bottom = 26;
  const top95 = Math.max(14, ...profile.filter(Boolean).map((p) => p.p95));
  const max = Math.min(22, Math.ceil(top95 / 2) * 2);
  const x = (minute) => left + (minute / 1440) * (W - left - right);
  const y = (v) => top + (1 - (Math.min(v, max) - 2) / (max - 2)) * (H - top - bottom);
  const svg = draw('svg', { viewBox: `0 0 ${W} ${H}` });
  draw('rect', { x: left, y: y(10), width: W - left - right, height: y(3.9) - y(10), class: 'band' }, svg);
  // Et hul i døgnet deler fladerne, så der ikke tegnes noget, hvor der ikke er målinger.
  const runs = [];
  profile.forEach((p, i) => { if (!p) return; if (!profile[i - 1]) runs.push([]); runs.at(-1).push(p); });
  const line = (run, key) => run.map((p) => `${x(p.minute).toFixed(1)},${y(p[key]).toFixed(1)}`);
  for (const run of runs) {
    for (const [a, b, name] of [['p5', 'p95', 'most'], ['p25', 'p75', 'half']]) draw('path', { d: `M${line(run, b).join('L')}L${line(run, a).reverse().join('L')}Z`, class: name }, svg);
  }
  for (const v of [3.9, 10]) draw('line', { x1: left, x2: W - right, y1: y(v), y2: y(v), class: 'limit' }, svg);
  for (const run of runs) draw('path', { d: `M${line(run, 'p50').join('L')}`, class: 'median' }, svg);
  for (const v of [3.9, 10, max]) draw('text', { x: left - 5, y: y(v) + 4, 'text-anchor': 'end', class: 'tick' }, svg, String(v).replace('.', ','));
  for (let h = 0; h <= 24; h += W < 500 ? 6 : 3) draw('text', { x: x(h * 60), y: H - 6, 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle', class: 'tick' }, svg, String(h).padStart(2, '0'));
  const cursor = draw('line', { y1: top, y2: H - bottom, class: 'cursor', visibility: 'hidden' }, svg);
  box.replaceChildren(svg);

  const middle = profile.filter(Boolean);
  const highest = middle.reduce((a, b) => (b.p50 > a.p50 ? b : a));
  const lowest = middle.reduce((a, b) => (b.p50 < a.p50 ? b : a));
  const clock = (minute) => { const m = Math.floor(minute / 15) * 15; return `${String(Math.floor(m / 60)).padStart(2, '0')}.${String(m % 60).padStart(2, '0')}`; };
  const rest = `Medianen er højest omkring kl. ${clock(highest.minute)} (${n(highest.p50)}) og lavest omkring kl. ${clock(lowest.minute)} (${n(lowest.p50)}).`;
  readout.textContent = rest;
  box.setAttribute('aria-label', `Døgnprofil. ${rest}`);
  let index = null;
  const show = (i) => {
    index = i;
    const p = i === null ? null : profile[i];
    cursor.setAttribute('visibility', p ? 'visible' : 'hidden');
    if (!p) { readout.textContent = rest; return; }
    cursor.setAttribute('x1', x(p.minute)); cursor.setAttribute('x2', x(p.minute));
    readout.textContent = `Kl. ${clock(p.minute)}: median ${n(p.p50)}. Halvdelen af tiden ${n(p.p25)} til ${n(p.p75)}, 90 % af tiden ${n(p.p5)} til ${n(p.p95)}.`;
  };
  const point = (event) => {
    const r = svg.getBoundingClientRect();
    const minute = (((event.clientX - r.left) * W / r.width - left) / (W - left - right)) * 1440;
    show(Math.min(profile.length - 1, Math.max(0, Math.floor(minute / 15))));
  };
  box.onpointermove = point;
  box.onpointerdown = point;
  box.onpointerleave = () => show(null);
  box.onblur = () => show(null);
  box.onkeydown = (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    show(Math.min(profile.length - 1, Math.max(0, (index ?? 48) + step)));
  };
}

let current = null;
let request = 0;

function render(r) {
  current = r;
  const date = (t, options) => new Intl.DateTimeFormat('da-DK', { timeZone: r.timeZone, ...options }).format(t);
  const long = { day: 'numeric', month: 'long', year: 'numeric' };
  const s = r.summary;
  $('content').hidden = !s;
  $('print').disabled = !s;
  $('report-status').textContent = s ? '' : 'Der er ingen målinger i perioden endnu. De kommer, når Loop eller Dexcom er tilsluttet.';
  $('report-status').hidden = Boolean(s);
  if (!s) return;

  const name = r.title ? `Blodsukkerrapport for ${r.title}` : 'Blodsukkerrapport';
  $('report-title').textContent = name;
  document.title = `${name} ${date(r.to, { day: 'numeric', month: 'numeric', year: 'numeric' })}`;
  $('period').textContent = `${date(r.from, long)} til ${date(r.to, long)} (${r.days} dage)`;
  $('coverage').textContent = `Der er målinger ${s.coverage} % af tiden.${s.coverage < 70 ? ' Under 70 % er for lidt til at vurdere perioden sikkert.' : ''}`;
  $('testing').hidden = !r.test && !r.demo;
  $('testing').textContent = r.demo ? 'Eksempel med opdigtede tal' : 'Testtilstand: tallene kommer fra test-Loop';

  const before = r.previous;
  $('tir-bar').replaceChildren(distribution(s.ranges, 28));
  $('tir-table').tBodies[0].replaceChildren(...BANDS.map(({ key, label, goal }) => {
    const tr = row(make('span', { class: `key r-${key}` }, label), percent(s.ranges[key]), duration(s.ranges[key]), goal ?? '', before ? percent(before.ranges[key]) : '–');
    if (key === 'inRange') tr.className = 'main';
    return tr;
  }));
  $('tir-table').classList.toggle('no-before', !before);

  const was = (value) => (before ? `Forrige periode ${value(before)}` : '');
  $('figures').replaceChildren(
    figure('Gennemsnit', n(s.mean), 'mmol/L', was((b) => n(b.mean))),
    figure('GMI (skønnet HbA1c)', String(s.gmiMmolMol), `mmol/mol (${n(s.gmiPercent)} %)`, was((b) => b.gmiMmolMol)),
    figure('Udsving (CV)', `${n(s.cv)} %`, '', ['Mål højst 36 %', was((b) => `${n(b.cv)} %`)].filter(Boolean).join('. ')),
    figure('Lave episoder', String(r.lows.count), '', r.lows.count ? `${r.lows.severe} under 3,0. ${r.lows.night} om natten (kl. 0 til 6). Varer i snit ${r.lows.minutes} min` : 'Ingen under 3,9 i mindst 15 minutter'),
  );

  const agp = Boolean(r.profile?.some(Boolean));
  $('agp').hidden = $('agp-key').hidden = !agp;
  if (agp) profileChart($('agp'), $('agp-readout'), r.profile);
  else $('agp-readout').textContent = 'Vises, når der er målinger fra mindst fem døgn.';

  const sum = (ranges, ...keys) => (ranges ? keys.reduce((x, key) => x + ranges[key], 0) : null);
  $('blocks').tBodies[0].replaceChildren(...r.blocks.map((b) => row(
    make('span', {}, b.name, make('small', {}, ` kl. ${b.from} til ${b.to}`)), n(b.mean),
    percent(sum(b.ranges, 'veryLow', 'low')), percent(sum(b.ranges, 'inRange')), percent(sum(b.ranges, 'high', 'veryHigh')))));

  $('insulin-box').hidden = !r.insulin;
  if (r.insulin) {
    const { total, bolus, basal, carbs, days } = r.insulin;
    const share = (v) => (total ? `${Math.round((100 * v) / total)} % af insulinen` : '');
    $('insulin').replaceChildren(figure('Insulin i alt', n(total), 'E'), figure('Basal', n(basal), 'E', share(basal)), figure('Bolus', n(bolus), 'E', share(bolus)), figure('Kulhydrat', String(carbs), 'g'));
    $('insulin-note').textContent = `Gennemsnit af ${days} hele døgn med målinger mindst 70 % af tiden. Loops automatiske bolus er med i bolus.`;
  }

  $('daily').tBodies[0].replaceChildren(...r.daily.map((d) => {
    const noon = Date.parse(`${d.date}T12:00:00Z`);
    const label = new Intl.DateTimeFormat('da-DK', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'numeric' }).format(noon);
    const insulin = d.basal === null ? '–' : `${n(d.basal + (d.bolus ?? 0))} E`;
    const tr = row(d.whole ? label : `${label} *`, d.ranges ? distribution(d.ranges, 14) : '', percent(d.ranges?.inRange), percent(sum(d.ranges, 'veryLow', 'low')), n(d.mean), insulin, d.carbs === null ? '–' : `${Math.round(d.carbs)} g`);
    tr.cells[1].className = 'wide';
    return tr;
  }));
}

async function load(days) {
  const mine = ++request;
  for (const b of $('periods').children) b.setAttribute('aria-pressed', String(Number(b.dataset.days) === days));
  $('content').classList.add('waiting');
  try {
    const response = await fetch(`/api/report?days=${days}`, { cache: 'no-store' });
    if (response.status === 401) { location.replace('/'); return; }
    if (!response.ok) throw new Error(String(response.status));
    const report = await response.json();
    if (mine === request) render(report);
  } catch {
    if (mine !== request) return;
    $('content').hidden = true; // vis aldrig tal under en forkert periode
    $('print').disabled = true;
    $('report-status').hidden = false;
    $('report-status').textContent = 'Rapporten kunne ikke hentes. Vælg perioden igen for at prøve en gang til.';
  } finally {
    if (mine === request) $('content').classList.remove('waiting');
  }
}

const asked = Number(new URLSearchParams(location.search).get('dage'));
$('periods').addEventListener('click', (event) => {
  const days = Number(event.target.dataset.days);
  if (!days) return;
  history.replaceState(null, '', `?dage=${days}`);
  load(days);
});
$('print').addEventListener('click', () => window.print());
// Udskriften er altid lys og har samme mål, også fra en telefon.
const redraw = (paper) => { if (current?.profile?.some(Boolean)) profileChart($('agp'), $('agp-readout'), current.profile, paper); };
let theme;
addEventListener('beforeprint', () => {
  theme ??= document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = 'light';
  redraw(true);
});
addEventListener('afterprint', () => {
  if (theme) document.documentElement.dataset.theme = theme;
  theme = undefined;
  redraw(false);
});
let width = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === width || theme) return;
  width = innerWidth;
  redraw(false);
});
load([7, 14, 30, 90].includes(asked) ? asked : 14);
