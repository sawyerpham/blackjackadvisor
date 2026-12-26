import assert from 'node:assert/strict';
import { solve, table } from './native.js';
import { Limits } from '../ui/guards.js';

function score(cards, options = {}) {
  const settings = { decks: 8, peek: 'european', payout: '6:5', ...options };
  const counts = { A: 1 };
  for (const r of cards) counts[r] = (counts[r] || 0) + 1;
  return table([{ settings, cards, dealer: ['A'], counts, limit: 1, playAnyway: false, seated: false }]).stats[0].play;
}
assert.equal(score(['A','K']).ev.stand, 1.2 * (1 - 127 / 413));
assert.equal(score(['A','K'], { peek: 'both' }).ev.stand, 1.2);
assert.equal(score(['4','5'], {doubleRule:'hard10or11'}).ev.double, undefined);
assert.equal(score(['8','8'], {maxSplits:0}).ev.split, undefined);
assert.equal(score(['8','8'], {lateSurrender:true}).ev.surrender, undefined);
const limits = new Limits({payout:'6:5', minimum:2500}, 10000);
limits.commit(1);
assert.equal(limits.settle(13000,{player:['A','K'],dealer:['Q','8']}).delta,3000);
const split = (cards,shoe,rules) => solve([{player:cards,dealerUp:'6',shoe,rules:{dependentSplits:true,...rules}}]).results[0].ev.split;
const allTens = Array(9).fill(0).concat(40);
assert.equal(split(['8','8'],allTens,{}),2);
assert.equal(split(['A','A'],allTens,{}),2);
const onlyEights = Array(10).fill(0);
onlyEights[7] = 32;
assert.equal(split(['8','8'],onlyEights,{maxSplits:3}),4);
const shoe = [30,32,32,32,32,31,32,32,32,128];
assert.ok(Math.abs(split(['A','A'],shoe,{}) - 0.6786123315123708) < 1e-12);
console.log('PASS — table rules, no-hole-card naturals, restricted actions and dependent split hands.');
