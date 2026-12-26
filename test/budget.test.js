import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutoHistory } from '../bridge/history.js';
import { carryOver, periods } from '../bridge/budget.js';
import { Limits } from '../ui/guards.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bj-limits-'));
const host = 'practice.invalid';
const cfg = {name:'A',currency:'USD',mode:'full',limit:3,minimum:1000,budget:20,rounds:9,weeklyCap:3000,dailyCap:2500};
let history = new AutoHistory(dir);
try {
  history.arm(host,cfg);
  history.prepare({round:1,step:{key:'chip',goal:1,add:1},stats:{},counts:{}});
  const id = history.bet.id;
  history.dispose();
  history = new AutoHistory(dir);
  const load = options => {
    const limits = new Limits({...cfg,...options},10000);
    carryOver(history.store(host),limits);
    return limits;
  };
  assert.throws(() => load(), /Review/);
  history.review(host,id);
  assert.throws(() => load({rounds:1}), /hand limit/);
  assert.throws(() => load().reserve(1), /Daily Auto/);
  assert.throws(() => load({name:'B', dailyCap:0}).reserve(2), /Weekly Auto/);
  assert.equal(load().used,1000);
  assert.equal(load({currency:'EUR'}).used,0);
  assert.equal(load().last - load().start,-1000);
  assert.equal(history.page(host).bets[0].result,undefined);
  assert.equal(new Date(periods(Date.now()).week).getDay(),1);
  console.log('PASS — crash recovery, explicit review and persistent casino and setup limits.');
} finally {
  history.dispose();
  fs.rmSync(dir,{recursive:true});
}
