import { Limits, permitted, live, checkReading, guardTargets, decisions, turnAllowed } from '../ui/guards.js';
import { targets, overlaps } from '../ui/state.js';
import net from 'node:net';

/** Reserve the local click lock for one Auto controller and resolve to its release callback. */
export async function claimClicks() {
  const lock = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once('error', () => reject(new Error('Auto click lock unavailable. Close any other live Auto session.')));
    lock.listen(43927, '127.0.0.1', resolve);
  });
  lock.unref();
  return () => lock.close();
}

const valid = (b, size) => !!b && [b.x,b.y,b.w,b.h].every(Number.isSafeInteger) &&
  b.x >= 0 && b.y >= 0 && b.w >= size && b.h >= size;

export function approvalId(round, step) {
  return [round, step.add || step.goal ? 'opening' : step.key, step.goal || step.length].join('/');
}

/**
 * Check calibrated observations against the mode and session limits before returning a
 * permitted click location.
 */
export class AutoSafety {
  constructor(cfg, boxes, balance, round) {
    if (!live(cfg.mode) || !Number.isSafeInteger(balance) || balance < 0 ||
        !['limit','minimum','rounds','budget','timeout'].every(k => Number.isSafeInteger(cfg[k]) && cfg[k] > 0)) {
      throw new Error('Check mode, balance and limits.');
    }
    const { numbers, markers } = guardTargets(cfg);
    const { hands, buttons } = targets(cfg);
    for (const key of Object.keys({ ...hands, ...buttons, ...numbers, ...markers })) {
      // Play buttons may be left out. The controller then supplies their place with each reading.
      if (!boxes[key] && decisions.includes(key)) continue;
      if (!valid(boxes[key], 10)) throw new Error('Missing calibration · ' + key);
    }
    this.rows = Object.keys(hands).map(key => boxes[key]);
    this.cfg = cfg;
    this.boxes = boxes;
    this.limits = new Limits(cfg, balance);
    this.round = round;
    this.reset();
  }

  reset() {
    this.units = 0;
    this.goal = this.action = this.approved = this.snapshot = null;
    this.clicked = new Set();
  }

  observe({ round, hands, visible, numbers, observed, manualUnits, id, found = {} }) {
    const seen = new Set(visible);
    const issue = checkReading(this.cfg, { visible: seen, hands, numbers });
    if (issue) throw new Error(issue);
    const places = Object.entries(found);
    for (const [key, b] of places) {
      if (!decisions.includes(key) || this.boxes[key] || !valid(b, 8) || this.rows.some(row => overlaps(row, b)) ||
          places.some(([other, a]) => other !== key && overlaps(a, b))) throw new Error('Invalid button location.');
    }
    let result;
    if (round !== this.round) {
      if (round !== this.round + 1 || !seen.has('open') || !seen.has('sum0')) throw new Error('Unexpected round change.');
      if (this.limits.exposure) {
        if (!this.hands?.dealer?.length || !this.hands?.player?.length) throw new Error('Missing final cards.');
        result = this.limits.settle(numbers.balance, this.hands, this.action);
      }
      this.round = round;
      this.reset();
    }
    this.hands = observed;
    this.snapshot = { id, hands, seen, numbers, found };
    if (this.cfg.mode === 'play' && manualUnits && !this.units) {
      this.limits.reserve(manualUnits);
      this.limits.commit(manualUnits, false);
      this.units = this.goal = manualUnits;
    }
    if (!this.units && seen.has('open') && seen.has('sum0') && numbers.balance !== this.limits.last) {
      throw new Error('Balance changed outside a wager.');
    }
    return result;
  }

  authorize({ round, step, id }) {
    const { cfg, snapshot, limits } = this;
    const { key, goal, add, length } = step;
    if (round !== this.round || !permitted(cfg.mode, key) || snapshot?.id !== id ||
        !snapshot.seen.has(key)) throw new Error('Action unavailable in this mode or frame.');
    const { seen, hands, numbers } = snapshot;
    const b = this.boxes[key] ?? snapshot.found[key];
    if (!b) throw new Error('Button location not verified.');
    if (seen.has('queued') || seen.has('shuffle')) throw new Error('Choice queued or shuffle detected.');
    if (cfg.seconds && (!Number.isInteger(numbers.timer) || numbers.timer < cfg.seconds)) throw new Error('Too little time to act.');
    const limit = limits.check();
    if (limit) throw new Error(limit);
    const money = key === 'double' || key === 'split';
    if (cfg.mode === 'semi' && ((!this.units && goal) || money) && this.approved !== approvalId(round, step)) {
      throw new Error('Wager needs approval.');
    }
    const play = decisions.includes(key);
    const signature = play ? 'play/' + length : key + '/' + this.units;
    if (this.clicked.has(signature) || this.action && this.action !== 'hit') throw new Error('Duplicate decision.');
    const sums = [...seen].filter(v => v.startsWith('sum'));
    if (play) {
      if (!this.units || this.units !== this.goal || seen.has('open') || hands.dealer.length !== 1 ||
          length !== hands.player.length || length < 2 || !seen.has('hit') || !seen.has('stand') ||
          !turnAllowed(cfg, seen) || (money && length !== 2)) throw new Error('Hand or seat not verified.');
      if (![limits.last, limits.last - limits.exposure].includes(numbers.balance)) throw new Error('Unexpected in-hand balance.');
      if (money) limits.commit(this.units);
      this.action = key;
    } else {
      if (!seen.has('open') || sums.length !== 1 || !seen.has('sum' + this.units)) throw new Error('Unexpected wager total.');
      if (key === 'confirm' || key === 'cancel') {
        if (!this.units || (key === 'confirm' && this.units !== this.goal)) throw new Error('Invalid wager confirmation.');
      } else {
        if (this.goal && goal !== this.goal) throw new Error('Opening target changed.');
        if (!this.units) limits.reserve(goal);
        if (![limits.last, limits.last - limits.exposure].includes(numbers.balance)) throw new Error('Unexpected balance while betting.');
        this.goal = goal;
        if (this.units >= goal || (cfg.spot && key === 'spot' && !seen.has('selected')) ||
            (cfg.spot && key === 'chip' ? add != null : add !== 1)) throw new Error('Chip or spot not verified.');
        if (add) { limits.commit(add); this.units++; }
      }
    }
    this.clicked.add(signature);
    if (step.next !== 'select') this.approved = null;
    return { x: Math.floor(b.x + b.w / 2), y: Math.floor(b.y + b.h / 2) };
  }
}
