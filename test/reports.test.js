import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AutoHistory } from '../bridge/history.js';
import { report } from '../bridge/reports.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bj-reports-'));
const h = new AutoHistory(dir), host = 'practice.invalid';
try {
  const store = h.store(host);
  for (let i=1;i<=3;i++) {
    const mode = i===3 ? 'shadow' : 'full';
    const settings = {name:i===3?'=Other':'Table',mode,hitSoft17:i>1,decks:1,currency:'EUR'};
    const started = '2026-12-0'+i+'T13:00:00';
    store.write('sessions',String(i),{started,settings,mode,decks:1,dealt:13*i,reason:i<3?'shuffle':'manual',
      quality:{player:{reads:5,missed:1}},events:[{roundMs:60000,hypothetical:i===3}]});
    if (i!==3) store.write('bets',String(i),{settings,started,hands:{player:['A','K']},result:i===1?{delta:1500}:null});
  }
  const r = report(h,host);
  assert.deepEqual([r.median,r.mean,r.complete,r.incomplete,r.hour,r.rounds],[0.375,0.375,2,1,60,3]);
  assert.deepEqual(r.money,[{currency:'EUR',n:1,net:1500}]);
  assert.deepEqual([r.shadow,r.hypothetical,r.unresolved,r.quality[0].reads],[1,1,1,15]);
  assert.equal(report(h,host,{table:'Table'}).changes.length,2);
  for (const [period,n] of [['day',1],['week',3],['month',3]]) assert.equal(report(h,host,{period,date:'2026-12-02'}).sessions,n);
  assert.equal(h.page(host,0,'A K').count,2);
  assert.equal(h.sessions(host,0,'Other').count,1);
  const csv = fs.readFileSync(report(h,host,{format:'csv'}),'utf8');
  assert.match(csv,/"'=Other"/);
  assert.equal(JSON.parse(fs.readFileSync(report(h,host,{format:'json'}))).length,5);
  console.log('PASS — filtered reports, penetration, timed rounds, Shadow separation, hand search and private exports.');
} finally {
  h.dispose();
  fs.rmSync(dir,{recursive:true});
}
