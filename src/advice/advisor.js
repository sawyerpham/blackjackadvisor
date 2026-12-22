import { RANKS, parseCard } from '../feed/tracker.js';
import { advantage, trueCount, runningCount, cardsLeft, rankSkew } from '../engine/ev.js';
import { dealerOutcomes, insuranceEdge } from '../engine/dealer.js';
import { playAdvice } from '../engine/play.js';

let dealerMemo = { key: null, value: null };
function dealerView(remaining, upcard, dealt) {
  if (!upcard) return null;
  const key = `${upcard}|${dealt}`;
  if (dealerMemo.key === key) return dealerMemo.value;
  const outcomes = dealerOutcomes(remaining, [upcard]);
  const value = { upcard, bust: outcomes.bust, outcomes };
  dealerMemo = { key, value };
  return value;
}

export const ACTIONS = {
  OUT: 'OUT',
  SIT: 'SIT',
  STAY: 'STAY',
  LEAVE: 'LEAVE',
  WAIT: 'WAIT',
};

/**
 * Return whether the tracker and connection history support using the current shoe for betting
 * advice.
 */
export function trustState(tracker, { socketDropped, manualUntrust } = {}) {
  if (manualUntrust) {
    return { trusted: false, reason: 'marked untrusted by you — clears at the next reshuffle' };
  }
  if (socketDropped) {
    return { trusted: false, reason: 'socket dropped — shoe history has a hole' };
  }
  if (!tracker.shoe.startedClean) {
    return { trusted: false, reason: 'joined mid-shoe — waiting for next reshuffle' };
  }
  if (tracker.warnings.length > 0) {
    return { trusted: false, reason: `${tracker.warnings.length} dedup warning(s)` };
  }
  return { trusted: true, reason: 'watched from a clean reshuffle' };
}

/** Convert the estimated edge and configured ramp into a capped count of minimum bets. */
export function betUnitsFor(adv, cfg) {
  if (adv <= 0) return 0;
  const units = Math.round(adv / cfg.advantagePerUnit);
  return Math.max(1, Math.min(cfg.betCap, units));
}

/**
 * Use edge, cards dealt, seat state and trust to return an entry decision and stakes shared by
 * feed and Auto.
 */
export function tableBet(adv, dealt, seated, trust, cfg) {
  const cardsBeforeCut = Math.max(0, cfg.expectedCutCard - dealt);
  const shoeNearlyDone = cardsBeforeCut < cfg.minCardsToSit;

  let action;
  let why;
  if (!trust.trusted) {
    action = seated ? ACTIONS.LEAVE : ACTIONS.WAIT;
    why = trust.reason;
  } else if (seated) {
    if (adv < cfg.leaveAdvantage) {
      action = ACTIONS.LEAVE;
      why = `edge ${(adv * 100).toFixed(2)}% is below leave threshold`;
    } else {
      action = ACTIONS.STAY;
      why = `edge ${(adv * 100).toFixed(2)}% still positive`;
    }
  } else if (shoeNearlyDone) {
    action = ACTIONS.OUT;
    why = `only ~${cardsBeforeCut} cards before the cut card`;
  } else if (adv >= cfg.sitAdvantage) {
    action = ACTIONS.SIT;
    why = `edge ${(adv * 100).toFixed(2)}% — take a seat`;
  } else {
    action = ACTIONS.OUT;
    why = `edge ${(adv * 100).toFixed(2)}% below sit threshold`;
  }

  const betUnits = (action === ACTIONS.SIT || action === ACTIONS.STAY)
    ? betUnitsFor(adv, cfg) : 0;
  return { action, why, betUnits, betIfPlaying: Math.max(1, betUnitsFor(adv, cfg)) };
}

export const SEATS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

/** Map a main wager record to its outcome for seat coloring, returning null until settlement. */
export function settledResult(entry) {
  if (!entry || !entry.done) return null;
  if (entry.net > 0) return 'win';
  if (entry.net < 0) return 'loss';
  return 'push';
}

function tablePicture(tracker) {
  const dealingTo = (tracker.dealingSequence || []).map((d) => String(d).split('-')[0]);
  const seats = SEATS.map((seat) => {
    const hands = tracker.lastPlayerHands[seat] || null;
    const acting = tracker.lastSeatActive?.[seat] || [];
    const occupied = tracker.occupiedSeats.has(seat) || hands != null;
    return {
      seat,
      occupied,
      name: occupied ? (tracker.seatNames?.[seat] || null) : null,
      mine: tracker.mySeat === seat,
      dealing: dealingTo.includes(seat),
      acting: acting.includes(true),
      activeHand: acting.indexOf(true) < 0 ? null : acting.indexOf(true),
      result: settledResult(tracker.roundNet?.[seat]),
      handResults: Array.from(tracker.handNet?.[seat] || [], settledResult),
      hands: hands || [],
      scores: tracker.lastSeatScores[seat] || [],
    };
  });
  return {
    seats,
    dealer: {
      cards: (tracker.lastDealerCards || []).slice(),
      score: tracker.lastDealerScore || 0,
      dealing: dealingTo.includes('Dealer'),
      acting: tracker.lastDealerActive === true,
    },
  };
}

/**
 * Return the visible ranks and split index for the tracked player's current decision, or null
 * when absent.
 */
function ourHand(tracker) {
  const seat = tracker.mySeat;
  if (!seat) return null;
  const hands = tracker.lastPlayerHands[seat];
  if (!Array.isArray(hands) || !hands.length) return null;

  let idx = 0;
  for (const step of tracker.dealingSequence || []) {
    const [who, which] = String(step).split('-');
    if (who !== seat) continue;
    if (which === 'Second') idx = 1;
    else if (which === 'Third') idx = 2;
    break;
  }
  const cards = (hands[idx] || []).filter((c) => parseCard(c));
  return { index: idx, cards: cards.map((c) => parseCard(c).rank), splitsTaken: hands.length - 1 };
}

/** Find the active seat in a table snapshot and return its playable hand for spectator advice. */
function actingHand(tracker) {
  for (const seat of SEATS) {
    const flags = tracker.lastSeatActive?.[seat];
    if (!Array.isArray(flags)) continue;
    const index = flags.indexOf(true);
    if (index < 0) continue;

    const hands = tracker.lastPlayerHands[seat] || [];
    const cards = hands[index] || [];
    if (cards.length < 2 || !cards.every((c) => parseCard(c))) return null;
    return {
      seat,
      index,
      cards,
      ranks: cards.map((c) => parseCard(c).rank),
      splitsTaken: hands.length - 1,
    };
  }
  return null;
}

const TENS = ['T', 'J', 'Q', 'K'];

/**
 * Return the highest playable total for a rank list, counting aces low as needed to avoid a
 * bust.
 */
export function handTotal(ranks) {
  let total = 0;
  let aces = 0;
  for (const r of ranks) {
    if (r === 'A') { aces += 1; total += 11; }
    else total += TENS.includes(r) ? 10 : Number(r);
  }
  while (total > 21 && aces > 0) { total -= 10; aces -= 1; }
  return total;
}

export const BUSTED = { action: 'bust', ev: {}, isBlackjack: false, margin: 0, thinking: false };

/**
 * Combine tracker state, rules and connection health into the dashboard's counts, wagers and
 * hand advice.
 */
export function advise(tracker, cfg, { socketDropped = false, manualUntrust = false, now = Date.now() } = {}) {
  const decks = cfg.decks;
  const shoe = tracker.shoe;
  const remaining = tracker.remaining(decks);
  const left = cardsLeft(remaining);
  const dealt = shoe.cards.length;

  const trust = trustState(tracker, { socketDropped, manualUntrust });
  const adv = advantage(remaining, decks);
  const tc = trueCount(remaining, decks);
  const rc = runningCount(remaining, decks);
  const seated = tracker.mySeat != null;

  let bettingMsLeft = null;
  if (tracker.phase === 'Betting' && tracker.timeRemainingMs != null && tracker.phaseAt != null) {
    bettingMsLeft = Math.max(0, tracker.timeRemainingMs - (now - tracker.phaseAt));
  }

  const shoeSpent = shoe.cutSeenAtCard != null;

  const { action, why, betUnits, betIfPlaying } = tableBet(adv, dealt, seated, trust, cfg);
  const betFeed = Math.min(betUnits * cfg.minBet, cfg.maxBet);

  const betIfPlayingFeed = Math.min(betIfPlaying * cfg.minBet, cfg.maxBet);

  const upRaw = tracker.lastDealerCards.find((c) => parseCard(c));
  const upcard = upRaw ? parseCard(upRaw).rank : null;
  const dealer = dealerView(remaining, upcard, dealt);

  const ins = insuranceEdge(remaining);
  const insurance = upcard === 'A'
    ? { ...ins, offered: true }
    : { ...ins, offered: false };

  const hand = ourHand(tracker);
  const play = !(hand && hand.cards.length >= 2 && upcard && cfg.rules) ? null
    : handTotal(hand.cards) > 21 ? BUSTED
    : playAdvice({
        cards: hand.cards,
        dealerUpcard: upcard,
        remaining,
        rules: { ...cfg.rules, decks },
        splitsTaken: hand.splitsTaken,
      });

  const table = tablePicture(tracker);
  if (upcard && cfg.rules) {
    for (const st of table.seats) {
      if (!st.occupied || st.mine) continue;
      const cards = (st.hands[st.activeHand ?? 0] || []).filter((c) => parseCard(c));
      if (cards.length < 2) continue;
      const ranks = cards.map((c) => parseCard(c).rank);
      st.advice = handTotal(ranks) > 21 ? BUSTED : playAdvice({
        cards: ranks,
        dealerUpcard: upcard,
        remaining,
        rules: { ...cfg.rules, decks },
        splitsTaken: st.hands.length - 1,
      });
    }
  }

  const acting = seated ? null : actingHand(tracker);
  const onClock = (acting && upcard && cfg.rules)
    ? {
        seat: acting.seat,
        name: tracker.seatNames?.[acting.seat] || null,
        cards: acting.cards,
        handIndex: acting.splitsTaken ? acting.index : null,
        advice: handTotal(acting.ranks) > 21 ? BUSTED : playAdvice({
          cards: acting.ranks,
          dealerUpcard: upcard,
          remaining,
          rules: { ...cfg.rules, decks },
          splitsTaken: acting.splitsTaken,
        }),
      }
    : null;

  return {
    action,
    why,
    seated,
    mySeat: tracker.mySeat,
    trusted: trust.trusted,
    trustReason: trust.reason,

    advantage: adv,
    shoeSpent,
    sitAdvantage: cfg.sitAdvantage,
    trueCount: tc,
    runningCount: rc,
    betUnits,
    betFeed,
    betDisplay: betFeed / cfg.displayDivisor,

    betIfPlaying,
    betIfPlayingDisplay: betIfPlayingFeed / cfg.displayDivisor,

    dealt,
    cardsLeft: left,
    decksLeft: left / 52,
    shoeIndex: shoe.index,
    rounds: shoe.rounds.length,
    cutSeenAtCard: shoe.cutSeenAtCard,
    expectedCutCard: cfg.expectedCutCard,
    cutReached: shoe.cutSeenAtCard != null,

    phase: tracker.phase,
    bettingMsLeft,
    occupiedSeats: [...tracker.occupiedSeats].sort(),
    table,

    play,
    onClock,

    dealerUpcard: upcard,
    dealerBust: dealer ? dealer.bust : null,
    insurance,

    remaining,
    skew: rankSkew(remaining, decks),
    ranks: RANKS,

    warnings: tracker.warnings.length,
    tableName: tracker.tableSettings?.tableName || null,
  };
}
