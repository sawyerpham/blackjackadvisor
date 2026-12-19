export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K'];
export const SUITS = ['S', 'H', 'D', 'C'];
export const DEALER_SEAT = '_DEALER';

const CARD_RE = /^([A2-9TJQK])([SHDC])$/;

export function parseCard(s) {
  if (typeof s !== 'string') return null;
  const up = s.toUpperCase();
  const m = CARD_RE.exec(up);
  if (!m) return null;
  return { rank: m[1], suit: m[2], code: up };
}

export function isHidden(s) {
  return typeof s === 'string' && !CARD_RE.test(s.toUpperCase());
}

/**
 * Convert numeric feed timestamps to milliseconds for round ordering, returning null for
 * invalid input.
 */
export function normalizeTs(v) {
  if (typeof v !== 'number' || !isFinite(v)) return null;
  const d = Math.abs(Math.trunc(v)).toString().length;
  if (d <= 11) return v * 1000;
  if (d <= 14) return v;
  if (d <= 17) return v / 1000;
  return v / 1e6;
}

const SIDE_BETS = new Set(['pair', '21+3', 'insurance']);

const HAND_BET = { main: 0, double: 0, split: 1 };

function emptyShoe(index, startedClean, tStart) {
  return {
    index,
    startedClean,
    endedClean: false,
    tStart,
    tEnd: null,
    cards: [],
    rounds: [],
    rankCounts: Object.fromEntries(RANKS.map((r) => [r, 0])),
    codeCounts: {},
    cutSeenAtCard: null,
    burnEvents: 0,
    unknownRemoved: 0,
  };
}

/**
 * Turn feed messages into shoe and round state, invoking the supplied callbacks on new cards
 * and closed shoes.
 */
export class Tracker {
  constructor(opts = {}) {
    this.onCard = opts.onCard || null;
    this.onShoeClose = opts.onShoeClose || null;

    this.shoeIndex = 0;
    this.shoe = emptyShoe(0, false, null);
    this.shoes = [];

    this.seen = new Map();
    this.roundKey = null;
    this.currentGameId = null;
    this.roundSeq = 0;
    this.lastDealerCards = [];

    this.prevFlags = { changeCards: false, cuttingCard: false, burnCard: false };
    this.phases = new Set();
    this.msgTypes = new Map();
    this.tableSettings = null;
    this.seatNames = {};
    this.warnings = [];

    this.phase = null;
    this.timeRemainingMs = null;
    this.phaseAt = null;
    this.mySeat = null;
    this.occupiedSeats = new Set();

    this.lastPlayerHands = {};
    this.lastSeatScores = {};
    this.lastSeatActive = {};
    this.lastDealerActive = false;
    this.dealingSequence = [];
    this.lastDealerScore = 0;

    this.results = [];
    this.settled = new Set();
    this.roundNet = {};
    this.handNet = {};
  }

  /**
   * Use a feed message and arrival time to update the table and counts consumed by the
   * advisor.
   */
  handle(msg, wallTs) {
    if (!msg || typeof msg !== 'object') return;
    const t = msg._t;
    if (typeof t !== 'string') return;
    this.msgTypes.set(t, (this.msgTypes.get(t) || 0) + 1);
    this.lastWallTs = wallTs ?? Date.now();

    const ts = normalizeTs(msg._at) ?? wallTs ?? Date.now();

    switch (t) {
      case 'bj.Game':
        this.handleGame(msg, ts);
        break;
      case 'bj.PlayerTableState':
        this.handleTableState(msg, ts);
        break;
      case 'bj.Hands':
        this.ingestHands(msg.dealerHand, msg.playerHands, ts, msg.gameId, msg.dealingSequence);
        break;
      case 'bj.Seats':
        this.handleSeats(msg, wallTs);
        break;
      case 'bj.PlayerChips':
        this.handleChips(msg);
        break;
      default:
        break;
    }
  }

  /** Update occupancy and player names from a seat message for the live table display. */
  handleSeats(msg, wallTs) {
    if (!msg.seats || typeof msg.seats !== 'object') return;
    this.occupiedSeats = new Set(Object.keys(msg.seats));
    this.mySeat = null;
    for (const [seat, v] of Object.entries(msg.seats)) {
      if (v && typeof v.name === 'string') this.seatNames[seat] = v.name;
      if (v && v.mySeat === true) this.mySeat = seat;
    }
  }

  /** Apply chip events to the current round and record settlements for player grading. */
  handleChips(msg) {
    if (!msg.chips || typeof msg.chips !== 'object') return;
    for (const [seat, bets] of Object.entries(msg.chips)) {
      if (!bets || typeof bets !== 'object') continue;
      for (const [bet, v] of Object.entries(bets)) {
        if (!v || typeof v !== 'object') continue;
        if (typeof v.resultType !== 'string' || typeof v.payout !== 'number') continue;
        const key = `${this.roundKey}|${seat}|${bet}`;
        if (this.settled.has(key)) continue;
        this.settled.add(key);
        const amount = typeof v.amount === 'number' ? v.amount : 0;
        this.results.push({
          round: this.roundKey,
          shoe: this.shoe.index,
          seat,
          bet,
          amount,
          payout: v.payout,
          net: v.payout - amount,
          resultType: v.resultType,
        });
        if (!SIDE_BETS.has(bet)) {
          const e = this.roundNet[seat] ?? (this.roundNet[seat] = { net: 0, done: false });
          e.net += v.payout - amount;
          if (bet === 'main') e.done = true;

          const idx = HAND_BET[bet];
          if (idx != null) {
            const hands = this.handNet[seat] ?? (this.handNet[seat] = []);
            const h = hands[idx] ?? (hands[idx] = { net: 0, done: false });
            h.net += v.payout - amount;
            if (bet === 'main' || bet === 'split') h.done = true;
          }
        }
      }
    }
  }

  myResults() {
    if (!this.mySeat) return [];
    return this.results.filter((r) => r.seat === this.mySeat);
  }

  notePhase(msg) {
    if (typeof msg.phase === 'string' && msg.phase !== this.phase) {
      this.phase = msg.phase;
      this.phaseAt = this.lastWallTs;
      this.timeRemainingMs = null;
    }
    if (typeof msg.timeRemainingMs === 'number') {
      this.timeRemainingMs = msg.timeRemainingMs;
      this.phaseAt = this.lastWallTs;
    }
  }

  handleGame(msg, ts) {
    this.notePhase(msg);
    if (typeof msg.phase === 'string') this.phases.add(msg.phase);
    if (msg.gameId) this.noteGameId(msg.gameId, ts);

    const flags = ['changeCards', 'cuttingCard', 'burnCard'];
    for (const f of flags) {
      const now = msg[f] === true;
      const before = this.prevFlags[f];
      if (now && !before) this.onFlagRise(f, ts);
      else if (!now && before) this.onFlagFall(f, ts);
      this.prevFlags[f] = now;
    }
  }

  onFlagRise(flag, ts) {
    if (flag === 'changeCards') {
      this.closeShoe(ts, true);
    } else if (flag === 'cuttingCard') {
      this.shoe.cutSeenAtCard = this.shoe.cards.length;
    } else if (flag === 'burnCard') {
      this.shoe.burnEvents += 1;
    }
  }

  onFlagFall(flag, ts) {
    if (flag === 'cuttingCard') this.closeShoe(ts, true);
  }

  handleTableState(msg, ts) {
    this.notePhase(msg);
    if (typeof msg.phase === 'string') this.phases.add(msg.phase);
    if (msg.tableSettings) this.tableSettings = msg.tableSettings;
    if (msg.seats) {
      for (const [k, v] of Object.entries(msg.seats)) {
        if (v && typeof v.name === 'string') this.seatNames[k] = v.name;
      }
    }
    if (msg.gameId) this.noteGameId(msg.gameId, ts);
    this.ingestHands(msg.dealerHand, msg.playerHands, ts, msg.gameId, msg.dealingSequence);
  }

  /**
   * Use a game identifier and timestamp to align the current round with the feed's round
   * boundaries.
   */
  noteGameId(gameId, ts) {
    if (!gameId || gameId === this.currentGameId) return;
    this.currentGameId = gameId;
    this.startRound(gameId, ts);
  }

  startRound(key, ts) {
    this.roundSeq += 1;
    this.roundKey = key || `seq-${this.roundSeq}`;
    this.seen.clear();
    this.roundNet = {};
    this.handNet = {};
    this.lastDealerCards = [];
    if (this.shoe.tStart == null) this.shoe.tStart = ts;
    this.shoe.rounds.push(this.roundKey);
  }

  /**
   * Detect a new deal by comparing dealer cards with the previous snapshot when the game ID is
   * late.
   */
  dealerSuggestsNewRound(dealerCards) {
    const prev = this.lastDealerCards;
    if (!prev.length || !dealerCards.length) return false;
    if (dealerCards.length < prev.length) return true;
    const shared = Math.min(prev.length, dealerCards.length);
    for (let i = 0; i < shared; i++) {
      if (isHidden(dealerCards[i]) && !isHidden(prev[i])) return true;
    }
    if (prev[0] && dealerCards[0] && !isHidden(prev[0]) && !isHidden(dealerCards[0])
        && prev[0] !== dealerCards[0]) return true;
    return false;
  }

  /**
   * Merge timestamped hands and dealing order into the round count and the displayed table
   * state.
   */
  ingestHands(dealerHand, playerHands, ts, gameId, dealingSequence) {
    if (gameId) this.noteGameId(gameId, ts);

    const dealerCards = Array.isArray(dealerHand?.cards) ? dealerHand.cards : [];

    if (this.dealerSuggestsNewRound(dealerCards)) {
      this.startRound(null, ts);
    }
    if (this.roundKey == null) this.startRound(gameId || null, ts);

    if (dealerCards.length) {
      this.ingestSeat(DEALER_SEAT, [{ cards: dealerCards }], ts);
      this.lastDealerCards = dealerCards.slice();
    }

    if (playerHands && typeof playerHands === 'object') {
      for (const [seat, hands] of Object.entries(playerHands)) {
        if (!Array.isArray(hands)) continue;
        this.ingestSeat(seat, hands, ts);
      }
    }

    this.noteTablePicture(dealerHand, playerHands, dealingSequence);
  }

  /**
   * Update the visible hands and active seats from a snapshot so the display can clear between
   * deals.
   */
  noteTablePicture(dealerHand, playerHands, dealingSequence) {
    if (Array.isArray(dealingSequence)) this.dealingSequence = dealingSequence.slice();
    this.lastDealerScore = Number(dealerHand?.score) || 0;
    this.lastDealerActive = dealerHand?.active === true;

    if (!playerHands || typeof playerHands !== 'object') return;
    const hands = {};
    const scores = {};
    const active = {};
    for (const [seat, seatHands] of Object.entries(playerHands)) {
      if (!Array.isArray(seatHands)) continue;
      hands[seat] = seatHands.map((h) => (Array.isArray(h?.cards) ? h.cards.slice() : []));
      scores[seat] = seatHands.map((h) => Number(h?.score) || 0);
      active[seat] = seatHands.map((h) => h?.active === true);
    }
    this.lastPlayerHands = hands;
    this.lastSeatScores = scores;
    this.lastSeatActive = active;
  }

  /**
   * Count only increases in each card's multiplicity at a seat so splits and repeated
   * snapshots preserve the shoe.
   */
  ingestSeat(seat, hands, ts) {
    const key = `${this.roundKey}|${seat}`;

    const current = new Map();
    const where = new Map();
    hands.forEach((hand, handIdx) => {
      const cards = Array.isArray(hand?.cards) ? hand.cards : [];
      cards.forEach((raw, idx) => {
        const card = parseCard(raw);
        if (!card) return;
        current.set(card.code, (current.get(card.code) || 0) + 1);
        if (!where.has(card.code)) where.set(card.code, { handIdx, idx });
      });
    });

    let counted = this.seen.get(key);
    if (!counted) {
      counted = new Map();
      this.seen.set(key, counted);
    }

    for (const [code, n] of current) {
      const already = counted.get(code) || 0;
      if (n <= already) continue;
      const pos = where.get(code) || { handIdx: 0, idx: 0 };
      for (let i = already; i < n; i++) {
        this.commit(parseCard(code), seat, pos.handIdx, pos.idx, ts);
      }
      counted.set(code, n);
    }
  }

  commit(card, seat, handIdx, idx, ts) {
    const rec = {
      code: card.code,
      rank: card.rank,
      suit: card.suit,
      round: this.roundKey,
      seat,
      hand: handIdx,
      idx,
      ts,
    };
    this.shoe.cards.push(rec);
    this.shoe.rankCounts[card.rank] += 1;
    this.shoe.codeCounts[card.code] = (this.shoe.codeCounts[card.code] || 0) + 1;
    if (this.shoe.tStart == null) this.shoe.tStart = ts;
    this.shoe.tEnd = ts;
    if (this.onCard) this.onCard(rec, this.shoe);
  }

  /**
   * Use the boundary time and trust flag to archive a dealt shoe and reset tracking for the
   * next one.
   */
  closeShoe(ts, clean) {
    if (this.shoe.cards.length === 0) {
      this.shoe.startedClean = true;
      this.shoe.tStart = ts;
      return;
    }
    this.shoe.tEnd = ts;
    this.shoe.endedClean = !!clean;
    if (this.shoe.cards.length > 0) {
      this.shoes.push(this.shoe);
      if (this.onShoeClose) this.onShoeClose(this.shoe);
    }
    this.shoeIndex += 1;
    this.shoe = emptyShoe(this.shoeIndex, true, ts);
    this.seen.clear();
    this.lastDealerCards = [];
  }

  /**
   * Finalize any partial shoe once at shutdown and return the full list for the capture
   * summary.
   */
  finish(ts = Date.now()) {
    if (this.finished) return this.shoes;
    this.finished = true;
    if (this.shoe.cards.length > 0) {
      this.shoe.tEnd = ts;
      this.shoe.endedClean = false;
      this.shoes.push(this.shoe);
    }
    return this.shoes;
  }

  /** Return only shoes tracked from shuffle to shuffle for penetration statistics. */
  completeShoes() {
    return this.shoes.filter((s) => s.startedClean && s.endedClean);
  }

  /**
   * Subtract observed ranks from the supplied deck count to build the evaluator's remaining
   * shoe.
   */
  remaining(decks) {
    const out = {};
    for (const r of RANKS) out[r] = decks * 4 - (this.shoe.rankCounts[r] || 0);
    return out;
  }
}

/**
 * Return the largest multiplicity of any exact card as a minimum deck count for a recorded
 * shoe.
 */
export function deckLowerBound(shoe) {
  const counts = Object.values(shoe.codeCounts);
  return counts.length ? Math.max(...counts) : 0;
}

export function deckFloorFromTotal(shoe) {
  return Math.ceil(shoe.cards.length / 52);
}
