import config from '../config.js';
import { RANKS } from '../feed/tracker.js';
import { tableBet } from '../advice/advisor.js';
import { advantage, runningCount, trueCount } from '../engine/ev.js';
import { screenAdvice } from './route.js';

/**
 * Use cumulative rank counts, visible hands and rules to return Auto's stake and any available
 * play advice.
 */
export async function scoreTable({ counts, settings, dealer, cards, seated, playAnyway, limit }) {
  const { decks } = settings;
  if (!Number.isInteger(decks) || decks < 1 || decks > 8 || !Number.isInteger(limit) ||
      limit < 1 || limit > config.betCap) throw new Error('Check deck and unit limits.');
  const remaining = {};
  let dealt = 0;
  for (const rank of RANKS) {
    const n = counts[rank] ?? 0;
    if (!Number.isInteger(n) || n < 0 || n > decks * 4) throw new Error('Impossible shoe count.');
    remaining[rank] = decks * 4 - n;
    dealt += n;
  }
  if (decks * 52 - dealt < 13) throw new Error('Too few cards left to estimate the shoe.');
  const edge = advantage(remaining, decks);
  const { action, why, betUnits, betIfPlaying } = tableBet(edge, dealt, seated, { trusted: true },
    { ...config, expectedCutCard: settings.cut });
  const units = playAnyway ? betIfPlaying : betUnits;
  const stats = {
    dealt, edge, action, why, rc: runningCount(remaining, decks), tc: trueCount(remaining, decks),
    units: Math.min(limit, units), suggested: units,
  };
  if (dealer.length !== 1 || cards.length < 2) return stats;
  const hand = await screenAdvice({ ...settings, dealer: dealer[0], cards, split: false }, remaining);
  if (!hand) throw new Error('Invalid hand.');
  return { ...stats, ...hand };
}
