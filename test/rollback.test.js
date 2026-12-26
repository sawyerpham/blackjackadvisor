import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { replace } from '../scripts/windows-update.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bj-files-'));
try {
  const dest = path.join(dir,'Installed App');
  fs.mkdirSync(dest);
  const exe = path.join(dest,'blackjack-advisor.exe');
  fs.writeFileSync(exe,'original');
  fs.writeFileSync(path.join(dest,'untouched'),'data');
  for (const failure of ['install','launch','none']) {
    const stage = fs.mkdtempSync(path.join(dir,'backup-'));
    const run = replace(dest,stage,()=>{
      fs.writeFileSync(exe,'upgrade');
      if (failure==='install') throw new Error('Install failed');
    },()=>{ if (failure==='launch') throw new Error('Launch failed'); });
    if (failure==='none') await run;
    else await assert.rejects(run,/failed/);
    assert.equal(fs.readFileSync(exe,'utf8'),failure==='none'?'upgrade':'original');
    assert.equal(fs.readFileSync(path.join(dest,'untouched'),'utf8'),'data');
  }
  console.log('PASS — Windows program recovery after installer and first-launch failures.');
} finally { fs.rmSync(dir,{recursive:true,force:true}); }
