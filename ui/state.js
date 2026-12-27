import { turnAllowed } from './guards.js';
export const display = cents => (cents / 100).toFixed(2);

export function targets(cfg) {
  const hands = { dealer: 'Dealer · all ranks', player: 'My hand' };
  for (let i = 1; i <= cfg.others; i++) hands['other' + i] = 'Other seat ' + i;
  const buttons = {
    hit: 'Hit', stand: 'Stand', double: 'Double', split: 'Split',
    ...(cfg.lateSurrender && { surrender: 'Surrender' }),
    ...(cfg.seat && { seat: 'Active seat highlight' }),
    open: 'Betting open indicator', chip: 'Chip ' + display(cfg.minimum),
    ...(cfg.spot && { selected: 'Selected chip', spot: 'Bet spot · fixed edge' }),
    ...(cfg.confirm && { confirm: 'Confirm / deal' }),
    ...(cfg.cancel && { cancel: 'Cancel / undo' }),
    ...(cfg.shuffle && { shuffle: 'Shuffle indicator' }),
  };
  for (let i = 0; i <= cfg.limit; i++) buttons['sum' + i] = 'Bet total ' + display(i * cfg.minimum);
  if (cfg.mode === 'manual' || cfg.mode === 'shadow') {
    return { hands, buttons: { open: buttons.open, ...(cfg.shuffle && { shuffle: buttons.shuffle }) } };
  }
  if (cfg.mode === 'bet') {
    for (const id of ['hit','stand','double','split','surrender','seat']) delete buttons[id];
  }
  if (cfg.mode === 'play') {
    for (const id of ['chip','selected','spot','confirm','cancel']) delete buttons[id];
  }
  if (cfg.maxSplits === 0) delete buttons.split;
  if (cfg.doubleRule === 'none') delete buttons.double;
  return { hands, buttons };
}

/** Check whether two regions share any pixels. */
export const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Compare a current pixel patch with its calibration sample to check whether the same control
 * is enabled.
 */
export function matches(a, b) {
  if (a.length !== b.length || !a.length) return false;
  let sum = 0, changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    sum += d;
    if (d > 35) changed++;
  }
  return sum <= a.length && changed <= a.length / 400;
}

export function distinctive(data) {
  let dark = 255, light = 0;
  for (let i = 0; i < data.length; i += 4) {
    const y = (data[i] + 2 * data[i + 1] + data[i + 2]) / 4;
    dark = Math.min(dark, y);
    light = Math.max(light, y);
  }
  return light - dark > 45;
}

/**
 * Accumulate visible ranks by seat from a confirmed shoe and report when a cleared table ends
 * a round.
 */
export class ScreenShoe {
  constructor(decks) {
    this.decks = decks;
    this.counts = {};
    this.hands = {};
    this.rounds = 0;
    this.started = false;
    this.clearing = false;
  }

  correct(seat, ranks) {
    if (!this.started || this.clearing) throw new Error('Wait until the next deal.');
    if (!Array.isArray(ranks) || ranks.length > 22 || !ranks.every(r=>/^[A2-9TJQK]$/.test(r))) throw new Error('Enter ranks such as A 10 5.');
    const counts = {...this.counts};
    for (const r of this.hands[seat] || []) if (--counts[r] === 0) delete counts[r];
    for (const r of ranks) {
      counts[r] = (counts[r] || 0) + 1;
      if (counts[r] > this.decks * 4) throw new Error('Too many cards of that rank.');
    }
    this.counts = counts;
    if (ranks.length) this.hands[seat] = ranks.slice();
    else delete this.hands[seat];
  }

  observe(hands, open) {
    const empty = Object.values(hands).every(row => !row.length);
    if (!this.started) {
      if (!empty || !open) throw new Error('Begin at a fresh shoe with betting open and all hands clear.');
      this.started = true;
    }
    if (empty && open && Object.keys(this.hands).length) {
      if ((this.hands.dealer?.length ?? 0) < 2 ||
          !Object.keys(this.hands).some(k => k !== 'dealer') ||
          Object.values(this.hands).some(h => h.length < 2)) throw new Error('Incomplete reveal. Count stopped.');
      this.hands = {};
      this.rounds++;
      this.clearing = false;
      return true;
    }
    if (open && !empty) throw new Error('Cards overlap the betting window. Check your regions.');
    for (const [seat, ranks] of Object.entries(hands)) {
      const old = this.hands[seat] ?? [];
      if (!ranks.length) {
        if (old.length) this.clearing = true;
        continue;
      }
      const added = ranks.slice();
      for (const r of old) {
        const index = added.indexOf(r);
        if (index < 0) throw new Error('A rank disappeared or changed at ' + seat + '. Count stopped.');
        added.splice(index, 1);
      }
      if (this.clearing && added.length) throw new Error('New cards appeared during clearing.');
      for (const r of added) {
        if (!/^[A2-9TJQK]$/.test(r) || (this.counts[r] ?? 0) >= 4 * this.decks) throw new Error('Impossible or unknown rank.');
        this.counts[r] = (this.counts[r] ?? 0) + 1;
      }
      this.hands[seat] = ranks.slice();
    }
    return false;
  }
}

/**
 * Turn stable table snapshots and advice into proposed actions while tracking the current
 * wager and hand.
 */
export class AutoSession {
  constructor(cfg) {
    this.cfg = cfg;
    this.shoe = new ScreenShoe(cfg.decks);
    this.phase = 'bet';
    this.seated = false;
    this.roundsBet = 0;
    this.committed = 0;
    this.placed = 0;
    this.goal = null;
    this.hit = null;
  }

  observe(hands, visible) {
    if (visible.has('shuffle')) throw new Error('Shuffle detected. Confirm the next fresh shoe.');
    const sawOwnHand = this.shoe.hands.player?.length >= 2;
    if (this.shoe.observe(hands, visible.has('open'))) {
      if (this.placed && !sawOwnHand) throw new Error('Bet placed but no player hand was seen.');
      if (this.placed && !['end', 'deal'].includes(this.phase)) throw new Error('Unconfirmed previous round.');
      this.seated = this.placed > 0;
      this.phase = 'bet';
      this.goal = null;
      this.placed = 0;
      this.hit = null;
    }
  }

  inspect({ visible, hands, stats }) {
    const cfg = this.cfg, has = key => visible.has(key);
    const wait = message => ({ wait: message });
    const stop = message => ({ stop: message });
    if (cfg.mode === 'manual' || cfg.mode === 'shadow') return wait('Read only.');
    if (cfg.mode === 'play' && has('open')) return wait('Place your own wager. Auto handles only hand decisions.');
    if (cfg.mode === 'bet' && !has('open') && this.phase === 'deal') return wait('Your turn · play the hand manually.');
    if (has('queued')) return wait('Decision queued. Waiting for execution.');
    if (stats.dealt >= cfg.cut && !this.placed) return stop('Shoe observation limit reached.');
    if (this.phase === 'end') return wait('Decision sent. Watching the rest of the table.');
    if (has('open')) {
      if (this.phase === 'deal' && [...visible].some(k => k.startsWith('sum') && k !== 'sum' + this.placed)) return stop('Wager changed. Manual control.');
      if (this.phase === 'deal') return wait('Bet sent. Waiting for the deal.');
      if (has('hit') || has('stand')) return wait('Conflicting betting and play controls.');
      if (this.roundsBet >= cfg.rounds && !this.placed) return stop('Session hand limit reached.');
      const goal = this.goal ?? stats.units;
      if (!this.placed && [...visible].some(k => k.startsWith('sum') && k !== 'sum0')) return stop('Existing wager. Manual control.');
      if (!goal) return wait(stats.action + ' · watching without betting.');
      if (!this.placed && this.committed + 2 * goal > cfg.budget) return stop('Session budget cannot cover this bet plus a double or split.');
      const totals = [...visible].filter(k => k.startsWith('sum'));
      if (totals.length > 1) return stop('Ambiguous wager display.');
      if (!has('sum' + this.placed)) return wait('Verify total ' + display(this.placed * cfg.minimum) + '. No retries.');
      if (this.placed === goal) {
        if (cfg.confirm) return has('confirm') ? { key: 'confirm', next: 'deal' } : wait('Waiting for confirmation button.');
        return { confirmed: true };
      }
      if (cfg.spot && !has('selected')) {
        if (this.phase === 'select') return wait('Waiting for chip selection.');
        return has('chip') ? { key: 'chip', next: 'select', goal } : wait('Waiting for chip.');
      }
      if (cfg.spot && has('chip')) return stop('Chip selection is ambiguous.');
      const key = cfg.spot ? 'spot' : 'chip';
      return has(key) ? { key, goal, add: 1, next: 'amount' } : wait('Waiting for ' + key + '.');
    }
    if (this.phase !== 'deal' && this.phase !== 'hit') {
      if (this.placed) return stop('Betting closed before the amount was verified. Check the table.');
      return wait('Counting the table.');
    }
    const { dealer, player } = hands;
    if (dealer.length !== 1 || player.length < 2 || this.shoe.clearing) return wait('Watching the deal.');
    if (this.hit) {
      if (player.length === this.hit) return wait('Hit sent. Waiting for another card.');
      if (player.length !== this.hit + 1) return stop('Unexpected hand after hit.');
    } else if (player.length !== 2) return stop('Unexpected opening hand.');
    if (stats.total >= 21) return { finished: true };
    if (!stats.play?.action) return wait('Evaluating hand.');
    if (!turnAllowed(cfg, visible)) return wait('Waiting for the active seat.');
    const key = stats.play.action;
    if (!has('hit') || !has('stand') || !has(key)) return wait('Waiting for enabled ' + key + ' controls.');
    return { key, next: key === 'hit' ? 'hit' : 'end', length: player.length };
  }

  accept(step) {
    if (step.confirmed) this.phase = 'deal';
    if (step.finished) this.phase = 'end';
    if (!step.key) return;
    this.phase = step.next;
    if (step.goal) this.goal = step.goal;
    if (step.add) {
      if (this.placed === 0) this.roundsBet++;
      this.placed += step.add;
      this.committed += step.add;
    }
    if (step.key === 'hit') this.hit = step.length;
    if (step.key === 'double' || step.key === 'split') this.committed += this.placed;
    if (step.key === 'split') return 'Split sent. Take over both hands manually.';
  }
}
