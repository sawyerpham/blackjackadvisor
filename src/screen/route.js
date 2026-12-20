import { dashboard } from '../util/dashboard.js';
import config from '../config.js';
import { RANKS } from '../feed/tracker.js';
import { handTotal, BUSTED } from '../advice/advisor.js';
import { dealerOutcomes } from '../engine/dealer.js';
import { evaluatePosition, formatPlay } from '../engine/play.js';

/**
 * Validate a visible position and optional counted shoe and return hand advice or null for
 * invalid input.
 */
export async function screenAdvice(input, countedShoe = null) {
  const { dealer, cards, decks, peek, hitSoft17, doubleAfterSplit, lateSurrender, split } = input ?? {};
  if (!RANKS.includes(dealer) || !Array.isArray(cards) || cards.length < 2 || cards.length > 22 ||
      !cards.every(r => RANKS.includes(r)) || !Number.isInteger(decks) || decks < 1 || decks > 8 ||
      !['ace', 'both', 'none'].includes(peek) ||
      ![hitSoft17, doubleAfterSplit, lateSurrender, split].every(v => typeof v === 'boolean')) return null;

  const remaining = countedShoe ?? Object.fromEntries(RANKS.map(r => [r, decks * 4]));
  if (!countedShoe) {
    for (const rank of [dealer, ...cards]) if (--remaining[rank] < 0) return null;
  }

  const rules = {
    ...config.rules, decks, hitSoft17, doubleAfterSplit, lateSurrender: !split && lateSurrender,
    dealerPeeks: peek !== 'none', peekTen: peek === 'both',
  };
  const total = handTotal(cards);
  const dealerBust = dealerOutcomes(remaining, [dealer], hitSoft17).bust;
  if (total > 21) return { play: BUSTED, total, dealerBust };
  if (split && total === 21) {
    return { play: { action: 'stand', ev: {}, isBlackjack: false }, total, dealerBust };
  }
  const result = await evaluatePosition({
    cards, dealerUpcard: dealer, remaining, rules, splitsTaken: split ? 1 : 0,
  });
  if (!result) throw new Error('Evaluation unavailable');
  return { play: formatPlay(result), total, dealerBust };
}

/** Serve the screen dashboard or write a JSON decision from a local hand request. */
export async function screenRequest(req, res, url) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  if (req.method === 'GET') return dashboard(res, url, true);
  if (req.method !== 'POST' || url !== '/advice') return res.writeHead(404).end();
  if (req.headers['content-type'] !== 'application/json') return res.writeHead(415).end();
  let input;
  try {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 2048) return res.writeHead(413).end();
    }
    input = JSON.parse(body);
  } catch {
    return res.writeHead(400).end();
  }
  try {
    const result = await screenAdvice(input);
    if (!result) return res.writeHead(400).end();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(result));
  } catch {
    res.writeHead(503).end();
  }
}
