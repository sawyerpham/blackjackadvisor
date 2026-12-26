import assert from 'node:assert/strict';
import config from '../src/config.js';
import { evaluate as wasm } from '../src/engine/evaluate.js';
import { compareNative } from './native-engine.js';
import { dealerOutcomes } from '../src/engine/dealer.js';

const native = [];
function evaluate(player, dealerUp, shoe, rules) {
  const expected = wasm(player, dealerUp, shoe, rules);
  if (process.argv.includes('--native')) native.push({ position: { player, dealerUp, shoe, rules }, expected });
  return expected;
}

const sources = {
  s17: 'https://wizardofodds.com/games/blackjack/appendix/9/8ds17r4/',
  h17: 'https://wizardofodds.com/games/blackjack/appendix/9/6dh17r4/',
  european: 'https://wizardofodds.com/games/blackjack/appendix/9/euro-8ds17r4/',
  dealer: 'https://wizardofodds.com/games/blackjack/dealer-odds-blackjack-european-rules/',
  rules: 'https://gaming.ny.gov/subchapter-b-casino-gaming-parts-5300-5330#page=294',
};
const s17 = { ...config.rules, decks: 8, maxSplits: 3 };
const h17 = { ...s17, decks: 6, hitSoft17: true };
const european = { ...s17, dealerPeeks: false };
const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10'];

function position(player, up, rules) {
  const shoe = ranks.map(r => rules.decks * (r === '10' ? 16 : 4));
  for (const card of [...player, up]) shoe[ranks.indexOf(card)]--;
  return evaluate(player, up, shoe, rules);
}

const examples = [
  ['s17', '2', ['7','A'], 'stand',    0.123432,  0.063193,  0.120669],
  ['s17', '2', ['5','4'], 'hit',     -0.290302,  0.077042,  0.067936],
  ['s17', '2', ['10','6'], 'stand',  -0.293417, -0.470328, -0.940656],
  ['s17', '5', ['10','2'], 'stand',  -0.164524, -0.189785, -0.379571],
  ['s17', '6', ['6','5'], 'double',  -0.151531,  0.339415,  0.678829],
  ['s17', '6', ['A','A'], 'split',   -0.147712,  0.187459,  0.187954, 0.678612],
  ['h17', '2', ['7','A'], 'double',   0.113110,  0.060441,  0.116262],
  ['h17', '2', ['10','2'], 'hit',    -0.289435, -0.252224, -0.504448],
  ['h17', '3', ['4','A'], 'hit',     -0.242024,  0.029075, -0.002231],
  ['european', 'A', ['6','5'], 'hit', -0.767559, -0.208878, -0.533938],
  ['european', '10', ['9','2'], 'hit', -0.575611, 0.031051,  0.006825],
];
let values = 0, worst = 0;
for (const [variant, up, player, best, ...expected] of examples) {
  const result = position(player, up, { s17, h17, european }[variant]);
  const label = player.join('+') + ' against ' + up + ' in ' + sources[variant];
  assert.equal(result.best, best, label);
  for (const [i, value] of expected.entries()) {
    const action = ['stand', 'hit', 'double', 'split'][i];
    const gap = Math.abs(result.ev[action] - value);
    worst = Math.max(worst, gap);
    assert.ok(gap <= 0.000001, label + ' ' + action);
    values++;
  }
}
console.log(`PASS — ${values} published action values within 0.000001 units, worst gap ${worst.toExponential(3)}.`);

for (const [doubleAfterSplit, published] of [[false, 0.294064], [true, 0.406860]]) {
  const result = position(['8','8'], '6', { ...s17, doubleAfterSplit });
  assert.equal(result.best, 'split', sources.s17);
  const gap = Math.abs(result.ev.split - published);
  assert.ok(gap < 0.001, 'Independent split model exceeded 0.001 units for 8,8 vs 6');
  console.log(`Resplit approximation (DAS=${doubleAfterSplit}) — 8,8 vs 6 differs by ${gap.toFixed(6)} units.`);
}

const bust = [0.115426, 0.353530, 0.374115, 0.395469, 0.417902, 0.422922, 0.262031, 0.243954, 0.229037, 0.212381];
for (const [i, up] of ranks.entries()) {
  const remaining = Object.fromEntries([...'A23456789TJQK'].map(r => [r, 32]));
  const card = up === '10' ? 'T' : up;
  remaining[card]--;
  const shoe = ranks.map(r => r === '10' ? 128 : 32);
  shoe[i]--;
  const stand16 = evaluate(['10','6'], up, shoe, european).ev.stand;
  const impliedBust = (1 + stand16) / 2;
  assert.ok(Math.abs(impliedBust - bust[i]) <= 0.0000005, sources.dealer + ' ' + up);
  assert.ok(Math.abs(dealerOutcomes(remaining, [card]).bust - impliedBust) < 1e-12);
}
console.log('PASS — eight-deck dealer bust probabilities for all ten upcards.');

const twos = ranks.map(r => r === '2' ? 24 : 0);
const sixes = ranks.map(r => r === '6' ? 24 : 0);
const restricted = evaluate(['5','5'], '10', twos, { ...s17, lateSurrender: true });
assert.equal(restricted.ev.surrender, -0.5, sources.rules);
assert.equal(restricted.ev.hit, 1, sources.rules);
assert.equal(restricted.ev.double, -2, sources.rules);
assert.equal(evaluate(['A','A'], '10', twos, s17).ev.split, -2, sources.rules);
assert.equal(evaluate(['10','8'], 'A', sixes, s17).ev.stand, 1, sources.rules);
assert.equal(evaluate(['10','8'], 'A', sixes, h17).ev.stand, -1, sources.rules);
console.log('PASS — NY Gaming Commission § 5324.10 surrender, one-card doubles, split aces and soft 17.');
if (native.length) compareNative(native);
