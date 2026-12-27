import assert from 'node:assert/strict';
import { AutoSafety, claimClicks, approvalId } from '../bridge/safety.js';
import { targets, AutoSession } from '../ui/state.js';
import { Acknowledgement, Limits, checkReading, guardTargets, modes, permitted, splitStatus, total } from '../ui/guards.js';

const base = { minimum: 2500, decks: 1, rounds: 5, budget: 20, limit: 3, others: 1, timeout: 3, cut: 30, mode: 'full' };
const opening = { key: 'chip', add: 1, goal: 1, next: 'amount' };
const empty = { player: [], dealer: [], other1: [] };
const deal = { player: ['5','6'], dealer: ['6'], other1: ['K','7'] };
const final = { ...deal, dealer: ['6','T','9'], player: ['5','6','T'] };
const controls = ['hit','stand','double','split'];
const bet = ['open','chip','sum0'];
function guard(extra = {}) {
  const s = { ...base, ...extra };
  const { buttons, hands } = targets(s), { markers, numbers } = guardTargets(s);
  const boxes = Object.fromEntries(Object.keys({ ...buttons, ...hands, ...markers, ...numbers }).map((k,i) =>
    [k, { x: i * 30, y: 20, w: 24, h: 24 }]));
  return new AutoSafety(s, boxes, 100000, 1);
}
function observe(g, hands, buttons, extra = {}) {
  return g.observe({ round: 1, hands, observed: hands, visible: ['identity','stakes', ...buttons],
    numbers: { balance: 100000 }, id: 1, ...extra });
}
function click(g, step) { return g.authorize({ step, round: 1, id: 1 }); }
const lock = await claimClicks();
try { await assert.rejects(claimClicks(), /lock/); } finally { lock(); }
for (const mode of Object.keys(modes)) {
  assert.equal(permitted(mode, 'chip'), ['full','semi','bet'].includes(mode));
  assert.equal(permitted(mode, 'double'), ['full','semi','play'].includes(mode));
  assert.equal(permitted(mode, 'sideBet'), false);
}
for (const mode of ['manual','shadow']) assert.throws(() => guard({ mode }));
const full = guard({ profit: 5000 });
observe(full, empty, bet);
click(full, opening);
assert.throws(() => click(full, opening), /Unexpected wager total/);
observe(full, deal, controls);
click(full, { key: 'double', length: 2 });
assert.throws(() => click(full, { key: 'hit', length: 2 }), /Duplicate/);
observe(full, final, []);
const result = observe(full, empty, bet, { round: 2, numbers: { balance: 105000 } });
assert.equal(result.delta, 5000);
assert.match(full.limits.check(), /Profit/);
{
  // Play buttons left out of the setup are clicked only where the current reading found them.
  const s = { ...base }, { buttons, hands } = targets(s), { markers, numbers } = guardTargets(s);
  const boxes = Object.fromEntries(Object.keys({ ...buttons, ...hands, ...markers, ...numbers })
    .map((k,i) => [k, { x: i * 30, y: 20, w: 24, h: 24 }]));
  const { hit, chip, ...rest } = boxes;
  assert.throws(() => new AutoSafety(s, rest, 100000, 1), /Missing calibration · chip/);
  const named = () => {
    const g = new AutoSafety(s, { ...rest, chip }, 100000, 1);
    observe(g, empty, bet);
    click(g, opening);
    return g;
  };
  const place = { x: 200, y: 300, w: 40, h: 14 }, step = { key: 'hit', length: 2 };
  const ok = named();
  observe(ok, deal, controls, { found: { hit: place } });
  assert.deepEqual(click(ok, step), { x: 220, y: 307 });
  const absent = named();
  observe(absent, deal, controls);
  assert.throws(() => click(absent, step), /not verified/);
  const stale = named();
  observe(stale, deal, controls, { found: { hit: place } });
  observe(stale, deal, controls);
  assert.throws(() => click(stale, step), /not verified/);
  for (const found of [{ hit: boxes.player }, { hit: { ...place, x: -5 } }, { hit: { ...place, w: 2 } }, { chip: place },
    { stand: place }, { constructor: place }]) assert.throws(() => observe(named(), deal, controls, { found }), /Invalid button/);
}
const play = guard({ mode: 'play' });
observe(play, empty, bet);
assert.throws(() => click(play, opening), /unavailable/);
observe(play, deal, controls, { manualUnits: 2 });
click(play, { key: 'hit', length: 2 });
assert.equal(play.limits.exposure, 5000);
const betOnly = guard({ mode: 'bet' });
observe(betOnly, empty, bet);
click(betOnly, opening);
observe(betOnly, deal, controls);
assert.throws(() => click(betOnly, { key: 'stand', length: 2 }), /unavailable/);
const semi = guard({ mode: 'semi' });
observe(semi, empty, bet);
assert.throws(() => click(semi, opening), /approval/);
semi.approved = approvalId(1, opening);
click(semi, opening);
observe(semi, deal, controls);
assert.throws(() => click(semi, { key: 'split', length: 2 }), /approval/);
const early = guard({ mode: 'play', seat: true, early: true });
const hit = { key: 'hit', length: 2 };
observe(early, deal, controls, { manualUnits: 1 });
assert.throws(() => click(early, hit), /seat/);
observe(early, deal, [...controls, 'early', 'queued']);
assert.throws(() => click(early, hit), /queued/);
observe(early, deal, [...controls, 'early']);
click(early, hit);
const timer = guard({ seconds: 3 });
observe(timer, empty, bet, { numbers: { balance: 100000, timer: 1 } });
assert.throws(() => click(timer, opening), /little time/);
const reading = { visible: new Set(['identity','stakes']), numbers: { balance: 1, handTotal: 18 }, hands: deal };
assert.match(checkReading({ checkTotal: true }, reading), /total/);
assert.match(checkReading({ checkSeats: true, others: 1 }, reading), /Seat/);
reading.visible.add('blocked');
assert.match(checkReading({}, reading), /prompt/);
assert.match(splitStatus(new Set(['leftActive'])), /Left/);
assert.match(splitStatus(new Set(['leftActive','rightActive'])), /unverified/);
assert.equal(total(['A','A','K']), 12);
assert.equal(total(['A','8']), 19);
for (const [key, value] of [['floor',96000],['loss',4500],['maxBet',4900],['drawdown',4900],['budget',1]]) {
  assert.throws(() => new Limits({ ...base, [key]: value }, 100000).reserve(1));
}
const limits = new Limits({ ...base, minutes: 1, streak: 2 }, 100000, 0);
assert.match(limits.check(0, 60000), /duration/);
for (const balance of [97500, 95000]) {
  limits.commit(1);
  limits.settle(balance, { player: ['T','8'], dealer: ['T','9'] }, 'stand');
}
assert.match(limits.check(0, 30000), /streak/);
limits.commit(1);
assert.throws(() => limits.settle(95000, final, 'hit'), /disagree/);
const ack = new Acknowledgement(2);
ack.sent(opening, 1, 0);
assert.ok(ack.read({ visible: new Set(bet) }, 100));
assert.throws(() => ack.read({ visible: new Set(bet) }, 2000), /timed out/);
ack.sent({ key: 'hit', length: 2 }, 1, 0);
assert.match(ack.read({ visible: new Set(['queued']), hands: deal }, 100), /queued/);
assert.equal(ack.read({ visible: new Set(), hands: final }, 1000), undefined);
const s = new AutoSession(base);
assert.match(s.inspect({ visible: new Set(['open','sum1']), stats: { units: 1 } }).stop, /Existing wager/);
console.log('PASS — click lock, six operating modes, acknowledgements, approvals, table checks and financial stops.');
