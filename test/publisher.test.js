import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { applePublisher,windowsPublisher } from '../scripts/publisher.js';

const commands = [];
const run = (command,args) => commands.push([command,...args]);
assert.equal(applePublisher(run),null);
assert.equal(windowsPublisher(run),null);
assert.throws(()=>applePublisher(run,'-','example'));
assert.throws(()=>windowsPublisher(run,'unknown'));
const windows = windowsPublisher(run,'1'.repeat(40));
windows.sign('app.exe');
assert.equal(commands.at(-1)[1],'verify');
assert.equal(windows.config.digestAlgorithm,'sha256');
const apple = applePublisher(run,'Developer ID Application: Fixture','test');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'bj-sign-'));
try {
  const browser = path.join(dir,'runtime/Google Chrome for Testing.app');
  const renderer = path.join(browser,'X.framework/Helpers/Test (Renderer).app');
  fs.mkdirSync(renderer,{recursive:true});
  apple.prepare(dir);
  apple.notarize('test.app',dir);
  const sign = commands.filter(row=>row[0]==='codesign' && row.includes('--sign'));
  assert.ok(sign[0].includes('--entitlements'));
  assert.equal(sign[0].at(-1),renderer);
  assert.equal(sign.at(-1).at(-1),'test.app');
  assert.deepEqual(commands.filter(row=>row[0]==='xcrun').map(row=>row[2]),['submit','staple','validate']);
  console.log('PASS — publisher configuration, signing order and notarization command plan with mock identities.');
} finally { fs.rmSync(dir,{recursive:true}); }
