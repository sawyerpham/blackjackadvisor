import { RANKS } from '../feed/tracker.js';

export const BASE_ADVANTAGE = -0.007075;

export const EOR_SHAPE = {
  A: -0.61,
  2: +0.38,
  3: +0.44,
  4: +0.55,
  5: +0.69,
  6: +0.46,
  7: +0.28,
  8: -0.02,
  9: -0.18,
  T: -0.51,
  J: -0.51,
  Q: -0.51,
  K: -0.51,
};

export const HILO_TAG = {
  A: -1, 2: +1, 3: +1, 4: +1, 5: +1, 6: +1, 7: 0, 8: 0, 9: 0,
  T: -1, J: -1, Q: -1, K: -1,
};

export const ADV_PER_TRUE_COUNT = 0.005;

const EOR_CENTERED = (() => {
  const mean = RANKS.reduce((a, r) => a + EOR_SHAPE[r], 0) / RANKS.length;
  return Object.fromEntries(RANKS.map((r) => [r, EOR_SHAPE[r] - mean]));
})();

const CALIBRATION = (() => {
  const plus = RANKS.filter((r) => HILO_TAG[r] > 0);
  const minus = RANKS.filter((r) => HILO_TAG[r] < 0);
  const mean = (rs) => rs.reduce((a, r) => a + Math.abs(EOR_CENTERED[r]), 0) / rs.length;
  return ADV_PER_TRUE_COUNT / ((mean(plus) + mean(minus)) / 2);
})();

export const EOR = Object.fromEntries(
  RANKS.map((r) => [r, EOR_CENTERED[r] * CALIBRATION])
);

export const cardsPerRank = (decks) => decks * 4;
export const shoeSize = (decks) => decks * 52;

export function cardsLeft(remaining) {
  let n = 0;
  for (const r of RANKS) n += remaining[r] || 0;
  return n;
}

export function runningCount(remaining, decks) {
  const full = cardsPerRank(decks);
  let rc = 0;
  for (const r of RANKS) rc += HILO_TAG[r] * (full - (remaining[r] || 0));
  return rc;
}

/** Normalize the Hi-Lo count by decks left for display, returning zero below a quarter deck. */
export function trueCount(remaining, decks) {
  const n = cardsLeft(remaining);
  if (n < 13) return 0;
  return runningCount(remaining, decks) / (n / 52);
}

/**
 * Use missing ranks and shoe depth to estimate the player's fractional edge for the betting
 * ramp.
 */
export function advantage(remaining, decks) {
  const n = cardsLeft(remaining);
  if (n < 13) return BASE_ADVANTAGE;
  const full = cardsPerRank(decks);
  let sum = 0;
  for (const r of RANKS) {
    const removed = full - (remaining[r] || 0);
    sum += removed * EOR[r];
  }
  return BASE_ADVANTAGE + (52 / n) * sum;
}

/**
 * Compare remaining rank counts with their expected share of a full shoe for the dashboard
 * heat map.
 */
export function rankSkew(remaining, decks) {
  const n = cardsLeft(remaining);
  const full = cardsPerRank(decks);
  const expectedFraction = n / shoeSize(decks);
  const out = {};
  for (const r of RANKS) {
    const have = remaining[r] || 0;
    const expected = full * expectedFraction;
    out[r] = expected > 0 ? (have - expected) / expected : 0;
  }
  return out;
}
