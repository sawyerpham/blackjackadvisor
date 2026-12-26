export const modes = {
  manual: 'Manual', shadow: 'Shadow', semi: 'Semi-auto', play: 'Auto play',
  bet: 'Auto bet', full: 'Full Auto',
};
export const betting = ['chip', 'spot', 'confirm', 'cancel'];
export const decisions = ['hit', 'stand', 'double', 'split', 'surrender'];
export const live = mode => ['semi','play','bet','full'].includes(mode);
export const permitted = (mode, key) => live(mode) &&
  (betting.includes(key) ? mode !== 'play' : decisions.includes(key) && mode !== 'bet');

export function total(cards) {
  let n = 0, ace = false;
  for (const r of cards) {
    if (r === 'A') ace = true;
    n += r === 'A' ? 1 : Number(r) || 10;
  }
  return ace && n <= 11 ? n + 10 : n;
}

export function guardTargets(s) {
  const numbers = {}, markers = {};
  if (live(s.mode)) {
    markers.identity = 'Table name · fixed label';
    markers.stakes = 'Minimum and currency · fixed label';
    numbers.balance = 'Balance · digits only';
    if (s.seconds) numbers.timer = 'Seconds remaining';
    if (s.shoeCounter) numbers.dealt = 'Shoe counter · cards dealt';
    if (s.sidePrompt) markers.side = 'Second unsupported prompt';
    if (s.checkTotal) numbers.handTotal = 'My displayed total';
    if (s.blocker) markers.blocked = 'Insurance or side-bet prompt';
    if (s.early) markers.early = 'Early choices enabled';
    if (s.queue) markers.queued = 'Decision queued';
    if (s.checkSeats) {
      for (let i = 1; i <= s.others; i++) markers['seat' + i] = 'Seat ' + i + ' · stable occupancy label';
    }
    if (s.splitCheck) {
      markers.leftActive = 'Left split hand active';
      markers.rightActive = 'Right split hand active';
    }
  }
  return { numbers, markers };
}

export function checkReading(cfg, { visible, hands, numbers }) {
  if (!visible.has('identity') || !visible.has('stakes')) return 'Table, minimum or currency label changed.';
  if (visible.has('blocked') || visible.has('side')) return 'Unsupported prompt detected.';
  if (cfg.checkSeats) {
    for (let i = 1; i <= cfg.others; i++) if (!visible.has('seat' + i)) return 'Seat ' + i + ' changed.';
  }
  if (!Number.isSafeInteger(numbers.balance) || numbers.balance < 0) return 'Cannot verify balance.';
  if (cfg.checkTotal && hands.player.length >= 2 && hands.dealer.length === 1 &&
      numbers.handTotal !== total(hands.player)) return 'Hand total does not match the visible ranks.';
  if (visible.has('open') && (visible.has('hit') || visible.has('stand'))) return 'Conflicting table controls.';
}

export function turnAllowed(cfg, visible) {
  return !visible.has('queued') &&
    (visible.has('seat') || !cfg.seat || (cfg.early && visible.has('early')));
}

export function splitStatus(visible) {
  const a = visible.has('leftActive'), b = visible.has('rightActive');
  return a === b ? 'Split hand unverified' : (a ? 'Left' : 'Right') + ' split hand highlighted';
}

/**
 * Track wagers and reconciled balances against the configured session limits to decide when
 * Auto must stop.
 */
export class Limits {
  constructor(cfg, start, at = Date.now()) {
    this.cfg = cfg;
    this.start = this.last = this.peak = start;
    this.at = at;
    this.streak = this.used = this.hands = 0;
    this.daily = this.weekly = this.exposure = 0;
  }

  check(extra = 0, now = Date.now()) {
    const s = this.cfg;
    if (this.day != null && new Date(now).setHours(0,0,0,0) !== this.day) return 'Date changed. Verify daily limits.';
    if (s.dailyCap && this.daily + extra > s.dailyCap) return 'Daily Auto cap exceeded.';
    if (s.weeklyCap && this.weekly + extra > s.weeklyCap) return 'Weekly Auto cap exceeded.';
    if (s.minutes && now - this.at >= s.minutes * 60000) return 'Session duration reached.';
    const exceeds = (used, cap) => cap && (used >= cap || used + extra > cap);
    if (exceeds(this.start - this.last, s.loss)) return 'Stop loss reached or at risk.';
    if (s.profit && this.last - this.start >= s.profit) return 'Profit target reached.';
    if (s.floor && (this.last - extra < s.floor || this.last <= s.floor)) return 'Balance floor reached or at risk.';
    if (exceeds(this.peak - this.last, s.drawdown)) return 'Drawdown limit reached or at risk.';
    if (s.streak && this.streak >= s.streak) return 'Loss streak reached.';
    if (extra > this.last) return 'Balance cannot cover this wager.';
    if (s.maxBet && extra > s.maxBet) return 'Maximum wager exceeded.';
    if (this.hands >= s.rounds && !this.exposure) return 'Session hand limit reached.';
    if (this.used + extra > s.budget * s.minimum) return 'Session wager cap reached.';
  }

  reserve(units) {
    if (!Number.isInteger(units) || units < 1 || units > this.cfg.limit) throw new Error('Opening unit limit exceeded.');
    const reason = this.check(units * this.cfg.minimum * 2);
    if (reason) throw new Error(reason);
  }

  commit(units, automated = true) {
    if (automated) {
      const amount = units * this.cfg.minimum;
      if (this.cfg.dailyCap && this.daily + amount > this.cfg.dailyCap) throw new Error('Daily Auto cap exceeded.');
      if (this.cfg.weeklyCap && this.weekly + amount > this.cfg.weeklyCap) throw new Error('Weekly Auto cap exceeded.');
      this.daily += amount;
      this.weekly += amount;
    }
    if (!this.exposure) this.hands++;
    this.exposure += units * this.cfg.minimum;
    this.used += units * this.cfg.minimum;
  }

  settle(balance, hands, action) {
    const stake = this.exposure, delta = balance - this.last;
    const p = total(hands.player), d = total(hands.dealer);
    const natural = p === 21 && hands.player.length === 2, dealerNatural = d === 21 && hands.dealer.length === 2;
    let expected;
    if (action === 'surrender') expected = -stake / 2;
    else if (dealerNatural) expected = natural ? 0 : -stake;
    else if (natural) expected = stake * (this.cfg.payout === '6:5' ? 1.2 : 1.5);
    else if (p > 21) expected = -stake;
    else if (d > 21 || p > d) expected = stake;
    else expected = p === d ? 0 : -stake;
    if (this.cfg.mode === 'bet' && hands.player.length === 3 && expected &&
        delta === 2 * expected && Math.abs(expected) === stake) {
      this.commit(stake / this.cfg.minimum, false);
      expected *= 2;
    }
    if (!stake || !Number.isSafeInteger(balance) || delta !== expected) throw new Error('Balance and observed result disagree. Review the wager.');
    this.streak = delta < 0 ? this.streak + 1 : 0;
    this.peak = Math.max(this.peak, balance);
    const result = { before: this.last, after: balance, delta, stake: this.exposure };
    this.last = balance;
    this.exposure = 0;
    return result;
  }
}

/**
 * Match each pending action to subsequent table readings and fail on timeout to prevent
 * duplicate clicks.
 */
export class Acknowledgement {
  constructor(timeout) { this.timeout = timeout * 1000; }
  sent(step, placed, now = Date.now()) {
    this.pending = { ...step, placed, at: now };
  }
  read({ visible, hands }, now = Date.now()) {
    const p = this.pending;
    if (!p) return;
    if (now - p.at >= this.timeout) throw new Error('Action timed out · ' + p.key + '. No retry.');
    if (p.add && !visible.has('open')) throw new Error('Betting closed before acknowledgement.');
    const done = p.add ? visible.has('sum' + p.placed)
      : p.key === 'chip' ? visible.has('selected')
      : p.key === 'confirm' ? !visible.has('open')
      : p.key === 'hit' ? hands.player.length === p.length + 1
      : p.key === 'double' ? hands.player.length === p.length + 1
      : hands.dealer.length > 1 || (!visible.has('queued') && !visible.has(p.key));
    if (done && !visible.has('queued')) { this.pending = null; return; }
    return visible.has('queued') ? 'Choice queued · awaiting execution.' : 'Waiting for ' + p.key + ' acknowledgement.';
  }
}
