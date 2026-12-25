// Alder og udskiftning af pumpe og CGM. Ingen afhængighed af siden, så det kan testes for sig.
const HOUR = 3_600_000;

export function duration(ms) {
  const hours = Math.max(0, Math.floor(ms / HOUR));
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const h = `${rest} ${rest === 1 ? 'time' : 'timer'}`;
  return days ? `${days} ${days === 1 ? 'dag' : 'dage'} og ${h}` : h;
}

// stage: ok, soon (inden for varslingstiden), overdue (tiden er gået)
export function wear(changedAt, { max, warn }, now) {
  if (changedAt === null) return null;
  const left = changedAt + max * HOUR - now;
  const stage = left <= 0 ? 'overdue' : left <= warn * HOUR ? 'soon' : 'ok';
  const near = left < HOUR ? 'under 1 time' : duration(left);
  return {
    stage,
    age: duration(now - changedAt),
    due: stage === 'overdue' ? 'skal skiftes nu' : `skiftes om ${near}`,
    notice: { ok: null, soon: `skal skiftes om ${near}`, overdue: `skal skiftes nu. ${-left < HOUR ? 'Tiden er lige gået' : `Tiden gik for ${duration(-left)} siden`}` }[stage],
  };
}
