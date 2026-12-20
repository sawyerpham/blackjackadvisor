import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const TEN = ['T', 'J', 'Q', 'K'];
const ENGINE_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10'];

/** Convert the tracker's rank counts to engine buckets by pooling all ten-value cards. */
export function toEngineShoe(remaining) {
  const shoe = ENGINE_RANKS.map((r) => remaining[r] || 0);
  shoe[9] = TEN.reduce((n, r) => n + (remaining[r] || 0), 0);
  return shoe;
}

export const toEngineRank = (rank) => (TEN.includes(rank) ? '10' : rank);

/** Return the engine peek rule for the configured table and visible dealer rank. */
export const rulesForUpcard = (rules, engineUp) =>
  ({ ...rules, dealerPeeks: rules.dealerPeeks && (engineUp === 'A' || (engineUp === '10' && !!rules.peekTen)) });

/** Apply the table's double-after-split setting to the engine rules for this split depth. */
export const rulesForSplit = (rules, splitsTaken) =>
  (splitsTaken > 0 && !rules.doubleAfterSplit ? { ...rules, allowDoubleDown: false } : rules);

/** Return the upcard and split adjustments shared by live play, screen advice and grading. */
export const rulesForPosition = (rules, engineUp, splitsTaken) =>
  rulesForSplit(rulesForUpcard(rules, engineUp), splitsTaken);

let worker = null;
let nextId = 1;
const pending = new Map();

function ensureWorker() {
  if (worker) return worker;
  worker = new Worker(path.join(HERE, 'play-worker.js'));
  worker.on('message', (msg) => {
    const resolve = pending.get(msg.id);
    if (!resolve) return;
    pending.delete(msg.id);
    resolve(msg.error ? null : msg.result);
  });
  worker.on('error', () => {
    for (const resolve of pending.values()) resolve(null);
    pending.clear();
    worker = null;
  });
  worker.unref();
  return worker;
}

function evaluateOffThread(player, dealerUp, shoe, rules, splitsTaken) {
  return new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ensureWorker().postMessage({ id, player, dealerUp, shoe, rules, splitsTaken });
  });
}

const cache = new Map();
const CACHE_MAX = 400;
const inFlight = new Set();
const PLAY_QUEUE_MAX = 24;

/**
 * Identify a position by its hands, shoe, split depth and rules so cached advice stays
 * table-specific.
 */
const keyOf = (player, up, shoe, splitsTaken, rules) =>
  JSON.stringify([player, up, shoe, splitsTaken, rules]);

/**
 * Look up a live position and return a cached move or a pending status while the worker
 * evaluates it.
 */
export function playAdvice({ cards, dealerUpcard, remaining, rules, splitsTaken = 0 }) {
  if (!cards || cards.length < 2 || !dealerUpcard) return null;

  const player = cards.map(toEngineRank);
  const up = toEngineRank(dealerUpcard);
  const shoe = toEngineShoe(remaining);
  const key = keyOf(player, up, shoe, splitsTaken, rules);

  const hit = cache.get(key);
  if (hit) return hit;

  if (!inFlight.has(key) && inFlight.size < PLAY_QUEUE_MAX) {
    inFlight.add(key);
    evaluateOffThread(player, up, shoe, rulesForPosition(rules, up, splitsTaken), splitsTaken).then((result) => {
      inFlight.delete(key);
      if (!result) return;
      remember(key, result);
    });
  }
  return { action: null, ev: {}, isBlackjack: false, margin: 0, thinking: true };
}

/**
 * Convert an engine result into the action, expected values and decision margin shown by both
 * dashboards.
 */
export function formatPlay(result) {
  return {
    action: result.best,
    ev: result.ev,
    isBlackjack: result.isBlackjack,
    margin: marginOf(result.ev, result.best),
    thinking: false,
  };
}

function remember(key, result) {
  if (cache.size >= CACHE_MAX) cache.clear();
  const entry = formatPlay(result);
  cache.set(key, entry);
  return entry;
}

const GRADE_QUEUE_MAX = 60;
let queued = 0;

/**
 * Resolve a position to the best move and action values for screen advice or grading, or null
 * if unavailable.
 */
export function evaluatePosition({ cards, dealerUpcard, remaining, rules, splitsTaken = 0 }) {
  if (!cards || cards.length < 2 || !dealerUpcard) return Promise.resolve(null);

  const player = cards.map(toEngineRank);
  const up = toEngineRank(dealerUpcard);
  const shoe = toEngineShoe(remaining);
  const key = keyOf(player, up, shoe, splitsTaken, rules);

  const hit = cache.get(key);
  if (hit) return Promise.resolve({ best: hit.action, ev: hit.ev, isBlackjack: hit.isBlackjack });

  if (queued >= GRADE_QUEUE_MAX) return Promise.resolve(null);
  queued += 1;
  return evaluateOffThread(player, up, shoe, rulesForPosition(rules, up, splitsTaken), splitsTaken).then((result) => {
    queued -= 1;
    if (!result) return null;
    remember(key, result);
    return { best: result.best, ev: result.ev, isBlackjack: result.isBlackjack };
  });
}

export const gradeQueueDepth = () => queued;

function marginOf(ev, best) {
  const values = Object.entries(ev).filter(([a]) => a !== best).map(([, v]) => v);
  if (!values.length) return 0;
  return ev[best] - Math.max(...values);
}

export function shutdownPlay() {
  if (worker) worker.terminate();
  worker = null;
}
