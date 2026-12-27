import assert from 'node:assert/strict';
import { availableActions, evaluate, freshShoe, rankIndex, RANKS } from '../vendor/blackjack-engine.ts';
import { solve } from './native.js';

const defaults = { decks: 8, hitSoft17: false, blackjackPays: 1.5, allowDoubleDown: true, doubleDownRestriction: 'any',
  doubleAfterSplit: false, lateSurrender: false, maxSplits: 1, allowResplitAces: false, allowDrawAfterSplitAces: false,
  dealerPeeks: true };
const cases = [];
let referenceTime = 0;

/** Apply the peek and split rules that hold for this upcard. */
function rulesFor(rules, up, splits) {
  const dealerPeeks = rules.dealerPeeks && (up === 'A' || (up === '10' && !!rules.peekTen));
  return { ...rules, dealerPeeks, ...(splits && !rules.doubleAfterSplit ? { allowDoubleDown: false } : {}) };
}

/** The reference engine prices surrender at a flat -0.5. After a peek, a dealer natural still takes the whole bet. */
function chargeNaturals({ ev, ...rest }, up, shoe, rules) {
  if (ev.surrender === undefined || !rules.dealerPeeks) return { ev, ...rest };
  const hole = up === 'A' ? '10' : up === '10' ? 'A' : undefined;
  const natural = hole ? shoe[rankIndex(hole)] / shoe.reduce((a, b) => a + b, 0) : 0;
  ev.surrender = -0.5 * (1 + natural);
  let best = 'stand';
  for (const action in ev) if (ev[action] > ev[best]) best = action;
  return { ...rest, ev, best };
}

function compare(player, dealerUp, table, splitsTaken = 0, removed = []) {
  const rules = rulesFor(table, dealerUp, splitsTaken);
  const shoe = freshShoe(rules.decks);
  for (const rank of [...player, dealerUp, ...removed]) assert.ok(--shoe[rankIndex(rank)] >= 0);
  const start = performance.now();
  const reference = evaluate(player, dealerUp, shoe, rules, splitsTaken);
  referenceTime += performance.now() - start;
  const expected = chargeNaturals(reference, dealerUp, shoe, rules);
  const actions = expected.isBlackjack ? ['stand'] : availableActions(player, rules, splitsTaken);
  assert.deepEqual(Object.keys(expected.ev).sort(), actions.sort());
  cases.push({ position: { player, dealerUp, shoe, rules, splitsTaken }, expected });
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
  compare(cards, up, { ...defaults, ...overrides }, splits);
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
  const rules = { ...defaults, decks, hitSoft17: !!(i % 2), doubleAfterSplit: i % 3 === 1,
    dealerPeeks: i % 3 !== 0, peekTen: i % 3 === 2, lateSurrender: i % 5 === 0 };
  compare(cards, up, rules, 0, removed);
}

for (const up of RANKS) {
  for (const [i, first] of RANKS.entries()) {
    for (const second of RANKS.slice(i)) compare([first, second], up, defaults);
  }
}

const { results, ms } = solve(cases.map(c => c.position));
assert.equal(results.length, cases.length);
let values = 0, worst = 0;
for (const [i, actual] of results.entries()) {
  const { expected, position } = cases[i];
  const label = JSON.stringify(position);
  assert.equal(actual.best, expected.best, label);
  assert.equal(actual.isBlackjack, expected.isBlackjack, label);
  assert.deepEqual(Object.keys(actual.ev).sort(), Object.keys(expected.ev).sort(), label);
  for (const [action, value] of Object.entries(expected.ev)) {
    const gap = Math.abs(actual.ev[action] - value);
    assert.ok(gap < 1e-12, action + ' differs by ' + gap + ' for ' + label);
    worst = Math.max(worst, gap);
    values++;
  }
}
console.log(`PASS — ${cases.length} positions, ${values} values, largest difference ${worst.toExponential(2)}.`);
console.log(`Solver totals: TypeScript ${referenceTime.toFixed(1)} ms, Rust ${ms.toFixed(1)} ms, ${(referenceTime / ms).toFixed(1)}× speedup.`);
