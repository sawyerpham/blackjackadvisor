import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AutoHistory, casinoHost } from '../bridge/history.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bj-history-'));
const opened = [];
function openHistory() {
  const history = new AutoHistory(tmp);
  opened.push(history);
  return history;
}
try {
  const site = casinoHost('https://user:password@WWW.Example.com.:8080/play?token=secret#secret');
  assert.equal(site, 'example.com');
  assert.equal(casinoHost('about:blank'), '');
  const second = casinoHost('https://live.example.com');
  assert.equal(second, 'live.example.com');
  const history = openHistory();
  assert.throws(() => history.page('../data'));
  assert.throws(() => history.page('..'));
  const settings = { name: 'Table', minimum: 2500, decks: 8, workflow: 'spot', png: 'secret' };
  history.save('', { name: 'Original' });
  history.save(site, { ...settings, minimum: '25' });
  history.save(second, { ...settings, minimum: '50' });
  assert.deepEqual(history.library(site).folders, [site, second]);
  assert.equal(history.library(site).legacy[0].name, 'Original');
  assert.equal(history.library(site).profiles[0].minimum, '25');
  assert.equal(history.library(second).profiles[0].minimum, '50');

  const boxes = {dealer:{x:0,y:0,w:70,h:45}};
  history.layout(site,'Table',{width:800,height:600,boxes:{dealer:{...boxes.dealer,png:'private'}}});
  assert.deepEqual(openHistory().layout(site,'Table').boxes,boxes);
  assert.equal(history.layout(second,'Table'),null);
  assert.throws(()=>history.layout(site,'Table',{width:25,height:25,boxes}));
  const seen = {ready:true,x:0.4,y:0.9,ink:[255,255,255],paper:[20,90,60]};
  assert.deepEqual(history.buttons(site,'Table'),{});
  history.buttons(site,'Table',{hit:[{...seen,png:'private'}]});
  assert.deepEqual(openHistory().buttons(site,'Table'),{hit:[seen]});
  assert.deepEqual(history.buttons(second,'Table'),{});
  for (const bad of [{chip:[seen]},{hit:[{...seen,x:2}]},{hit:[{...seen,ink:[1,2]}]},{hit:[{...seen,ready:1}]}]) {
    assert.throws(()=>history.buttons(site,'Table',bad));
  }
  assert.deepEqual(history.buttons(site,'Table',{}),{});
  history.arm(site, settings);
  const click = (key, round = 1) => history.prepare({
    step: { key, add: key === 'spot' ? 1 : 0, goal: 1 },
    counts: { 4: 2 }, stats: { action: 'SIT', rc: 2, tc: 0.25, edge: 0.003, dealt: 2, suggested: 1 },
    round, png: 'secret',
  });
  click('chip')();
  assert.equal(history.page(site).count, 0);
  const sent = click('spot');
  const snapshot = () => openHistory().page(site).bets[0];
  assert.equal(snapshot().events[0].sent, undefined);
  assert.equal(snapshot().end, undefined);
  sent();
  assert.ok(snapshot().events[0].sent);
  const amount = { round: 1, hands: {}, units: 1 };
  history.observe(amount);
  history.observe(amount);
  click('confirm')();
  history.observe({ round: 1, hands: { player: ['5', '6'], dealer: ['6'] } });
  click('double')();
  const hands = { player: ['5', '6', 'K'], dealer: ['6', 'J', '9'] };
  history.observe({ round: 1, hands });
  history.observe({ round: 2, hands: {} });
  const first = snapshot();
  assert.equal(first.events.filter(e => e.observed).length, 1);
  assert.equal(first.events.find(e => e.key === 'double').units, 1);
  assert.equal(first.observedUnits, 1);
  assert.deepEqual(first.hands, hands);
  assert.equal(first.end.reason, 'round');
  assert.ok(!JSON.stringify(first).includes('secret'));
  click('spot', 2)();
  click('cancel', 2)();
  history.finish('cancel');
  assert.equal(snapshot().observedUnits, null);
  assert.equal(snapshot().end.reason, 'cancel');
  assert.equal(snapshot().sessionId, first.sessionId);
  for (let round = 3; round <= 12; round++) {
    click('spot', round)();
    history.finish('manual');
  }
  const restored = openHistory();
  assert.equal(restored.page(site).count, 12);
  assert.equal(restored.page(site).bets.length, 10);
  assert.equal(restored.page(site, 1).bets.length, 2);
  assert.equal(restored.page(site, 1).more, false);
  assert.equal(restored.page(second).count, 0);
  assert.deepEqual(restored.page(site, 1).bets.find(b => b.id === first.id), first);

  const imported = 'previous.example.com';
  const folder = path.join(tmp, 'casinos', imported);
  const id = '1720000000000-12345678-1234-1234-1234-123456789abc';
  for (const name of ['bets','sessions']) fs.mkdirSync(path.join(folder, name), { recursive: true });
  const old = JSON.stringify({ id, host: imported, events: [{ key: 'double' }] });
  const file = path.join(folder, 'bets', id + '.json');
  fs.writeFileSync(file, old);
  fs.writeFileSync(path.join(folder, 'settings.json'), JSON.stringify([{ name: 'Legacy', decks: 8 }]));
  fs.writeFileSync(path.join(folder, 'sessions', id + '.json'), JSON.stringify({
    dealt: 208, decks: 8, clicks: 5, misreads: 1, reason: 'shuffle', events: [],
  }));
  const migrated = openHistory();
  assert.equal(migrated.library(imported).profiles[0].name, 'Legacy');
  assert.deepEqual(migrated.page(imported).bets, [JSON.parse(old)]);
  assert.deepEqual(migrated.sessions(imported).totals, { clicks: 5, misreads: 1, errors: 0, stopped: 0, shoes: 1, pen: 0.5 });
  migrated.save(imported, { name: 'Legacy', decks: 6 });
  const reopened = openHistory();
  assert.equal(reopened.library(imported).profiles[0].decks, 6);
  assert.equal(reopened.page(imported).count, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
  assert.equal(fs.readFileSync(path.join(folder, 'history.sqlite')).subarray(0, 15).toString(), 'SQLite format 3');
  assert.equal(reopened.page('unvisited.example.com').count, 0);
  assert.ok(!fs.existsSync(path.join(tmp, 'casinos', 'unvisited.example.com')));

  const blocked = new AutoHistory(path.join(tmp, 'auto-settings.json'));
  assert.throws(() => blocked.arm(site, settings));
  assert.throws(() => blocked.prepare({ step: { key: 'spot', add: 1 }, stats: {} }));
  console.log('PASS — persistent history, interrupted clicks, completed rounds, site isolation and paging.');
} finally {
  for (const history of opened) history.dispose();
  fs.rmSync(tmp, { recursive: true });
}
