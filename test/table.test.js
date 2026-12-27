import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AutoSession } from '../ui/state.js';
import { table } from './native.js';

const cfg = { decks: 8, cut: 210, limit: 5, mode: 'full', rounds: 10, budget: 12, minimum: 2500,
  seat: true, peek: 'ace', hitSoft17: false, doubleAfterSplit: false, lateSurrender: false };
const steps = [], expected = [];
function plan(visible, state = {}, settings = {}, play = 'double') {
  const session = Object.assign(new AutoSession({ ...cfg, ...settings }), state);
  const hands = { dealer: ['6'], player: ['5','6'] };
  const stats = { dealt: 40, total: 11, units: 2, play: { action: play } };
  steps.push({ session, visible, hands, stats });
  expected.push(session.inspect({ visible: new Set(visible), hands, stats }).key ?? null);
}
const open = ['open','sum0','chip'];
plan(open);
plan(open, {}, { spot: true });
plan(['open','sum0','spot','selected'], { phase: 'select' }, { spot: true });
plan(['open','sum2','confirm'], { goal: 2, placed: 2, phase: 'amount' }, { confirm: true });
plan(open, { committed: 11 });
plan(open, { roundsBet: 10 });
plan(open, {}, { mode: 'manual' });
plan(open, {}, { mode: 'shadow' });
plan(open, {}, { mode: 'play' });
plan([...open, 'sum1']);
const buttons = ['stand','hit','double','split'];
const dealt = { phase: 'deal', placed: 2 };
for (const key of buttons) plan([...buttons,'seat'], dealt, {}, key);
plan(buttons, dealt);
plan([...buttons,'early'], dealt, { early: true });
plan([...buttons,'early','queued'], dealt, { early: true });
plan([...buttons,'seat'], dealt, { mode: 'bet' });

// Reference scores recorded from the original JavaScript scorer before the Rust port replaced it.
// Surrender values after a peek were corrected by hand: that scorer left out the dealer natural.
const reference = JSON.parse(fs.readFileSync(new URL('./fixtures/table-scores.json', import.meta.url)));
const { stats, actions } = table(reference.map(r => r.read), steps);
assert.deepEqual(actions, expected);
for (const [i, { expected: ref }] of reference.entries()) {
  for (const key of ['rc','dealt','action','units','suggested','total']) assert.equal(stats[i][key], ref[key], key + ' at ' + i);
  for (const key of ['edge','tc',...(ref.play ? ['dealerBust'] : [])]) assert.ok(Math.abs(stats[i][key] - ref[key]) < 1e-12, key + ' at ' + i);
  assert.equal(stats[i].play?.action, ref.play?.action);
  for (const [key, value] of Object.entries(ref.play?.ev ?? {})) assert.ok(Math.abs(stats[i].play.ev[key] - value) < 1e-12);
}
console.log(`PASS — Rust matched ${reference.length} counted positions and ${actions.length} action checks.`);
