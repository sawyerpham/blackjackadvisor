import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { scoreTable } from '../src/screen/auto-score.js';
import { shutdownPlay } from '../src/engine/play.js';
import { AutoSession } from '../ui/auto-state.js';
import { binary } from './native-engine.js';

const cfg = { decks: 8, cut: 210, limit: 5, mode: 'full', rounds: 10, budget: 12, minimum: 2500,
  seat: true, peek: 'ace', hitSoft17: false, doubleAfterSplit: false, lateSurrender: false };
const reads = [];
for (const decks of [1,2,6,8]) {
  for (const peek of ['ace','both','none']) {
    for (const n of [0,1,2,3,4]) {
      const settings = { ...cfg, decks, peek, cut: decks * 30, hitSoft17: n === 2, doubleAfterSplit: n === 3, lateSurrender: n === 4 };
      const [cards, dealer] = [[[],[]],[['9','2'],['K']],[['A','7'],['2']],[['8','8'],['A']],[['T','6'],['T']]][n];
      const counts = { 5: n * decks, 4: n === 3 ? 2 * decks : 0, Q: n === 4 ? 4 * decks : 0 };
      for (const r of [...cards,...dealer]) counts[r] = (counts[r] || 0) + 1;
      reads.push({ counts, settings, cards, dealer, seated: n === 2, playAnyway: n === 1, limit: 5 });
    }
  }
}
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
const { stats, actions } = JSON.parse(execFileSync(binary, ['--table'], { input: JSON.stringify([reads,steps]), encoding: 'utf8' }));
assert.deepEqual(actions, expected);
const timeout = setTimeout(() => { throw new Error('Reference engine timed out'); }, 30000);
try {
  for (const [i, read] of reads.entries()) {
    const ref = await scoreTable(read);
    for (const key of ['rc','dealt','action','units','suggested','total']) assert.equal(stats[i][key], ref[key], key + ' at ' + i);
    for (const key of ['edge','tc',...(ref.play ? ['dealerBust'] : [])]) assert.ok(Math.abs(stats[i][key] - ref[key]) < 1e-12, key + ' at ' + i);
    assert.equal(stats[i].play?.action, ref.play?.action);
    for (const [key,value] of Object.entries(ref.play?.ev ?? {})) assert.ok(Math.abs(stats[i].play.ev[key] - value) < 1e-12);
  }
  console.log(`PASS — Rust matched ${reads.length} counted positions and ${actions.length} action checks.`);
} finally {
  clearTimeout(timeout);
  shutdownPlay();
}
