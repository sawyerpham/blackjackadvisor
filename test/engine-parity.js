import { compareNative } from './native-engine.js';
import assert from 'node:assert/strict';
import * as previous from '../vendor/blackjack-engine.ts';
import { evaluate, availableActions } from '../src/engine/evaluate.js';
import { rulesForPosition } from '../src/engine/play.js';
import config from '../src/config.js';

const { RANKS, rankIndex, freshShoe } = previous;
const native = [];
let positions = 0, values = 0, worst = 0, oldTime = 0, newTime = 0;

function compare(cards, up, rules, splits = 0, removed = []) {
  const shoe = freshShoe(rules.decks);
  for (const rank of [...cards, up, ...removed]) assert.ok(--shoe[rankIndex(rank)] >= 0);
  Object.freeze(shoe);
  const label = JSON.stringify({ cards, up, shoe, rules, splits });
  assert.deepEqual(availableActions(cards, rules, splits), previous.availableActions(cards, rules, splits), label);
  const start = performance.now();
  const expected = previous.evaluate(cards, up, shoe, rules, splits);
  const middle = performance.now();
  const actual = evaluate(cards, up, shoe, rules, splits);
  oldTime += middle - start;
  newTime += performance.now() - middle;
  if (process.argv.includes('--native')) native.push({ position: { player: cards, dealerUp: up, shoe, rules, splitsTaken: splits }, expected });
  assert.equal(actual.best, expected.best, label);
  assert.equal(actual.isBlackjack, expected.isBlackjack, label);
  assert.deepEqual(Object.keys(actual.ev), Object.keys(expected.ev), label);
  for (const [action, value] of Object.entries(expected.ev)) {
    const diff = Math.abs(actual.ev[action] - value);
    assert.ok(diff < 1e-12, action + ' differs by ' + diff + ' for ' + label);
    worst = Math.max(worst, diff);
    values++;
  }
  positions++;
}

const variants = [
  [['A', '10'], 'A', { blackjackPays: 1.2 }],
  [['9', '2'], '10', { peekTen: true }],
  [['9', '2'], '10', { peekTen: false }],
  [['10', '6'], 'A', { lateSurrender: true }],
  [['A', 'A'], '6', { allowDrawAfterSplitAces: true, allowResplitAces: true, maxSplits: 3 }],
  [['8', '8'], 'A', { maxSplits: 3, doubleAfterSplit: true, hitSoft17: true }],
  [['8', '8'], '10', { maxSplits: 3, doubleAfterSplit: false, peekTen: true }, 1],
  [['A', '7'], '4', { doubleDownRestriction: 'hard9to11' }],
  [['A', '7'], '4', { doubleDownRestriction: 'hard9to11AndSoft' }],
  [['5', '4'], '6', { doubleDownRestriction: 'hard10or11' }],
  [['5', '5'], '5', { allowDoubleDown: false }],
  [['4', '6'], '5', { doubleAfterSplit: true }, 1],
  [['A', 'A', '4', 'A'], '2', { decks: 1, hitSoft17: true }],
  [['7', '4', '10'], '10', { decks: 2 }],
  [['10', '6', '2'], 'A', { dealerPeeks: false }],
];
for (const [cards, up, overrides, splits = 0] of variants) {
  compare(cards, up, rulesForPosition({ ...config.rules, ...overrides }, up, splits), splits);
}

let seed = 919;
function random(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed / 2 ** 32 * n);
}

for (let i = 0; i < 30; i++) {
  const decks = [1, 2, 6, 8][i % 4];
  const stack = freshShoe(decks).flatMap((n, j) => Array(n).fill(RANKS[j]));
  const take = () => stack.splice(random(stack.length), 1)[0];
  const up = take(), cards = [take(), take()];
  const removed = Array.from({ length: random(stack.length - 12) }, take);
  const rules = { ...config.rules, decks, hitSoft17: !!(i % 2), doubleAfterSplit: i % 3 === 1,
    dealerPeeks: i % 3 !== 0, peekTen: i % 3 === 2, lateSurrender: i % 5 === 0 };
  compare(cards, up, rulesForPosition(rules, up, 0), 0, removed);
}

if (process.argv.includes('--full')) {
  for (const up of RANKS) {
    for (const [i, first] of RANKS.entries()) {
      for (const second of RANKS.slice(i)) compare([first, second], up, rulesForPosition(config.rules, up, 0));
    }
  }
}

console.log(`PASS — ${positions} positions, ${values} values, largest difference ${worst.toExponential(2)}.`);
console.log(`Uncached solver totals: TypeScript ${oldTime.toFixed(1)} ms, WebAssembly ${newTime.toFixed(1)} ms, ${(oldTime / newTime).toFixed(1)}× speedup.`);
if (native.length) compareNative(native);
