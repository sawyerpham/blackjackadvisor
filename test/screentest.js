import assert from 'node:assert/strict';
import { screenAdvice } from '../src/screen/route.js';
import { shutdownPlay } from '../src/engine/play.js';

import { decisionStatus, shoeStats, suggestProfile, summaryBatch, validShoe } from '../ui/profiles.js';

const names = [{ match: 'Harbor' }, { match: 'Harbor classic' }, { match: '' }];
assert.equal(suggestProfile(names, 'HARBOR blackjack'), names[0]);
assert.equal(suggestProfile(names, 'Harbor Classic'), null);
assert.equal(suggestProfile(names, 'Screen 1'), null);
assert.equal(validShoe(417, 8), false);
assert.equal(validShoe(3.1, 6), false);
assert.deepEqual(shoeStats([]), { count: 0 });
const summary = { shoes: [
  { startedClean: false, endedClean: true, cards: 80 },
  { startedClean: true, endedClean: true, cards: 208 },
  { startedClean: true, endedClean: true, cards: 312 },
  { startedClean: true, endedClean: false, cards: 52 },
] };
const batch = summaryBatch(summary, 8);
assert.equal(batch.skipped, 2);
assert.deepEqual(shoeStats([batch, { cards: [104], decks: 8 }]),
  { count: 3, min: 0.25, max: 0.75, average: 0.5 });
assert.throws(() => summaryBatch({ ...summary, socketDrops: 1 }, 8));
assert.throws(() => summaryBatch({ ...summary, decks: 6 }, 8));
assert.throws(() => summaryBatch({ shoes: [] }, 8));
assert.throws(() => summaryBatch(summary, 4));
const prompt = { controls: true, opening: true };
assert.match(decisionStatus('early', prompt), /Early choice/);
assert.match(decisionStatus('early', { ...prompt, opening: false }), /Preview/);
assert.match(decisionStatus('early', { ...prompt, queued: true }), /unconfirmed/);
assert.match(decisionStatus('sequential', prompt), /wait/);
assert.match(decisionStatus('speed', prompt), /no fixed seat order/);
assert.match(decisionStatus('unknown', prompt), /unconfirmed/);

const base = {
  dealer: '6', cards: ['5', '6'], decks: 8, peek: 'ace', split: false,
  hitSoft17: false, doubleAfterSplit: false, lateSurrender: false,
};
const read = overrides => screenAdvice({ ...base, ...overrides });

const timeout = setTimeout(() => { throw new Error('Timed out evaluating hand'); }, 30000);
try {
  for (const bad of [{ dealer: '10' }, { cards: ['?','3'] }, { cards: ['K'] },
    { decks: 0 }, { peek: 'maybe' }, { cards: ['6','6','6','6'], decks: 1 }]) {
    assert.equal(await read(bad), null);
  }
  const opening = await read();
  assert.equal(opening.play.action, 'double');
  assert.equal(opening.total, 11);
  assert.equal(opening.play.margin, opening.play.ev.double - opening.play.ev.hit);
  assert.equal((await read({ cards: ['K', '6', '9'] })).play.action, 'bust');
  assert.equal((await read({ cards: ['A', 'T'] })).play.isBlackjack, true);
  assert.equal((await read({ cards: ['A', 'T'], split: true })).play.isBlackjack, false);
  assert.equal((await read({ split: true })).play.ev.double, undefined);
  assert.equal((await read({ split: true, doubleAfterSplit: true })).play.action, 'double');
  assert.notEqual((await read({ hitSoft17: true })).dealerBust, opening.dealerBust);
  const hard16 = { dealer: 'T', cards: ['K', '6'] };
  assert.equal((await read(hard16)).play.action, 'hit');
  assert.equal((await read({ ...hard16, lateSurrender: true })).play.action, 'surrender');
  assert.deepEqual(await read(), opening);
  console.log('PASS — screen hands, rule changes, validation and repeated frames.');
} finally {
  clearTimeout(timeout);
  shutdownPlay();
}
