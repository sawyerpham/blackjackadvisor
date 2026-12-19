export const SEAT_CORRELATION = 0.400;

/**
 * Convert seat edges, unit cost and correlation into per-seat stakes that account for a shared
 * dealer.
 */
export function stakeUnits(netEdges, k, rho = SEAT_CORRELATION) {
  const n = netEdges.length;
  if (!n) return [];
  const total = netEdges.reduce((a, b) => a + b, 0);
  const shrink = rho / (1 + (n - 1) * rho);
  return netEdges.map((e) => (e - shrink * total) / (k * (1 - rho)));
}

/**
 * Rank players by the shoe edge after mistakes and return eligible seats and amounts for the
 * spectator panel.
 */
export function betBehind({ players, advantage, cfg }) {
  const none = (reason, best = null) =>
    ({ seats: [], totalUnits: 0, totalDisplay: 0, reason, best });

  if (!Array.isArray(players) || !players.length) return none('nobody is seated to back');

  const rated = players
    .filter((p) => p.costPerHand != null)
    .map((p) => ({ ...p, net: advantage - p.costPerHand }))
    .sort((a, b) => b.net - a.net);

  if (!rated.length) return none('no decisions graded yet — watching');
  const best = rated[0];

  const bar = cfg.sitAdvantage;
  const eligible = rated.filter((p) => p.net >= bar);
  if (!eligible.length) {
    return none(
      `best seat is ${best.seat ? `${best.seat} · ` : ''}${best.name}, whose mistakes cost ` +
      `${(best.costPerHand * 100).toFixed(2)}% a hand — needs a ` +
      `${((bar + best.costPerHand) * 100).toFixed(2)}% shoe, this one is ` +
      `${(advantage * 100).toFixed(2)}%`,
      best,
    );
  }

  let chosen = [];
  let units = [];
  for (let k = 1; k <= eligible.length; k += 1) {
    const take = eligible.slice(0, k);
    const u = stakeUnits(take.map((p) => p.net), cfg.advantagePerUnit);
    if (u.some((x) => x <= 0)) break;
    chosen = take;
    units = u;
  }
  if (!chosen.length) return none('the correlation between seats eats the whole edge', best);

  const perUnit = cfg.minBet / cfg.displayDivisor;
  const seats = chosen.map((p, i) => {
    const display = Math.max(cfg.backBetMin, Math.round(units[i] * perUnit));
    return {
      name: p.name,
      seat: p.seat,
      display,
      units: display / perUnit,
      net: p.net,
      cost: p.costPerHand,
      graded: p.graded,
    };
  });

  const totalDisplay = seats.reduce((a, s) => a + s.display, 0);
  return {
    seats,
    advantage,
    totalUnits: totalDisplay / perUnit,
    totalDisplay,
    reason: `${seats.length} seat${seats.length === 1 ? '' : 's'} clear the ` +
            `${(bar * 100).toFixed(2)}% bar after their own mistakes`,
    best,
  };
}
