import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const pageSize = 10;
const validHost = host => typeof host === 'string' && host.length <= 253 &&
  /^(?:[a-z0-9_-]+\.)*[a-z0-9_-]+$|^\[[a-f0-9:]+\]$/.test(host);

export function casinoHost(url) {
  const site = new URL(url);
  const host = site.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  return /^https?:$/.test(site.protocol) && validHost(host) ? host : '';
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Flush a JSON snapshot to a temporary path and replace the destination so interrupted saves
 * retain a complete record.
 */
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flush: true, mode: 0o600 });
  fs.renameSync(tmp, file);
}

function setup(input) {
  const keys = ['name', 'workflow', 'others', 'decks', 'peek', 'minimum', 'limit', 'rounds',
    'budget', 'cut', 'confirm', 'cancel', 'seat', 'shuffle', 'light', 'hitSoft17',
    'doubleAfterSplit', 'lateSurrender', 'playAnyway', 'mode', 'maxBet', 'loss', 'profit',
    'floor', 'drawdown', 'minutes', 'streak', 'timeout', 'seconds', 'checkSeats', 'checkTotal',
    'queue', 'early', 'blocker', 'sidePrompt', 'shoeCounter', 'splitCheck', 'lightNumbers', 'precision', 'freeze', 'currency'];
  const settings = Object.fromEntries(keys.map(k => [k, input[k]]));
  if (JSON.stringify(settings).length > 2048 || !settings.name) throw new Error('Invalid setup.');
  return settings;
}

const now = () => new Date().toISOString();

/**
 * Manage casino folders under the supplied data directory and return paged setup, bet and
 * session records.
 */
export class AutoHistory {
  constructor(directory) {
    this.root = path.join(directory, 'casinos');
    this.legacy = path.join(directory, 'auto-settings.json');
    this.revision = 0;
  }

  folder(host) {
    if (!validHost(host)) throw new Error('Invalid casino folder.');
    return path.join(this.root, host);
  }

  library(host) {
    const folders = fs.existsSync(this.root) ? fs.readdirSync(this.root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validHost(entry.name)).map(entry => entry.name) : [];
    if (host && !folders.includes(host)) folders.push(host);
    const file = host && path.join(this.folder(host), 'settings.json');
    return {
      host, folders: folders.sort(),
      profiles: file && fs.existsSync(file) ? read(file) : [],
      legacy: fs.existsSync(this.legacy) ? read(this.legacy) : [],
    };
  }

  save(host, input) {
    const settings = setup(input);
    const file = host ? path.join(this.folder(host), 'settings.json') : this.legacy;
    const profiles = fs.existsSync(file) ? read(file) : [];
    const index = profiles.findIndex(s => s.name === settings.name);
    profiles[index < 0 ? profiles.length : index] = settings;
    write(file, profiles);
    this.revision++;
    return this.library(host);
  }

  page(host, page = 0) {
    const dir = path.join(this.folder(host), 'bets');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir)
      .filter(name => /^\d{13}-[0-9a-f-]{36}\.json$/.test(name)).sort().reverse() : [];
    if (!Number.isSafeInteger(page) || page < 0) throw new Error('Invalid page.');
    const offset = page * pageSize;
    const bets = files.slice(offset, offset + pageSize).map(file => {
      try { return read(path.join(dir, file)); }
      catch { return { unreadable: file }; }
    });
    const file = path.join(this.folder(host), 'settings.json');
    const tables = fs.existsSync(file) ? read(file).map(s => s.name + ' · ' + s.decks + ' decks') : [];
    return { bets, tables, activeId: this.bet?.host === host ? this.bet.id : null, count: files.length, more: offset + pageSize < files.length, revision: this.revision };
  }

  sessions(host, page = 0) {
    if (!Number.isSafeInteger(page) || page < 0) throw new Error('Invalid page.');
    const dir = path.join(this.folder(host), 'sessions');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir)
      .filter(f => /^\d{13}-[0-9a-f-]{36}\.json$/.test(f)).sort().reverse() : [];
    const totals = { clicks: 0, errors: 0, misreads: 0, stopped: 0, shoes: 0, pen: 0 };
    const rows = [];
    for (const [i, f] of files.entries()) {
      try {
        const r = read(path.join(dir, f));
        totals.clicks += r.clicks;
        totals.misreads += r.misreads;
        if (r.failed) totals.errors++;
        if (!['manual','shuffle','limit'].includes(r.reason)) totals.stopped++;
        if (r.reason === 'shuffle' && r.dealt) { totals.shoes++; totals.pen += r.dealt / (52 * r.decks); }
        if (Math.floor(i / pageSize) === page) rows.push(r);
      } catch { totals.errors++; }
    }
    return { rows, totals, count: files.length, more: files.length > (page + 1) * pageSize };
  }

  note(text, data = {}) {
    if (!this.report) return;
    const r = this.report;
    if (data.dealt != null) r.dealt = data.dealt;
    if (data.click) r.clicks++;
    if (data.misread) r.misreads++;
    if (data.failed) r.failed = true;
    if (data.result) r.net += data.result.delta;
    if (data.round) r.round = data.round;
    const last = r.events.at(-1);
    if (last?.text === text && !data.result && !data.click && last.round === data.round) return;
    r.events.push({ at: now(), text, ...data });
    write(this.reportFile, r);
    this.revision++;
  }

  close(reason) {
    this.finish(reason);
    if (this.report) {
      if (['verification','timeout','storage','crash','offline'].includes(reason)) this.report.failed = true;
      this.report.reason = reason;
      this.report.ended = now();
      this.note('Ended · ' + reason);
      this.report = null;
    }
    this.session = null;
  }

  arm(host, input) {
    this.folder(host);
    if (this.bet) throw new Error('Previous record still open.');
    this.session = { host, settings: setup(input), sessionId: randomUUID() };
    this.reportFile = path.join(this.folder(host), 'sessions', Date.now() + '-' + this.session.sessionId + '.json');
    this.report = { ...this.session, started: now(), decks: input.decks, mode: input.mode,
      clicks: 0, misreads: 0, net: 0, events: [], dealt: 0 };
    this.note('Session started');
  }

  persist() {
    const { host, id } = this.bet;
    write(path.join(this.folder(host), 'bets', id + '.json'), this.bet);
    this.revision++;
  }

  /**
   * Save an intended action and its table context before dispatch and return a callback to
   * record a sent click.
   */
  prepare({ step, round, stats, counts }) {
    if (!this.session) throw new Error('History is off.');
    const { key, add, goal } = step;
    if (!this.bet) {
      if (key === 'chip' && !add && this.session.settings.workflow === 'spot') return () => {};
      if (!add || !['chip', 'spot','manual'].includes(key)) throw new Error('Missing opening wager.');
      const { edge, rc, tc, dealt, action, why, suggested } = stats;
      this.bet = {
        ...this.session, id: Date.now() + '-' + randomUUID(), started: now(), round,
        targetUnits: goal, opening: { edge, rc, tc, dealt, action, why, suggested, counts },
        observedUnits: null, hands: {}, events: [],
      };
    }
    const bet = this.bet;
    if (round !== bet.round) throw new Error('Unresolved previous wager.');
    const extra = key === 'double' || key === 'split' ? bet.targetUnits : 0;
    const event = { at: now(), key, units: add || extra };
    if (step.timing) event.timing = step.timing;
    if (stats.play) {
      event.total = stats.total;
      event.ev = stats.play.ev;
      event.tc = stats.tc;
    }
    bet.events.push(event);
    this.persist();
    return () => {
      if (this.bet !== bet || bet.end) return;
      event.sent = now();
      this.persist();
    };
  }

  observe({ round, hands, units, result }) {
    const bet = this.bet;
    if (!bet) return;
    if (round === bet.round + 1) {
      if (result) bet.result = result;
      return this.finish('round');
    }
    if (round !== bet.round) throw new Error('Unexpected round number.');
    const event = { at: now() };
    if (units != null && bet.observedUnits !== units) {
      event.observed = bet.observedUnits = units;
    }
    if (JSON.stringify(hands) !== JSON.stringify(bet.hands)) event.hands = bet.hands = hands;
    if (event.observed == null && !event.hands) return;
    bet.events.push(event);
    this.persist();
  }

  finish(reason) {
    if (!this.bet) return;
    this.bet.end = { at: now(), reason };
    this.persist();
    this.bet = null;
  }
}
