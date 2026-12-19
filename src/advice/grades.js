import { parseCard } from '../feed/tracker.js';

const ACTION_OF = { Hit: 'hit', Stand: 'stand', Double: 'double', Split: 'split' };

const TIE = 0.0005;

const DEFAULT_DECISIONS_PER_HAND = 1.16;

/** Build an empty ledger for a player name so decisions and settlements accumulate together. */
function emptyRecord(name) {
  return {
    name,
    seat: null,
    graded: 0,
    best: 0,
    evLost: 0,
    pending: 0,
    skipped: 0,
    timeouts: 0,
    net: 0,
    rounds: 0,
    won: 0,
    lost: 0,
    pushed: 0,
    mainRounds: new Set(),
    sideRounds: new Set(),
  };
}

/**
 * Return the lower confidence bound for a success count and trial count to rank players with
 * limited history.
 */
export function wilsonLower(successes, trials, z = 1.96) {
  if (!trials) return null;
  const p = successes / trials;
  const z2 = z * z;
  const centre = p + z2 / (2 * trials);
  const spread = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return (centre - spread) / (1 + z2 / trials);
}

/**
 * Return the fraction of a player's settled main rounds with side bets, or null before the
 * first settlement.
 */
function sideRate(rec) {
  if (!rec.mainRounds.size) return null;
  let both = 0;
  for (const round of rec.sideRounds) if (rec.mainRounds.has(round)) both += 1;
  return both / rec.mainRounds.size;
}

/** Use the evaluator, rules and deck count to turn observed decisions into player standings. */
export class Grades {
  constructor({ evaluate, rules, decks, displayDivisor = 1 }) {
    this.evaluate = evaluate;
    this.rules = rules;
    this.decks = decks;
    this.displayDivisor = displayDivisor;
    this.byName = new Map();
    this.seen = new Set();
    this.lastCards = new Map();
    this.resultsCursor = 0;
  }

  /**
   * Estimate decisions per hand from graded rounds to translate decision errors into a
   * per-hand cost.
   */
  decisionsPerHand() {
    let dec = 0;
    let hands = 0;
    for (const r of this.byName.values()) { dec += r.graded; hands += r.rounds; }
    return hands >= 20 ? dec / hands : DEFAULT_DECISIONS_PER_HAND;
  }

  /**
   * Read new tracker settlements into each player's record so repeated frames cannot duplicate
   * results.
   */
  drainResults(tracker) {
    const log = tracker?.results;
    if (!Array.isArray(log)) return;
    for (; this.resultsCursor < log.length; this.resultsCursor += 1) {
      const r = log[this.resultsCursor];
      if (r.seat === tracker.mySeat) continue;
      const name = tracker.seatNames?.[r.seat];
      if (!name) continue;
      const rec = this.record(name);
      rec.net += r.net;
      if (r.bet === 'main') {
        rec.rounds += 1;
        if (r.net > 0) rec.won += 1;
        else if (r.net < 0) rec.lost += 1;
        else rec.pushed += 1;
        rec.mainRounds.add(r.round);
      }
      else rec.sideRounds.add(r.round);
    }
  }

  record(name) {
    let r = this.byName.get(name);
    if (!r) { r = emptyRecord(name); this.byName.set(name, r); }
    return r;
  }

  handle(msg, tracker) {
    this.drainResults(tracker);
    if (msg?._t !== 'bj.Hands') return;
    const playerHands = msg.playerHands;
    if (!playerHands || typeof playerHands !== 'object') return;
    if (typeof tracker?.remaining !== 'function') return;

    const upRaw = (msg.dealerHand?.cards || []).find((c) => parseCard(c));
    const upcard = upRaw ? parseCard(upRaw).rank : null;

    let remaining = null;

    for (const [seat, hands] of Object.entries(playerHands)) {
      if (!Array.isArray(hands)) continue;
      if (seat === tracker?.mySeat) continue;
      const splitsTaken = hands.length - 1;

      for (let i = 0; i < hands.length; i += 1) {
        const hand = hands[i];
        const d = hand?.decision;
        const cards = Array.isArray(hand?.cards) ? hand.cards : [];
        const slot = `${seat}#${i}`;
        const before = this.lastCards.get(slot) || [];
        this.lastCards.set(slot, cards.slice());

        if (!d || !d.lastDecisionTimestamp || !ACTION_OF[d.lastDecision]) continue;

        const id = `${seat}|${d.lastDecisionTimestamp}`;
        if (this.seen.has(id)) continue;
        this.seen.add(id);

        const name = tracker.seatNames?.[seat] || `seat ${seat}`;
        const rec = this.record(name);
        rec.seat = seat;

        if (d.trigger === 'ExpiredDecisionTime' || d.decisionTrigger === 'ExpiredDecisionTime') {
          rec.timeouts += 1;
          continue;
        }

        const isPrefix = before.length >= 2 && before.length < cards.length &&
                         before.every((c, j) => c === cards[j]);
        const position = isPrefix ? before : cards;

        if (!upcard || position.length < 2 || !position.every((c) => parseCard(c))) {
          rec.skipped += 1;
          continue;
        }

        if (!remaining) remaining = tracker.remaining(this.decks);
        rec.pending += 1;
        this.score(rec, ACTION_OF[d.lastDecision], {
          cards: position.map((c) => parseCard(c).rank),
          dealerUpcard: upcard,
          remaining,
          rules: { ...this.rules, decks: this.decks },
          splitsTaken,
        });
      }
    }
  }

  async score(rec, played, position) {
    let out = null;
    try { out = await this.evaluate(position); } catch { out = null; }
    rec.pending -= 1;
    if (!out || !out.ev) { rec.skipped += 1; return; }

    const ev = out.ev;
    const bestEv = ev[out.best];
    if (out.isBlackjack || Object.keys(ev).length < 2 || bestEv == null) return;

    const theirs = ev[played];
    if (theirs == null) { rec.skipped += 1; return; }

    const cost = Math.max(0, bestEv - theirs);
    rec.graded += 1;
    rec.evLost += cost;
    if (cost <= TIE) rec.best += 1;

  }

  /** Combine the seat map and player records into the ranked rows shown to spectators. */
  standings(liveSeats = {}, mySeat = null) {
    const perHand = this.decisionsPerHand();
    const rows = Object.entries(liveSeats)
      .filter(([seat, name]) => name && seat !== mySeat)
      .map(([seat, name]) => {
        const r = this.record(name);
        return {
          name,
          seat,
          graded: r.graded,
          best: r.best,
          pct: r.graded ? r.best / r.graded : null,
          score: wilsonLower(r.best, r.graded),
          evLostPerHand: r.graded ? r.evLost / r.graded : null,
          costPerHand: r.graded ? (r.evLost / r.graded) * perHand : null,
          sideRate: sideRate(r),
          net: r.net / this.displayDivisor,
          rounds: r.rounds,
          won: r.won,
          lost: r.lost,
          pushed: r.pushed,
          pending: r.pending,
          timeouts: r.timeouts,
        };
      });
    rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.graded - a.graded);
    return rows;
  }
}
