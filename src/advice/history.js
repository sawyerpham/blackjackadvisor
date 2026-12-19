import { SEATS, settledResult } from './advisor.js';

export const HISTORY_MAX = 4;

/** Retain up to the configured number of completed tracker rounds for the dashboard recap. */
export class History {
  constructor(max = HISTORY_MAX) {
    this.max = max;
    this.rounds = [];
    this.key = null;
    this.live = null;
  }

  handle(_msg, tracker) {
    if (!tracker) return;
    const key = tracker.roundKey;
    if (key !== this.key) {
      if (this.live && this.live.seats.length) this.push(this.live);
      this.key = key;
      this.live = null;
    }
    this.live = snapshot(tracker);
  }

  push(round) {
    this.rounds.push(round);
    while (this.rounds.length > this.max) this.rounds.shift();
  }

  recent() {
    return this.rounds.slice().reverse();
  }
}

/** Return the dealer and dealt seats from a tracker reading before the next round clears them. */
function snapshot(tracker) {
  const seats = [];
  for (const seat of SEATS) {
    const hands = (tracker.lastPlayerHands?.[seat] || []).filter((h) => h && h.length);
    if (!hands.length) continue;
    seats.push({
      seat,
      name: tracker.seatNames?.[seat] || null,
      mine: tracker.mySeat === seat,
      hands: hands.map((h) => h.slice()),
      result: settledResult(tracker.roundNet?.[seat]),
    });
  }
  return {
    key: tracker.roundKey,
    shoe: tracker.shoe?.index ?? null,
    dealer: (tracker.lastDealerCards || []).slice(),
    seats,
  };
}
