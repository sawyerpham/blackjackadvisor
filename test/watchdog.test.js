import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tableTransport } from '../bridge/transport.js';
import { targets } from '../ui/state.js';
import { guardTargets } from '../ui/guards.js';

const table = Object.assign(new EventEmitter(), {
  isClosed: () => false, url: () => 'https://practice.invalid', frames: () => [],
  screenshot: async () => Buffer.from('frame'), evaluate: async () => ({size:'800,600,0,0',visible:true,online:true}),
  exposeBinding:async () => {}, addInitScript:async () => {},
});
const tmp = mkdtempSync(path.join(os.tmpdir(),'bj-watchdog-'));
let healthy = false;
const { dispatch,kill } = await tableTransport(table,tmp,() => healthy);
const settings = {mode:'full',minimum:100,limit:1,rounds:2,budget:8,timeout:5,decks:6,name:'Practice'};
const {hands,buttons} = targets(settings), {numbers,markers} = guardTargets(settings);
const boxes = Object.fromEntries(Object.keys({...hands,...buttons,...numbers,...markers}).map(k=>[k,{x:5,y:5,w:10,h:10}]));
const arm = async () => dispatch({...await dispatch({op:'frame'}),op:'arm',settings,boxes,balance:10000,round:1});
try {
  await assert.rejects(arm(),/shortcut/);
  healthy = true;
  await arm();
  kill('suspend');
  assert.equal((await dispatch({op:'site'})).reason,'suspend');
  await arm();
  healthy = false;
  await new Promise(r=>setTimeout(r,800));
  assert.equal((await dispatch({op:'site'})).reason,'shortcut');
  healthy = true;
  await arm();
  await new Promise(r=>setTimeout(r,5200));
  assert.equal((await dispatch({op:'site'})).reason,'watchdog');
  console.log('PASS — shortcut interlock, suspension and missing controller heartbeat.');
} finally {
  table.emit('close');
  rmSync(tmp,{recursive:true});
}
