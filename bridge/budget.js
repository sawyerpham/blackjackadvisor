const currency = s => String(s.currency || '').trim().toUpperCase();

export function periods(time) {
  const date = new Date(time);
  date.setHours(0,0,0,0);
  const day = +date;
  date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  return { day, week: +date };
}

export function pending(bet) {
  return !bet.reviewed && !bet.result && bet.end?.reason !== 'round';
}

/** Reconstruct today's setup limits and casino spending from durable intentions, including unconfirmed sends. */
export function carryOver(store, limits, now = Date.now()) {
  const { cfg } = limits;
  const { day, week } = periods(now);
  let net = 0, peak = 0, active = 0;
  for (const row of store.db.prepare("SELECT body FROM records WHERE kind='bets' ORDER BY id").iterate()) {
    const bet = JSON.parse(row.body);
    if (pending(bet)) throw new Error('Review the interrupted wager in History before enabling Auto.');
    if (!bet.settings || currency(bet.settings) !== currency(cfg)) continue;
    const at = Date.parse(bet.started);
    if (at < week || !Number.isFinite(at)) continue;
    const events = bet.events || [];
    const cost = events.reduce((n,e) => n + (e.key === 'manual' ? 0 : e.units || 0),0) * bet.settings.minimum;
    if (!Number.isSafeInteger(cost) || cost < 0) throw new Error('Check wager history before enabling Auto.');
    limits.weekly += cost;
    if (at < day) continue;
    limits.daily += cost;
    if (bet.settings.name !== cfg.name) continue;
    limits.used += Math.max(cost, bet.result?.stake || 0);
    limits.hands++;
    const delta = bet.result?.delta ?? -cost;
    net += delta;
    peak = Math.max(peak, net);
    limits.streak = delta < 0 ? limits.streak + 1 : 0;
  }
  for (const {body} of store.db.prepare("SELECT body FROM records WHERE kind='sessions' AND id >= ?").iterate(String(day))) {
    const s = JSON.parse(body);
    if (s.mode === 'shadow' || s.settings?.name !== cfg.name || currency(s.settings) !== currency(cfg)) continue;
    const end = s.ended || s.events?.at(-1)?.at || s.started;
    active += Math.max(0, Date.parse(end) - Date.parse(s.started)) || 0;
  }
  limits.at -= active;
  limits.start -= net;
  limits.peak = limits.start + peak;
  limits.day = day;
  const issue = limits.check(0,now);
  if (issue) throw new Error(issue);
}
