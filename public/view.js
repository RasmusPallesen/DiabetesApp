// Udsnittet af grafen. Alle tal er timer.
// hours: historik til venstre for nu. ahead: prognose til højre for nu. back: hvor langt udsnittet er skubbet tilbage.
export const MIN_HOURS = 1;
export const MAX_HOURS = 24;
const STEPS = [1, 2, 3, 6, 12, 24];
const clamp = (v, low, high) => Math.min(high, Math.max(low, v));

export const validHours = (v, fallback = 3) => (Number.isFinite(v) && v >= MIN_HOURS && v <= MAX_HOURS ? v : fallback);

// Tidsrummet i timer i forhold til nu.
export const bounds = ({ hours, back }, ahead) => ({ from: -hours - back, to: ahead - back });

function settle(hours, back) {
  const h = clamp(hours, MIN_HOURS, MAX_HOURS);
  const b = clamp(back, 0, MAX_HOURS - h);
  return { hours: h, back: b < h * 0.02 ? 0 : b };
}

// scale over 1 zoomer ud. Tidspunktet at bliver stående på brøkdelen place af bredden.
export function zoom(view, ahead, scale, at, place) {
  const hours = clamp((view.hours + ahead) * scale - ahead, MIN_HOURS, MAX_HOURS);
  const to = at + (1 - place) * (hours + ahead);
  return settle(hours, ahead - to);
}

// Næste faste trin. Ser man på nu, bliver man ved nu, ellers holdes midten.
export function step(view, ahead, out) {
  const next = out ? STEPS.find((h) => h > view.hours + 0.05) : STEPS.findLast((h) => h < view.hours - 0.05);
  if (!next) return view;
  if (!view.back) return { hours: next, back: 0 };
  const { from, to } = bounds(view, ahead);
  return zoom(view, ahead, (next + ahead) / (view.hours + ahead), (from + to) / 2, 0.5);
}

export const pan = (view, by) => settle(view.hours, view.back + by);
