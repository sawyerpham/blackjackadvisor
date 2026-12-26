const shoe = new StaticArray<i32>(10);
const dealerSlots = 65536;
const playerSlots = 4096;
const outcomes = 7;
const dealerKeys = new StaticArray<u64>(dealerSlots);
const playerKeys = new StaticArray<u64>(playerSlots);
const dealerValues = new StaticArray<f64>(dealerSlots * outcomes);
const playerValues = new StaticArray<f64>(playerSlots);
const sums = new StaticArray<f64>(18 * outcomes);
let up: i32 = 0;
let hitSoft17: bool = false;
let holeExcluded: i32 = -1;
let doubleAfterSplit: bool = false;
let resplitAces: bool = false;
let drawSplitAces: bool = false;

/** Load one rank count from the validated remaining shoe before evaluating a position. */
export function count(index: i32, cards: i32): void {
  shoe[index] = cards;
}

/** Start an independent evaluation with its upcard, table rules and empty position caches. */
export function start(dealer: i32, h17: bool, excluded: i32, das: bool, rsa: bool, draw: bool): void {
  up = dealer;
  hitSoft17 = h17;
  holeExcluded = excluded;
  doubleAfterSplit = das;
  resplitAces = rsa;
  drawSplitAces = draw;
  memory.fill(changetype<usize>(dealerKeys), 0, dealerSlots * sizeof<u64>());
  memory.fill(changetype<usize>(playerKeys), 0, playerSlots * sizeof<u64>());
}

/** Encode a draw in a multiset with six bits for aces and five for each other rank. */
function drawKey(rank: i32): u64 {
  return u64(1) << (rank == 0 ? 0 : 5 * rank + 1);
}

/** Combine removed ranks, low total, ace and hole-card flags into an exact memoization key. */
function state(removed: u64, low: i32, ace: bool, excluded: bool): u64 {
  return removed | (u64(low) << 51) | (u64(ace) << 56) | (u64(excluded) << 57);
}

/** Return the best non-busting ace valuation for a hand whose aces currently count as one. */
function total(low: i32, ace: bool): i32 {
  return ace && low <= 11 ? low + 10 : low;
}

/**
 * Return a cache offset for dealer probabilities of 17 through 21, bust and natural.
 * Accumulate each recursion level separately so a cache collision cannot overwrite a partial sum.
 */
function dealer(low: i32, ace: bool, left: i32, removed: u64, depth: i32, exclude: i32): i32 {
  const key = state(removed, low, ace, exclude >= 0);
  const slot = i32((key * 0x9e3779b97f4a7c15) >> 48);
  const offset = slot * outcomes;
  if (dealerKeys[slot] == key) return offset;

  const base = depth * outcomes;
  for (let j = 0; j < outcomes; j++) sums[base + j] = 0;
  const available = exclude < 0 ? left : left - shoe[exclude];
  for (let i = 0; i < 10; i++) {
    const n = shoe[i];
    if (!n || i == exclude) continue;
    const probability = f64(n) / available;
    const next = low + i + 1;
    const hasAce = ace || i == 0;
    const value = total(next, hasAce);
    if (value >= 17 && !(value == 17 && next == 7 && hitSoft17)) {
      const outcome = value > 21 ? 5 : value == 21 && depth == 0 ? 6 : value - 17;
      sums[base + outcome] += probability;
    } else {
      shoe[i]--;
      const child = dealer(next, hasAce, left - 1, removed + drawKey(i), depth + 1, -1);
      shoe[i]++;
      for (let j = 0; j < outcomes; j++) sums[base + j] += probability * dealerValues[child + j];
    }
  }
  dealerKeys[slot] = key;
  for (let j = 0; j < outcomes; j++) dealerValues[offset + j] = sums[base + j];
  return offset;
}

/** Score a non-natural player total against the dealer using the depleted shoe and peek rule. */
function settle(value: i32, left: i32, removed: u64, exclude: i32): f64 {
  if (value > 21) return -1;
  const offset = dealer(up + 1, up == 0, left, removed, 0, exclude);
  let win: f64 = 0, lose: f64 = 0;
  for (let i = 0; i < 5; i++) {
    if (i + 17 < value) win += dealerValues[offset + i];
    if (i + 17 > value) lose += dealerValues[offset + i];
  }
  return win + dealerValues[offset + 5] - (lose + dealerValues[offset + 6]);
}

/** Return the better of hitting and standing after a draw from this shoe. */
function play(low: i32, ace: bool, left: i32, removed: u64, exclude: i32): f64 {
  if (low > 21) return -1;
  const key = state(removed, low, ace, exclude >= 0);
  const slot = i32((key * 0x9e3779b97f4a7c15) >> 52);
  if (playerKeys[slot] == key) return playerValues[slot];
  const stand = settle(total(low, ace), left, removed, exclude);
  const hit = draw(low, ace, left, removed, exclude, false);
  const best = Math.max(stand, hit);
  playerKeys[slot] = key;
  playerValues[slot] = best;
  return best;
}

/** Average a hit over remaining ranks, forcing a one-card finish for a doubled wager. */
function draw(low: i32, ace: bool, left: i32, removed: u64, exclude: i32, once: bool): f64 {
  let ev: f64 = 0;
  for (let i = 0; i < 10; i++) {
    const n = shoe[i];
    if (!n) continue;
    const next = low + i + 1;
    const hasAce = ace || i == 0;
    const key = removed + drawKey(i);
    shoe[i]--;
    const outcome = once
      ? settle(total(next, hasAce), left - 1, key, exclude)
      : play(next, hasAce, left - 1, key, exclude);
    shoe[i]++;
    ev += f64(n) / left * outcome;
  }
  return once ? 2 * ev : ev;
}

/** Price two independent split hands, including the configured resplit and split-ace rules. */
function pair(rank: i32, left: i32, removed: u64, resplits: i32): f64 {
  let ev: f64 = 0;
  for (let i = 0; i < 10; i++) {
    const n = shoe[i];
    if (!n) continue;
    const low = rank + i + 2;
    const ace = rank == 0 || i == 0;
    const key = removed + drawKey(i);
    shoe[i]--;
    let outcome: f64;
    if (i == rank && resplits > 0 && (rank != 0 || resplitAces)) {
      outcome = pair(rank, left - 1, key, resplits - 1);
    } else if (rank == 0 && !drawSplitAces) {
      outcome = settle(total(low, ace), left - 1, key, holeExcluded);
    } else {
      outcome = play(low, ace, left - 1, key, holeExcluded);
      if (doubleAfterSplit) outcome = Math.max(outcome, draw(low, ace, left - 1, key, holeExcluded, true));
    }
    shoe[i]++;
    ev += f64(n) / left * outcome;
  }
  return 2 * ev;
}

/** Return the stand value of the initial non-natural hand. */
export function stand(value: i32, left: i32): f64 {
  return settle(value, left, 0, -1);
}

/** Return the draw value of the initial hand for either a hit or a double. */
export function hit(low: i32, ace: bool, left: i32, double: bool): f64 {
  return draw(low, ace, left, 0, double ? holeExcluded : -1, double);
}

/** Return the split value given a pair rank, shoe size and remaining resplits. */
export function split(rank: i32, left: i32, resplits: i32): f64 {
  return pair(rank, left, 0, resplits);
}
