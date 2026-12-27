import { pending } from './budget.js';
import { decisions } from '../ui/guards.js';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CasinoStore } from './store.js';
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
    'dailyCap','weeklyCap','maxSplits','doubleRule','payout','resplitAces','drawAces','dependentSplits','budget', 'cut', 'confirm', 'cancel', 'seat', 'shuffle', 'light', 'hitSoft17',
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
    this.stores = new Map();
  }

  folder(host) {
    if (!validHost(host)) throw new Error('Invalid casino folder.');
    return path.join(this.root, host);
  }

  store(host) {
    if (!this.stores.has(host)) this.stores.set(host, new CasinoStore(this.folder(host)));
    return this.stores.get(host);
  }

  dispose() {
    for (const store of this.stores.values()) store.db.close();
    this.stores.clear();
  }

  library(host) {
    const folders = fs.existsSync(this.root) ? fs.readdirSync(this.root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validHost(entry.name)).map(entry => entry.name) : [];
    if (host && !folders.includes(host)) folders.push(host);
    const profiles = host && fs.existsSync(this.folder(host)) ? this.store(host).profiles() : [];
    return {
      host, folders: folders.sort(),
      profiles,
      legacy: fs.existsSync(this.legacy) ? read(this.legacy) : [],
    };
  }

  save(host, input) {
    const settings = setup(input);
    if (host) this.store(host).save(settings);
    else {
      const profiles = fs.existsSync(this.legacy) ? read(this.legacy) : [];
      const index = profiles.findIndex(s => s.name === settings.name);
      profiles[index < 0 ? profiles.length : index] = settings;
      write(this.legacy, profiles);
    }
    this.revision++;
    return this.library(host);
  }

  layout(host, name, layout) {
    if (this.session || !host || typeof name !== 'string' || !name.trim() || name.length > 64) throw new Error('Check active setup.');
    const store = this.store(host);
    if (layout) {
      const { width,height } = layout;
      if (![width,height].every(n=>Number.isInteger(n) && n>0 && n<=16384)) throw new Error('Invalid table size.');
      const boxes = {};
      for (const [id,b] of Object.entries(layout.boxes)) {
        const {x,y,w,h} = b;
        if (!/^[a-z][a-zA-Z0-9]{0,25}$/.test(id) || ![x,y,w,h].every(Number.isInteger) ||
          x<0 || y<0 || w<10 || h<10 || x+w>width || y+h>height) throw new Error('Invalid region.');
        boxes[id] = {x,y,w,h};
      }
      if (Object.keys(boxes).length > 80) throw new Error('Too many regions.');
      store.write('layouts',name,{width,height,boxes});
    }
    const row = store.db.prepare("SELECT body FROM records WHERE kind='layouts' AND id=?").get(name);
    return row ? JSON.parse(row.body) : null;
  }

  /** Remember which printed buttons the user confirmed or rejected. Stores places and colors, never images. */
  buttons(host, name, answers) {
    if (!host || typeof name !== 'string' || !name.trim() || name.length > 64) throw new Error('Check active setup.');
    const store = this.store(host);
    if (answers) {
      const saved = {};
      const color = list => Array.isArray(list) && list.length === 3 && list.every(n=>Number.isInteger(n) && n>=0 && n<=255);
      for (const [key,list] of Object.entries(answers)) {
        if (!decisions.includes(key) || !Array.isArray(list) || list.length > 10) throw new Error('Invalid button.');
        saved[key] = list.map(({ready,x,y,ink,paper}) => {
          if (typeof ready !== 'boolean' || ![x,y].every(n=>n>=0 && n<=1) || !color(ink) || !color(paper)) throw new Error('Invalid button.');
          return {ready,x,y,ink,paper};
        });
      }
      store.write('buttons',name,saved);
    }
    const row = store.db.prepare("SELECT body FROM records WHERE kind='buttons' AND id=?").get(name);
    return row ? JSON.parse(row.body) : {};
  }

  review(host, id) {
    if (this.session || !id) throw new Error('Stop Auto before reviewing.');
    const store = this.store(host);
    const row = store.db.prepare("SELECT body FROM records WHERE kind='bets' AND id=?").get(id);
    if (!row) throw new Error('Missing wager.');
    const bet = JSON.parse(row.body);
    if (!pending(bet)) throw new Error('Already reviewed.');
    store.write('bets', id, { ...bet, reviewed: now() });
    this.revision++;
  }

  page(host, page = 0,search) {
    if (!fs.existsSync(this.folder(host))) return { bets: [], tables: [], activeId: null, count: 0, more: false, revision: this.revision };
    const store = this.store(host);
    const { rows: bets, count, more } = store.page('bets', page,search);
    const tables = store.profiles().map(s => s.name + ' · ' + s.decks + ' decks');
    return { bets, tables, activeId: this.bet?.host === host ? this.bet.id : null, count, more, revision: this.revision };
  }

  sessions(host, page = 0,search) {
    if (!fs.existsSync(this.folder(host))) return {
      rows: [], totals: { clicks: 0, misreads: 0, errors: 0, stopped: 0, shoes: 0, pen: 0 }, count: 0, more: false,
    };
    return this.store(host).sessions(page,search);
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
    if (data.hands && !data.failed && !data.click && !data.result && Date.now() - this.lastFlush < 750) return;
    this.lastFlush = Date.now();
    this.store(r.host).write('sessions', this.reportId, r);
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
    this.reportId = Date.now() + '-' + this.session.sessionId;
    this.report = { ...this.session, started: now(), decks: input.decks, mode: input.mode,
      clicks: 0, misreads: 0, net: 0, events: [], dealt: 0 };
    this.note('Session started');
  }

  persist() {
    const { host, id } = this.bet;
    this.store(host).write('bets', id, this.bet);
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
