import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AutoHistory } from '../bridge/history.js';
import { archive, crash } from '../bridge/archive.js';

const temp = fs.mkdtempSync(path.join(os.tmpdir(),'bj-archive-'));
const h = new AutoHistory(temp);
const host = 'practice.invalid';
const manage = (op,file) => archive(h,host,op,file);
try {
  h.save(host,{name:'Practice',decks:8});
  h.store(host).write('bets','1',{host,events:[]});
  await manage('check');
  await manage('backup');
  const [file] = await manage('list');
  h.save(host,{name:'Practice',decks:6});
  h.store(host).db.exec("DELETE FROM records WHERE id='1'");
  await assert.rejects(manage('restore','../history.sqlite'));
  assert.match(await manage('restore',file),/Restored 1/);
  assert.equal(h.page(host).count,1);
  assert.equal(h.library(host).profiles[0].decks,6);
  h.store(host).db.exec("UPDATE records SET body='bad'");
  await assert.rejects(manage('check'),/Invalid stored/);
  crash(temp,'table');
  crash(temp,'https://private.example/');
  assert.doesNotMatch(fs.readFileSync(path.join(temp,'incidents.log'),'utf8'),/private/);
  console.log('PASS — local backup, integrity checks, non-destructive restore and minimal incident records.');
} finally {
  h.dispose();
  fs.rmSync(temp,{recursive:true});
}
