const NS = 'http://www.w3.org/2000/svg';
const HOUR = 3_600_000;

export function svg(name, attributes = {}, text) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

// Målinger i ubrudte stykker. Mangler mere end to målinger i træk, brydes kurven, så den ikke viser tal, der aldrig er målt.
export function runs(readings) {
  const list = [];
  readings.forEach((r, i) => {
    if (i === 0 || r.t - readings[i - 1].t > 16 * 60_000) list.push([]);
    list.at(-1).push(r);
  });
  return list;
}

const near = (rows, t, within) => {
  let best = null;
  for (const row of rows) if (Math.abs(row.t - t) <= within && (!best || Math.abs(row.t - t) < Math.abs(best.t - t))) best = row;
  return best;
};

// Bredden af feltet med y-aksens tal.
export const AXIS = 34;

export function drawChart(host, readout, state, { from, to, now, forecastTo, format }) {
  const width = host.clientWidth;
  const right = AXIS;
  const plot = { top: 10, bottom: 190 };
  const lanes = { basalTop: 204, basalBottom: 232 };
  const height = 258;
  const hours = (to - from) / HOUR;
  const x = (t) => ((t - from) / (to - from)) * (width - right);
  const readings = state.readings.filter((r) => r.t >= from && r.t <= to);
  const forecast = state.loop.prediction.filter((p) => p.t >= Math.max(from, now - 5 * 60_000) && p.t <= Math.min(to, forecastTo));
  const max = Math.max(16, ...[...readings, ...forecast].map((r) => r.v + 1));
  const min = 0;
  const y = (v) => plot.bottom - ((Math.max(min, v) - min) / (max - min)) * (plot.bottom - plot.top);
  const { low, high } = state.limits;

  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, height, 'aria-hidden': 'true' });
  const add = (name, attributes, text) => root.appendChild(svg(name, attributes, text));

  // Tidsakse
  const stepMs = 60_000 * ([5, 10, 15, 30, 60, 120, 180, 240].find((m) => (m / 60 / hours) * (width - right) >= 56) ?? 360);
  const offset = format.offset(now);
  for (let t = Math.ceil((from + offset) / stepMs) * stepMs - offset; t < to; t += stepMs) {
    const px = x(t);
    add('line', { x1: px, x2: px, y1: plot.top, y2: lanes.basalBottom, class: 'grid' });
    if (px > 16 && px < width - right - 14) add('text', { x: px, y: height - 6, 'text-anchor': 'middle', class: 'tick' }, format.clock(t));
  }

  // Målområde
  add('rect', { x: 0, width: width - right, y: y(high), height: y(low) - y(high), class: 'band' });
  for (const v of [low, high]) add('line', { x1: 0, x2: width - right, y1: y(v), y2: y(v), class: 'limit' });
  add('line', { x1: 0, x2: width - right, y1: y(min), y2: y(min), class: 'grid' });
  for (const v of [min, low, high, 14, 18, 22].filter((v) => v <= max - 0.5)) {
    add('text', { x: width - right + 7, y: y(v) + 4, class: 'tick' }, format.number(v, v % 1 ? 1 : 0));
  }
  if (now >= from && now <= to) add('line', { x1: x(now), x2: x(now), y1: plot.top, y2: lanes.basalBottom, class: 'now-line' });

  if (forecast.length > 1) add('path', { class: 'forecast', d: 'M' + forecast.map((p) => `${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join('L') });
  // Kurven har samme farver som prikkerne og skifter præcis ved grænserne.
  const edge = (v) => (y(v) - plot.top) / (plot.bottom - plot.top);
  const colors = add('linearGradient', { id: 'curve-colors', gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0, y1: plot.top, y2: plot.bottom });
  for (const [offset, zone] of [[edge(high), 'high'], [edge(high), 'in'], [edge(low), 'in'], [edge(low), 'low']]) colors.append(svg('stop', { offset, class: `stop-${zone}` }));
  // Målingen lige før udsnittet er med, så kurven når helt ud til kanten.
  const before = state.readings.findLast((r) => r.t < from);
  for (const run of runs(before ? [before, ...readings] : readings)) {
    if (run.length > 1) add('path', { class: 'curve', stroke: 'url(#curve-colors)', d: 'M' + run.map((r) => `${x(r.t).toFixed(1)} ${y(r.v).toFixed(1)}`).join('L') });
  }
  const radius = Math.min(4.5, Math.max(1.5, ((width - right) / hours / 12) * 0.36));
  for (const r of readings) {
    add('circle', { cx: x(r.t).toFixed(1), cy: y(r.v).toFixed(1), r: radius, class: r.v < low ? 'dot-low' : r.v > high ? 'dot-high' : 'dot-in' });
  }

  // Mad lige over kurven og bolus lige under, så glukosemålingerne ikke dækkes.
  const curve = [...state.readings, ...forecast.filter((p) => p.t > now)];
  const level = (t) => {
    const after = curve.find((r) => r.t >= t);
    const prior = curve.findLast((r) => r.t <= t);
    if (!after || !prior) return (after ?? prior)?.v ?? (low + high) / 2;
    return after.t === prior.t ? after.v : prior.v + ((after.v - prior.v) * (t - prior.t)) / (after.t - prior.t);
  };
  const above = (t) => Math.max(plot.top + 20, y(level(t)) - 14);
  const below = (t) => Math.min(plot.bottom - 22, y(level(t)) + 14);
  // Tekst kun hvor der er plads
  const label = (rows, at, offset, text) => {
    let free = -Infinity;
    for (const row of rows) {
      const value = text(row);
      const half = value.length * 3.6 + 4;
      const px = Math.min(Math.max(x(row.t), half), width - right - half);
      if (px - half < free) continue;
      add('text', { x: px, y: at(row.t) + offset, 'text-anchor': 'middle', class: 'mark' }, value);
      free = px + half;
    }
  };
  const carbs = state.carbs.filter((c) => c.t >= from && c.t <= to);
  const boluses = state.boluses.filter((b) => b.t >= from && b.t <= to);
  const given = boluses.filter((b) => !b.auto);
  for (const b of boluses) add('circle', { cx: x(b.t), cy: below(b.t), r: b.auto ? 2 : 5, class: 'bolus' });
  for (const c of carbs) add('circle', { cx: x(c.t), cy: above(c.t), r: 5, class: 'carb' });
  label(carbs, above, -9, (c) => `${format.number(c.grams, 0)} g`);
  label(given, below, 18, (b) => `${format.number(b.units, 1)} E`);

  // Basal
  const basal = state.basal.filter((b) => b.end > from && b.t < to);
  if (basal.length) {
    const top = Math.max(0.5, ...basal.map((b) => b.rate));
    const by = (rate) => lanes.basalBottom - (rate / top) * (lanes.basalBottom - lanes.basalTop);
    let line = '';
    for (const b of basal) {
      const x1 = x(Math.max(b.t, from));
      const x2 = x(Math.min(b.end, to));
      add('rect', { x: x1, width: Math.max(0, x2 - x1), y: by(b.rate), height: lanes.basalBottom - by(b.rate), class: 'basal' });
      line += `${line ? 'L' : 'M'}${x1} ${by(b.rate)}L${x2} ${by(b.rate)}`;
    }
    add('path', { d: line, class: 'basal-line' });
  }
  add('text', { x: width, y: lanes.basalBottom - 4, 'text-anchor': 'end', class: 'lane' }, 'Basal');

  const cursor = add('line', { y1: plot.top, y2: lanes.basalBottom, class: 'cursor', visibility: 'hidden' });
  const legend = [
    carbs.length && 'Over kurven: mad', given.length && 'under kurven: bolus',
    boluses.length > given.length && 'små prikker: automatisk bolus', forecast.length > 1 && 'prikket linje: Loops prognose',
  ].filter(Boolean).join(', ').replace(/^./, (c) => c.toUpperCase());
  readout.textContent = legend;

  const show = (t) => {
    const reading = near(readings, t, 6 * 60_000) || (t > now && near(forecast, t, 6 * 60_000));
    const at = reading ? reading.t : t;
    cursor.setAttribute('x1', x(at));
    cursor.setAttribute('x2', x(at));
    cursor.setAttribute('visibility', 'visible');
    const close = Math.max(4 * 60_000, (hours * HOUR) / 90);
    const parts = [format.clock(at)];
    if (reading) parts.push(`${format.number(reading.v, 1)} mmol/L${at > now ? ' (prognose)' : ''}`);
    const carb = near(carbs, at, close);
    if (carb) parts.push(`${format.number(carb.grams, 0)} g kulhydrat ${carb.food}`.trim());
    const bolus = near(boluses, at, close);
    if (bolus) parts.push(`bolus ${format.number(bolus.units, 2)} E${bolus.auto ? ' (automatisk)' : ''}`);
    const rate = basal.find((b) => b.t <= at && at < b.end);
    if (rate) parts.push(`basal ${format.number(rate.rate, 2)} E/t`);
    readout.textContent = parts.join(', ');
    host.dataset.at = at;
  };
  const hide = () => {
    delete host.dataset.at;
    cursor.setAttribute('visibility', 'hidden');
    readout.textContent = legend;
  };
  const point = (event) => {
    if (host.dataset.pinching) return;
    const px = event.clientX - host.getBoundingClientRect().left;
    show(from + (Math.min(Math.max(px, 0), width - right) / (width - right)) * (to - from));
  };
  host.onpointermove = host.onpointerdown = point;
  host.onpointerleave = (event) => { if (event.pointerType === 'mouse') hide(); };
  host.onblur = hide;
  host.onkeydown = (event) => {
    const move = { ArrowLeft: -5, ArrowRight: 5 }[event.key];
    if (!move) return;
    event.preventDefault();
    const start = Number(host.dataset.at) || now;
    show(Math.min(to, Math.max(from, start + move * 60_000)));
  };
  host.setAttribute('aria-label', `Glukose fra ${format.clock(from)} til ${format.clock(to)}. Brug venstre og højre pil for at aflæse værdier, og plus og minus for at zoome.`);
  host.replaceChildren(root);
  // Aflæsningen bliver stående, når nye tal tegnes.
  const at = Number(host.dataset.at);
  if (at >= from && at <= to) show(at); else if (at) hide();
}
